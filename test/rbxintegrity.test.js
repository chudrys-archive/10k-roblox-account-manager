'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { foreignFiles, checkClient } = require('../src/rbxintegrity');
const { preflight } = require('../src/preflight');

const fakeFs = (names) => ({ readdirSync: () => names });

test('a clean Roblox folder has no foreign files', () => {
  assert.deepStrictEqual(foreignFiles('x', fakeFs(['RobloxPlayerBeta.exe', 'RobloxPlayerBeta.dll', 'WebView2Loader.dll', 'RobloxCrashHandler.exe', 'AppSettings.xml', 'content'])), []);
});

test('a swapped-in loader DLL and the renamed original are reported', () => {
  const names = ['RobloxPlayerBeta.exe', 'RobloxPlayerBeta.dll', 'RobloxPlayerBeta_old.dll', 'Madium.dll', 'Madium.version', 'WebView2Loader.dll'];
  assert.deepStrictEqual(foreignFiles('x', fakeFs(names)), ['RobloxPlayerBeta_old.dll', 'Madium.dll']);
});

test('an unreadable folder or no client is not an error', () => {
  assert.deepStrictEqual(foreignFiles('x', { readdirSync: () => { throw new Error('nope'); } }), []);
  assert.deepStrictEqual(checkClient(null), []);
});

test('preflight flags a modified Roblox folder as an error', () => {
  const list = preflight({ settings: {}, facts: { roblox: { path: 'C:\\r\\RobloxPlayerBeta.exe' }, modified: ['Madium.dll'] } });
  assert.strictEqual(list[0].id, 'roblox-modified');
  assert.strictEqual(list[0].level, 'error');
  assert.match(list[0].text, /Madium\.dll/);
});
