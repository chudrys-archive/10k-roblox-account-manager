'use strict';
// Per-account proxy for the manager's own web requests (validation, presence, sign-in ticket).
// Supports socks5:// (the proxy resolves names, so no DNS lookup leaves this PC) and http:// (CONNECT tunnel).
// A request that is meant to use a proxy NEVER falls back to a direct connection: if the proxy fails, the request fails.
const net = require('net');
const tls = require('tls');
const https = require('https');

const MAX_HEADER_BYTES = 16 * 1024;

/** Parse 'socks5://user:pass@host:port', 'http://host:port', 'host:port' or 'host:port:user:pass' (the last two mean http). */
function parseProxy(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) throw new Error('Proxy is empty');
  let scheme = 'http'; let host; let port; let user = ''; let pass = '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let u;
    try { u = new URL(raw); } catch { throw new Error('Proxy is not a valid URL'); }
    const s = u.protocol.replace(':', '').toLowerCase();
    if (s === 'socks5' || s === 'socks5h') scheme = 'socks5';
    else if (s === 'http' || s === 'https') scheme = 'http';
    else throw new Error(`Proxy type "${s}" is not supported (use socks5:// or http://)`);
    host = u.hostname.replace(/^\[|\]$/g, '');
    port = u.port ? Number(u.port) : (s === 'https' ? 443 : (scheme === 'http' ? 80 : 1080));
    user = decodeURIComponent(u.username || '');
    pass = decodeURIComponent(u.password || '');
  } else {
    const parts = raw.split(':');
    if (parts.length === 2) [host, port] = [parts[0], Number(parts[1])];
    else if (parts.length === 4) { host = parts[0]; port = Number(parts[1]); user = parts[2]; pass = parts[3]; }
    else throw new Error('Proxy must look like socks5://user:pass@host:port, http://host:port or host:port:user:pass');
  }
  if (!host) throw new Error('Proxy has no host');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Proxy port must be 1-65535');
  if (Buffer.byteLength(user) > 255 || Buffer.byteLength(pass) > 255) throw new Error('Proxy user or password is too long');
  return { scheme, host, port, user, pass };
}

/** Canonical string stored with the account. */
function formatProxy(p) {
  const auth = p.user || p.pass ? `${encodeURIComponent(p.user)}:${encodeURIComponent(p.pass)}@` : '';
  const h = p.host.includes(':') ? `[${p.host}]` : p.host;
  return `${p.scheme}://${auth}${h}:${p.port}`;
}

/** What the UI may show: no user name and no password. */
function maskProxy(input) {
  try {
    const p = parseProxy(input);
    return { text: `${p.scheme}://${p.host}:${p.port}`, hasAuth: !!(p.user || p.pass) };
  } catch { return { text: '', hasAuth: false }; }
}

/** Reads exact byte counts from a socket, with a deadline. */
function reader(sock, deadline) {
  let buf = Buffer.alloc(0);
  let waiter = null;
  let failure = null;
  const wake = () => { if (waiter) { const w = waiter; waiter = null; w(); } };
  sock.on('data', (d) => { buf = Buffer.concat([buf, d]); wake(); });
  sock.on('error', (e) => { failure = failure || e; wake(); });
  sock.on('close', () => { failure = failure || new Error('proxy closed the connection'); wake(); });
  const wait = () => new Promise((resolve, reject) => {
    const left = deadline - Date.now();
    if (left <= 0) return reject(new Error('proxy handshake timed out'));
    const t = setTimeout(() => { waiter = null; reject(new Error('proxy handshake timed out')); }, left);
    waiter = () => { clearTimeout(t); resolve(); };
  });
  return {
    async exact(n) {
      while (buf.length < n) {
        if (failure && buf.length < n) throw failure;
        await wait();
      }
      const out = buf.subarray(0, n); buf = buf.subarray(n); return out;
    },
    async untilHeaderEnd() {
      for (;;) {
        const i = buf.indexOf('\r\n\r\n');
        if (i >= 0) { const head = buf.subarray(0, i).toString('latin1'); buf = buf.subarray(i + 4); return head; }
        if (buf.length > MAX_HEADER_BYTES) throw new Error('proxy answered with an oversized header');
        if (failure) throw failure;
        await wait();
      }
    },
    /** Bytes already read past the handshake (must be empty for a clean tunnel). */
    leftover() { return buf.length; },
    detach() { sock.removeAllListeners('data'); sock.removeAllListeners('error'); sock.removeAllListeners('close'); },
  };
}

const SOCKS_ERRORS = {
  1: 'general failure', 2: 'connection not allowed by the proxy rules', 3: 'network unreachable', 4: 'host unreachable',
  5: 'connection refused', 6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported',
};

