'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { proxyClientTag, proxyClientPath, ensureProxyClient, EXE } = require('../src/proxyexe');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'iram-pclient-'));
function makeVersion(root, exeText) {
  const v = path.join(root, 'Versions', 'version-abc');
  fs.mkdirSync(path.join(v, 'content', 'fonts'), { recursive: true });
  fs.mkdirSync(path.join(v, 'ClientSettings'), { recursive: true });
  fs.writeFileSync(path.join(v, EXE), exeText);
  fs.writeFileSync(path.join(v, 'ssl.dll'), 'dll');
  fs.writeFileSync(path.join(v, 'content', 'fonts', 'a.ttf'), 'font');
  return v;
}

test('proxyClientTag: account name, safe characters only, fallback to alias then id', () => {
  assert.strictEqual(proxyClientTag({ username: 'Solvik7382914', id: 'x' }), 'Solvik7382914');
  assert.strictEqual(proxyClientTag({ username: 'a b/c\\d..e', id: 'x' }), 'abcde');
  assert.strictEqual(proxyClientTag({ username: '', alias: 'My Alias', id: 'x' }), 'MyAlias');
  assert.strictEqual(proxyClientTag({ username: '###', id: '986031db-7547' }), '986031db-754');
  assert.throws(() => proxyClientTag({ username: '###', id: '' }));
  assert.ok(proxyClientTag({ username: 'a'.repeat(100), id: 'x' }).length <= 40);
});

test('proxyClientPath: the exe keeps its normal name inside the account folder; bad folder names are refused', () => {
  const p = proxyClientPath('C:\\data\\proxy-clients', 'chef');
  assert.strictEqual(path.basename(p), 'RobloxPlayerBeta.exe');
  assert.strictEqual(path.basename(path.dirname(p)), 'chef');
  for (const bad of ['', '..', 'a/b', 'a\\b', 'x'.repeat(41), 'a b']) assert.throws(() => proxyClientPath('C:\\d', bad), /bad client folder name/, bad);
});

test('ensureProxyClient: mirrors the folder tree with hard-linked files and real directories, reuses the result', () => {
  const root = tmp();
  const v = makeVersion(root, 'client v1');
  const base = path.join(root, 'proxy-clients');
  const exe = ensureProxyClient(path.join(v, EXE), 'chef', base);
  assert.strictEqual(path.basename(exe), 'RobloxPlayerBeta.exe');
  assert.notStrictEqual(path.dirname(exe), v, 'runs from its own folder');
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'client v1');
  assert.strictEqual(fs.statSync(exe).ino, fs.statSync(path.join(v, EXE)).ino, 'same file, no second copy');
  assert.strictEqual(fs.readFileSync(path.join(base, 'chef', 'content', 'fonts', 'a.ttf'), 'utf8'), 'font');
  const sub = fs.lstatSync(path.join(base, 'chef', 'content'));
  assert.ok(sub.isDirectory() && !sub.isSymbolicLink(), 'sub-folders are real directories: the client rejects junctions');
  assert.strictEqual(fs.statSync(path.join(base, 'chef', 'content', 'fonts', 'a.ttf')).ino, fs.statSync(path.join(v, 'content', 'fonts', 'a.ttf')).ino, 'files are links, not copies');
  const again = ensureProxyClient(path.join(v, EXE), 'chef', base);
  assert.strictEqual(again, exe);
});

test('ensureProxyClient: a new Roblox build rebuilds the folder and never deletes the real files', () => {
  const root = tmp();
  const v = makeVersion(root, 'client v1');
  const base = path.join(root, 'proxy-clients');
  const exe = ensureProxyClient(path.join(v, EXE), 'chef', base);
  fs.unlinkSync(path.join(v, EXE)); fs.writeFileSync(path.join(v, EXE), 'client v2 (new build, longer)');
  fs.writeFileSync(path.join(v, 'new-file.dll'), 'new');
  ensureProxyClient(path.join(v, EXE), 'chef', base);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'client v2 (new build, longer)');
  assert.strictEqual(fs.readFileSync(path.join(base, 'chef', 'new-file.dll'), 'utf8'), 'new');
  assert.strictEqual(fs.readFileSync(path.join(v, 'content', 'fonts', 'a.ttf'), 'utf8'), 'font', 'real content survives the rebuild');
  assert.ok(fs.existsSync(path.join(v, 'ClientSettings')));
});

test('ensureProxyClient: copies when hard links are refused, and refuses files that are not the client', () => {
  const root = tmp();
  const v = makeVersion(root, 'client');
  const base = path.join(root, 'proxy-clients');
  const noLinks = { ...fs, linkSync() { throw Object.assign(new Error('nope'), { code: 'EPERM' }); } };
  const exe = ensureProxyClient(path.join(v, EXE), 'copy1', base, noLinks);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'client');
  assert.notStrictEqual(fs.statSync(exe).ino, fs.statSync(path.join(v, EXE)).ino);
  fs.writeFileSync(path.join(v, 'other.exe'), 'x');
  assert.throws(() => ensureProxyClient(path.join(v, 'other.exe'), 'chef', base), /not a Roblox client file/);
  assert.throws(() => ensureProxyClient(path.join(v, EXE), '..\\evil', base), /bad client folder name/);
});

test('ensureProxyClient: an older junction layout is replaced without touching the real files', () => {
  const root = tmp();
  const v = makeVersion(root, 'client');
  const base = path.join(root, 'proxy-clients');
  const dest = path.join(base, 'chef');
  fs.mkdirSync(dest, { recursive: true });
  fs.symlinkSync(path.join(v, 'content'), path.join(dest, 'content'), 'junction');
  fs.writeFileSync(path.join(dest, '.source'), 'old layout');
  ensureProxyClient(path.join(v, EXE), 'chef', base);
  const sub = fs.lstatSync(path.join(dest, 'content'));
  assert.ok(sub.isDirectory() && !sub.isSymbolicLink());
  assert.strictEqual(fs.readFileSync(path.join(v, 'content', 'fonts', 'a.ttf'), 'utf8'), 'font', 'the real folder behind the old junction is intact');
});