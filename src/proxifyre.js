'use strict';
// Keeps ProxiFyre (the SOCKS5 redirector that carries the Roblox client's TCP and UDP traffic) in step with the proxies saved on the accounts.
// Each account with a socks5:// proxy gets one rule in ProxiFyre's app-config.json that matches its own client folder.
// ProxiFyre refuses to run when a normal user may write its config, so the manager never writes that file itself: it stages the new config in its
// data folder and starts a SYSTEM scheduled task (installed once by tools/proxifyre-access.ps1) that validates it, swaps it in and restarts the service.
// Rules this module did not create are kept.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { parseProxy } = require('./proxy');
const { proxyClientTag, proxyClientPath } = require('./proxyexe');

const SERVICE = 'ProxiFyreService';
const TASK = 'IRAM ProxiFyre Apply';
const ID_PREFIX = 'iram-';
const DEFAULT_DIR = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'ProxiFyre');
const DEFAULT_RESULT_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'IsaRobloxManager', 'proxifyre');
const SETUP_HINT = 'Open the account\'s Details, go to Proxy and click "Set up proxy redirection" (one Windows prompt).';
// ProxiFyre will not start with an empty rule list, so a list that would be empty keeps one rule for a program that never runs.
const PLACEHOLDER = {
  id: `${ID_PREFIX}placeholder`,
  appNames: [path.join(process.env.ProgramData || 'C:\\ProgramData', 'IsaRobloxManager', 'placeholder', 'never-runs.exe')],
  socks5ProxyEndpoint: '127.0.0.1:9',
  socks5Transport: 'TCP',
  supportedProtocols: ['TCP'],
  supportedAddressFamilies: ['IPv4'],
};
const APPLY_TIMEOUT_MS = 90000;

class ProxiFyreError extends Error {
  constructor(message, code) { super(message); this.name = 'ProxiFyreError'; this.code = code; this.needsSetup = code === 'not-installed' || code === 'no-task'; }
}

