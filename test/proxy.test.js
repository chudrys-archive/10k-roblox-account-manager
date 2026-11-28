'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { parseProxy, formatProxy, maskProxy, openTunnel, proxiedFetch } = require('../src/proxy');

const KEY = fs.readFileSync(path.join(__dirname, 'fixtures', 'localhost-key.pem'));
const CERT = fs.readFileSync(path.join(__dirname, 'fixtures', 'localhost-cert.pem'));

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

/** A SOCKS5 proxy that records what it was asked and relays to `targets[host]` (a local port). */
function socksServer({ user, pass, targets, seen }) {
  return net.createServer((c) => {
    c.once('data', (greet) => {
      const wantsAuth = !!user;
      if (greet[0] !== 5) return c.destroy();
      if (wantsAuth) {
        if (!greet.includes(2)) { c.write(Buffer.from([5, 0xff])); return c.end(); }
        c.write(Buffer.from([5, 2]));
        c.once('data', (a) => {
          const ul = a[1]; const u = a.subarray(2, 2 + ul).toString(); const pl = a[2 + ul]; const p = a.subarray(3 + ul, 3 + ul + pl).toString();
          if (u !== user || p !== pass) { c.write(Buffer.from([1, 1])); return c.end(); }
          c.write(Buffer.from([1, 0]));
          request();
        });
      } else { c.write(Buffer.from([5, 0])); request(); }
    });
    function request() {
      c.once('data', (q) => {
        const hl = q[4]; const host = q.subarray(5, 5 + hl).toString(); const port = q.readUInt16BE(5 + hl);
        seen.push({ atyp: q[3], host, port });
        const t = targets[host];
        if (!t) { c.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])); return c.end(); }
        const up = net.connect(t, '127.0.0.1', () => {
          c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
          c.pipe(up); up.pipe(c);
        });
        up.on('error', () => c.destroy());
      });
    }
  });
}

function connectServer({ user, pass, targets, seen }) {
  return net.createServer((c) => {
    let buf = '';
    c.on('data', function onData(d) {
      buf += d.toString('latin1');
      const i = buf.indexOf('\r\n\r\n');
      if (i < 0) return;
      c.removeListener('data', onData);
      const head = buf.slice(0, i);
      const m = /^CONNECT ([^ :]+):(\d+) HTTP/.exec(head);
      seen.push({ line: head.split('\r\n')[0], auth: /Proxy-Authorization: Basic (.+)/i.exec(head)?.[1] });
      if (user && Buffer.from((/Proxy-Authorization: Basic (.+)/i.exec(head) || [])[1] || '', 'base64').toString() !== `${user}:${pass}`) {
        c.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); return c.end();
      }
      const t = m && targets[m[1]];
      if (!t) { c.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return c.end(); }
      const up = net.connect(t, '127.0.0.1', () => { c.write('HTTP/1.1 200 Connection established\r\n\r\n'); c.pipe(up); up.pipe(c); });
      up.on('error', () => c.destroy());
    });
  });
}

test('parseProxy: accepted forms, defaults and rejections', () => {
  assert.deepStrictEqual(parseProxy('socks5://u:p%40ss@1.2.3.4:1081'), { scheme: 'socks5', host: '1.2.3.4', port: 1081, user: 'u', pass: 'p@ss' });
  assert.deepStrictEqual(parseProxy('socks5h://example.com'), { scheme: 'socks5', host: 'example.com', port: 1080, user: '', pass: '' });
  assert.deepStrictEqual(parseProxy('http://h:8080'), { scheme: 'http', host: 'h', port: 8080, user: '', pass: '' });
  assert.deepStrictEqual(parseProxy('h:3128'), { scheme: 'http', host: 'h', port: 3128, user: '', pass: '' });
  assert.deepStrictEqual(parseProxy('h:3128:bob:secret'), { scheme: 'http', host: 'h', port: 3128, user: 'bob', pass: 'secret' });
  for (const bad of ['', '   ', 'ftp://h:1', 'socks5://:80', 'h:99999', 'h:0', 'h:abc', 'a:b:c', 'socks4://h:1']) assert.throws(() => parseProxy(bad), `rejects ${JSON.stringify(bad)}`);
});

test('formatProxy round-trips, and maskProxy never shows the login', () => {
  const p = parseProxy('socks5://us er:p@ss@host:1080'.replace('us er', 'user'));
  assert.deepStrictEqual(parseProxy(formatProxy(p)), p);
  const m = maskProxy('socks5://user:secret@host:1080');
  assert.deepStrictEqual(m, { text: 'socks5://host:1080', hasAuth: true });
  assert.ok(!JSON.stringify(m).includes('secret') && !JSON.stringify(m).includes('user'));
  assert.deepStrictEqual(maskProxy('nonsense:::'), { text: '', hasAuth: false });
});

