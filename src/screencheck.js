'use strict';
const { spawn, execFile } = require('child_process');
const path = require('path');
const { logger } = require('./util');

const log = logger('screencheck');
const SCRIPT = path.join(__dirname, 'screencheck.ps1');
const SAME_BELOW = 1.0;        // mean difference per fingerprint cell (0..255) under which two frames count as the same picture
const DIALOG_HITS_NEEDED = 2;  // the same error text must be seen on two checks in a row before a client is restarted
const OFFLINE_HITS_NEEDED = 3; // a client with no readable log and no game connection on three checks in a row (about 3 min) has dropped
const MAX_PIDS = 64;
const RUN_TIMEOUT_MS = 45e3;

// Text of Roblox's own error / disconnect dialogs and of the script-auth failure.
const DIALOG_RE = /\b(?:disconnected|you (?:were|have been) kicked|error code|auth error|lost connection|connection (?:attempt )?failed)\b/i;
// A captcha or human check: FunCaptcha / Arkose puzzles and Roblox's own press-and-hold check.
const CAPTCHA_RE = /\b(?:press (?:and|&) hold|hold (?:the button |down )?to (?:verify|continue|confirm)|verify (?:that )?you(?:'re| are) (?:a )?human|human verification|start puzzle|captcha|verification (?:required|needed)|complete (?:the |this )?(?:security )?(?:check|challenge|verification))/i;
// A moderation message is never "fixed" by relaunching: report it and leave the client alone.
const MODERATION_RE = /\b(?:banned|terminated|moderat\w*|account (?:suspended|deleted))\b/i;

/** Mean absolute difference between two fingerprints (144 two-digit hex values). Infinity when they cannot be compared. */
function fpDistance(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length < 2 || a.length % 2) return Infinity;
  let sum = 0;
  const n = a.length / 2;
  for (let i = 0; i < n; i++) {
    const x = parseInt(a.substr(i * 2, 2), 16);
    const y = parseInt(b.substr(i * 2, 2), 16);
    if (Number.isNaN(x) || Number.isNaN(y)) return Infinity;
    sum += Math.abs(x - y);
  }
  return sum / n;
}

/** 'captcha' | 'moderation' | 'dialog' | null for the text read from a window. */
function readDialog(text) {
  const t = String(text || '');
  if (CAPTCHA_RE.test(t)) return 'captcha';
  if (MODERATION_RE.test(t)) return 'moderation';
  if (DIALOG_RE.test(t)) return 'dialog';
  return null;
}

/** Keeps the picture-has-not-changed timer for one client. Returns how long (ms) the picture has been the same. */
function trackFrame(track, fp, now) {
  if (!track.fp || fpDistance(track.fp, fp) >= SAME_BELOW) { track.fp = fp; track.since = now; }
  return now - track.since;
}

/**
 * Pure: pids with a UDP socket connected to a remote server, from `netstat -ano -p UDP` text. A Roblox client
 * in a server always has one (its game connection, e.g. 0.0.0.0:52881 -> 128.116.56.33:55249); one sitting on a
 * Disconnected dialog or a dead loading screen has only loopback or unconnected (*:*) sockets.
 */
function gamePids(netstatText) {
  const out = new Set();
  for (const line of String(netstatText || '').split(/\r?\n/)) {
    const m = line.trim().match(/^UDP\s+(\S+)\s+(\S+)\s+(\d+)$/i);
    if (!m) continue;
    const [, local, remote] = m;
    if (/^127\.|^\[::1\]/.test(local) || /^\*:\*$/.test(remote) || /^127\./.test(remote)) continue; // must be connected to a server
    out.add(Number(m[3]));
  }
  return out;
}

function runNetstat() {
  return new Promise((resolve, reject) => {
    execFile('netstat.exe', ['-ano', '-p', 'UDP'], { windowsHide: true, timeout: 15e3, maxBuffer: 8e6 }, (e, out) => (e ? reject(e) : resolve(out)));
  });
}

/** Runs the inspector for these pids. Resolves to the parsed array. Nothing it captures is written to disk. */
function runScript(pids) {
  return new Promise((resolve, reject) => {
    const list = pids.filter((p) => Number.isInteger(p) && p > 0).slice(0, MAX_PIDS);
    if (!list.length) return resolve([]);
    const proc = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Pids', list.join(',')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { proc.kill(); } catch {} reject(new Error('screen check timed out')); }, RUN_TIMEOUT_MS);
    proc.stdout.on('data', (d) => { out += d; if (out.length > 4e6) out = out.slice(-4e6); });
    proc.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    proc.on('error', (e) => { clearTimeout(timer); reject(e); });
    proc.on('exit', () => {
      clearTimeout(timer);
      const line = out.trim().split(/\r?\n/).pop() || '';
      try { const r = JSON.parse(line); resolve(Array.isArray(r) ? r : [r]); } catch { reject(new Error('screen check gave no result: ' + err.trim().slice(-300))); }
    });
  });
}

/**
 * Looks at each auto reconnect client's window now and then, and tells the watchdog when one is stuck on a frozen picture or showing
 * an error dialog. It never stores what it sees: the capture and the OCR run in memory inside screencheck.ps1.
 */
class ScreenCheck {
  constructor({ launcher, accounts, settings, watchdog, run = runScript, netstat = runNetstat }) {
    this.launcher = launcher;
    this.accounts = accounts;
    this.settings = settings;
    this.watchdog = watchdog;
    this.run = run;
    this.netstat = netstat;
    this.offline = new Map(); // pid -> checks in a row with no game connection (clients without a readable log)
    this.tracks = new Map(); // pid -> { fp, since, dialogHits }
    this.timer = null;
    this.busy = false;
    this.stopped = false;
  }

  start() {
    const loop = async () => {
      try { await this.runOnce(); } catch (e) { log.debug('check: ' + e.message); }
      if (this.stopped) return;
      const sec = this.settings.get('watchdog').screenCheckSec;
      this.timer = setTimeout(loop, (sec > 0 ? sec : 30) * 1000);
    };
    this.timer = setTimeout(loop, 20e3);
  }

  stop() { this.stopped = true; clearTimeout(this.timer); }

  async runOnce(now = Date.now()) {
    const w = this.settings.get('watchdog');
    // With the screen check off, every auto reconnect client is still checked once a minute: its network connection
    // shows whether it is in a server (9.4.6: all clients, not only those whose Roblox log is missing), and a client
    // that has lost it is looked at for a captcha or an error dialog, whatever error code the dialog shows.
    const blindOnly = !w.screenCheckSec;
    if (!w.enabled || this.busy) return [];
    if (blindOnly && now - (this.lastBlind || 0) < 55e3) return [];
    this.busy = true;
    try {
      const guard = this.watchdog.guard;
      const issues = [];
      // A client waiting on a captcha is left alone. Once it is back in a server the check was solved.
      const waiting = [...this.launcher.instances.values()].filter((i) => i.challenge);
      if (guard && guard.paused && guard.state.pid && !waiting.some((i) => i.pid === guard.state.pid)) {
        const i = this.launcher.instances.get(guard.state.pid);
        if (i) waiting.push(i);
      }
      let live = null;
      const targets = [];
      for (const inst of this.launcher.instances.values()) {
        if (inst.challenge) continue;
        const acc = this.accounts.get(inst.accountId);
        if (!acc || !acc.keepAlive || !acc.keepAlive.enabled) continue;
        if (now - (inst.startedAt || now) < w.graceSec * 1000) continue;
        targets.push({ inst, acc });
      }
      if (blindOnly && (targets.length || waiting.length)) this.lastBlind = now;
      if ((targets.length && !(guard && guard.paused)) || waiting.length) {
        try { live = gamePids(await this.netstat()); } catch (e) { log.debug('netstat: ' + e.message); }
      }
      if (live) {
        for (const i of waiting) {
          if (!live.has(i.pid)) continue;
          i.challenge = false;
          i.serverConnected = true;
          if (this.watchdog.captchaSolved) this.watchdog.captchaSolved(i);
        }
      }
      if (guard && guard.paused) return issues;
      for (const pid of [...this.tracks.keys()]) if (!targets.some((t) => t.inst.pid === pid)) this.tracks.delete(pid);
      for (const pid of [...this.offline.keys()]) if (!targets.some((t) => t.inst.pid === pid)) this.offline.delete(pid);
      if (!targets.length) return issues;
      // No game connection on three checks in a row means the client dropped, whatever its dialog says and even when
      // its window is covered. Judged only for a client that has been in a server before (or has no readable log), and
      // not while its log already reports a disconnect (the watchdog is handling that one, or it is a teleport).
      const offline = [];
      for (const t of live ? targets : []) {
        const ls = t.inst.logState;
        const logless = t.inst.logMissing || !ls;
        t.inst.serverConnected = live.has(t.inst.pid); // lets the UI say "in game" without a log
        const judged = logless || (ls.joinedAt && !ls.disconnectedAt); // with a log: only decides which windows get looked at
        const n = t.inst.serverConnected || !judged ? 0 : (this.offline.get(t.inst.pid) || 0) + 1;
        this.offline.set(t.inst.pid, n);
        if (n) offline.push(t);
      }
      // Windows looked at: all of them with the screen check on; with it off, the ones without a log or without a connection.
      const looked = blindOnly ? targets.filter((t) => t.inst.logMissing || !t.inst.logState || offline.includes(t)) : targets;
      let results = [];
      if (looked.length) { try { results = (await this.run(looked.map((t) => t.inst.pid))) || []; } catch (e) { log.debug('look: ' + e.message); } }
      const handled = new Set();
      for (const r of results) {
        const t = targets.find((x) => x.inst.pid === r.pid);
        if (!t) continue;
        const track = this.tracks.get(r.pid) || { fp: '', since: now, dialogHits: 0 };
        this.tracks.set(r.pid, track);
        if (!r.ok) { track.dialogHits = 0; continue; } // covered, minimized or unreadable: no judgement either way
        const frozenMs = trackFrame(track, r.fp, now);
        const dialog = readDialog(r.text);
        if (dialog === 'captcha') {
          // A captcha (FunCaptcha or Roblox's own press-and-hold check): everything stops until it is solved.
          handled.add(r.pid);
          this.tracks.delete(r.pid);
          this.offline.delete(r.pid);
          issues.push({ pid: r.pid, kind: 'captcha', detail: String(r.text).slice(0, 120) });
          if (this.watchdog.captchaSeen) this.watchdog.captchaSeen(t.acc, t.inst, 'captcha on screen');
          if (guard && guard.paused) return issues;
          continue;
        }
        track.dialogHits = dialog === 'dialog' ? track.dialogHits + 1 : 0;
        let issue = null;
        if (dialog === 'moderation') issue = { kind: 'moderation', detail: String(r.text).slice(0, 120) };
        else if (track.dialogHits >= DIALOG_HITS_NEEDED) issue = { kind: 'dialog', detail: String(r.text).slice(0, 120) };
        else if (!blindOnly && w.frozenMin && frozenMs > w.frozenMin * 60e3) issue = { kind: 'frozen', detail: `${Math.round(frozenMs / 60e3)} min` };
        if (!issue) continue;
        handled.add(r.pid);
        this.tracks.delete(r.pid);
        this.offline.delete(r.pid);
        issues.push({ pid: r.pid, ...issue });
        await this.watchdog.screenIssue(t.acc, t.inst, issue.kind, issue.detail);
      }
      for (const t of offline) {
        if (handled.has(t.inst.pid) || (this.offline.get(t.inst.pid) || 0) < OFFLINE_HITS_NEEDED) continue;
        // A client whose log is read is never restarted on the network check alone: Roblox's newer transport (seen on
        // lobby servers) talks to the server from an unconnected socket, so netstat shows no connection for a client
        // that is in game. For those clients a missing connection only makes the window get looked at (above), and a
        // disconnect or error dialog on it is what brings the account back.
        if (!(t.inst.logMissing || !t.inst.logState)) continue;
        this.offline.delete(t.inst.pid);
        const detail = `no connection to a game server for ${OFFLINE_HITS_NEEDED} min`;
        issues.push({ pid: t.inst.pid, kind: 'offline', detail });
        await this.watchdog.screenIssue(t.acc, t.inst, 'offline', detail);
      }
      return issues;
    } finally { this.busy = false; }
  }
}

module.exports = { ScreenCheck, CAPTCHA_RE, fpDistance, readDialog, trackFrame, runScript, gamePids, SAME_BELOW, DIALOG_HITS_NEEDED, OFFLINE_HITS_NEEDED };
