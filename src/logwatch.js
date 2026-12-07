'use strict';
const path = require('path');
const EventEmitter = require('events');
const { logger } = require('./util');
const { parseGraphicsApi } = require('./fflags');
const { parseLogVersion } = require('./runlog');
const { FileIO } = require('./fileio');

const log = logger('logwatch');
const LOG_DIR = path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'logs');

// Disconnect reason codes as shown in Roblox's "Disconnected" dialog.
const REASONS = {
  260: 'problem receiving data', 264: 'same account launched elsewhere', 266: 'connection timed out',
  267: 'kicked from the experience', 268: 'kicked for unexpected client behavior', 271: 'server shut down',
  272: 'disconnected (content error)', 273: 'same account launched elsewhere', 274: 'server is shutting down',
  277: 'lost connection to the server', 278: 'disconnected for being idle', 279: 'failed to connect',
  285: 'left the game', 286: 'server full / unavailable', 288: 'experience restricted',
};
const SAME_ACCOUNT = new Set([264, 273]);
// Roblox refused the sign-in ticket. The client logs this and quits.
// A client whose join request Roblox answered with a challenge (HTTP 403 on join-game, flagged challengedByGcs) never gets into the game: the account needs a check.
// VerifyPatch is an unrelated feature name. The client UI calling account-unlock-api and getting "Challenge required" is NOT excluded:
// the one account that logged it was moderated by Roblox minutes later, so it is a real signal (main.js re-checks the account).
const NOT_A_VERIFICATION_RE = /VerifyPatch/i;
const JOIN_CHALLENGE_RE = /status:403\b[^\r\n]*gamejoin\.roblox\.com\/v1\/join-game[^\r\n]*challengedByGcs/i;
const isJoinChallenge = (line) => JOIN_CHALLENGE_RE.test(String(line));
const AUTH_FAIL_RE = /WebLogin authentication is failed|WebLogin HTTP error, statusCode: 403/;
// A captcha / security check shown inside the Roblox client.
// Covers FunCaptcha / Arkose and Roblox's own checks ("rostile is one of Roblox's own challenge types; its press-and-hold
// button reads "Press and hold").
const VERIFY_RE = /\b(?:captcha|funcaptcha|arkose|rostile|rblx-challenge|challengeRequired|challenge (?:is )?required|human verification|verify (?:that )?you(?:'re| are) (?:a )?human|press (?:and|&) hold|hold to (?:verify|continue|confirm))\b/i;

/**
 * Tails each managed client's own Roblox log. A log is tied to its client by the unique launch tag
 * we pass (it appears as suggestedBrowserTrackerId=<btid>), so this never confuses clients.
 *
 * Gives near-instant knowledge of:
 *   - "! Joining game '<jobId>' place <placeId>"  -> in game, exact server
 *   - "Disconnection Notification. Reason: N" / "Connection lost" / "Sending disconnect with reason: N"
 * Roblox teleports also disconnect briefly, so callers should only act when a disconnect is NOT
 * followed by a new join within a grace period while the process is still alive.
 */
const HEAD_DONE_BYTES = 64 * 1024; // a log this long has finished writing its launch header

class LogWatcher extends EventEmitter {
  constructor({ launcher, dir = LOG_DIR }) {
    super();
    this.launcher = launcher;
    this.dir = dir;
    this.claimed = new Set(); // log files already tied to an instance
    this.files = new Map();   // pid -> {file, offset, rest}
    this.headCache = new Map(); // full path -> first 96KB of a recent log (only kept while non-empty)
    this.side = new Map();    // full path -> {btid, file, offset, rest}: the second log of a launch (starter + client)
    // All file reads go through a worker: a Roblox client frozen in the kernel can make opening its log hang for good,
    // and a sync open here once froze the whole manager with it.
    this.io = new FileIO();
    this.ticking = false;
    this.on('authfail', (inst) => {
      if (this.launcher && typeof this.launcher.retryAuth === 'function') {
        this.launcher.retryAuth(inst).catch((e) => log.error('sign-in retry: ' + e.message));
      }
    });
  }

  start() {
    this.timer = setInterval(() => {
      if (this.ticking) return; // one pass at a time; a stuck file is given up by the reader, so a pass always ends
      this.ticking = true;
      this.tick().catch((e) => log.debug(e.message)).finally(() => { this.ticking = false; });
    }, 2000);
    this.launcher.on('exit', (inst) => { const f = this.files.get(inst.pid); if (f) this.files.delete(inst.pid); });
  }

  async tick() {
    const insts = [...this.launcher.instances.values()];
    const now = Date.now();
    // a client whose log was not found is looked for again once a minute, never given up for good
    const unmatched = insts.filter((i) => !this.files.has(i.pid) && i.btid && (!i.logMissing || now - (i.logLookedAt || 0) > 60000));
    for (const i of unmatched) if (i.logMissing) i.logLookedAt = now;
    if (unmatched.length) await this.match(unmatched);
    await Promise.all(insts.map((inst) => { const f = this.files.get(inst.pid); return f ? this.read(inst, f) : null; }));
    for (const [full, sf] of this.side) {
      const inst = insts.find((i) => i.btid === sf.btid);
      if (!inst) { this.side.delete(full); continue; }
      await this.readSide(inst, sf);
    }
  }

  stop() {
    clearInterval(this.timer);
    this.io.stop();
  }

  async match(insts) {
    const names = await this.io.list(this.dir, '_Player_[0-9A-F]+_last\\.log$');
    if (!names) return;
    const cands = [];
    for (const n of names) {
      if (/Crash/i.test(n.name)) continue;
      const full = path.join(this.dir, n.name);
      if (this.claimed.has(full)) continue;
      cands.push({ full, mtime: n.mtime });
    }
    for (const k of [...this.headCache.keys()]) if (!cands.some((c) => c.full === k)) this.headCache.delete(k);
    for (const inst of insts) {
      const since = (inst.startedAt || 0) - 120000;
      for (const c of cands) {
        if (this.claimed.has(c.full) || c.mtime < since) continue;
        // the header is written once at launch: read each recent log's head once, not every 2s tick
        let head = this.headCache.get(c.full) || '';
        if (!head) {
          const r = await this.io.read(c.full, 0, 96 * 1024);
          if (!r) continue;
          head = r.data.toString('utf8');
        }
        // Cache only a head that has the tracker id, or one so long the header is surely over. The id is
        // written ~14 KB in, so an early read past 4 KB used to be cached without it and the client's log was
        // never matched: kicks went unseen and auto reconnect never brought it back (9.3.3).
        if (head.includes('suggestedBrowserTrackerId=') || head.length >= HEAD_DONE_BYTES) this.headCache.set(c.full, head);
        if (!head.includes(`suggestedBrowserTrackerId=${inst.btid}`)) continue;
        this.claimed.add(c.full);
        if (this.files.has(inst.pid)) {
          // Roblox's starter and the real client each write their own log for one launch: watch the extra one too
          this.side.set(c.full, { btid: inst.btid, file: c.full, offset: 0, rest: '' });
          continue;
        }
        // replay the whole file once so state (joined server, disconnects) is correct after adoption
        this.files.set(inst.pid, { file: c.full, offset: 0, rest: '' });
        inst.logState = inst.logState || { inGame: false };
        inst.logState.robloxVersion = parseLogVersion(path.basename(c.full));
        log.debug(`pid ${inst.pid} -> ${path.basename(c.full)}`);
      }
      // give up after 3 minutes (e.g. log folder elsewhere); presence checks still cover it
      if (!this.files.has(inst.pid) && Date.now() - inst.startedAt > 180000) inst.logMissing = true;
    }
  }

  /** The new bytes of a watched log since `f.offset` (from the start again if the file got shorter), or null. */
  async readNew(f) {
    const r = await this.io.read(f.file, f.offset);
    if (!r) return null;
    if (r.start < f.offset) { f.offset = 0; f.rest = ''; }
    if (!r.data.length) return null;
    f.offset = r.start + r.data.length;
    return r.data;
  }

  async read(inst, f) {
    const buf = await this.readNew(f);
    if (!buf) return;
    const text = f.rest + buf.toString('utf8');
    const lines = text.split('\n');
    f.rest = lines.pop();
    for (const line of lines) this.parse(inst, line);
  }

  parse(inst, line) {
    const s = inst.logState || (inst.logState = { inGame: false });
    if (isJoinChallenge(line)) {
      // Roblox shows its own challenge page in the client window and the client carries on once it is solved.
      // That is not an account verification: report it, never close the client or flag the account.
      if (!s.joinChallenge) { s.joinChallenge = true; this.emit('joinchallenge', inst, line.slice(0, 300)); }
      return;
    }
    if (AUTH_FAIL_RE.test(line)) {
      if (!s.authFailed) { s.authFailed = true; this.emit('authfail', inst, line.slice(0, 300)); }
      return;
    }
    const api = parseGraphicsApi(line);
    if (api && !s.graphicsApi) { s.graphicsApi = api; this.launcher.emit('change'); }
    let m = line.match(/! Joining game '([0-9a-f-]{36})' place (\d+)/i);
    if (m) {
      Object.assign(s, { inGame: true, jobId: m[1].toLowerCase(), placeId: Number(m[2]), joinedAt: Date.now(), disconnectedAt: 0, code: 0, reason: '', tpFails: 0, tpBusy: 0, tpReasonLast: '', rejoinLoop: false, verification: false, joinChallenge: false });
      this.emit('join', inst, s);
      this.launcher.emit('change');
      return;
    }
    // The account the client actually joined as (written by Roblox on every join).
    m = line.match(/\[FLog::AvatarJoinMetrics\]\s+userId = (\d+)/) || line.match(/game_join_loadtime:.*?\buserid:(\d+)/i);
    if (m) {
      const uid = Number(m[1]);
      if (uid && uid !== s.userId) {
        s.userId = uid;
        this.emit('identity', inst, s);
        this.launcher.emit('change');
      }
      return;
    }
    if (VERIFY_RE.test(line) && !NOT_A_VERIFICATION_RE.test(line) && !s.verification) {
      s.verification = true;
      this.emit('verification', inst, line.slice(0, 300));
      return;
    }
    // Newer clients word the disconnect as text and print no numeric code (seen: kicked / joined from another device).
    m = line.match(/Client has been disconnected with reason: (.+?)\s*$/) || line.match(/Lost connection with reason\s*: (.+?)\s*$/);
    if (m) {
      const txt = m[1];
      if (!s.disconnectedAt) s.disconnectedAt = Date.now();
      s.inGame = false;
      s.reason = /kicked/i.test(txt) ? 'kicked from the game' : /another device/i.test(txt) ? 'same account launched elsewhere' : txt.slice(0, 120);
      this.emit('disconnect', inst, s);
      this.launcher.emit('change');
      return;
    }
    // After a disconnect the client retries the join about once a second. Repeated rejections without a
    // single successful join mean the retry will never work (account moderated, place closed): mark it dead.
    m = line.match(/raiseTeleportInitFailedEvent: Teleport failed because\s*(.*?)\s*$/);
    if (m) {
      // "The previous teleport is in processing (IsTeleporting)" is the client retrying while a join is still loading (a slow PC prints
      // hundreds of them). It says nothing about the account, so it never counts as a rejection; a stuck client is restarted by the
      // normal disconnect path instead of being declared moderated.
      if (/previous teleport is in processing|IsTeleporting/i.test(m[1])) { s.tpBusy = (s.tpBusy || 0) + 1; return; }
      s.tpReasonLast = m[1].slice(0, 100);
      s.tpFails = (s.tpFails || 0) + 1;
      if (s.tpFails >= 10 && !s.rejoinLoop) {
        s.rejoinLoop = true;
        s.inGame = false;
        if (!s.disconnectedAt) s.disconnectedAt = Date.now();
        s.reason = 'reconnect failing (join rejected' + (s.tpReasonLast ? ': ' + s.tpReasonLast : ', account may be moderated') + ')';
        this.emit('disconnect', inst, s);
        this.launcher.emit('change');
      }
      return;
    }
    // Idle kicks (278) never print "Disconnection Notification"; the replicator records the reason first.
    m = line.match(/Disconnection Notification\. Reason: (\d+)|Sending disconnect with reason: (\d+)|Client:Disconnect setting replicator disconnect reason to (\d+)/);
    if (m || /\[FLog::Network\] Connection lost/.test(line)) {
      const code = m ? Number(m[1] || m[2] || m[3]) : (s.code || 0);
      if (!s.disconnectedAt) s.disconnectedAt = Date.now();
      if (code && (!s.code || s.code === 285)) s.code = code; // keep the most meaningful code
      s.inGame = false;
      s.reason = REASONS[s.code] || (s.code ? `code ${s.code}` : 'connection lost');
      this.emit('disconnect', inst, s);
      this.launcher.emit('change');
    }
  }

  async readSide(inst, sf) {
    const buf = await this.readNew(sf);
    if (!buf) return;
    const lines = (sf.rest + buf.toString('utf8')).split('\n');
    sf.rest = lines.pop();
    for (const line of lines) {
      if (AUTH_FAIL_RE.test(line)) { this.emit('authfail', inst, line.slice(0, 300)); return; }
    }
  }

}

module.exports = { LogWatcher, REASONS, SAME_ACCOUNT, LOG_DIR, VERIFY_RE, NOT_A_VERIFICATION_RE, isJoinChallenge };