const norm = (p) => String(p).replace(/\//g, '\\').toLowerCase();

/** JSON with sorted keys, so two configs with the same content compare equal whatever order the file had. */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** One rule per account that has a proxy. HTTP proxies cannot be used by ProxiFyre and are reported, never turned into a rule. */
function managedRules(accounts, clientsDir) {
  const rules = []; const skipped = []; const seen = new Set();
  for (const acc of accounts || []) {
    if (!acc || !acc.proxy) continue;
    const name = acc.alias || acc.username || String(acc.userId || acc.id);
    let p;
    try { p = parseProxy(acc.proxy); } catch (e) { skipped.push({ name, reason: e.message }); continue; }
    if (p.scheme !== 'socks5') { skipped.push({ name, reason: 'ProxiFyre only carries SOCKS5 proxies, and this account\'s proxy is HTTP' }); continue; }
    const tag = proxyClientTag(acc);
    if (seen.has(tag)) { skipped.push({ name, reason: 'another account uses the same client folder name' }); continue; }
    seen.add(tag);
    const rule = {
      id: ID_PREFIX + tag,
      appNames: [proxyClientPath(clientsDir, tag)],
      socks5ProxyEndpoint: `${p.host.includes(':') ? `[${p.host}]` : p.host}:${p.port}`,
    };
    if (p.user || p.pass) { rule.username = p.user; rule.password = p.pass; }
    rule.socks5Transport = 'TCP';
    rule.supportedProtocols = ['TCP', 'UDP'];
    rule.supportedAddressFamilies = [p.host.includes(':') ? 'IPv6' : 'IPv4'];
    rules.push(rule);
  }
  rules.sort((a, b) => a.id.localeCompare(b.id));
  return { rules, skipped };
}

/** The managed rules go first (first match wins), then every rule the user made themselves, minus any that matches the same program path. */
function mergeConfig(existing, rules) {
  const paths = new Set(rules.flatMap((r) => r.appNames.map(norm)));
  const own = (p) => typeof (p && p.id) === 'string' && p.id.startsWith(ID_PREFIX);
  const keep = (Array.isArray(existing.proxies) ? existing.proxies : [])
    .filter((p) => !own(p) && !(Array.isArray(p.appNames) && p.appNames.some((n) => paths.has(norm(n)))));
  const proxies = [...rules, ...keep];
  if (!proxies.length) proxies.push({ ...PLACEHOLDER });
  return { ...existing, proxies };
}

/** A restart is needed only when a rule is new or different from what the file already holds. Removing a rule never needs one. */
function restartNeeded(existing, rules) {
  const have = new Map((Array.isArray(existing.proxies) ? existing.proxies : []).filter((p) => p && p.id).map((p) => [p.id, canon(p)]));
  return rules.some((r) => have.get(r.id) !== canon(r));
}

function defaultExec(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 20000, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}${stderr || ''}` });
    });
  });
}

const STATES = { 1: 'stopped', 2: 'starting', 3: 'stopping', 4: 'running' };

class ProxiFyreSync {
  constructor({ dir = DEFAULT_DIR, clientsDir, stageDir, resultDir = DEFAULT_RESULT_DIR, backupDir = null, exec = defaultExec, spawnImpl = spawn, fsImpl = fs, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), applyTimeoutMs = APPLY_TIMEOUT_MS } = {}) {
    if (!clientsDir) throw new Error('clientsDir is required');
    if (!stageDir) throw new Error('stageDir is required');
    this.dir = dir; this.clientsDir = clientsDir; this.stageDir = stageDir; this.resultDir = resultDir; this.backupDir = backupDir;
    this.exec = exec; this.spawnImpl = spawnImpl; this.setupRun = null; this.fs = fsImpl; this.sleep = sleep; this.applyTimeoutMs = applyTimeoutMs;
    this.configFile = path.join(dir, 'app-config.json');
    this.chain = Promise.resolve();
  }

  async state() {
    const r = await this.exec('sc.exe', ['query', SERVICE]);
    if (r.code === 1060) throw new ProxiFyreError(`ProxiFyre is not installed on this PC. ${SETUP_HINT}`, 'not-installed');
    const m = /STATE\s*:\s*(\d+)/.exec(r.out);
    if (!m) throw new ProxiFyreError(`Could not read the ProxiFyre service state (sc exit ${r.code}).`, 'service');
    return STATES[m[1]] || 'other';
  }

  readConfig() {
    let text;
    try { text = this.fs.readFileSync(this.configFile, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') throw new ProxiFyreError(`ProxiFyre is not set up on this PC (no ${this.configFile}). ${SETUP_HINT}`, 'not-installed');
      throw new ProxiFyreError(`Cannot read ${this.configFile}: ${e.message}`, 'read');
    }
    let cfg;
    try { cfg = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new ProxiFyreError(`ProxiFyre's app-config.json is not valid JSON (${e.message}). Fix it in ProxiFyreUI first.`, 'config'); }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new ProxiFyreError('ProxiFyre\'s app-config.json is not a JSON object.', 'config');
    return { text, cfg };
  }

  readResult() {
    try { return JSON.parse(this.fs.readFileSync(path.join(this.resultDir, 'result.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
  }

  /** Stages the config, starts the helper task and waits for its answer. The task validates the file again, so nothing here is trusted by it. */
  async apply(configText, { restart, start }) {
    const id = crypto.randomUUID();
    this.fs.mkdirSync(this.stageDir, { recursive: true });
    const pending = path.join(this.stageDir, 'pending.json');
    const request = path.join(this.stageDir, 'request.json');
    this.fs.writeFileSync(pending, configText);
    this.fs.writeFileSync(request, JSON.stringify({ id, restart: !!restart, start: !!start }));
    try {
      const r = await this.exec('schtasks.exe', ['/run', '/tn', TASK]);
      if (r.code !== 0) {
        const denied = /denied|0x5\b/i.test(r.out);
        throw new ProxiFyreError(denied ? `Windows refused to start the ProxiFyre helper task. ${SETUP_HINT}` : `The ProxiFyre helper task is not installed. ${SETUP_HINT}`, 'no-task');
      }
      const end = Date.now() + this.applyTimeoutMs;
      for (;;) {
        const res = this.readResult();
        if (res && res.id === id) {
          if (!res.ok) throw new ProxiFyreError(`ProxiFyre could not apply the rules: ${res.message}`, 'apply');
          return res;
        }
        if (Date.now() > end) throw new ProxiFyreError('The ProxiFyre helper task did not answer in time.', 'timeout');
        await this.sleep(300);
      }
    } finally {
      for (const f of [pending, request]) { try { this.fs.unlinkSync(f); } catch { /* already gone */ } }
    }
  }

  /** What the UI needs to know: is ProxiFyre installed, configured and running, and is the helper task there. */
  async status() {
    const exists = (f) => { try { this.fs.accessSync(f); return true; } catch { return false; } };
    const installed = exists(path.join(this.dir, 'ProxiFyre.exe'));
    const configured = exists(this.configFile);
    let service = 'missing';
    try { service = await this.state(); } catch (e) { service = e.code === 'not-installed' ? 'missing' : 'unknown'; }
    const task = (await this.exec('schtasks.exe', ['/query', '/tn', TASK])).code === 0;
    let setup = null;
    try { setup = JSON.parse(this.fs.readFileSync(path.join(this.stageDir, 'setup-result.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { /* no setup has run */ }
    return { installed, configured, service, task, ready: installed && configured && task && service === 'running', setupRunning: !!this.setupRun, setup };
  }

  /** Starts the one-time setup script (it asks Windows for administrator rights itself). Returns at once; status() shows the progress. */
  startSetup({ script, data, user }) {
    if (this.setupRun) return;
    const resultFile = path.join(this.stageDir, 'setup-result.json');
    const record = (ok, message) => { try { this.fs.mkdirSync(this.stageDir, { recursive: true }); this.fs.writeFileSync(resultFile, JSON.stringify({ ok, message, at: new Date().toISOString() })); } catch { /* the status then shows no result */ } };
    try { this.fs.unlinkSync(resultFile); } catch { /* none yet */ }
    if (!this.fs.existsSync(script)) { record(false, `The setup script is missing: ${script}`); return; }
    let child;
    try { child = this.spawnImpl('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-User', user, '-Data', data, '-Dir', this.dir, '-Quiet'], { windowsHide: true, stdio: 'ignore' });
    } catch (e) { record(false, `Could not start PowerShell: ${e.message}`); return; }
    this.setupRun = { startedAt: Date.now() };
    const done = (code) => {
      this.setupRun = null;
      // The script writes its own answer. No answer means it never got that far, and the exit code is the only clue left.
      if (!this.fs.existsSync(resultFile)) record(false, `The setup script ended (exit code ${code}) without an answer.`);
    };
    child.on('exit', done);
    child.on('error', (e) => { this.setupRun = null; record(false, `Could not start PowerShell: ${e.message}`); });
  }

  /** Brings the config and the service in line with the accounts. Calls run one after another. */
  sync(accounts, opts = {}) {
    const run = this.chain.then(() => this.syncNow(accounts, opts));
    this.chain = run.catch(() => {});
    return run;
  }

  /** opts.restartOnRemoval: also restart the service when a managed rule was removed, so the running service forgets it too (it only reads its config at start). */
  async syncNow(accounts, opts = {}) {
    const { rules, skipped } = managedRules(accounts, this.clientsDir);
    let read;
    try { read = this.readConfig(); } catch (e) {
      // No accounts with a proxy and no ProxiFyre: nothing to keep in step, and no reason to complain.
      if (e.code === 'not-installed' && rules.length === 0) return { rules: 0, skipped, fileChanged: false, restarted: false, running: false };
      throw e;
    }
    const { text: before, cfg } = read;
    const merged = mergeConfig(cfg, rules);
    const fileChanged = canon(merged) !== canon(cfg);
    const keep = new Set(rules.map((r) => r.id));
    const removed = (cfg.proxies || []).filter((p) => p && typeof p.id === 'string' && p.id.startsWith(ID_PREFIX) && p.id !== PLACEHOLDER.id && !keep.has(p.id));
    const needRestart = restartNeeded(cfg, rules) || (!!opts.restartOnRemoval && removed.length > 0);
    const state = await this.state();
    if (rules.length === 0 && !fileChanged) return { rules: 0, skipped, fileChanged, restarted: false, running: state === 'running' };
    if (!fileChanged && state === 'running') return { rules: rules.length, skipped, fileChanged, restarted: false, running: true };
    if (fileChanged && this.backupDir) {
      try { this.fs.mkdirSync(this.backupDir, { recursive: true }); this.fs.writeFileSync(path.join(this.backupDir, 'app-config.before-manager.json'), before); } catch { /* a backup that cannot be written must not block the sync */ }
    }
    await this.apply(`${JSON.stringify(merged, null, 2)}\n`, { restart: needRestart, start: rules.length > 0 });
    const after = rules.length > 0 ? await this.state() : state;
    if (rules.length > 0 && after !== 'running') throw new ProxiFyreError(`The ProxiFyre service is ${after} after applying the rules.`, 'service');
    return { rules: rules.length, skipped, fileChanged, restarted: needRestart, running: after === 'running' };
  }

  /** Launch gate: the account's rule must be in the file and the service running, or the client would connect directly. */
  async ensureFor(acc, accounts) {
    const res = await this.sync(accounts);
    const want = ID_PREFIX + proxyClientTag(acc);
    const have = (this.readConfig().cfg.proxies || []).some((p) => p && p.id === want);
    if (!have) {
      const why = res.skipped.find((s) => s.name === (acc.alias || acc.username || String(acc.userId || acc.id)));
      throw new ProxiFyreError(`No ProxiFyre rule for this account${why ? `: ${why.reason}` : ''}.`, 'no-rule');
    }
    if ((await this.state()) !== 'running') throw new ProxiFyreError('The ProxiFyre service is not running.', 'service');
    return res;
  }
}

module.exports = { PLACEHOLDER, ProxiFyreSync, ProxiFyreError, managedRules, mergeConfig, restartNeeded, canon, SERVICE, TASK, DEFAULT_DIR, DEFAULT_RESULT_DIR, ID_PREFIX, SETUP_HINT };
