'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.IRAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'iram-wscap-'));
const test = require('node:test');
const assert = require('node:assert');
const { Launcher } = require('../src/launcher');
const { Settings, DEFAULTS, WS_CAP_FLOOR_MB } = require('../src/settings');

function launcherWith(settings) {
  const l = Object.create(Launcher.prototype);
  const calls = [];
  l.settings = { get: (k) => settings[k] };
  l.instances = new Map();
  l.helper = { call: async (cmd, args) => { calls.push({ cmd, args }); return 1; } };
  return { l, calls };
}

test('working-set ceiling: never set while the client loads, set once it has run 3 minutes', () => {
  const { l, calls } = launcherWith({ workingSetCapMB: 2048, clientPriority: '' });
  const inst = { pid: 7, startedAt: Date.now() - 30e3 };
  l.instances.set(7, inst);
  l.tuneInstance(inst);
  assert.ok(!calls.some((c) => c.args.wsMaxMB > 0), 'no ceiling 30 s after launch');
  inst.startedAt = Date.now() - 4 * 60e3;
  l.tuneInstance(inst);
  assert.strictEqual(calls.at(-1).args.wsMaxMB, 2048);
});

test('working-set ceiling: values under the floor are raised, on save and on load', () => {
  const s = Object.create(Settings.prototype);
  s.data = JSON.parse(JSON.stringify(DEFAULTS));
  s.save = () => {}; s.emit = () => {};
  s.update({ workingSetCapMB: 800 });
  assert.strictEqual(s.data.workingSetCapMB, WS_CAP_FLOOR_MB);
  s.update({ workingSetCapMB: 0 });
  assert.strictEqual(s.data.workingSetCapMB, 0);
  fs.writeFileSync(path.join(process.env.IRAM_DATA_DIR, 'settings.json'), JSON.stringify({ settingsVersion: 3, workingSetCapMB: 800 }));
  assert.strictEqual(new Settings().data.workingSetCapMB, WS_CAP_FLOOR_MB);
});
