'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ProxiFyreSync, managedRules, mergeConfig, restartNeeded } = require('../src/proxifyre');

const CLIENTS = path.join('C:', 'data', 'proxy-clients');
const acc = (username, proxy, extra = {}) => ({ id: `id-${username}`, userId: 1, username, proxy, ...extra });
const S5 = (u) => `socks5://${u}:p%40ss@203.0.113.10:53580`;
const BASE = { logLevel: 'Info', bypassLan: false, proxies: [], excludes: [], dns: { mode: 'Direct' } };

/** A fake machine: sc.exe reports the service state, schtasks.exe plays the helper task (reads the staged files, swaps the config, restarts the "service"). */
function setup(initial, { state = 'running', noTask = false, denied = false, taskFails = '', silent = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iram-pfy-'));
  const dir = path.join(root, 'ProxiFyre'); const stageDir = path.join(root, 'stage'); const resultDir = path.join(root, 'result');
  fs.mkdirSync(dir); fs.mkdirSync(resultDir);
  const file = path.join(dir, 'app-config.json');
  if (initial) fs.writeFileSync(file, JSON.stringify(initial, null, 2));
  const m = { state, calls: [], restarts: 0, starts: 0 };
  const exec = async (cmd, args) => {
    m.calls.push(`${cmd} ${args[0]}`);
    if (cmd === 'sc.exe') return { code: 0, out: `STATE              : ${{ stopped: 1, running: 4 }[m.state]}  ${m.state.toUpperCase()}` };
    if (noTask) return { code: 1, out: 'ERROR: The system cannot find the file specified.' };
    if (denied) return { code: 1, out: 'ERROR: Access is denied.' };
    const req = JSON.parse(fs.readFileSync(path.join(stageDir, 'request.json'), 'utf8'));
    const write = (ok, message) => fs.writeFileSync(path.join(resultDir, 'result.json'), JSON.stringify({ id: req.id, ok, message }));
    if (silent) return { code: 0, out: '' };
    if (taskFails) { write(false, taskFails); return { code: 0, out: '' }; }
    fs.writeFileSync(file, fs.readFileSync(path.join(stageDir, 'pending.json'), 'utf8'));
    if (req.restart) { m.restarts++; m.state = 'running'; } else if (req.start && m.state !== 'running') { m.starts++; m.state = 'running'; }
    write(true, 'applied');
    return { code: 0, out: '' };
  };
  const sync = new ProxiFyreSync({ dir, clientsDir: CLIENTS, stageDir, resultDir, backupDir: path.join(root, 'bak'), exec, sleep: async () => {}, applyTimeoutMs: 50 });
  return { root, file, stageDir, m, sync, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('managedRules: one SOCKS5 rule per proxied account, HTTP ones reported', () => {
  const { rules, skipped } = managedRules([acc('beta', S5('u2')), acc('alpha', S5('u1')), acc('web', 'http://1.2.3.4:80'), acc('none', '')], CLIENTS);
  assert.deepStrictEqual(rules.map((r) => r.id), ['iram-alpha', 'iram-beta']);
  const r = rules[0];
  assert.strictEqual(r.socks5ProxyEndpoint, '203.0.113.10:53580');
  assert.strictEqual(r.username, 'u1'); assert.strictEqual(r.password, 'p@ss');
  assert.deepStrictEqual(r.appNames, [path.join(CLIENTS, 'alpha', 'RobloxPlayerBeta.exe')]);
  assert.deepStrictEqual(r.supportedProtocols, ['TCP', 'UDP']);
  assert.deepStrictEqual(r.supportedAddressFamilies, ['IPv4']);
  assert.strictEqual(skipped.length, 1); assert.strictEqual(skipped[0].name, 'web');
});

test('mergeConfig keeps the user\'s settings and own rules, and drops a hand-made rule for the same program', () => {
  const { rules } = managedRules([acc('alpha', S5('u1'))], CLIENTS);
  const mine = { id: 'primary', appNames: [path.join(CLIENTS, 'ALPHA', 'robloxplayerbeta.exe')], socks5ProxyEndpoint: '1.1.1.1:1' };
  const other = { id: 'chrome', appNames: ['chrome'], socks5ProxyEndpoint: '2.2.2.2:2' };
  const m = mergeConfig({ ...BASE, proxies: [other, mine] }, rules);
  assert.deepStrictEqual(m.proxies.map((p) => p.id), ['iram-alpha', 'chrome']);
  assert.strictEqual(m.logLevel, 'Info'); assert.deepStrictEqual(m.dns, { mode: 'Direct' });
});

test('restartNeeded: new or changed rule yes, identical or removed no', () => {
  const { rules } = managedRules([acc('alpha', S5('u1'))], CLIENTS);
  assert.strictEqual(restartNeeded(BASE, rules), true);
  assert.strictEqual(restartNeeded(mergeConfig(BASE, rules), rules), false);
  assert.strictEqual(restartNeeded(mergeConfig(BASE, rules), []), false);
  const changed = managedRules([acc('alpha', S5('other'))], CLIENTS).rules;
  assert.strictEqual(restartNeeded(mergeConfig(BASE, rules), changed), true);
});

test('sync: the first sync stages the config, the task swaps it in and restarts; the second does nothing', async () => {
  const t = setup(BASE);
  const accounts = [acc('alpha', S5('u1'))];
  const r1 = await t.sync.sync(accounts);
  assert.strictEqual(r1.fileChanged, true); assert.strictEqual(r1.restarted, true); assert.strictEqual(t.m.restarts, 1);
  assert.deepStrictEqual(t.read().proxies.map((p) => p.id), ['iram-alpha']);
  assert.ok(fs.existsSync(path.join(t.root, 'bak', 'app-config.before-manager.json')));
  assert.deepStrictEqual(fs.readdirSync(t.stageDir), [], 'the staged credentials are removed again');
  t.m.calls.length = 0;
  const r2 = await t.sync.sync(accounts);
  assert.strictEqual(r2.fileChanged, false); assert.strictEqual(r2.restarted, false);
  assert.ok(!t.m.calls.some((c) => c.startsWith('schtasks')));
});

test('sync: a changed proxy restarts, a removed one only rewrites the file', async () => {
  const t = setup(BASE);
  await t.sync.sync([acc('alpha', S5('u1')), acc('beta', S5('u2'))]);
  const r = await t.sync.sync([acc('alpha', S5('u1')), acc('beta', S5('changed'))]);
  assert.strictEqual(r.restarted, true); assert.strictEqual(t.m.restarts, 2);
  const r2 = await t.sync.sync([acc('alpha', S5('u1'))]);
  assert.strictEqual(r2.fileChanged, true); assert.strictEqual(r2.restarted, false); assert.strictEqual(t.m.restarts, 2);
  assert.deepStrictEqual(t.read().proxies.map((p) => p.id), ['iram-alpha']);
});

test('sync: a stopped service with an unchanged config is started through the task, not restarted', async () => {
  const t = setup(BASE);
  const accounts = [acc('alpha', S5('u1'))];
  await t.sync.sync(accounts);
  t.m.state = 'stopped';
  const r = await t.sync.sync(accounts);
  assert.strictEqual(r.restarted, false); assert.strictEqual(t.m.state, 'running'); assert.strictEqual(t.m.starts, 1);
});

test('sync: a missing helper task is reported with the setup hint', async () => {
  const t = setup(BASE, { noTask: true });
  await assert.rejects(t.sync.sync([acc('alpha', S5('u1'))]), (e) => e.code === 'no-task' && /proxifyre-access\.ps1/.test(e.message));
  assert.deepStrictEqual(t.read().proxies, [], 'the manager never edits the config itself');
});

test('sync: Windows refusing to start the task is reported as such', async () => {
  const t = setup(BASE, { denied: true });
  await assert.rejects(t.sync.sync([acc('alpha', S5('u1'))]), (e) => e.code === 'no-task' && /refused/.test(e.message));
});

test('sync: a failure reported by the task is passed on', async () => {
  const t = setup(BASE, { taskFails: 'a rule has a bad protocol' });
  await assert.rejects(t.sync.sync([acc('alpha', S5('u1'))]), (e) => e.code === 'apply' && /bad protocol/.test(e.message));
  assert.deepStrictEqual(fs.readdirSync(t.stageDir), []);
});

test('sync: a task that never answers times out', async () => {
  const t = setup(BASE, { silent: true });
  await assert.rejects(t.sync.sync([acc('alpha', S5('u1'))]), (e) => e.code === 'timeout');
});

test('sync: an old result from an earlier request is not taken for the answer', async () => {
  const t = setup(BASE, { silent: true });
  fs.writeFileSync(path.join(t.root, 'result', 'result.json'), JSON.stringify({ id: 'old', ok: true, message: 'applied' }));
  await assert.rejects(t.sync.sync([acc('alpha', S5('u1'))]), (e) => e.code === 'timeout');
});

test('sync: no proxied account and no ProxiFyre is a quiet no-op', async () => {
  const t = setup(null);
  const r = await t.sync.sync([acc('plain', '')]);
  assert.strictEqual(r.rules, 0); assert.strictEqual(t.m.calls.length, 0);
});

test('sync: a proxied account without ProxiFyre installed is an error', async () => {
  const t = setup(null);
  await assert.rejects(t.sync.sync([acc('alpha', S5('u1'))]), (e) => e.code === 'not-installed');
});

test('ensureFor: passes for a SOCKS5 account, refuses an HTTP one (it would connect directly)', async () => {
  const t = setup(BASE);
  const a = acc('alpha', S5('u1')); const w = acc('web', 'http://1.2.3.4:80');
  await t.sync.ensureFor(a, [a, w]);
  await assert.rejects(t.sync.ensureFor(w, [a, w]), (e) => e.code === 'no-rule' && /HTTP/.test(e.message));
});
