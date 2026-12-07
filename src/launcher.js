'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const { proxyClientTag, ensureProxyClient } = require('./proxyexe');
const { ProxiFyreSync } = require('./proxifyre');
const EventEmitter = require('events');
const { api, RobloxError } = require('./roblox');
const { DATA, logger, sleep, atomicWrite, readJson } = require('./util');
const { isLocked } = require('./lock');
const { buildFlags, setFramerateCap, applyClientSettings } = require('./fflags');
const { MetricsStore, classifyClient, fleetSummary, trendOf, gateRoom } = require('./metrics');
const { isActive: scheduleActive } = require('./schedule');
const { cpuShare } = require('./cpu');
const { effectivePerf } = require('./perf');
const { pickTrim, ramIsTight } = require('./trimplan');
const CORES = Math.max(1, (os.cpus() || []).length);
const TRIM_NOW_GAP_MS = 3000; // the Free RAM button trims one client at a time, this far apart
const CPU_CAP_SPARE_LOADING_MS = 240 * 1000; // a client that is still loading needs the CPU to join
/** Stable for the life of one client (it survives a pid hand-off) and new for every relaunch. */
const metricsKey = (inst) => `${inst.accountId}:${inst.startedAt}`;

const log = logger('launcher');
const INSTANCES_FILE = path.join(DATA, 'instances.json');
const LOCK_STATUS = path.join(DATA, 'lockholder.json');
const LOCK_STOP = path.join(DATA, 'lockholder.stop');
const GB = 1024 ** 3;
// A client's commit keeps growing for minutes after it starts, so a launch-time reading alone is not enough.
// Windows fails allocations (error 1455) once commit reaches the limit (RAM + page file) and kills clients.
const COMMIT_RESERVE_BYTES = 10 * GB;     // keep at least this free before a launch
const COMMIT_KEEP_FREE_BYTES = 6 * GB;    // never plan clients into the last of the limit
const COMMIT_PER_CLIENT_BYTES = 8 * GB;   // assumed per client until a running one has been measured
const LOCK_FREE_COOLDOWN_MS = 10000;      // how often the periodic sync retries freeing the singleton lock
const SINGLETON_EVENT_NAMES = ['ROBLOX_singletonEvent'];
// "Close all" takes clients down one at a time with a pause between them; closing many at once is what gets accounts flagged.
const CLOSE_GAP_MIN_MS = 10000;
const CLOSE_GAP_MAX_MS = 15000;
function closeGapMs(rand = Math.random) { return CLOSE_GAP_MIN_MS + Math.floor(rand() * (CLOSE_GAP_MAX_MS - CLOSE_GAP_MIN_MS + 1)); }

// Roblox keeps the last session's cookie in LocalStorage\RobloxCookies.dat and rewrites it on every start and exit.
// A client that starts with another account's cookie in that file can have its ticket redeem refused (403).
// Clearing it right before a start means each client signs in from its own ticket. Running clients keep their
// session in memory, so this does not touch them.
function clearClientCookies() {
  const dir = process.env.IRAM_ROBLOX_DIR || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Roblox'));
  if (!dir) return;
  try { fs.unlinkSync(path.join(dir, 'LocalStorage', 'RobloxCookies.dat')); }
  catch (e) { if (e.code !== 'ENOENT') log.warn(`could not clear the Roblox cookie store: ${e.message}`); }
}
// Roblox's embedded browser (WebView2) keeps its cookies in one shared profile under Roblox\UniversalApp. The page
// Roblox shows for a join challenge ("Verifying you're not a bot") reads the account from that profile, so a client
// started right after another account's client opened that account's challenge instead of its own. Every account
// therefore gets its own WebView2 profile folder, handed to the client through WEBVIEW2_USER_DATA_FOLDER.
function clientWebviewDir(dataDir, accountId) {
  const id = String(accountId || '').replace(/[^0-9a-zA-Z_-]/g, '');
  return id ? path.join(dataDir, 'client-webview', id) : null;
}
function clientEnv(dataDir, accountId) {
  const dir = clientWebviewDir(dataDir, accountId);
  if (!dir) return process.env;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { log.warn(`could not create the client browser profile: ${e.message}`); return process.env; }
  return { ...process.env, WEBVIEW2_USER_DATA_FOLDER: dir };
}
const GUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// ---------------- target parsing ----------------
/**
 * Accepts: place id, game URL, private server URL (privateServerLinkCode), share links
 * (roblox.com/share?code=..&type=Server), roblox:// deep links, profile URLs, "@username"/"user:name" (follow).
 * Returns a normalized target: {type, placeId, jobId, linkCode, accessCode, userId, label}
 */
async function resolveTarget(input, { jobId, session } = {}) {
  let s = String(input || '').trim();
  jobId = String(jobId || '').trim();
  if (jobId && !GUID_RE.test(jobId)) throw new Error('Job ID must be a server GUID');
  if (!s) throw new Error('Enter a place ID / game link / private server link / @username');

  // follow user
  const fm = s.match(/^(?:@|user:|follow:)\s*([A-Za-z0-9_]{3,20})$/i);
  if (fm) {
    const u = await api.usernameToUser(session, fm[1]);
    return { type: 'follow', userId: u.id, label: `Follow ${u.name}` };
  }
  if (/^\d+$/.test(s)) {
    const placeId = Number(s);
    return jobId ? { type: 'job', placeId, jobId: jobId.toLowerCase(), label: `${placeId} / ${jobId.slice(0, 8)}` } : { type: 'game', placeId, label: String(placeId) };
  }
  if (/^roblox:\/\//i.test(s)) s = 'https://deeplink.local/?' + s.replace(/^roblox:\/\/(experiences\/start\?)?/i, '');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('Unrecognized link / ID'); }
  const q = u.searchParams;

  if (/\/share$/i.test(u.pathname) || q.get('type') === 'Server' && q.get('code')) {
    const code = q.get('code');
    if (!code) throw new Error('Share link has no code');
    const r = await api.resolveShareLink(session, code, q.get('type') || 'Server');
    if (r.linkCode) return { type: 'private', placeId: r.placeId, linkCode: r.linkCode, label: `Private ${r.placeId}` };
    return { type: 'game', placeId: r.placeId, label: String(r.placeId) };
  }
  const prof = u.pathname.match(/\/users\/(\d+)/i);
  if (prof) return { type: 'follow', userId: Number(prof[1]), label: `Follow ${prof[1]}` };

  const pm = u.pathname.match(/\/games\/(\d+)/i);
  const placeId = Number(pm ? pm[1] : (q.get('placeId') || q.get('placeid')));
  if (!placeId) throw new Error('Could not find a place ID in the link');
  const link = q.get('privateServerLinkCode') || q.get('linkCode');
  if (link) return { type: 'private', placeId, linkCode: link, label: `Private ${placeId}` };
  const access = q.get('accessCode');
  if (access) return { type: 'private', placeId, accessCode: access, label: `Private ${placeId}` };
  const gid = jobId || q.get('gameInstanceId') || q.get('gameId') || q.get('jobId');
  if (gid && GUID_RE.test(gid)) return { type: 'job', placeId, jobId: gid.toLowerCase(), label: `${placeId} / ${gid.slice(0, 8)}` };
  return { type: 'game', placeId, label: String(placeId) };
}

function placeLauncherUrl(t, btid) {
  const q = new URLSearchParams();
  const origin = { game: 'PlayButton', job: 'publicServerListJoin', private: 'privateServerListJoin', follow: 'followUser' }[t.type];
  switch (t.type) {
    case 'game': q.set('request', 'RequestGame'); q.set('placeId', t.placeId); break;
    case 'job': q.set('request', 'RequestGameJob'); q.set('placeId', t.placeId); q.set('gameId', t.jobId); break;
    case 'private':
      q.set('request', 'RequestPrivateGame'); q.set('placeId', t.placeId);
      if (t.linkCode) q.set('linkCode', t.linkCode); else q.set('accessCode', t.accessCode);
      break;
    case 'follow': q.set('request', 'RequestFollowUser'); q.set('userId', t.userId); break;
    default: throw new Error('bad target type ' + t.type);
  }
  q.set('browserTrackerId', btid);
  q.set('isPlayTogetherGame', 'false');
  q.set('joinAttemptId', crypto.randomUUID());
  q.set('joinAttemptOrigin', origin);
  return 'https://www.roblox.com/Game/PlaceLauncher.ashx?' + q.toString();
}

function launchUri(ticket, plUrl, btid, extra = '') {
  const words = String(extra || '').split(/\s+/).filter(Boolean);
  return ['roblox-player:1', 'launchmode:play', `gameinfo:${ticket}`, `launchtime:${Date.now()}`,
    `placelauncherurl:${encodeURIComponent(plUrl)}`, `browsertrackerid:${btid}`,
    'robloxLocale:en_us', 'gameLocale:en_us', 'channel:', 'LaunchExp:InApp', ...words].join('+');
}

// ---------------- Roblox install detection ----------------
const regDefaultCache = new Map();
function regDefault(key) {
  const hit = regDefaultCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const value = regDefaultUncached(key);
  regDefaultCache.set(key, { at: Date.now(), value });
  return value;
}
function regDefaultUncached(key) {
  try {
    const out = execFileSync('reg', ['query', key, '/ve'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/REG_(?:EXPAND_)?SZ\s+(.*)/);
    if (!m) return null;
    const v = m[1].trim();
    const q = v.match(/^"([^"]+)"/);
    return q ? q[1] : v.split(/\s+/)[0];
  } catch { return null; }
}

/** The RobloxPlayerBeta.exe Roblox's installer registered as the installed client, or null. */
// Registry lookups run `reg.exe` synchronously; cache them so each launch doesn't block the event loop.
let regClientCache = { at: 0, value: null };
function registeredClientExe() {
  if (Date.now() - regClientCache.at < 60000) return regClientCache.value;
  regClientCache = { at: Date.now(), value: registeredClientExeUncached() };
  return regClientCache.value;
}
function registeredClientExeUncached() {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\ROBLOX Corporation\\Environments\\roblox-player', '/v', 'clientExe'],
      { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/clientExe\s+REG_(?:EXPAND_)?SZ\s+(.*)/i);
    const p = m && m[1].trim().replace(/^"(.*)"$/, '$1');
    return p && /RobloxPlayerBeta\.exe$/i.test(p) && fs.existsSync(p) ? p : null;
  } catch { return null; }
}

