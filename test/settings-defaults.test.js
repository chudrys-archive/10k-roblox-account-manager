'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iram-set-'));
process.env.IRAM_DATA_DIR = dir;

const test = require('node:test');
const assert = require('node:assert');
const { Settings, DEFAULTS } = require('../src/settings');

const FILE = path.join(dir, 'settings.json');

test('an install saved before the safe defaults gets them once, and keeps everything else', () => {
  fs.writeFileSync(FILE, JSON.stringify({
    antiAfk: { enabled: true, intervalMin: 12 },
    watchdog: { killHungAfterSec: 120, restartEveryMin: 30 },
    fastProfile: 'lowest', fpsCap: 60, customFFlags: '{"DFIntX":1}', clientPriority: 'Idle',
    trimMemoryMin: 5, neverUpdateRoblox: true, onAlreadyRunning: 'replace',
    alerts: { webhook: 'https://discord.com/api/webhooks/1/abc' }, favorites: [{ name: 'keep me', input: 'x' }],
  }));
  const s = new Settings();
  const d = s.get();
  assert.equal(d.antiAfk.enabled, false);
  assert.equal(d.antiAfk.intervalMin, 12, 'other anti-AFK values are kept');
  assert.equal(d.watchdog.killHungAfterSec, 180); // Auto reconnect brings back a client frozen for 3 minutes (9.2.4)
  assert.equal(d.watchdog.restartEveryMin, 0);
  assert.equal(d.fastProfile, 'off');
  assert.equal(d.fpsCap, 0);
  assert.equal(d.customFFlags, '');
  assert.equal(d.clientPriority, 'Normal');
  assert.equal(d.trimMemoryMin, 0);
  assert.equal(d.neverUpdateRoblox, false);
  assert.equal(d.onAlreadyRunning, 'skip');
  assert.equal(d.alerts.webhook, 'https://discord.com/api/webhooks/1/abc', 'alerts are kept');
  assert.equal(d.favorites[0].name, 'keep me', 'favorites are kept');
  assert.equal(d.settingsVersion, 5);
  const onDisk = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  assert.equal(onDisk.settingsVersion, 5, 'migration is written to disk');
  assert.equal(DEFAULTS.antiAfk.enabled, false, 'DEFAULTS is not mutated by the migration');
});

test('an install already on the current version keeps the choices the user made', () => {
  fs.writeFileSync(FILE, JSON.stringify({ settingsVersion: 4, antiAfk: { enabled: true }, fastProfile: 'low' }));
  const d = new Settings().get();
  assert.equal(d.antiAfk.enabled, true);
  assert.equal(d.fastProfile, 'low');
});

test('a fresh install starts on the safe defaults', () => {
  fs.rmSync(FILE, { force: true });
  const d = new Settings().get();
  assert.equal(d.antiAfk.enabled, false);
  assert.equal(d.watchdog.killHungAfterSec, 180); // Auto reconnect brings back a client frozen for 3 minutes (9.2.4)
  assert.equal(d.onAlreadyRunning, 'skip');
  assert.equal(d.settingsVersion, 5);
});

test('a fresh install is set up for several clients plus an executor', () => {
  const d = new Settings().get();
  assert.equal(d.multiInstance, true);
  assert.equal(d.onAlreadyRunning, 'skip');   // replacing would also close an executor running in that client
  assert.equal(d.executor.enabled, true);
  assert.equal(d.executor.openBeforeClients, true);
  assert.equal(d.executor.path, '');          // nothing is guessed: the path is filled in once an executor is seen running
  assert.equal(d.watchdog.killHungAfterSec, 180); // Auto reconnect brings back a client frozen for 3 minutes (9.2.4)
});

test('a fresh install runs clients small, slow and plain for idle use', () => {
  fs.rmSync(FILE, { force: true });
  const d = new Settings().get();
  assert.equal(d.fastProfile, 'lowest');
  assert.equal(d.fpsCap, 15);
  assert.equal(d.graphicsLevel, 1);
  assert.equal(d.windowWidth, 320);
  assert.equal(d.windowHeight, 240);
});

