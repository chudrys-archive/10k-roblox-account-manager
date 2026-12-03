'use strict';
require('../src/lock')._setLockedForTests(false); // these tests exercise keep-alive itself, so the build lock is lifted for this process only
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.IRAM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'iram-proxy-'));

const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { AccountStore } = require('../src/accounts');
const { request } = require('../src/roblox');

function store() {
  const s = new AccountStore({ data: { accounts: [{ id: 'a1', userId: 7, username: 'alt', cookie: 'x'.repeat(120), status: 'valid', keepAlive: { enabled: false } }, { id: 'a2', userId: 8, username: 'other', cookie: 'y'.repeat(120), status: 'valid', keepAlive: { enabled: false } }] }, save() {}, locked: false });
  s.save = () => {};
  s.load();
  return s;
}

test('an account has no proxy until one is set, and the stored form is canonical', () => {
  const s = store();
  assert.strictEqual(s.get('a1').proxy, '');
  assert.strictEqual(s.publicView(s.get('a1')).proxyMasked, null);
  s.update('a1', { proxy: ' h.example:1080:bob:p@ss ' });
  assert.strictEqual(s.get('a1').proxy, 'http://bob:p%40ss@h.example:1080');
  assert.strictEqual(s.get('a2').proxy, '', 'other accounts are untouched');
});

test('the UI view never carries the proxy login', () => {
  const s = store();
  s.update('a1', { proxy: 'socks5://bob:topsecret@10.0.0.5:1080' });
  const view = s.publicView(s.get('a1'));
  assert.deepStrictEqual(view.proxyMasked, { text: 'socks5://10.0.0.5:1080', hasAuth: true });
  const text = JSON.stringify(view);
  assert.ok(!text.includes('topsecret') && !text.includes('bob') && !('proxy' in view));
});

test('an invalid proxy is rejected and leaves the old one in place; an empty one clears it', () => {
  const s = store();
  s.update('a1', { proxy: 'socks5://10.0.0.5:1080' });
  assert.throws(() => s.update('a1', { proxy: 'ftp://nope:1' }));
  assert.strictEqual(s.get('a1').proxy, 'socks5://10.0.0.5:1080');
  s.update('a1', { proxy: '' });
  assert.strictEqual(s.get('a1').proxy, '');
});

test('the API session follows the account: set, change and clear all reach the next request', () => {
  const s = store();
  assert.strictEqual(s.session(s.get('a1')).proxy, '');
  s.update('a1', { proxy: 'socks5://10.0.0.5:1080' });
  assert.strictEqual(s.session(s.get('a1')).proxy, 'socks5://10.0.0.5:1080');
  assert.strictEqual(s.session(s.get('a2')).proxy, '', 'a second account does not share it');
  s.update('a1', { proxy: '' });
  assert.strictEqual(s.session(s.get('a1')).proxy, '');
});

test('a request for a proxied account goes to the proxy and asks it for the Roblox host', async () => {
  const seen = [];
  const proxy = net.createServer((c) => {
    c.once('data', () => {
      c.write(Buffer.from([5, 0]));
      c.once('data', (q) => { const hl = q[4]; seen.push({ host: q.subarray(5, 5 + hl).toString(), port: q.readUInt16BE(5 + hl) }); c.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); c.end(); });
    });
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  try {
    const s = store();
    s.update('a1', { proxy: `socks5://127.0.0.1:${proxy.address().port}` });
    await assert.rejects(request(s.session(s.get('a1')), 'GET', 'https://users.roblox.com/v1/users/authenticated', { retries: 0 }));
    assert.deepStrictEqual(seen[0], { host: 'users.roblox.com', port: 443 });
  } finally { proxy.close(); }
});

test('a dead proxy fails the request; it never falls back to a direct connection', async () => {
  const dead = net.createServer();
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port;
  await new Promise((r) => dead.close(r));
  const s = store();
  s.update('a1', { proxy: `socks5://127.0.0.1:${port}` });
  const session = s.session(s.get('a1'));
  await assert.rejects(request(session, 'GET', 'https://users.roblox.com/v1/users/authenticated', { retries: 0 }), (e) => e.status === 0 && /Network error/.test(e.message));
});