function versionDirs() {
  const roots = [
    path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'Versions'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Roblox', 'Versions'),
  ];
  const out = [];
  for (const r of roots) {
    let entries = [];
    try { entries = fs.readdirSync(r); } catch { continue; }
    for (const e of entries) {
      const exe = path.join(r, e, 'RobloxPlayerBeta.exe');
      try { out.push({ dir: path.join(r, e), exe, mtime: fs.statSync(exe).mtimeMs }); } catch {}
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function detectRoblox(override, testClientPath) {
  if (testClientPath) {
    if (typeof testClientPath !== 'string' || !path.isAbsolute(testClientPath) ||
        path.basename(testClientPath).toLowerCase() !== 'robloxplayerbeta.exe') return null;
    try {
      if (fs.statSync(testClientPath).isFile()) {
        return { path: testClientPath, via: 'test executable', direct: true, testBuild: true };
      }
    } catch { /* missing or unreadable */ }
    return null;
  }
  if (override && fs.existsSync(override)) return { path: override, via: 'settings' };
  for (const key of ['HKCU\\Software\\Classes\\roblox-player\\shell\\open\\command', 'HKCR\\roblox-player\\shell\\open\\command']) {
    const p = regDefault(key);
    if (p && fs.existsSync(p)) return { path: p, via: 'protocol handler' };
  }
  const v = versionDirs()[0];
  if (v) return { path: v.exe, via: 'Versions folder' };
  return null;
}

// ---------------- skip the launcher's update check ----------------
// RobloxPlayerLauncher.exe (the protocol handler) asks Roblox for the current version on every
// launch and installs it before starting the game. If the newest installed Versions folder already
// IS the current version, we can start RobloxPlayerBeta.exe directly and skip that step.
// If we're behind (or can't tell), we go through the launcher so it can update - Roblox's servers
// refuse outdated clients anyway.
const VERSION_URL = 'https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer';
const VERSION_CACHE_MS = 5 * 60 * 1000;
let versionCache = { value: null, at: 0 };
function resetVersionCache() { versionCache = { value: null, at: 0 }; }

/** Returns the current Windows client version string, e.g. "version-1a2b3c4d5e6f7a8b". */
async function currentRobloxVersion({ fetchImpl = fetch, now = Date.now() } = {}) {
  if (versionCache.value && now - versionCache.at < VERSION_CACHE_MS) return versionCache.value;
  const res = await fetchImpl(VERSION_URL, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`version check failed: HTTP ${res.status}`);
  const data = await res.json();
  const v = data && data.clientVersionUpload;
  if (typeof v !== 'string' || !/^version-[0-9a-f]+$/i.test(v)) throw new Error('version check returned an unexpected answer');
  versionCache = { value: v, at: now };
  return v;
}

/** Pure decision: the installed folder to launch directly, or null if none is current. */
function pickUpToDate(current, dirs) {
  if (!current) return null;
  return dirs.find((d) => path.basename(d.dir).toLowerCase() === current.toLowerCase()) || null;
}

/**
 * Like detectRoblox, but when skipUpdateCheck is on and the installed client is current,
 * returns RobloxPlayerBeta.exe directly so the launcher's update check is skipped.
 * With neverUpdate on, always returns the installed RobloxPlayerBeta.exe (the one Roblox registered,
 * else the newest folder) without going through the launcher. The client's own updater is disabled
 * separately (setUpdatersBlocked).
 */
async function resolveRoblox(override, { testClientPath = '', skipUpdateCheck = true, neverUpdate = false, fetchImpl, dirs, registered } = {}) {
  if (testClientPath) {
    const pinned = detectRoblox(override, testClientPath);
    if (pinned) return pinned;
    throw new Error('Test Roblox executable must point to an existing RobloxPlayerBeta.exe. Update or clear the path in Settings.');
  }
  if (override && fs.existsSync(override)) return { path: override, via: 'settings' };
  const installed = dirs || versionDirs();
  if (neverUpdate && installed.length) {
    // Keep starting the build Roblox registered as installed. With the updater blocked this never
    // changes, so the kept version is used even if its exe is older on disk than another folder's.
    const reg = registered === undefined ? registeredClientExe() : registered;
    const regDir = reg && path.dirname(reg).toLowerCase();
    const pinned = installed.find((d) => d.dir.toLowerCase() === regDir) || installed[0]; // else newest
    const version = path.basename(pinned.dir);
    try {
      const current = await currentRobloxVersion({ fetchImpl });
      if (current.toLowerCase() !== version.toLowerCase()) {
        log.warn(`starting ${version} (current is ${current}); updates are blocked, so Roblox may refuse the join (error 280)`);
      }
    } catch { /* the check is informational only; launch anyway */ }
    return { path: pinned.exe, via: `${version} (launcher skipped)`, direct: true, pinned: true };
  }
  if (skipUpdateCheck) {
    try {
      const current = await currentRobloxVersion({ fetchImpl });
      const hit = pickUpToDate(current, installed);
      if (hit) return { path: hit.exe, via: `${current} is current (update check skipped)`, direct: true };
      log.info(`installed client is not ${current}; using the launcher so it can update`);
    } catch (e) {
      log.warn(`could not check Roblox version (${e.message}); using the launcher`);
    }
  }
  return detectRoblox(override);
}

// ---------------- don't update Roblox ----------------
// RobloxPlayerBeta.exe checks its own version when it starts and, when it is outdated, runs the
// RobloxPlayerInstaller.exe next to it (older installs: RobloxPlayerLauncher.exe) to update.
// With "Don't update Roblox" on we rename those updaters inside every Player version folder so the
// client has nothing to run, and close any updater process that starts anyway (e.g. a fresh copy
// downloaded to %TEMP%). Turning the setting off renames them back.
const UPDATER_NAMES = ['RobloxPlayerInstaller.exe', 'RobloxPlayerLauncher.exe'];
const BLOCKED_SUFFIX = '.iram-blocked';

/**
 * Block (enabled=true) or restore (enabled=false) Roblox's updaters in the given version folders.
 * Returns {changed, failed}.
 */
function setUpdatersBlocked(enabled, dirs = versionDirs()) {
  let changed = 0;
  const failed = [];
  for (const d of dirs) {
    for (const name of UPDATER_NAMES) {
      const live = path.join(d.dir, name);
      const blocked = live + BLOCKED_SUFFIX;
      const [from, to] = enabled ? [live, blocked] : [blocked, live];
      if (!fs.existsSync(from)) continue;
      try {
        if (fs.existsSync(to)) fs.rmSync(to, { force: true });
        fs.renameSync(from, to);
        changed++;
      } catch (e) { failed.push(`${from}: ${e.code || e.message}`); }
    }
  }
  return { changed, failed };
}

/** Close running Roblox updater processes (best effort). Resolves to how many were closed. */
function killUpdaters() {
  return new Promise((resolve) => {
    const args = ['/F', ...UPDATER_NAMES.flatMap((n) => ['/IM', n])];
    let p;
    try { p = spawn('taskkill.exe', args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { return resolve(0); }
    let out = '';
    p.stdout.on('data', (b) => { out += b; });
    p.on('error', () => resolve(0));
    p.on('close', () => resolve((out.match(/SUCCESS/gi) || []).length));
  });
}

// ---------------- launcher ----------------
function cancelledError(accountId) {
  return Object.assign(new Error('cancelled before it started'), { cancelled: true, accountId });
}

/** How long after launch before a working-set ceiling is set (the client loads first). */
const TRAY_HANDOFF_MS = 90 * 1000; // how long after a launch the game may still move to Roblox's tray copy
const WS_CAP_DELAY_MS = 3 * 60e3;

class Launcher extends EventEmitter {
  constructor({ helper, settings, accounts, guard = null, proxifyre = null }) {
    super();
    this.proxifyreSync = proxifyre;
    this.helper = helper;
    this.settings = settings;
    this.accounts = accounts;
    this.guard = guard; // CaptchaGuard: automated launches are refused while it is paused
    this.instances = new Map(); // pid -> {pid, accountId, btid, startedAt, target, reason, hwnd, memMB, hung, hungSince}
    this.btids = new Map();     // btid -> {accountId, at, target}
    this.unknown = [];          // Roblox processes we didn't launch
    this.queue = Promise.resolve();
    this.pending = new Map();   // accountId -> promise
    this.jobs = new Map();   // accountId -> { cancelled, started } for launches still in the queue
    this.holds = new Map();  // accountId -> time until auto reconnect may not relaunch (set by a cancel)
    this.queued = [];           // accountIds waiting
    this.tombstones = new Map(); // pid -> time we killed it (never re-adopt a dying process)
    this.runStart = new Map();   // accountId -> when its current run began (Close clients after); rejoins and restarts keep the run
    this.trimmedAt = new Map();  // pid -> time of that client's last memory trim (trims are spread out, one client at a time)
    this.multiStatus = null;
    this.lastSync = 0;
    this.metrics = new MetricsStore(); // private-commit history per client, see metrics.js
    this.lastMemory = null;            // { freeBytes, limitBytes, at } from the helper, refreshed about every 15 s
    this.memoryAt = 0;
  }

  async init() {
    const saved = readJson(INSTANCES_FILE, { instances: [], btids: [] });
    for (const [k, v] of saved.btids || []) this.btids.set(k, v);
    for (const i of saved.instances || []) this.instances.set(i.pid, i);
    await this.applyMulti();
    this.applyUpdateBlock();
    await this.sync();
    this.settings.on('change', () => {
      this.applyMulti().catch(() => {});
      this.applyUpdateBlock();
      try { this.applyFFlags(this.roblox()?.path); } catch (e) { log.warn('FFlags: ' + e.message); }
    });
    this.timer = setInterval(() => this.sync().catch((e) => log.debug('sync: ' + e.message)), 3000);
  }

  get multiActive() { return !!(this.multiStatus && this.multiStatus.wanted && this.multiStatus.mutex === 'held'); }

  /** Status written by the detached lock holder, or null if it isn't running. */
  lockStatus() {
    const s = readJson(LOCK_STATUS, null);
    if (!s || Date.now() - s.at > 15000) return null;
    try { process.kill(s.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    return s;
  }

  /**
   * Multi-instance is provided by a detached lock-holder process (src/lockholder.ps1) that owns
   * ROBLOX_singletonMutex. It deliberately outlives the manager, so restarting or crashing the
   * manager never makes running clients close each other. Called on every sync (cheap).
   */
  async applyMulti(force = false) {
    const want = !!this.settings.get('multiInstance');
    let s = this.lockStatus();
    if (want) {
      try { fs.rmSync(LOCK_STOP, { force: true }); } catch {}
      if (!s && Date.now() - (this.holderSpawnedAt || 0) > 10000) {
        this.holderSpawnedAt = Date.now();
        // Start-Process gives the holder its own hidden console, so it is independent of ours
        // (Node's detached mode starts PowerShell with no console at all, and it exits at once).
        const q = (s) => s.replace(/'/g, "''");
        const cmd = `Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${q(path.join(__dirname, 'lockholder.ps1'))}" -DataDir "${q(DATA)}"'`;
        spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(cmd, 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
        for (let i = 0; i < 40 && !s; i++) { await sleep(250); s = this.lockStatus(); }
      }
    } else if (s) {
      try { fs.writeFileSync(LOCK_STOP, '1'); } catch {}
    }
    if (want && s && s.mutex !== 'held' && (force || Date.now() - (this.lastLockFree || 0) > LOCK_FREE_COOLDOWN_MS)) {
      // A client that started before the holder owns the lock. Free it inside that client instead of asking to close it.
      this.lastLockFree = Date.now();
      const freed = await this.freeSingletonLock().catch((e) => { log.warn('could not free the singleton lock: ' + e.message); return 0; });
      if (freed > 0) {
        for (let i = 0; i < 10 && s.mutex !== 'held'; i++) { await sleep(1000); s = this.lockStatus() || s; }
        log.info(`singleton lock freed in ${freed} running client(s) without closing them; lock is now ${s.mutex === 'held' ? 'held by the manager' : 'still owned by a client'}`);
      }
    }
    const prev = this.multiStatus;
    const r = want ? { mutex: s ? s.mutex : 'lock holder not running', event: s ? s.event : '' } : { mutex: 'released', event: '' };
    this.multiStatus = { wanted: want, ...r };
    const changed = !prev || prev.wanted !== want || prev.mutex !== r.mutex;
    if (!changed) return;
    this.emit('change');
    if (!want) log.info('multi-instance disabled');
    else if (r.mutex === 'held') log.info('multi-instance active (singleton mutex owned)');
    else log.warn('multi-instance NOT active yet: a Roblox client that was started outside the manager (or before it) owns the singleton lock. Close all Roblox windows once; the manager takes the lock automatically.');
  }

  /**
   * Closes the single-instance event handle inside every running Roblox client, so a new client does not signal the old
   * one to quit. The clients keep running. Returns how many handles were closed.
   */
  async freeSingletonLock() {
    const procs = await this.helper.procs().catch(() => []);
    const pids = procs.map((p) => p.pid).filter((n) => Number.isInteger(n) && n > 0);
    if (!pids.length) return 0;
    const closed = await this.helper.call('release_singleton', { pids, names: SINGLETON_EVENT_NAMES }, 30000);
    return Array.isArray(closed) ? closed.length : 0;
  }
  persist() {
    // keep only recent btids
    const cutoff = Date.now() - 3 * 864e5;
    for (const [k, v] of this.btids) if (v.at < cutoff) this.btids.delete(k);
    try {
      atomicWrite(INSTANCES_FILE, JSON.stringify({
        instances: [...this.instances.values()].map(({ pid, accountId, btid, startedAt, target, reason }) => ({ pid, accountId, btid, startedAt, target, reason })),
        btids: [...this.btids.entries()].slice(-500),
      }));
    } catch (e) { log.warn('persist failed: ' + e.message); }
  }

  /**
   * Background CPU cap: every client that is not in front, and is past its loading time, may use at most settings.cpuCapPct of the
   * whole PC's CPU (a Windows job object with a hard cap). The client in front and loading clients are left alone; a client that
   * comes to the front, or a cap that is switched off, is released again. Only changes are sent to the helper.
   */
  async applyCpuCaps() {
    const insts = [...this.instances.values()];
    let cap = Number(this.settings.get('cpuCapPct')) || 0;
    // Fair CPU cap: the clients share 90% of the PC, so each one's cap shrinks as more run (never above the cap set, never under 2%)
    if (this.settings.get('cpuFair') && insts.length) cap = Math.max(2, Math.min(cap || 90, Math.floor(90 / insts.length)));
    // a client capped by an earlier run of the manager keeps that cap: check each client once, so it is lifted when no cap is wanted
    const unchecked = insts.filter((i) => !i.capChecked);
    if (!cap && !insts.some((i) => i.capApplied) && !unchecked.length) return;
    let front = 0;
    if (cap && this.settings.get('cpuCapSpareFront') !== false) {
      try { front = Number((await this.helper.call('foreground')).pid) || 0; } catch { front = 0; }
    }
    const now = Date.now();
    const changes = [];
    for (const i of insts) {
      const want = cap && !i.capFailed && i.pid !== front && now - i.startedAt > CPU_CAP_SPARE_LOADING_MS ? cap : 0;
      if ((i.capApplied || 0) !== want || !i.capChecked) changes.push({ inst: i, want });
      i.capChecked = true;
    }
    if (!changes.length) return;
    const res = await this.helper.call('cpucap', { items: changes.map((c) => ({ pid: c.inst.pid, pct: c.want })) });
    const results = Array.isArray(res) ? res : [res];
    changes.forEach((c, idx) => {
      if (results[idx]) { c.inst.capApplied = c.want; return; }
      if (c.want > 0) { c.inst.capFailed = true; log.warn(`could not cap CPU for pid ${c.inst.pid} (${this.accounts.get(c.inst.accountId)?.username || c.inst.accountId}); it runs uncapped`); }
    });
  }

  /** The Windows exit code of a client that has ended, or null when it was never watched or can't be read. */
  async takeExitCode(pid) {
    try {
      const r = await this.helper.call('exitcode', { pid });
      return typeof r === 'number' && r >= 0 ? r : null;
    } catch { return null; }
  }

  // When each '--launch-to-tray' copy first showed a window. Copies that already had one when the manager
  // started count as old, so they are never taken for a launch that happens later.
  noteTrayWindows(procs) {
    const first = !this.trayWinAt;
    if (first) this.trayWinAt = new Map();
    const alive = new Set();
    for (const q of procs) {
      if (!q.tray) continue;
      alive.add(q.pid);
      if (q.hwnd && !this.trayWinAt.has(q.pid)) this.trayWinAt.set(q.pid, first ? 0 : Date.now());
    }
    for (const pid of this.trayWinAt.keys()) if (!alive.has(pid)) this.trayWinAt.delete(pid);
  }

  // The tray copy that took over `inst`'s launch, 'wait' while one may still be opening, or null.
  // Only ever a single, unambiguous match: one recent launch gone missing and one tray copy that opened a window after it.
  trayHeir(inst, procs) {
    const free = procs.filter((q) => q.tray && !this.instances.has(q.pid) && !this.isTombstoned(q));
    if (!free.length) return null;
    const live = new Set(procs.map((q) => q.pid));
    const pending = [...this.instances.values()].filter((i) => !live.has(i.pid) && !i.killReason && Date.now() - i.startedAt < TRAY_HANDOFF_MS);
    const cands = free.filter((q) => q.hwnd && (this.trayWinAt?.get(q.pid) || 0) >= inst.startedAt);
    if (cands.length === 1 && pending.length === 1) return cands[0];
    if (cands.length > 1 || pending.length > 1) return null;
    return free.some((q) => !q.hwnd) ? 'wait' : null;
  }

  /** Ignore a process we killed for 120s, but only that process: Windows can hand its pid to a new one. */
  isTombstoned(p) {
    const t = this.tombstones.get(p.pid);
    if (!t) return false;
    if (Date.now() - t.at > 120000) { this.tombstones.delete(p.pid); return false; }
    return !(t.start && p.start && t.start !== p.start);
  }

  byAccount(accountId) { return [...this.instances.values()].filter((i) => i.accountId === accountId); }

  windowTitle(acc) {
    return (this.settings.get('windowTitle') || '{name}')
      .replace(/\{name\}/g, this.accounts.displayName(acc))
      .replace(/\{username\}/g, acc.username)
      .replace(/\{alias\}/g, acc.alias || acc.username)
      .replace(/\{userId\}/g, String(acc.userId))
      .replace(/\{group\}/g, acc.group || '');
  }

  /** Reconcile tracked instances with real processes. */
  async sync() {
    if (this.syncing) return;
    this.syncing = true;
    try {
      // do not block the sync on lock-holder startup (can take ~10s); the launch path awaits it itself
      if (!this.multiBusy) {
        this.multiBusy = true;
        this.applyMulti().catch((e) => log.debug('applyMulti: ' + e.message)).finally(() => { this.multiBusy = false; });
      }
      // taskkill is a process spawn: sweep for updaters every 20s, not on every 3s sync
      if (this.settings.get('neverUpdateRoblox') && Date.now() - (this.lastUpdaterSweep || 0) > 20000) {
        this.lastUpdaterSweep = Date.now();
        const n = await killUpdaters();
        if (n) log.warn(`closed ${n} Roblox updater process(es) ("Don't update Roblox" is on)`);
      }
      const procs = await this.helper.procs();
      // The helper can briefly return an empty list (restart, busy WMI). Treating that as "every client
      // closed" dropped all instances at once, and auto reconnect then relaunched clients still running.
      // Two empty reads in a row are needed before anything is reconciled.
      if (!procs.length && this.instances.size) {
        this.emptyReads = (this.emptyReads || 0) + 1;
        if (this.emptyReads < 2) return;
      } else {
        this.emptyReads = 0;
      }
      const live = new Map(procs.map((p) => [p.pid, p]));
      this.noteTrayWindows(procs);
      let changed = false;
      for (const [pid, inst] of this.instances) {
        const p = live.get(pid);
        const mismatch = !!(p && inst.btid && p.btid && p.btid !== inst.btid);
        if (p && !mismatch) inst.missing = 0;
        if (!p || mismatch) {
          // Roblox's starter process often relaunches itself (new PID, same launch args).
          // Hand the instance over silently instead of reporting a crash.
          const heir = inst.btid && !inst.killReason && procs.find((q) => q.btid === inst.btid && q.pid !== pid && !this.instances.has(q.pid) && !this.isTombstoned(q));
          if (heir) {
            this.instances.delete(pid);
            this.helper.call('unwatch', { pid }).catch(() => {});
            inst.pid = heir.pid;
            inst.tunedPriority = null;
            this.instances.set(heir.pid, inst);
            changed = true;
            log.info(`pid ${pid} handed off to ${heir.pid} (${this.accounts.get(inst.accountId)?.username || inst.accountId})`);
            continue;
          }
          // Roblox can hand a fresh launch to its hidden '--launch-to-tray' copy: the process we started exits
          // and the game opens in the tray copy. Follow the client there instead of reporting a close.
          if (!p && !inst.killReason && Date.now() - inst.startedAt < TRAY_HANDOFF_MS) {
            const h = this.trayHeir(inst, procs);
            if (h === 'wait') continue;
            if (h) {
              this.instances.delete(pid);
              this.helper.call('unwatch', { pid }).catch(() => {});
              inst.pid = h.pid;
              inst.tunedPriority = null;
              inst.missing = 0;
              this.instances.set(h.pid, inst);
              changed = true;
              log.info(`pid ${pid} handed its game to Roblox's tray copy ${h.pid} (${this.accounts.get(inst.accountId)?.username || inst.accountId})`);
              continue;
            }
          }
          // one missed read is not an exit: wait for a second consecutive miss
          inst.missing = (inst.missing || 0) + 1;
          if (!inst.killReason && inst.missing < 2) continue;
          if (inst.btid && !inst.killReason && Date.now() - inst.startedAt < 20000) {
            // just launched: give the relaunched process a moment to appear before declaring exit
            continue;
          }
          this.instances.delete(pid);
          changed = true;
          inst.exitCode = await this.takeExitCode(pid);
          log.info(`instance exited: pid ${pid} (${this.accounts.get(inst.accountId)?.username || inst.accountId})${inst.killReason ? ` (${inst.killReason})` : inst.exitCode === 0 ? ' (clean exit, closed by hand)' : inst.exitCode != null ? ` (exit code ${inst.exitCode})` : ' (exit code unknown)'}`);
          this.emit('exit', inst);
        }
      }
      // Adopt processes launched by us (incl. across manager restarts / slow starts).
      // Identity rules that keep accounts from ever being mixed up:
      //   - a process is only ever tied to an account through its unique launch tag (btid);
      //   - one launch tag = at most one instance (Roblox's starter + real client share a tag;
      //     the starter's exit is handled as a hand-off above, never as a second instance);
      //   - a process we killed is never adopted again while it is still shutting down.
      const trackedTags = new Set([...this.instances.values()].map((i) => i.btid).filter(Boolean));
      const byTag = new Map();
      for (const p of procs) {
        if (this.instances.has(p.pid) || !p.btid || trackedTags.has(p.btid) || this.isTombstoned(p)) continue;
        const prev = byTag.get(p.btid);
        if (!prev || Date.parse(p.start || 0) > Date.parse(prev.start || 0)) byTag.set(p.btid, p); // newest = real client
      }
      for (const p of byTag.values()) {
        const b = this.btids.get(p.btid);
        if (b && this.accounts.get(b.accountId)) {
          this.instances.set(p.pid, { pid: p.pid, accountId: b.accountId, btid: p.btid, startedAt: p.start ? Date.parse(p.start) : Date.now(), target: b.target, reason: 'adopted' });
          changed = true;
          log.info(`adopted pid ${p.pid} for ${this.accounts.get(b.accountId).username}`);
        }
      }
      // Hold a handle to every client so its exit code can be read once it ends (clean exit = closed by hand).
      const toWatch = [...this.instances.values()].filter((i) => i.watchedPid !== i.pid);
      if (toWatch.length) {
        for (const i of toWatch) i.watchedPid = i.pid;
        this.helper.call('watch', { pids: toWatch.map((i) => i.pid) }).catch((e) => log.debug('watch: ' + e.message));
      }
      const rename = this.settings.get('renameWindows');
      for (const inst of this.instances.values()) {
        const p = live.get(inst.pid);
        if (!p) continue; // in post-launch grace window
        inst.hwnd = p.hwnd; inst.memMB = p.memMB; inst.minimized = p.minimized;
        // the client's RAM a few seconds after a trim is the floor a later trim has to beat (see trimplan.worthTrimming)
        if (inst.trimPendingAt && Date.now() - inst.trimPendingAt >= 4000 && Number.isFinite(p.memMB)) { inst.trimBaseMB = p.memMB; inst.trimPendingAt = 0; }
        // A minimized client's memory can grow far faster than an open one; park it off-screen instead (setting minimizedAction)
        if (p.minimized && p.hwnd && this.settings.get('minimizedAction') === 'park' && !(Date.now() - (inst.parkedAt || 0) < 15000)) {
          inst.parkedAt = Date.now(); inst.parked = true;
          this.helper.call('park', { hwnd: p.hwnd, mode: 'off' }).catch(() => {});
        }
        inst.privMB = p.privMB;
        // a client that has run a minute with zero CPU time is one Windows won't report on (not an idle one): show no number
        inst.cpuHidden = p.cpuMs === 0 && Date.now() - inst.startedAt > 60000;
        if (inst.cpuHidden) inst.cpuPct = null;
        else { const c = cpuShare(inst.cpuPrev, p.cpuMs, Date.now(), CORES, inst.cpuPct == null ? null : inst.cpuPct); inst.cpuPrev = c.prev; inst.cpuPct = c.pct; }
        inst.handles = Number.isFinite(p.handles) ? p.handles : null;
        if (!(inst.peakPrivMB >= p.privMB)) inst.peakPrivMB = p.privMB;
        this.metrics.record(metricsKey(inst), p.privMB);
        inst.hung = p.hung;
        inst.hungSince = p.hung ? (inst.hungSince || Date.now()) : null;
        const acc = this.accounts.get(inst.accountId);
        if (rename && acc && p.hwnd) {
          const want = this.windowTitle(acc);
          if (p.title !== want) this.helper.call('settitle', { hwnd: p.hwnd, title: want }).catch(() => {});
        }
      }
      await this.recoveryRules().catch((e) => log.debug('recovery rules: ' + e.message));
      // Small client windows: Roblox starts at its own minimum (800x600). Every few seconds each client that is not minimized, parked
      // or maximized is brought to the size set in Settings, which can be far below that minimum (see Invoke-Resize).
      // An account can override the size (accounts.perf); clients are grouped by the size they should have.
      if (Date.now() - (this.lastResize || 0) >= 4000) {
        const glob = { windowWidth: this.settings.get('windowWidth'), windowHeight: this.settings.get('windowHeight') };
        const bySize = new Map();
        for (const i of this.instances.values()) {
          if (!i.hwnd || i.minimized || i.parked) continue;
          const e = effectivePerf(glob, this.accounts.get(i.accountId)?.perf);
          if (!(e.windowWidth > 0 && e.windowHeight > 0)) continue;
          const k = `${e.windowWidth}x${e.windowHeight}`;
          if (!bySize.has(k)) bySize.set(k, { width: e.windowWidth, height: e.windowHeight, hwnds: [], borderless: true });
          bySize.get(k).hwnds.push(i.hwnd);
        }
        if (bySize.size) {
          this.lastResize = Date.now();
          for (const g of bySize.values()) this.helper.call('resize', g).catch((e) => log.debug('resize: ' + e.message));
        }
      }
      await this.applyCpuCaps().catch((e) => log.debug('cpu cap: ' + e.message));
      this.metrics.prune(new Set([...this.instances.values()].map(metricsKey)));
      this.unknown = procs.filter((p) => !this.instances.has(p.pid) && !(p.tray && !p.hwnd)).map((p) => ({ pid: p.pid, title: p.title, memMB: p.memMB, hwnd: p.hwnd }));
      // resource tuning: priority (re-applied if the setting changes) + periodic memory trim
      for (const inst of this.instances.values()) this.tuneInstance(inst);
      await this.applyAudio().catch((e) => log.debug('audio: ' + e.message));
      const trimMin = this.settings.get('trimMemoryMin');
      if (trimMin && this.instances.size && ramIsTight(os.freemem(), os.totalmem(), this.settings.get('trimWhenFreeBelowPct'))) {
        // one client per step, spread evenly over the interval, so many clients are never emptied in the same moment
        const now = Date.now();
        const pid = pickTrim([...this.instances.values()], { now, trimMin, lastTrimAt: this.lastTrim || 0, trimmedAt: this.trimmedAt });
        if (pid !== null) {
          this.lastTrim = now;
          this.trimmedAt.set(pid, now);
          this.markTrimmed(this.instances.get(pid), now);
          for (const k of [...this.trimmedAt.keys()]) if (!this.instances.has(k)) this.trimmedAt.delete(k);
          const who = this.accounts.get(this.instances.get(pid)?.accountId)?.username || pid;
          this.helper.call('tune', { pids: [pid], trim: true }).then((n) => log.info(`trimmed memory: ${who}${n ? '' : ' (client not found)'}`), () => {});
        }
      }
      if (this.helper.memory && Date.now() - this.memoryAt > 15000) {
        this.memoryAt = Date.now();
        this.helper.memory().then((m) => {
          if (m && m.freeBytes >= 0) this.lastMemory = { freeBytes: m.freeBytes, limitBytes: m.limitBytes, at: Date.now() };
        }, (e) => log.debug('memory read: ' + e.message));
      }
      this.lastSync = Date.now();
      if (changed) this.persist();
      this.emit('change');
    } finally { this.syncing = false; }
  }

  /** Keep Roblox's own updaters disabled while "Don't update Roblox" is on; restore them when it is off. */
  applyUpdateBlock() {
    const want = !!this.settings.get('neverUpdateRoblox');
    if (!want && this.updatesBlocked === false) return; // already restored
    // Only undo a block this manager (this data folder) made, so a second copy of the manager with
    // the setting off never re-enables Roblox's updater behind the back of the one that has it on.
    const marker = path.join(DATA, 'updates-blocked');
    if (!want && !fs.existsSync(marker)) { this.updatesBlocked = false; return; }
    const { changed, failed } = setUpdatersBlocked(want);
    try { if (want) fs.writeFileSync(marker, '1'); else if (!failed.length) fs.rmSync(marker, { force: true }); } catch {}
    if (changed) log.info(want ? `blocked Roblox's updater in ${changed} place(s)` : `restored Roblox's updater in ${changed} place(s)`);
    for (const f of failed) log.warn(`could not ${want ? 'block' : 'restore'} Roblox updater ${f}`);
    this.updatesBlocked = want;
  }

  roblox() { return detectRoblox(this.settings.get('robloxPath'), this.settings.get('testClientPath')); }
  /** Used for launching: may skip the launcher's update check when the client is current. */
  resolveRoblox() {
    return resolveRoblox(this.settings.get('robloxPath'), {
      testClientPath: this.settings.get('testClientPath'),
      skipUpdateCheck: this.settings.get('skipUpdateCheck'),
      neverUpdate: this.settings.get('neverUpdateRoblox'),
    });
  }

  /** Writes fpsCap, graphicsLevel and the window size into Roblox's user settings (GlobalBasicSettings_*.xml). Each is skipped at 0. */
  applyUserSettings(acc) {
    const eff = effectivePerf({ fpsCap: this.settings.get('fpsCap'), graphicsLevel: this.settings.get('graphicsLevel'), windowWidth: this.settings.get('windowWidth'), windowHeight: this.settings.get('windowHeight') }, acc && acc.perf);
    const cap = eff.fpsCap;
    const opts = { graphicsLevel: eff.graphicsLevel, windowWidth: eff.windowWidth, windowHeight: eff.windowHeight };
    if (cap <= 0 && !opts.graphicsLevel && !(opts.windowWidth && opts.windowHeight)) return;
    const dir = process.env.IRAM_ROBLOX_DIR || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Roblox'));
    if (!dir) return;
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /^GlobalBasicSettings_\d+\.xml$/i.test(f)); } catch { return; }
    for (const f of files) {
      try {
        const p = path.join(dir, f);
        const cur = fs.readFileSync(p, 'utf8');
        let next = cur;
        if (cap > 0) next = setFramerateCap(next, cap) || next;
        next = applyClientSettings(next, opts) || next;
        if (next !== cur) atomicWrite(p, next);
      } catch (e) { log.warn('could not update client settings in ' + f + ': ' + e.message); }
    }
  }
  applyFFlags(exePath, acc) {
    this.applyUserSettings(acc);
    const flags = buildFlags({
      fastProfile: this.settings.get('fastProfile'),
      graphicsApi: this.settings.get('graphicsApi'),
      customFFlags: this.settings.get('customFFlags'),
      gfx: this.settings.get('gfx'),
    });
    // remove flags we wrote before but which are no longer configured
    const managedFile = path.join(DATA, 'fflags-managed.json');
    const prevManaged = readJson(managedFile, []);
    const removed = prevManaged.filter((k) => !(k in flags));
    if (!Object.keys(flags).length && !removed.length) return;
    const dirs = new Set(versionDirs().map((v) => v.dir));
    if (exePath && /RobloxPlayerBeta\.exe$/i.test(exePath)) dirs.add(path.dirname(exePath));
    for (const d of dirs) {
      try {
        const cs = path.join(d, 'ClientSettings');
        fs.mkdirSync(cs, { recursive: true });
        const f = path.join(cs, 'ClientAppSettings.json');
        const cur = readJson(f, {});
        const next = { ...cur, ...flags };
        for (const k of removed) delete next[k];
        if (JSON.stringify(cur) !== JSON.stringify(next)) atomicWrite(f, JSON.stringify(next, null, 2));
      } catch (e) { log.warn(`could not write FFlags in ${d}: ${e.message}`); }
    }
    try { atomicWrite(managedFile, JSON.stringify(Object.keys(flags))); } catch {}
  }

  /** Queue a launch. Launches run one at a time so process<->account mapping is unambiguous. */
  /**
   * Hard limit: one Roblox client at a time, whatever started it. Two clients signed in at once is what gets
   * accounts moderated, so this never lets a second client start. A client that is closing gets a short wait;
   * if one is still running after that, the launch is refused. If the process list can't be read, it is refused too.
   */
  /**
   * Refuses a launch when it would not fit in Windows commit. Two checks:
   *  - free commit must be at least COMMIT_RESERVE_BYTES;
   *  - the number of running clients must be below what the commit limit can hold, planned from the
   *    largest private commit any running client has reached (plus a 15% margin), keeping
   *    COMMIT_KEEP_FREE_BYTES back. This is what stops a 10th client from pushing nine others over the limit.
   * The watchdog treats a refusal as "wait", not a failed launch. If the reading is unavailable
   * (helper down or too old), the launch goes ahead as before.
   */
  async commitGate(name) {
    let m = null;
    try { m = this.helper.memory ? await this.helper.memory() : null; } catch (e) { log.debug('commit check skipped: ' + e.message); return; }
    if (!m || !(m.freeBytes >= 0)) return;
    let running = [];
    try { running = this.helper.procs ? await this.helper.procs() : []; } catch { running = []; }
    const peak = Math.max(COMMIT_PER_CLIENT_BYTES, ...running.map((p) => (p.privMB || 0) * 1024 * 1024));
    const perClient = peak * 1.15;
    const haveLimit = m.limitBytes > 0;
    const cap = haveLimit ? Math.max(0, Math.floor((m.limitBytes - COMMIT_KEEP_FREE_BYTES) / perClient)) : Infinity;
    log.info(`commit ${(m.freeBytes / GB).toFixed(1)} GB free${haveLimit ? ` of ${(m.limitBytes / GB).toFixed(1)} GB` : ''}, ${running.length} clients running, room for ${cap === Infinity ? 'unknown' : cap}; before launching ${name}`);
    const wait = (why) => Object.assign(new Error(`${name}: ${why}. Waiting for a client to close.`), { commitShort: true });
    if (m.freeBytes < COMMIT_RESERVE_BYTES) {
      throw wait(`not enough free commit memory to start another client (${(m.freeBytes / GB).toFixed(1)} GB free, need ${COMMIT_RESERVE_BYTES / GB} GB)`);
    }
    if (running.length >= cap) {
      throw wait(`this PC has commit room for ${cap} clients at about ${(perClient / GB).toFixed(1)} GB each, and ${running.length} are already running`);
    }
  }

  async assertNoOtherClient() {
    const deadline = Date.now() + (this.clientWaitMs ?? 15000);
    for (;;) {
      const running = await this.helper.procs().catch(() => null);
      if (running === null) throw new Error('Could not read the running Roblox processes, so this launch was not started.');
      if (running.length === 0) return;
      if (Date.now() >= deadline) {
        throw new Error(`Another Roblox client is still running (${running.length}). The manager allows one client at a time, so close it first.`);
      }
      await sleep(500);
    }
  }

  /** Multi-instance: wait until every other client started here has been up long enough to finish signing in. */
  async waitForSignInsSettled(accountId, job) {
    if (this.settings.get('protectSignIn') === false) return;
    const gap = Number(this.settings.get('signInGapSec'));
    const settleMs = (gap > 0 ? gap : 60) * 1000;
    const deadline = Date.now() + Math.max(10 * 60 * 1000, 2 * settleMs);
    for (;;) {
      if (job && job.cancelled) throw cancelledError(accountId);
      const signingIn = [...this.instances.values()].filter((i) => i.accountId !== accountId && Date.now() - (i.startedAt || 0) < settleMs);
      if (!signingIn.length) return;
      if (Date.now() >= deadline) throw new Error('Another client is still signing in, so this launch was not started.');
      await sleep(1000);
    }
  }

  launch(accountId, target, reason = 'manual', opts = {}) {
    if (this.pending.has(accountId)) return this.pending.get(accountId);
    if (['manual', 'rejoin', 'api'].includes(reason) && !this.byAccount(accountId).length) this.runStart.set(accountId, Date.now());
    if (['manual', 'rejoin', 'restart', 'hop'].includes(reason)) this.holds.delete(accountId); // only a person asking lifts a stop/cancel hold
    const job = { accountId, cancelled: false, started: false };
    this.jobs.set(accountId, job);
    this.queued.push(accountId);
    this.emit('change');
    const p = this.queue.then(() => {
      if (job.cancelled) throw cancelledError(accountId);
      return this._launch(accountId, target, reason, opts, job);
    });
    this.queue = p.catch(() => {});
    const done = () => {
      this.pending.delete(accountId);
      if (this.jobs.get(accountId) === job) this.jobs.delete(accountId);
      this.queued = this.queued.filter((x) => x !== accountId);
      this.emit('change');
    };
    p.then(done, done);
    this.pending.set(accountId, p);
    return p;
  }

  /** Cancel launches still waiting in the queue (ids = null cancels all). A cancelled account is not relaunched by auto reconnect for 10 min. Returns how many. */
  cancelQueued(ids = null) {
    const want = ids ? new Set(ids) : null;
    let n = 0;
    for (const [accountId, job] of this.jobs) {
      if (want && !want.has(accountId)) continue;
      if (job.cancelled || job.started) continue; // a client already being started cannot be cancelled
      job.cancelled = true;
      this.holds.set(accountId, Date.now() + 10 * 60000);
      n++;
    }
    if (n) {
      this.queued = this.queued.filter((id) => !this.jobs.get(id)?.cancelled);
      log.info(`cancelled ${n} queued launch(es)`);
      this.emit('change');
    }
    return n;
  }

  /** Stop: cancel waiting launches and keep these accounts from being relaunched automatically for 10 min. ids = null means all. */
  stopAccounts(ids = null) {
    const keep = ids ? new Set() : this.mainIds();
    const list = (ids || this.accounts.list.map((a) => a.id)).filter((id) => !keep.has(id));
    if (!ids && keep.size) { for (const id of list) this.holds.set(id, Date.now() + 10 * 60000); return this.cancelQueued(list); }
    for (const id of list) this.holds.set(id, Date.now() + 10 * 60000);
    return this.cancelQueued(ids);
  }

  /** The ProxiFyre config/service keeper, created on first use so accounts without a proxy never touch ProxiFyre. */
  proxifyre() {
    if (!this.proxifyreSync) this.proxifyreSync = new ProxiFyreSync({ clientsDir: path.join(DATA, 'proxy-clients'), stageDir: path.join(DATA, 'proxifyre'), backupDir: path.join(DATA, 'proxifyre') });
    return this.proxifyreSync;
  }

  async proxifyreStatus() {
    try { return { ok: true, ...(await this.proxifyre().status()) }; } catch (e) { return { ok: false, message: e.message }; }
  }

  /** Opens the one-time setup (one Windows prompt). The UI polls proxifyreStatus() afterwards. */
  startProxifyreSetup() {
    const u = os.userInfo();
    this.proxifyre().startSetup({ script: path.join(__dirname, 'proxifyre-setup.ps1'), data: DATA, user: `${process.env.USERDOMAIN || os.hostname()}\\${u.username}` });
  }

  /** Applies every account's saved proxy to ProxiFyre. Never throws: the answer says whether ProxiFyre is ready. */
  async syncProxyRules(opts = {}) {
    try {
      const r = await this.proxifyre().sync(this.accounts.list, opts);
      if (r.restarted) log.info(`ProxiFyre rules updated (${r.rules}) and its service restarted`);
      const note = r.skipped.length ? ` Skipped: ${r.skipped.map((x) => `${x.name} (${x.reason})`).join('; ')}.` : '';
      return { ok: true, message: `${r.rules} ProxiFyre rule(s) active.${note}`, restarted: r.restarted };
    } catch (e) {
      log.warn(`ProxiFyre sync failed: ${e.message}`);
      return { ok: false, message: e.message, needsSetup: !!e.needsSetup };
    }
  }

  /** How many running clients belong to an account with a proxy. A ProxiFyre service restart cuts their connections. */
  proxiedClientsRunning() {
    let n = 0;
    for (const i of this.instances.values()) { const a = this.accounts.get(i.accountId); if (a && a.proxy) n++; }
    return n;
  }

  /** Ids of Main accounts that bulk close actions must leave alone (empty when the setting is off). */
  mainIds() {
    if (this.settings.get('closeAllKeepsMain') === false) return new Set();
    return new Set((this.accounts.list || []).filter((a) => a.main).map((a) => a.id));
  }

  /** True while auto reconnect relaunches of this account are paused by a cancel. */
  isHeld(accountId) {
    const until = this.holds.get(accountId);
    if (!until) return false;
    if (Date.now() > until) { this.holds.delete(accountId); return false; }
    return true;
  }

  async _launch(accountId, target, reason, opts = {}, job = null) {
    const stillWanted = () => { if (job && job.cancelled) throw cancelledError(accountId); };
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('account no longer exists');
    const name = acc.username;
    stillWanted();
    if (this.settings.get('dryRun') === true) {
      // Dry run: report what a real launch would do, start nothing, touch no files.
      const flags = buildFlags({ fastProfile: this.settings.get('fastProfile'), graphicsApi: this.settings.get('graphicsApi'), customFFlags: this.settings.get('customFFlags'), gfx: this.settings.get('gfx') });
      log.info(`dry run: would launch ${name} -> ${target && (target.label || target.type) || 'last game'} (${reason}); flags ${JSON.stringify(flags)}; ${acc.status === 'valid' ? 'cookie valid' : 'cookie status ' + acc.status}; no process started`);
      return { dryRun: true, pid: null };
    }
    if (['keep-alive', 'api', 'sign-in retry'].includes(reason) && !scheduleActive(this.settings.get('schedule'))) {
      throw Object.assign(new Error(`${name}: automatic launch skipped, outside the run window`), { guardPaused: true, outsideWindow: true });
    }
    if (this.guard && this.guard.blocks(reason)) {
      throw Object.assign(new Error(`${name}: automatic launch skipped, the captcha guard has paused automation`), { guardPaused: true });
    }
    if (acc.status === 'verify') {
      throw Object.assign(new Error(`${name} needs verification: open it in the browser, complete the check, then click Validate`), { verification: true });
    }
    const existing = this.byAccount(accountId);
    const mode = opts.replace ? 'replace' : this.settings.get('onAlreadyRunning');
    if (existing.length && mode === 'skip') {
      log.info(`${name} already running; skipped`);
      return { pid: existing[0].pid, skipped: true };
    }
    if (typeof this.beforeLaunch === 'function') {
      try { await this.beforeLaunch({ accountId, reason }); } catch (e) { log.warn(`before-launch step failed: ${e.message}`); }
      stillWanted();
    }
    const rbx = await this.resolveRoblox();
    if (!rbx) throw new Error('Roblox is not installed (could not find RobloxPlayerBeta / roblox-player handler)');
    if (existing.length && mode === 'replace') {
      log.info(`${name} already running; closing old client first`);
      await this.kill(existing.map((i) => i.pid), 'replaced'); // kill() already waits until the processes are gone
    }
    if (this.settings.get('multiInstance')) {
      await this.applyMulti(true);
      // Without the lock, starting another client would silently close the running ones.
      const others = [...this.instances.values()].filter((i) => i.accountId !== accountId).length + this.unknown.length;
      if (!this.multiActive && others > 0) {
        throw new Error('Multi-instance lock is owned by a running Roblox client and could not be freed without closing it, so launching would close the others. Close all Roblox windows once (Clients -> Close ALL) and launch again.');
      }
    }
    this.applyFFlags(rbx.path, acc);
    if (this.settings.get('neverUpdateRoblox')) {
      this.applyUpdateBlock(); // a version folder may have been installed since startup
      if (rbx.testBuild) setUpdatersBlocked(true, [{ dir: path.dirname(rbx.path) }]);
    }

    if (this.settings.get('multiInstance') && this.multiActive) {
      // With the lock held, several clients may run, but two accounts never sign in at the same moment.
      await this.waitForSignInsSettled(accountId, job);
    } else {
      await this.assertNoOtherClient();
    }
    await this.commitGate(name);
    // A proxied account runs from its own folder (same client, normal file name), so a redirector can match it by program path. No folder, no launch.
    let exePath = rbx.path;
    if (acc.proxy) {
      // Its ProxiFyre rule must be in place and the service running before the client starts, or the client would connect directly and show your own IP.
      try { await this.proxifyre().ensureFor(acc, this.accounts.list); } catch (e) {
        throw new Error(`${name}: its proxy rule could not be applied, so the launch was stopped instead of connecting without the proxy. ${e.message}`);
      }
      exePath = ensureProxyClient(rbx.path, proxyClientTag(acc), path.join(DATA, 'proxy-clients'));
      log.info(`${name}: starting its own client folder ${path.dirname(exePath)} so its proxy rule can match the program path`);
    }
    // Read the process list before minting the ticket, not between minting and launching: a slow helper
    // call in between would leave the ticket stale by the time the client redeems it.
    const procsBefore = await this.helper.procs();
    const before = new Set(procsBefore.map((p) => p.pid));
    // An idle '--launch-to-tray' copy (left when a client is closed) can take over the next launch.
    // Close its single-instance handle so the new client starts on its own; the copy itself is left alone.
    const idleTray = procsBefore.filter((p) => p.tray && !p.hwnd && !this.instances.has(p.pid)).map((p) => p.pid);
    if (idleTray.length && this.settings.get('multiInstance')) {
      await this.helper.call('release_singleton', { pids: idleTray, names: SINGLETON_EVENT_NAMES }, 15000).catch((e) => log.debug('tray copy: ' + e.message));
    }
    const session = this.accounts.session(acc);
    let ticket;
    try { ticket = await api.getAuthTicket(session); } catch (e) {
      if (e && e.verification) this.accounts.markVerification(acc, 'sign-in ticket');
      if (e && /moderat/i.test(String(e.message))) {
        // Roblox refuses tickets for moderated accounts. Retrying every 30 s only adds requests, so stop the account.
        this.accounts.setStatus(acc, 'banned', 'Roblox says this account is moderated, so it cannot join games');
        this.accounts.update(accountId, { keepAlive: { enabled: false } });
        this.accounts.save();
      }
      if (e instanceof RobloxError && e.status === 401) {
        this.accounts.setStatus(acc, 'invalid', 'Cookie expired or revoked - re-login needed'); this.accounts.save();
      }
      throw e;
    }
    stillWanted();
    const btid = `${Date.now()}${crypto.randomInt(100, 999)}`;
    const uri = launchUri(ticket, placeLauncherUrl(target, btid), btid, this.settings.get('launchArgs'));
    this.btids.set(btid, { accountId, at: Date.now(), target });
    this.persist();

    clearClientCookies();
    if (job) job.started = true; // the client is being started now: a cancel from here on has no effect
    log.info(`launching ${name} -> ${target.label || target.type} (${reason}) via ${rbx.via}`);
    try {
      const env = clientEnv(DATA, accountId);
      const child = spawn(exePath, [uri], { detached: true, stdio: 'ignore', windowsHide: false, env,
        ...(rbx.testBuild ? { cwd: path.dirname(rbx.path) } : {}),
      });
      if (rbx.testBuild) {
        await new Promise((resolve, reject) => {
          child.once('spawn', resolve);
          child.once('error', reject);
        });
      }
      child.on('error', (e) => log.error('spawn error: ' + e.message));
      child.unref();
    } catch (e) {
      if (rbx.testBuild) {
        this.btids.delete(btid);
        this.persist();
        throw new Error(`Could not start the Roblox test executable (${e.message})`, { cause: e });
      }
      log.warn(`direct spawn failed (${e.message}); falling back to protocol handler`);
      spawn('rundll32.exe', ['url.dll,FileProtocolHandler', uri], { detached: true, stdio: 'ignore', env: clientEnv(DATA, accountId) }).unref();
    }

    const deadline = Date.now() + this.settings.get('launchTimeoutSec') * 1000;
    let found = null;
    let pollMs = 300; // first look soon after spawn, then every 600ms (each look is one helper round trip)
    while (Date.now() < deadline) {
      await sleep(pollMs);
      pollMs = 600;
      const procs = await this.helper.procs().catch(() => []);
      const tagged = procs.filter((p) => p.btid === btid && !this.isTombstoned(p));
      found = tagged.sort((a, b) => Date.parse(b.start || 0) - Date.parse(a.start || 0))[0];
      // Untagged process (command line unreadable): accept it only when it is unambiguous -
      // exactly one new untagged Roblox process and no other launch still waiting to be matched.
      if (!found) {
        const untagged = procs.filter((p) => !p.btid && !before.has(p.pid) && !this.instances.has(p.pid) && !this.isTombstoned(p));
        const otherWaiting = [...this.btids.entries()].some(([t, v]) => t !== btid && Date.now() - v.at < 180000 && ![...this.instances.values()].some((i) => i.btid === t));
        if (untagged.length === 1 && !otherWaiting) found = untagged[0];
      }
      if (found) break;
    }
    if (!found) throw new Error(`Roblox did not start for ${name} within ${this.settings.get('launchTimeoutSec')}s (it will be adopted if it appears later)`);
    const inst = { pid: found.pid, accountId, btid, startedAt: Date.now(), target, reason, hwnd: found.hwnd };
    // the sync loop may already have adopted this launch (possibly under the starter's pid): replace, never duplicate
    for (const [pid, i] of this.instances) if (i.btid === btid) this.instances.delete(pid);
    this.instances.set(found.pid, inst);
    acc.lastUsedAt = Date.now();
    acc.lastTarget = target;
    this.accounts.save();
    this.persist();
    this.tuneInstance(inst);
    this.emit('launched', inst);
    log.info(`${name} running as pid ${found.pid}`);
    if (this.settings.get('autoTile')) setTimeout(() => this.tile().catch(() => {}), 8000);
    // spread joins a little so many accounts never hit Roblox at a perfectly regular rhythm
    const delay = this.settings.get('launchDelaySec') * 1000;
    if (delay) await sleep(Math.round(delay * (0.9 + Math.random() * 0.4)));
    return { pid: found.pid };
  }

  /** Where an account "is": its running client's target, else auto reconnect target, else last launch. */
  currentTarget(acc) {
    const inst = this.byAccount(acc.id)[0];
    return (inst && inst.target) || (acc.keepAlive.enabled && acc.keepAlive.target) || acc.lastTarget || null;
  }

  /** Close and relaunch into the same target (works with or without auto reconnect). */
  async restart(accountId) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('account not found');
    const t = this.currentTarget(acc);
    if (!t) throw new Error(`${acc.username}: nothing to restart into (launch it once first)`);
    return this.launch(accountId, t, 'restart', { replace: true });
  }

  /**
   * Move an account to a different server of the same place. Picks a random non-full server that
   * isn't the current one (prefers servers with room for a party), then relaunches into it.
   * Auto reconnect follows the account to the new server.
   */
  async serverHop(accountId, { preferSmall = false } = {}) {
    const acc = this.accounts.get(accountId);
    if (!acc) throw new Error('account not found');
    const session = this.accounts.session(acc);
    let t = this.currentTarget(acc);
    let placeId = t && t.placeId;
    let currentJob = t && t.jobId;
    try {
      const [p] = await api.getPresence(session, [acc.userId]);
      if (p && p.userPresenceType === 2) { placeId = p.placeId || placeId; currentJob = p.gameId || currentJob; }
    } catch {}
    if (!placeId) throw new Error(`${acc.username}: not in a game and no previous place to hop in`);
    const r = await api.getServers(session, placeId, { sortOrder: preferSmall ? 'Asc' : 'Desc', excludeFull: true });
    const open = (r.data || []).filter((s) => s.id !== currentJob && s.playing < s.maxPlayers - 1);
    if (!open.length) throw new Error('no other open servers found');
    const pool = open.slice(0, Math.max(5, Math.ceil(open.length / 3)));
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const target = { type: 'job', placeId, jobId: pick.id, label: `${placeId} / ${pick.id.slice(0, 8)}` };
    if (acc.keepAlive.enabled) { acc.keepAlive.target = target; this.accounts.save(); }
    log.info(`${acc.username}: server hop -> ${pick.id.slice(0, 8)} (${pick.playing}/${pick.maxPlayers})`);
    return this.launch(accountId, target, 'server hop', { replace: true });
  }

  /**
   * Audio: muteMode 'all' mutes every client, 'background' lets only the focused client play sound.
   * Per-account override: fields.audio = 'mute' | 'unmute'. Re-applied every 15 s because Roblox
   * creates its audio session lazily (and re-creates it after a device change).
   * With mode 'none' we only undo mutes we applied ourselves, never touching the user's mixer.
   */
  async applyAudio() {
    const mode = this.settings.get('muteMode');
    const insts = [...this.instances.values()];
    if (!insts.length) return;
    let fgPid = 0;
    if (mode === 'background') { try { fgPid = (await this.helper.call('foreground')).pid; } catch {} }
    const now = Date.now();
    const refresh = now - (this.lastAudio || 0) > 15000;
    const groups = { true: [], false: [] };
    for (const inst of insts) {
      const acc = this.accounts.get(inst.accountId);
      const ov = acc && acc.fields && acc.fields.audio;
      let want = ov === 'mute' ? true : ov === 'unmute' ? false
        : mode === 'all' ? true : mode === 'background' ? inst.pid !== fgPid : null;
      if (want === null) { if (inst.muted) want = false; else continue; }
      if (want !== inst.muted || refresh) groups[want].push(inst);
    }
    if (refresh) this.lastAudio = now;
    for (const flag of [true, false]) {
      const list = groups[flag];
      if (!list.length) continue;
      await this.helper.call('mute', { pids: list.map((i) => i.pid), mute: flag });
      const changed = list.some((i) => i.muted !== flag);
      for (const i of list) i.muted = flag;
      if (changed) this.emit('change');
    }
  }

  /**
   * Per-client rules from Settings that need no auto reconnect: Minimize on launch, Restart on high memory, Restart clients every
   * (accounts that auto reconnect does not cover; auto reconnect restarts its own) and Close clients after. One action per sync.
   */
  async recoveryRules() {
    const now = Date.now();
    const minimize = !!this.settings.get('minimizeOnLaunch');
    const memMax = Number(this.settings.get('restartAboveMB')) || 0;
    const closeAfter = Number(this.settings.get('closeAfterMin')) || 0;
    const every = Number((this.settings.get('watchdog') || {}).restartEveryMin) || 0;
    const keepMain = this.settings.get('closeAllKeepsMain') !== false;
    for (const inst of this.instances.values()) {
      const acc = this.accounts.get(inst.accountId);
      if (!acc) continue;
      const ls = inst.logState;
      if (minimize && !inst.autoMinimized && inst.hwnd && ls && ls.inGame) {
        inst.autoMinimized = true;
        if (!inst.minimized) this.helper.call('show', { hwnd: inst.hwnd, mode: 7 }).catch(() => {}); // 7 = minimize without activating
      }
      if (this.pending.has(acc.id)) continue;
      const mainSpared = acc.main && keepMain;
      if (closeAfter && !mainSpared && now - (this.runStart.get(acc.id) || inst.startedAt) > closeAfter * 60000) {
        log.info(`${acc.username}: run lasted ${closeAfter} min, closing it`);
        if (acc.keepAlive && acc.keepAlive.enabled) { acc.keepAlive.enabled = false; this.accounts.save(); }
        this.runStart.delete(acc.id);
        this.kill([inst.pid], 'run time reached').catch((e) => log.warn(`${acc.username}: close failed: ${e.message}`));
        return;
      }
      if (memMax && !mainSpared && inst.privMB > memMax && now - inst.startedAt > 120000) {
        log.warn(`${acc.username}: ${Math.round(inst.privMB)} MB is over ${memMax} MB, restarting`);
        this.restart(acc.id).catch((e) => log.warn(`${acc.username}: memory restart failed: ${e.message}`));
        return;
      }
      if (every && !mainSpared && !(acc.keepAlive && acc.keepAlive.enabled) && now - inst.startedAt > every * 60000) {
        log.info(`${acc.username}: scheduled restart`);
        this.restart(acc.id).catch((e) => log.warn(`${acc.username}: scheduled restart failed: ${e.message}`));
        return;
      }
    }
  }

  /** Spread clients over CPU cores: each client gets its own pair of cores, round robin by launch order. 0 = leave alone. */
  affinityFor(inst) {
    if (!this.settings.get('spreadCores') || CORES < 4 || CORES > 52) return 0;
    const order = [...this.instances.values()].sort((a, b) => a.startedAt - b.startedAt).indexOf(inst);
    const pairs = Math.floor(CORES / 2);
    const k = (Math.max(0, order) % pairs) * 2;
    return 2 ** k + 2 ** (k + 1);
  }

  /** Apply CPU priority to a client (memory trim is periodic, see sync()). */
  tuneInstance(inst) {
    const pr = this.settings.get('clientPriority');
    const nt = !!this.settings.get('noPowerThrottle');
    // Never cap a client while it loads: Roblox needs about 1.3 GB then, and a ceiling under that crashed it (0xC0000005).
    const wsSet = Number(this.settings.get('workingSetCapMB')) || 0;
    const ws = wsSet > 0 && Date.now() - (inst.startedAt || 0) >= WS_CAP_DELAY_MS ? wsSet : 0;
    const aff = this.affinityFor(inst);
    if (!pr && !nt && !ws && !inst.wsCapped && !aff) return;
    const key = pr + ':' + nt + ':' + ws + ':' + aff;
    // the client resets its own working-set limit while it loads (measured: a cap set at launch was gone minutes later), so a ceiling is set again every 20 seconds
    const now = Date.now();
    if (inst.tunedPriority === key && !(ws > 0 && now - (inst.wsAt || 0) > 20000)) return;
    inst.tunedPriority = key;
    if (ws > 0) inst.wsAt = now;
    const call = { pids: [inst.pid], priority: pr, noThrottle: nt };
    if (aff) call.affinity = aff;
    else if (inst.affSet) call.affinity = CORES >= 63 ? 0 : 2 ** CORES - 1; // spreading switched off: give the client every core again
    inst.affSet = !!aff;
    if (ws || inst.wsCapped) { call.wsMaxMB = ws; inst.wsCapped = ws > 0; }
    this.helper.call('tune', call).catch(() => {});
  }

  /**
   * Launch many accounts. sameServer: first account joins, its JobId is read from presence,
   * then the rest join that exact server.
   */
  async launchMany(ids, target, { sameServer = false, reason = 'manual' } = {}) {
    const results = [];
    if (!sameServer || target.type !== 'game' || ids.length < 2) {
      const ps = ids.map((id) => this.launch(id, target, reason).then((r) => ({ id, ok: true, ...r }), (e) => ({ id, ok: false, error: e.message, cancelled: !!e.cancelled })));
      return Promise.all(ps);
    }
    const [first, ...rest] = ids;
    try { results.push({ id: first, ok: true, ...(await this.launch(first, target, reason)) }); } catch (e) {
      return [{ id: first, ok: false, error: e.message }, ...rest.map((id) => ({ id, ok: false, error: 'first account failed' }))];
    }
    const acc = this.accounts.get(first);
    let jobId = null;
    const until = Date.now() + 120000;
    while (Date.now() < until && !jobId) {
      await sleep(5000);
      try {
        const [p] = await api.getPresence(this.accounts.session(acc), [acc.userId]);
        if (p && p.userPresenceType === 2 && p.gameId) jobId = p.gameId;
      } catch {}
    }
    const t2 = jobId ? { type: 'job', placeId: target.placeId, jobId, label: `${target.placeId} / ${jobId.slice(0, 8)}` } : { type: 'follow', userId: acc.userId, label: `Follow ${acc.username}` };
    log.info(jobId ? `same-server: joining ${jobId}` : 'same-server: could not read JobId, following first account instead');
    const ps = rest.map((id) => this.launch(id, t2, reason).then((r) => ({ id, ok: true, ...r }), (e) => ({ id, ok: false, error: e.message, cancelled: !!e.cancelled })));
    return results.concat(await Promise.all(ps));
  }

  /**
   * Roblox refused the sign-in ticket: the client logs "WebLogin HTTP error, statusCode: 403" and quits.
   * Replace it with a client that has a fresh ticket. At most one retry per account in 30 minutes, so a
   * refusal that never clears can't loop.
   */
  async retryAuth(inst) {
    if (inst.authHandled) return;
    inst.authHandled = true;
    // automatic relaunches are locked off in this build: a refused sign-in leaves the client closed
    if (isLocked()) { log.warn((this.accounts.get(inst.accountId)?.username || inst.accountId) + ': Roblox refused the sign-in ticket (403). Not relaunching: automatic relaunch is locked off. Launch it again by hand.'); this.emit('change'); return; }
    // the person stopped this client (or stopped the account): a late 403 from it must not relaunch it
    if (inst.killReason || this.isHeld(inst.accountId)) return;
    const acc = this.accounts.get(inst.accountId);
    if (!acc) return;
    this.authRetries = this.authRetries || new Map();
    const recent = (this.authRetries.get(acc.id) || []).filter((t) => Date.now() - t < 30 * 60000);
    if (recent.length >= 1) {
      this.authRetries.set(acc.id, recent);
      log.error(acc.username + ': Roblox refused this sign-in (403) again within 30 minutes of a fresh-ticket retry. Not retrying. Check the account (Validate, or log in again).');
      this.emit('change');
      return;
    }
    recent.push(Date.now());
    this.authRetries.set(acc.id, recent);
    log.warn(acc.username + ': Roblox refused the sign-in ticket (403). Relaunching once with a fresh ticket.');
    await this.kill([inst.pid], 'sign-in refused');
    await sleep(this.authRetryDelayMs ?? 10000);
    if (this.isHeld(acc.id)) { log.info(acc.username + ': stopped while waiting to retry the sign-in; not relaunching'); return; }
    await this.launch(acc.id, inst.target || this.currentTarget(acc), 'sign-in retry', { replace: true })
      .catch((e) => log.error(acc.username + ': sign-in retry failed: ' + e.message));
  }

  async kill(pids, why = 'manual') {
    pids = [].concat(pids).filter(Boolean).map(Number);
    if (!pids.length) return 0;
    // One launch tag can cover more than one process (Roblox's starter + real client). Take the whole
    // tag down, or the survivor is adopted again on the next sync as a second instance of the same account.
    const procs = await this.helper.procs().catch(() => []);
    const tags = new Set(pids.map((pid) => this.instances.get(pid)?.btid).filter(Boolean));
    for (const p of procs) if (p.btid && tags.has(p.btid) && !pids.includes(p.pid)) pids.push(p.pid);
    const startOf = new Map(procs.map((p) => [p.pid, p.start || null]));
    for (const pid of pids) this.tombstones.set(pid, { at: Date.now(), start: startOf.get(pid) ?? null });
    // manual closes get the close grace (Settings > Launching > Stopping); replacing or restarting a client ends it at once
    const graceMs = ['manual', 'close all', 'run time reached'].includes(why) ? (Number(this.settings.get('closeGraceSec')) || 0) * 1000 : 0;
    const n = await this.helper.call('kill', { pids, graceMs }, graceMs + 20000);
    // Forget only the processes that are really gone. A failed kill must not hide a live client.
    let alive = new Set();
    for (let i = 0; i < 8; i++) {
      alive = new Set((await this.helper.procs().catch(() => [])).map((p) => p.pid));
      if (!pids.some((pid) => alive.has(pid))) break;
      await sleep(250);
    }
    for (const pid of pids) {
      if (alive.has(pid)) continue;
      const inst = this.instances.get(pid);
      if (inst) { this.instances.delete(pid); inst.killReason = why; this.helper.call('unwatch', { pid }).catch(() => {}); this.emit('exit', inst); }
    }
    this.persist();
    this.emit('change');
    log.info(`killed ${n} process(es) (${why})`);
    return n;
  }

  /**
   * Quit support: optionally close every Roblox client, then stop the multi-instance lock holder
   * when no client is left to protect. With clients still running the holder must stay, or the
   * clients would close each other; it then exits on its own once the last client closes.
   * Returns {clientsLeft, lockHolder: 'stopped' | 'kept' | 'not running'}.
   */
  async stopBackground({ closeClients = false } = {}) {
    if (closeClients) {
      try { await this.killAll(true); } catch (e) { log.warn('close clients on quit: ' + e.message); }
      for (let i = 0; i < 10; i++) {
        const left = await this.helper.procs().catch(() => []);
        if (!left.length) break;
        await sleep(300);
      }
    }
    const procs = await this.helper.procs().catch(() => null);
    const clientsLeft = procs ? procs.length : null;
    let s = this.lockStatus();
    if (!s) return { clientsLeft, lockHolder: 'not running' };
    if (clientsLeft !== 0) {
      log.info(`lock holder kept running to protect ${clientsLeft ?? 'running'} Roblox client(s); it exits after the last one closes`);
      return { clientsLeft, lockHolder: 'kept' };
    }
    try { fs.writeFileSync(LOCK_STOP, '1'); } catch {}
    for (let i = 0; i < 20 && s; i++) { await sleep(250); s = this.lockStatus(); }
    if (s) { try { process.kill(s.pid); } catch {} }
    log.info('lock holder stopped');
    return { clientsLeft, lockHolder: 'stopped' };
  }

  /**
   * Closes every client one by one, CLOSE_GAP_MIN_MS..CLOSE_GAP_MAX_MS apart, in the background.
   * Returns at once with how many are queued; a second call while one is running does nothing.
   * gapMs and sleepFn exist so tests do not wait in real time.
   */
  closeAllStaggered(includeUnknown = true, { gapMs = closeGapMs, sleepFn = sleep } = {}) {
    if (this.closing) return { queued: 0, already: true, done: this.closing };
    const keep = this.mainIds();
    const pids = [...[...this.instances.values()].filter((i) => !keep.has(i.accountId)).map((i) => i.pid), ...(includeUnknown ? this.unknown.map((u) => u.pid) : [])];
    const startedAt = Date.now();
    const done = (async () => {
      let first = true;
      for (const pid of pids) {
        if ((this.tombstones.get(pid)?.at ?? 0) >= startedAt) continue; // already taken down together with its launch tag
        if (!this.instances.has(pid) && !this.unknown.some((u) => u.pid === pid)) continue; // exited on its own
        if (!first) await sleepFn(gapMs());
        first = false;
        try { await this.kill([pid], 'close all'); } catch (e) { log.warn('close all: pid ' + pid + ': ' + e.message); }
      }
    })().catch((e) => log.warn('close all: ' + e.message)).finally(() => { this.closing = null; });
    this.closing = done;
    log.info('close all: closing ' + pids.length + ' client(s) one by one, ' + CLOSE_GAP_MIN_MS / 1000 + '-' + CLOSE_GAP_MAX_MS / 1000 + ' s apart');
    return { queued: pids.length, already: false, done };
  }

  async killAll(includeUnknown = true) {
    const pids = [...this.instances.keys(), ...(includeUnknown ? this.unknown.map((u) => u.pid) : [])];
    return this.kill(pids, 'close all');
  }

  markTrimmed(inst, at) { if (inst) { inst.trimPendingAt = at; inst.trimBaseMB = null; } }

  /** Frees idle RAM on every running client, one at a time (TRIM_NOW_GAP_MS apart). Returns how many clients are queued; the work runs in the background. */
  trimNow() {
    if (this.trimmingNow) return 0;
    const pids = [...this.instances.keys()];
    if (!pids.length) return 0;
    this.trimmingNow = true;
    (async () => {
      let done = 0;
      try {
        for (const pid of pids) {
          if (!this.instances.has(pid)) continue;
          const n = await this.helper.call('tune', { pids: [pid], trim: true }).catch(() => 0);
          if (n) { done++; this.trimmedAt.set(pid, Date.now()); this.markTrimmed(this.instances.get(pid), Date.now()); }
          await sleep(TRIM_NOW_GAP_MS);
        }
        this.lastTrim = Date.now();
        log.info(`freed idle RAM on ${done} of ${pids.length} client(s)`);
      } finally { this.trimmingNow = false; }
    })();
    return pids.length;
  }

  async tile() {
    const order = new Map(this.accounts.list.map((a, i) => [a.id, i]));
    const hwnds = [...this.instances.values()].filter((i) => i.hwnd)
      .sort((a, b) => (order.get(a.accountId) ?? 999) - (order.get(b.accountId) ?? 999)).map((i) => i.hwnd);
    const w = Number(this.settings.get('windowWidth')) || 0;
    const h = Number(this.settings.get('windowHeight')) || 0;
    return this.helper.call('tile', { hwnds, cols: this.settings.get('tileColumns'), ...(w > 0 && h > 0 ? { width: w, height: h, borderless: true } : {}) });
  }

  async windowCmd(pid, cmd) {
    const inst = this.instances.get(Number(pid)) || this.unknown.find((u) => u.pid === Number(pid));
    if (!inst || !inst.hwnd) throw new Error('window not found');
    if (cmd === 'focus') return this.helper.call('focus', { hwnd: inst.hwnd });
    if (cmd === 'park' || cmd === 'unpark') { inst.parkedAt = Date.now(); inst.parked = cmd === 'park'; return this.helper.call('park', { hwnd: inst.hwnd, mode: cmd === 'unpark' ? 'back' : 'off' }); }
    return this.helper.call('show', { hwnd: inst.hwnd, mode: cmd === 'minimize' ? 6 : 9 });
  }

  /** State label, growth trend and sparkline for one running client (see metrics.js). */
  clientView(i) {
    const c = classifyClient({ inst: { ...i, log: i.logState } });
    const key = metricsKey(i);
    const slope = this.metrics.slope(key);
    const t = trendOf(slope);
    return { state: c.state, stateLabel: c.label, growth: { mbPerMin: slope, trend: t.id, trendLabel: t.label, spark: this.metrics.spark(key, 40) } };
  }

  publicView() {
    return {
      instances: [...this.instances.values()].map((i) => ({
        pid: i.pid, accountId: i.accountId, startedAt: i.startedAt, target: i.target, reason: i.reason,
        memMB: i.memMB, privMB: i.privMB ?? null, cpuPct: i.cpuPct ?? null, cpuHidden: !!i.cpuHidden, handles: i.handles ?? null, capped: i.capApplied || 0, hung: i.hung, minimized: i.minimized, muted: !!i.muted, verified: i.verified ?? null,
        ...this.clientView(i),
        log: i.logState ? { inGame: i.logState.inGame, jobId: i.logState.jobId, placeId: i.logState.placeId, reason: i.logState.reason, disconnectedAt: i.logState.disconnectedAt || 0, graphicsApi: i.logState.graphicsApi || '', robloxVersion: i.logState.robloxVersion || '' } : null,
      })),
      unknown: this.unknown,
      queued: this.queued,
      multi: this.multiStatus,
      fleet: this.fleetView(),
    };
  }

  /** Fleet summary for the Clients page. "room" is the smaller of what free commit allows and what the launch gate would let in. */
  fleetView() {
    const insts = [...this.instances.values()];
    const f = fleetSummary({ instances: insts.map((i) => ({ key: metricsKey(i), privMB: i.privMB })), store: this.metrics, memory: this.lastMemory });
    const gate = gateRoom({ limitGB: f.limitGB, keepGB: COMMIT_KEEP_FREE_BYTES / GB, running: insts.length, peakGB: f.perClientGB, floorGB: COMMIT_PER_CLIENT_BYTES / GB });
    const room = f.room == null ? gate : gate == null ? f.room : Math.min(f.room, gate);
    return {
      ...f, room, gateRoom: gate,
      memoryAt: this.lastMemory ? this.lastMemory.at : 0,
      cpuPct: Math.round(insts.reduce((a, i) => a + (Number.isFinite(i.cpuPct) ? i.cpuPct : 0), 0) * 10) / 10,
    };
  }

  stop() { clearInterval(this.timer); this.persist(); }
}

module.exports = { clientWebviewDir, metricsKey, closeGapMs, CLOSE_GAP_MIN_MS, CLOSE_GAP_MAX_MS, Launcher, resolveTarget, placeLauncherUrl, launchUri, detectRoblox, resolveRoblox, pickUpToDate, currentRobloxVersion, resetVersionCache, setUpdatersBlocked, BLOCKED_SUFFIX };
