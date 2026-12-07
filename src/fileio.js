'use strict';
const { Worker } = require('worker_threads');
const { logger } = require('./util');

const log = logger('fileio');

// Runs in a worker thread: plain sync fs calls, one request at a time.
const WORKER_CODE = `
const { parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');
parentPort.on('message', (m) => {
  try {
    if (m.op === 'list') {
      const out = [];
      for (const n of fs.readdirSync(m.dir)) {
        if (m.re && !new RegExp(m.re, 'i').test(n)) continue;
        try { const st = fs.statSync(path.join(m.dir, n)); out.push({ name: n, size: st.size, mtime: st.mtimeMs }); } catch {}
      }
      parentPort.postMessage({ id: m.id, ok: true, list: out });
    } else if (m.op === 'read') {
      const size = fs.statSync(m.file).size;
      let start = m.offset;
      if (size < start) start = 0;
      const len = Math.max(0, Math.min(size - start, m.max));
      const buf = Buffer.alloc(len);
      if (len) { const fd = fs.openSync(m.file, 'r'); try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); } }
      parentPort.postMessage({ id: m.id, ok: true, size, start, data: buf });
    }
  } catch (e) { parentPort.postMessage({ id: m.id, ok: false, error: e.code || e.message }); }
});
`;

/**
 * Reads files without ever blocking the main thread. Opening a file can hang for good when the process that writes it
 * is frozen inside the kernel (seen with Roblox clients that stopped responding: the manager froze with them).
 * The reads run in a worker thread; a request that takes longer than timeoutMs is given up, the file is set aside,
 * and a fresh worker takes the next requests (the stuck thread is left behind; it costs nothing while it waits).
 */
class FileIO {
  constructor({ timeoutMs = 4000, retryStuckMs = 120000, createWorker } = {}) {
    this.timeoutMs = timeoutMs;
    this.retryStuckMs = retryStuckMs;
    this.createWorker = createWorker || (() => new Worker(WORKER_CODE, { eval: true }));
    this.worker = null;
    this.pending = new Map(); // id -> { resolve, timer, key }
    this.seq = 0;
    this.stuck = new Map(); // file or dir -> time it got stuck
    this.leaked = 0;
  }

  isStuck(key) {
    const t = this.stuck.get(key);
    if (t == null) return false;
    if (Date.now() - t < this.retryStuckMs || this.leaked >= 8) return true;
    this.stuck.delete(key);
    return false;
  }

  ensure() {
    if (this.worker) return this.worker;
    const w = this.createWorker();
    w.on('message', (m) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      p.resolve(m.ok ? m : null);
    });
    w.on('error', (e) => { log.debug('worker: ' + e.message); this.drop(w); });
    w.on('exit', () => this.drop(w));
    w.unref?.(); // idle workers must not keep the process alive; it is ref'd while a request is open
    this.worker = w;
    return w;
  }

  idle(w) {
    if (![...this.pending.values()].some((p) => p.worker === w)) w.unref?.();
  }

  /** Forget a worker: its open requests fail (resolve null) and the next request starts a new one. */
  drop(w) {
    if (this.worker !== w) return;
    this.worker = null;
    for (const [id, p] of this.pending) if (p.worker === w) { clearTimeout(p.timer); this.pending.delete(id); p.resolve(null); }
  }

  request(key, msg) {
    if (this.isStuck(key)) return Promise.resolve(null);
    const w = this.ensure();
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        if (!this.stuck.has(key)) log.warn(`gave up reading ${key}: no answer in ${this.timeoutMs} ms (the program writing it may be frozen)`);
        this.stuck.set(key, Date.now());
        this.leaked++;
        this.drop(w);
        w.unref?.();
        try { w.terminate().catch(() => {}); } catch {}
        resolve(null);
      }, this.timeoutMs);
      this.pending.set(id, { resolve: (v) => { this.idle(w); resolve(v); }, timer, key, worker: w });
      w.ref?.();
      w.postMessage({ id, ...msg });
    });
  }

  /** Files in dir whose name matches re (a RegExp source): [{ name, size, mtime }], or null if the folder could not be read. */
  async list(dir, re) {
    const r = await this.request(dir, { op: 'list', dir, re });
    return r ? r.list : null;
  }

  /** Up to max bytes of file from offset (from 0 if the file got shorter): { size, start, data } or null. */
  async read(file, offset = 0, max = 4 * 1024 * 1024) {
    const r = await this.request(file, { op: 'read', file, offset, max });
    return r ? { size: r.size, start: r.start, data: Buffer.from(r.data.buffer, r.data.byteOffset, r.data.byteLength) } : null;
  }

  stop() {
    const w = this.worker;
    this.worker = null;
    if (w) w.terminate().catch(() => {});
  }
}

module.exports = { FileIO };