/** Opens a TCP tunnel to host:port through the proxy. Resolves with a connected socket. */
async function openTunnel(proxy, host, port, { timeoutMs = 15000 } = {}) {
  const p = typeof proxy === 'string' ? parseProxy(proxy) : proxy;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('bad tunnel target');
  const deadline = Date.now() + timeoutMs;
  const sock = await new Promise((resolve, reject) => {
    const s = net.connect({ host: p.host, port: p.port });
    const t = setTimeout(() => { s.destroy(); reject(new Error(`could not reach the proxy (${p.host}:${p.port}): timed out`)); }, timeoutMs);
    s.once('connect', () => { clearTimeout(t); resolve(s); });
    s.once('error', (e) => { clearTimeout(t); reject(new Error(`could not reach the proxy (${p.host}:${p.port}): ${e.code || e.message}`)); });
  });
  const r = reader(sock, deadline);
  try {
    if (p.scheme === 'socks5') {
      const auth = !!(p.user || p.pass);
      sock.write(Buffer.from(auth ? [5, 2, 0, 2] : [5, 1, 0]));
      const [ver, method] = await r.exact(2);
      if (ver !== 5) throw new Error('not a SOCKS5 proxy');
      if (method === 0xff) throw new Error('proxy accepts none of our login methods');
      if (method === 2) {
        const u = Buffer.from(p.user); const pw = Buffer.from(p.pass);
        sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([pw.length]), pw]));
        const [, status] = await r.exact(2);
        if (status !== 0) throw new Error('proxy rejected the user name or password');
      } else if (method !== 0) throw new Error('proxy chose an unsupported login method');
      const h = Buffer.from(host);
      if (h.length > 255) throw new Error('target host name is too long');
      sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
      const head = await r.exact(4);
      if (head[0] !== 5) throw new Error('bad SOCKS5 reply');
      if (head[1] !== 0) throw new Error(`proxy refused the connection: ${SOCKS_ERRORS[head[1]] || 'code ' + head[1]}`);
      const atyp = head[3];
      if (atyp === 1) await r.exact(4 + 2);
      else if (atyp === 4) await r.exact(16 + 2);
      else if (atyp === 3) { const [len] = await r.exact(1); await r.exact(len + 2); }
      else throw new Error('bad SOCKS5 reply');
    } else {
      const lines = [`CONNECT ${host}:${port} HTTP/1.1`, `Host: ${host}:${port}`];
      if (p.user || p.pass) lines.push(`Proxy-Authorization: Basic ${Buffer.from(`${p.user}:${p.pass}`).toString('base64')}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
      const head = await r.untilHeaderEnd();
      const m = /^HTTP\/1\.[01] (\d{3})/.exec(head);
      if (!m) throw new Error('not an HTTP proxy');
      if (m[1] === '407') throw new Error('proxy rejected the user name or password');
      if (m[1] !== '200') throw new Error(`proxy refused the tunnel (HTTP ${m[1]})`);
    }
    if (r.leftover()) throw new Error('proxy sent unexpected data after the handshake');
    r.detach();
    return sock;
  } catch (e) {
    r.detach();
    sock.destroy();
    throw e;
  }
}

const parsedCache = new Map();
function cachedParse(proxy) {
  if (typeof proxy !== 'string') return proxy;
  let p = parsedCache.get(proxy);
  if (!p) { p = parseProxy(proxy); if (parsedCache.size > 200) parsedCache.clear(); parsedCache.set(proxy, p); }
  return p;
}

/**
 * fetch() through the proxy: only https:// URLs, no redirects followed, no automatic decompression
 * (the request never advertises compression). Returns a standard Response.
 */
async function proxiedFetch(url, init = {}, proxy, { tlsOptions = {} } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('proxied requests must use https');
  const p = cachedParse(proxy);
  const signal = init.signal;
  if (signal && signal.aborted) throw signal.reason || new Error('aborted');
  const port = u.port ? Number(u.port) : 443;
  const raw = await openTunnel(p, u.hostname, port, { timeoutMs: 15000 });
  const secure = tls.connect({ socket: raw, servername: u.hostname, ...tlsOptions });
  const headers = { ...(init.headers || {}), Host: u.host };
  delete headers['accept-encoding']; delete headers['Accept-Encoding'];
  const body = init.body == null ? null : Buffer.from(init.body);
  if (body) headers['Content-Length'] = String(body.length);
  return await new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    const req = https.request({
      method: init.method || 'GET', host: u.hostname, path: u.pathname + u.search, headers, // no agent: with createConnection given, Node uses it directly
      createConnection: () => secure,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => done(reject, e));
      res.on('end', () => {
        const h = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          try { h.append(res.rawHeaders[i], res.rawHeaders[i + 1]); } catch { /* skip an invalid header */ }
        }
        const noBody = [101, 204, 205, 304].includes(res.statusCode);
        done(resolve, new Response(noBody ? null : Buffer.concat(chunks), { status: res.statusCode, statusText: res.statusMessage || '', headers: h }));
      });
    });
    req.on('error', (e) => { secure.destroy(); done(reject, e); });
    if (signal) signal.addEventListener('abort', () => { req.destroy(signal.reason || new Error('aborted')); secure.destroy(); done(reject, signal.reason || new Error('aborted')); }, { once: true });
    if (body) req.write(body);
    req.end();
  });
}

/** Connectivity check for the "Test proxy" button: tunnel to roblox.com through the proxy and ask for the home page's status. */
async function testProxy(proxy) {
  const started = Date.now();
  try {
    const res = await proxiedFetch('https://www.roblox.com/robots.txt', { method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) }, proxy);
    return { ok: res.status < 500, status: res.status, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, error: e.message, ms: Date.now() - started };
  }
}

module.exports = { parseProxy, formatProxy, maskProxy, openTunnel, proxiedFetch, testProxy };
