'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseQuickSet } = require('../public/quickset');

const rows = [
  { id: 'fps', t: 'FPS cap', c: 'togglenum', k: 'fpsCap', on: 30, unit: 'FPS', opts: { min: 1, max: 240 } },
  { id: 'trim', t: 'Trim memory every', c: 'togglenum', k: 'trimMemoryMin', on: 10, unit: 'min', opts: { min: 0.5, max: 120 } },
  { id: 'rejoin', t: 'Auto-rejoin', c: 'toggle', k: 'watchdog.rejoin' },
  { id: 'delay', t: 'Launch delay', c: 'num', k: 'launchDelaySec', unit: 's', opts: { min: 0, max: 120 } },
  { id: 'texture', t: 'Texture quality', c: 'select', k: 'gfx.texture', opts: [['default', 'Roblox default'], ['lowest', 'Lowest'], ['low', 'Low']] },
  { id: 'args', t: 'Launch arguments', c: 'text', k: 'launchArgs' },
  { id: 'diag', t: 'Diagnostics', c: 'custom' },
];

test('numbers, on/off and choices are understood', () => {
  let r = parseQuickSet('fps 10', rows); assert.strictEqual(r.row.id, 'fps'); assert.strictEqual(r.value, 10);
  r = parseQuickSet('fps off', rows); assert.strictEqual(r.value, 0);
  r = parseQuickSet('trim 5min', rows); assert.strictEqual(r.value, 5);
  r = parseQuickSet('rejoin off', rows); assert.strictEqual(r.value, false);
  r = parseQuickSet('auto rejoin on', rows); assert.strictEqual(r.value, true);
  r = parseQuickSet('delay=20', rows); assert.strictEqual(r.row.id, 'delay'); assert.strictEqual(r.value, 20);
  r = parseQuickSet('texture low', rows); assert.strictEqual(r.value, 'low');
  r = parseQuickSet('texture lowe', rows); assert.strictEqual(r.value, 'lowest');
});

test('values are kept inside the limits', () => {
  const r = parseQuickSet('fps 9999', rows);
  assert.strictEqual(r.value, 240);
  assert.match(r.show, /limit/);
});

test('bad values say why, and plain searches are not commands', () => {
  assert.ok(parseQuickSet('rejoin maybe', rows).error);
  assert.ok(parseQuickSet('delay soon', rows).error);
  assert.strictEqual(parseQuickSet('fps', rows), null);
  assert.strictEqual(parseQuickSet('nothing here', rows), null);
  assert.strictEqual(parseQuickSet('diagnostics now', rows), null, 'buttons are not set by typing');
});

test('text settings keep spaces', () => {
  const r = parseQuickSet('launch arguments --a b', rows);
  assert.strictEqual(r.row.id, 'args');
  assert.strictEqual(r.value, '--a b');
});

test('a row can read its own values, and the row that understands the value wins', () => {
  const rows2 = [
    { id: 'winstart', t: 'Start with Windows', c: 'toggle', k: 'startWithWindows' },
    { id: 'tiny', t: 'Start clients tiny', al: 'window size small windows', c: 'toggle', set: () => ({}),
      parse: (v) => { const m = /^(\d+)x(\d+)$/.exec(v); return m ? { value: { w: +m[1], h: +m[2] }, show: `${m[1]} × ${m[2]}` } : null; } },
  ];
  let r = parseQuickSet('window 320x240', rows2);
  assert.strictEqual(r.row.id, 'tiny'); assert.deepStrictEqual(r.value, { w: 320, h: 240 });
  r = parseQuickSet('window size 400x300', rows2);
  assert.strictEqual(r.row.id, 'tiny');
  r = parseQuickSet('start with windows on', rows2);
  assert.strictEqual(r.row.id, 'winstart'); assert.strictEqual(r.value, true);
});

test('words people use: "graphics lowest", "msaa off", a row-specific value, "dark mode"', () => {
  const rows3 = [
    { id: 'lowgfx', t: 'Lowest graphics', c: 'toggle', set: (v) => ({ graphicsLevel: v ? 1 : 0 }) },
    { id: 'msaa', t: 'Anti-aliasing (MSAA)', c: 'select', k: 'gfx.msaa', opts: [['default', 'Roblox default'], ['1', 'x1 (off)'], ['2', 'x2']] },
    { id: 'afk', t: 'Anti-AFK', c: 'toggle', k: 'antiAfk.enabled', parse: (v) => (/^\d+$/.test(v) ? { value: +v, show: v } : null) },
    { id: 'theme', t: 'Theme', al: 'dark light mode', c: 'custom', set: () => null,
      parse: (v, name) => { const m = /^(dark|light)$/.exec(v) || (v === 'mode' && /^(dark|light)$/.exec(name)); return m ? { value: m[1], show: m[1] } : null; } },
  ];
  assert.strictEqual(parseQuickSet('graphics lowest', rows3).value, true);
  assert.ok(parseQuickSet('graphics high', rows3).error);
  assert.strictEqual(parseQuickSet('msaa off', rows3).value, '1');
  assert.strictEqual(parseQuickSet('afk 15', rows3).value, 15);
  assert.strictEqual(parseQuickSet('afk off', rows3).value, false);
  assert.strictEqual(parseQuickSet('dark mode', rows3).value, 'dark');
  assert.strictEqual(parseQuickSet('theme light', rows3).value, 'light');
});
