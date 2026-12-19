const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, 'LIQVERGE.html'), 'utf8');

test('contains the three rounded dashboard values', () => {
  for (const value of ['1,029369', '1,096331', '100,865290']) assert.ok(html.includes(value), value);
});

test('contains four queue payment entries', () => {
  assert.equal((html.match(/<article class="payment">/g) || []).length, 4);
});

test('does not load external scripts', () => {
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i);
});