test('a window size below Roblox\'s own minimum is kept, but only down to the manager\'s floor and only as a pair', () => {
  const s = new Settings();
  s.update({ windowWidth: 200, windowHeight: 150 });
  assert.equal(s.get('windowWidth'), 200);
  s.update({ windowWidth: 100, windowHeight: 150 });
  assert.deepEqual([s.get('windowWidth'), s.get('windowHeight')], [0, 0]);
  s.update({ windowWidth: 320, windowHeight: 0 });
  assert.deepEqual([s.get('windowWidth'), s.get('windowHeight')], [0, 0]);
});

test('a fresh install paces launches, sign-ins and relaunches calmly', () => {
  fs.rmSync(FILE, { force: true });
  const d = new Settings().get();
  assert.equal(d.launchDelaySec, 20);
  assert.equal(d.signInGapSec, 180);
  assert.equal(d.watchdog.relaunchDelaySec, 60);
  assert.equal(d.watchdog.maxRelaunchesPerHour, 6);
  assert.equal(d.watchdog.breakerDisconnects, 3);
  assert.equal(d.watchdog.badChecksToRestart, 3);
  assert.equal(d.watchdog.graceSec, 240);
  assert.equal(d.watchdog.disconnectGraceSec, 45);
  assert.equal(d.captchaGuard.enabled, true);
  assert.equal(d.captchaGuard.pauseAll, true);
  assert.equal(d.captchaGuard.autoResumeMin, 0);
  assert.equal(d.watchdog.startOnEnable, false);
  assert.equal(d.antiAfk.enabled, false);
});

test('an install saved on version 2 gets calmer pacing once, and never loses a calmer value of its own', () => {
  fs.writeFileSync(FILE, JSON.stringify({
    settingsVersion: 2, launchDelaySec: 6, signInGapSec: 40,
    watchdog: { relaunchDelaySec: 15, maxRelaunchesPerHour: 15, breakerDisconnects: 4, badChecksToRestart: 2, graceSec: 150, disconnectGraceSec: 25 },
  }));
  let d = new Settings().get();
  assert.equal(d.launchDelaySec, 20);
  assert.equal(d.signInGapSec, 180);
  assert.equal(d.watchdog.relaunchDelaySec, 60);
  assert.equal(d.watchdog.maxRelaunchesPerHour, 6);
  assert.equal(d.watchdog.breakerDisconnects, 3);
  assert.equal(d.watchdog.badChecksToRestart, 3);
  assert.equal(d.watchdog.graceSec, 240);
  assert.equal(d.watchdog.disconnectGraceSec, 45);
  assert.equal(d.settingsVersion, 5);
  fs.writeFileSync(FILE, JSON.stringify({
    settingsVersion: 2, launchDelaySec: 45, signInGapSec: 300,
    watchdog: { relaunchDelaySec: 120, maxRelaunchesPerHour: 3, breakerDisconnects: 2 },
  }));
  d = new Settings().get();
  assert.equal(d.launchDelaySec, 45);
  assert.equal(d.signInGapSec, 300);
  assert.equal(d.watchdog.relaunchDelaySec, 120);
  assert.equal(d.watchdog.maxRelaunchesPerHour, 3);
  assert.equal(d.watchdog.breakerDisconnects, 2);
});

test('an install saved on version 3 keeps reconnecting, with nothing that restarts running clients', () => {
  fs.writeFileSync(FILE, JSON.stringify({
    settingsVersion: 3,
    watchdog: { enabled: true, rejoin: true, restartOnCrash: false, resumeAfterRestart: true, presenceCheck: true, noJoinRestartMin: 10, restartEveryMin: 60, killHungAfterSec: 30 },
  }));
  const w = new Settings().get().watchdog;
  assert.equal(w.rejoin, true, 'Auto reconnect is one switch (9.1)');
  assert.equal(w.resumeAfterRestart, false);
  assert.equal(w.presenceCheck, false);
  assert.equal(w.noJoinRestartMin, 0);
  assert.equal(w.restartEveryMin, 0);
  assert.equal(w.killHungAfterSec, 180);
  assert.equal(w.restartOnCrash, true, 'a closed client is still relaunched');
  assert.equal(w.enabled, true);
});

test('a fresh install does not resume clients or watch presence', () => {
  fs.rmSync(FILE, { force: true });
  const w = new Settings().get().watchdog;
  assert.equal(w.resumeAfterRestart, false);
  assert.equal(w.presenceCheck, false);
});
