'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iram-lock-'));
process.env.IRAM_DATA_DIR = dir;

const test = require('node:test');
const { after } = test;
const assert = require('node:assert');
const { Settings, DEFAULTS } = require('../src/settings');
const { isLocked, lockSettings, lockKeepAlive, _setLockedForTests } = require('../src/lock');
const { PRESETS, expandPreset, matchPreset } = require('../src/presets');

const FILE = path.join(dir, 'settings.json');

test('the lock is off in this build (9.0 brought Auto-rejoin and Auto-restart back, both off by default)', () => {
  assert.strictEqual(isLocked(), false);
  assert.strictEqual(DEFAULTS.watchdog.enabled, false);
  assert.strictEqual(DEFAULTS.watchdog.rejoin, false);
  assert.strictEqual(DEFAULTS.watchdog.restartOnCrash, false);
});

test('while locked, lockSettings and lockKeepAlive force the switches off and keep everything else', () => {
  _setLockedForTests(true);
  try {
    const d = lockSettings({ watchdog: { enabled: true, startOnEnable: true, resumeAfterRestart: true, tickSec: 9 }, fpsCap: 15 });
    assert.deepStrictEqual(d.watchdog, { enabled: false, startOnEnable: false, resumeAfterRestart: false, tickSec: 9 });
    assert.strictEqual(d.fpsCap, 15);
    const ka = lockKeepAlive({ enabled: true, pausedForVerify: true, target: { type: 'place' } });
    assert.strictEqual(ka.enabled, false);
    assert.strictEqual(ka.pausedForVerify, undefined);
    assert.deepStrictEqual(ka.target, { type: 'place' });
  } finally { _setLockedForTests(false); }
});

test('a saved settings file that has the watchdog on keeps it on, as both recovery switches', () => {
  fs.writeFileSync(FILE, JSON.stringify({ settingsVersion: 3, watchdog: { enabled: true } }));
  const s = new Settings();
  s.update({});
  assert.strictEqual(s.get('watchdog').enabled, true);
});

test('Auto reconnect is one switch: rejoin and relaunch always move together', () => {
  const s = Object.create(Settings.prototype);
  s.data = JSON.parse(JSON.stringify(DEFAULTS));
  s.save = () => {}; s.emit = () => {};
  s.update({ watchdog: { rejoin: true }, cpuCapPct: 3 });
  assert.strictEqual(s.data.watchdog.enabled, true);
  assert.strictEqual(s.data.watchdog.restartOnCrash, true);
  s.update({ watchdog: { restartOnCrash: false } });
  assert.strictEqual(s.data.watchdog.rejoin, false);
  assert.strictEqual(s.data.watchdog.enabled, false);
  s.update({ watchdog: { restartOnCrash: true } });
  assert.strictEqual(s.data.watchdog.rejoin, true);
  s.update({ watchdog: { rejoin: false } });
  assert.strictEqual(s.data.watchdog.enabled, false);
  s.update({ watchdog: { enabled: true } });
  assert.strictEqual(s.data.watchdog.rejoin, true);
  assert.strictEqual(s.data.watchdog.restartOnCrash, true);
  assert.strictEqual(s.data.cpuCapPct, 3);
});

test('the barely-run preset is valid and recognised after it is applied', () => {
  const p = PRESETS.find((x) => x.id === 'barely');
  assert.ok(p);
  const s = Object.create(Settings.prototype);
  s.data = JSON.parse(JSON.stringify(DEFAULTS));
  s.save = () => {}; s.emit = () => {};
  s.update(expandPreset(p.settings));
  assert.strictEqual(s.data.cpuCapPct, 7);
  assert.strictEqual(s.data.workingSetCapMB, 0);
  assert.strictEqual(s.data.cpuCapSpareFront, false);
  assert.strictEqual(s.data.clientPriority, 'BelowNormal');
  assert.strictEqual(s.data.watchdog.enabled, false);
  assert.strictEqual(matchPreset(s.data), 'barely');
});

test('no preset asks for the watchdog or resume-after-restart to be on', () => {
  for (const p of PRESETS) {
    assert.notStrictEqual(p.settings['watchdog.enabled'], true, p.id);
    assert.notStrictEqual(p.settings['watchdog.resumeAfterRestart'], true, p.id);
  }
});

test('a refused sign-in does not relaunch or close anything while the lock is on', async () => {
  _setLockedForTests(true);
  after(() => _setLockedForTests(false));
  const EventEmitter = require('events');
  const { Launcher } = require('../src/launcher');
  const settings = new EventEmitter();
  const cfg = { ...DEFAULTS, multiInstance: false, renameWindows: false };
  settings.get = (k) => (k ? cfg[k] : cfg);
  const list = [{ id: 'acc0', userId: 1, username: 'alt0', status: 'valid', fields: {}, keepAlive: { enabled: false } }];
  const accounts = new EventEmitter();
  Object.assign(accounts, { list, loaded: true, get: (id) => list.find((a) => a.id === id) || null, displayName: (a) => a.username, save() {}, session: () => ({}) });
  const launcher = new Launcher({ helper: { procs: async () => [], call: async () => 0 }, settings, accounts });
  let launches = 0; let kills = 0;
  launcher.launch = async () => { launches++; return { pid: 1 }; };
  launcher.kill = async () => { kills++; return 1; };
  launcher.authRetryDelayMs = 0;
  await launcher.retryAuth({ pid: 5, accountId: 'acc0', target: { type: 'game', placeId: 1, label: 't' } });
  assert.strictEqual(launches, 0);
  assert.strictEqual(kills, 0);
});
