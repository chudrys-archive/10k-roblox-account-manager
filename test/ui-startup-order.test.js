'use strict';
// app.js calls showTab() while it is still loading. Any top-level let/const that showTab
// reads must be declared above that first call, or the page stops with a ReferenceError (9.2.9).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('showTab only reads variables declared before its first call at load', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const lines = src.split('\n');
  const start = lines.findIndex((l) => l.startsWith('function showTab('));
  assert.ok(start >= 0, 'showTab not found');
  let end = start + 1; while (end < lines.length && lines[end] !== '}') end++;
  const body = lines.slice(start + 1, end).join('\n');
  const firstCall = lines.findIndex((l, i) => i > end && /^showTab\(/.test(l));
  assert.ok(firstCall > 0, 'top-level showTab call not found');
  const late = [];
  lines.forEach((l, i) => {
    const m = l.match(/^(?:let|const)\s+([A-Za-z_$][\w$]*)/);
    if (m && i > firstCall && new RegExp(`\\b${m[1].replace('$', '\\$')}\\b`).test(body)) late.push(`${m[1]} (line ${i + 1})`);
  });
  // srvPlaceId is only read once state has arrived (guarded by S), after the whole script ran.
  assert.deepStrictEqual(late.filter((x) => !x.startsWith('srvPlaceId')), []);
});