test('openTunnel over SOCKS5: asks the proxy to resolve the name, authenticates, and carries bytes', async () => {
  const echo = net.createServer((c) => c.on('data', (d) => c.write(Buffer.concat([Buffer.from('echo:'), d]))));
  const echoPort = await listen(echo);
  const seen = [];
  const proxy = socksServer({ user: 'u', pass: 'p', targets: { 'target.test': echoPort }, seen });
  const pp = await listen(proxy);
  try {
    const s = await openTunnel(`socks5://u:p@127.0.0.1:${pp}`, 'target.test', 443);
    const got = await new Promise((r) => { s.once('data', r); s.write('hi'); });
    assert.strictEqual(got.toString(), 'echo:hi');
    assert.deepStrictEqual(seen[0], { atyp: 3, host: 'target.test', port: 443 }, 'domain type, so no local DNS lookup');
    s.destroy();
    await assert.rejects(openTunnel(`socks5://u:wrong@127.0.0.1:${pp}`, 'target.test', 443), /user name or password/);
    await assert.rejects(openTunnel(`socks5://127.0.0.1:${pp}`, 'target.test', 443), /login methods/);
    await assert.rejects(openTunnel(`socks5://u:p@127.0.0.1:${pp}`, 'unknown.test', 443), /refused the connection/);
  } finally { proxy.close(); echo.close(); }
});

test('openTunnel over HTTP CONNECT: sends Basic auth, maps 407 and 502', async () => {
  const echo = net.createServer((c) => c.on('data', (d) => c.write(d)));
  const echoPort = await listen(echo);
  const seen = [];
  const proxy = connectServer({ user: 'a', pass: 'b', targets: { 'target.test': echoPort }, seen });
  const pp = await listen(proxy);
  try {
    const s = await openTunnel(`http://a:b@127.0.0.1:${pp}`, 'target.test', 443);
    const got = await new Promise((r) => { s.once('data', r); s.write('ping'); });
    assert.strictEqual(got.toString(), 'ping');
    assert.strictEqual(seen[0].line, 'CONNECT target.test:443 HTTP/1.1');
    s.destroy();
    await assert.rejects(openTunnel(`http://a:zzz@127.0.0.1:${pp}`, 'target.test', 443), /user name or password/);
    await assert.rejects(openTunnel(`http://a:b@127.0.0.1:${pp}`, 'nope.test', 443), /HTTP 502/);
  } finally { proxy.close(); echo.close(); }
});

test('openTunnel: a dead proxy is an error, never a direct connection', async () => {
  const dead = net.createServer(); const port = await listen(dead); dead.close();
  await assert.rejects(openTunnel(`socks5://127.0.0.1:${port}`, 'target.test', 443), /could not reach the proxy/);
});

test('proxiedFetch: https request through SOCKS5 returns status, body and every Set-Cookie', async () => {
  const web = https.createServer({ key: KEY, cert: CERT }, (req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.setHeader('Set-Cookie', ['a=1; Path=/', 'b=2; Path=/']);
      res.setHeader('x-csrf-token', 'tok');
      res.statusCode = req.url === '/missing' ? 404 : 200;
      res.end(JSON.stringify({ method: req.method, url: req.url, host: req.headers.host, cookie: req.headers.cookie, enc: req.headers['accept-encoding'] || null, body }));
    });
  });
  const webPort = await listen(web);
  const seen = [];
  const proxy = socksServer({ targets: { 'localhost': webPort }, seen });
  const pp = await listen(proxy);
  try {
    const res = await proxiedFetch(`https://localhost:${webPort}/path?q=1`, { method: 'POST', headers: { Cookie: 'k=v', 'Content-Type': 'application/json' }, body: '{"x":1}' }, `socks5://127.0.0.1:${pp}`, { tlsOptions: { ca: CERT } });
    assert.strictEqual(res.status, 200);
    const j = await res.json();
    assert.deepStrictEqual({ ...j, host: undefined }, { method: 'POST', url: '/path?q=1', host: undefined, cookie: 'k=v', enc: null, body: '{"x":1}' });
    assert.deepStrictEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
    assert.strictEqual(res.headers.get('x-csrf-token'), 'tok');
    const nf = await proxiedFetch(`https://localhost:${webPort}/missing`, {}, `socks5://127.0.0.1:${pp}`, { tlsOptions: { ca: CERT } });
    assert.strictEqual(nf.status, 404);
    assert.ok(seen.length >= 2 && seen.every((s) => s.host === 'localhost'));
  } finally { proxy.close(); web.close(); }
});

test('proxiedFetch: plain http URLs and aborted requests are refused', async () => {
  await assert.rejects(proxiedFetch('http://localhost/', {}, 'socks5://127.0.0.1:1'), /https/);
  const ac = new AbortController(); ac.abort();
  await assert.rejects(proxiedFetch('https://localhost/', { signal: ac.signal }, 'socks5://127.0.0.1:1'));
});
