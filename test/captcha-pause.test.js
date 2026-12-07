'use strict';
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const os = require('os');
const path = require('path');
const { Watchdog } = require('../src/watchdog');
const { ScreenCheck, readDialog } = require('../src/screencheck');
const { CaptchaGuard } = require('../src/captchaguard');
const { VERIFY_RE } = require('../src/logwatch');
const { DEFAULTS } = require('../src/settings');

test('Roblox press-and-hold and FunCaptcha screens count as a captcha, not an error dialog', () => {
  assert.equal(readDialog('Press and hold to verify you are human'), 'captcha');
  assert.equal(readDialog('Verify you are human Start Puzzle'), 'captcha');
  assert.equal(readDialog('Disconnected (Error Code: 2)'), 'dialog');
  assert.ok(VERIFY_RE.test('challenge type rostile shown'));
  assert.ok(VERIFY_RE.test('Press & hold'));
});

function build(netText) {
  const w = { ...DEFAULTS.watchdog, enabled: true, rejoin: true, restartOnCrash: true, screenCheckSec: 0, graceSec: 150 };
  const cfg = { watchdog: w, captchaGuard: { enabled: true, pauseAll: true, autoResumeMin: 0 } };
  const settings = { get: (k) => (k ? cfg[k] ?? DEFAULTS[k] : DEFAULTS) };
  const acc = { id: 'a1', userId: 1, username: 'alt1', status: 'valid', keepAlive: { enabled: true, target: { type: 'game', placeId: 5 } } };
  const accounts = { loaded: true, list: [acc], get: () => acc, session: () => ({}), save() {} };
  const launcher = new EventEmitter();
  launcher.pending = new Map();
  launcher.kills = [];
  launcher.instances = new Map([[100, { pid: 100, accountId: 'a1', startedAt: Date.now() - 3600e3, logState: { inGame: true, joinedAt: Date.now() - 600e3 } }]]);
  launcher.byAccount = () => [...launcher.instances.values()];
  launcher.kill = async (pids, why) => { for (const p of pids) launcher.instances.delete(p); launcher.kills.push(why); };
  const guard = new CaptchaGuard({ settings, file: path.join(os.tmpdir(), `guard-${process.pid}-${Math.random()}.json`) });
  const watchdog = new Watchdog({ launcher, accounts, settings, guard, alerts: { send() {} } });
  watchdog.on('captcha', (a, inst, where) => guard.trip(a, where, inst.pid));
  watchdog.on('captcha-solved', () => guard.resume('solved'));
  const net = { text: netText };
  const shots = [];
  const sc = new ScreenCheck({ launcher, accounts, settings, watchdog, run: async () => shots.shift() || [], netstat: async () => net.text });
  return { sc, launcher, guard, net, shots };
}

const OFF = '  UDP    127.0.0.1:1    *:*    100';
const ON = '  UDP    0.0.0.0:5    128.116.1.1:55000    100';

test('a client with a log and no connection is looked at, and reconnected only when its window shows an error dialog', async () => {
  const t0 = Date.now();
  const quiet = build(OFF);
  for (let i = 0; i < 5; i++) await quiet.sc.runOnce(t0 + i * 60e3);
  assert.equal(quiet.launcher.kills.length, 0, 'in game on a server Roblox reaches without a connected socket: left alone');
  const { sc, launcher, shots } = build(OFF);
  const dlg = [{ pid: 100, ok: true, fp: '00'.repeat(144), text: 'Disconnected (Error Code: 2)' }];
  shots.push(dlg, dlg);
  await sc.runOnce(t0);
  assert.equal(launcher.kills.length, 0);
  const issues = await sc.runOnce(t0 + 60e3);
  assert.equal(issues[0].kind, 'dialog');
  assert.equal(launcher.kills.length, 1);
});

test('a client that never joined yet is left to the no-join rule, and a reported disconnect is left to the log', async () => {
  const t0 = Date.now();
  const a = build(OFF);
  a.launcher.instances.get(100).logState = { inGame: false };
  for (let i = 0; i < 4; i++) await a.sc.runOnce(t0 + i * 60e3);
  assert.equal(a.launcher.kills.length, 0);
  const b = build(OFF);
  b.launcher.instances.get(100).logState = { inGame: false, joinedAt: t0 - 600e3, disconnectedAt: t0 - 5e3 };
  for (let i = 0; i < 4; i++) await b.sc.runOnce(t0 + i * 60e3);
  assert.equal(b.launcher.kills.length, 0);
});

test('a captcha on screen pauses everything and is never restarted, then resumes once the client is back in a server', async () => {
  const t0 = Date.now();
  const { sc, launcher, guard, net, shots } = build(OFF);
  shots.push([{ pid: 100, ok: true, fp: '00'.repeat(144), text: 'Press and hold' }]);
  const issues = await sc.runOnce(t0);
  assert.equal(issues[0].kind, 'captcha');
  assert.ok(guard.paused);
  assert.equal(guard.state.pid, 100);
  for (let i = 1; i <= 5; i++) await sc.runOnce(t0 + i * 60e3);
  assert.equal(launcher.kills.length, 0, 'the window with the captcha stays open');
  net.text = ON;
  await sc.runOnce(t0 + 6 * 60e3);
  assert.ok(!guard.paused, 'solved: automation runs again');
  assert.ok(!launcher.instances.get(100).challenge);
});

test('signed in elsewhere rests the account and keeps auto reconnect on', async () => {
  const { launcher } = build(OFF);
  const w = { ...DEFAULTS.watchdog, enabled: true, rejoin: true, restartOnCrash: true, disconnectGraceSec: 5 };
  const settings = { get: (k) => (k === 'watchdog' ? w : k ? DEFAULTS[k] : DEFAULTS) };
  const acc = { id: 'a1', userId: 1, username: 'alt1', status: 'valid', keepAlive: { enabled: true, target: { type: 'game', placeId: 5 } } };
  const accounts = { loaded: true, list: [acc], get: () => acc, session: () => ({}), save() {}, validate: async () => {} };
  launcher.instances.get(100).logState = { inGame: false, joinedAt: Date.now() - 600e3, disconnectedAt: Date.now() - 60e3, code: 273, reason: 'same account' };
  const wd = new Watchdog({ launcher, accounts, settings, alerts: { send() {} } });
  await wd.tick();
  assert.equal(acc.keepAlive.enabled, true);
  assert.deepEqual(launcher.kills, ['signed in elsewhere']);
  const s = wd.st('a1');
  assert.equal(s.status, 'waiting');
  assert.ok(s.nextAttemptAt > Date.now() + 20 * 60e3);
});
