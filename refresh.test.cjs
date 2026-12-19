'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { refresh } = require('./refresh.cjs');
const { scan, json } = require('./scan.cjs');
const { fixture, fixtureHash } = require('./scan-fixture.cjs');
const now = new Date('2026-12-19T12:00:00.000Z');
async function validReport() {
  const report = JSON.parse(json(await scan(fixture(), 100, fixtureHash)));
  report.block.utc = now.toISOString();
  report.observedUtc = now.toISOString();
  return { verification: 'MATCH', observedUtc: now.toISOString(), attempts: [
    { endpoint: 'https://rpc-a.example', report: structuredClone(report) },
    { endpoint: 'https://rpc-b.example', report: structuredClone(report) },
  ] };
}
function setup() {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'liqverge-refresh-'));
  fs.writeFileSync(path.join(outputDir, 'LIQVERGE.html'), 'last good dashboard');
  return outputDir;
}
async function run(input, buildDashboard = async () => '<html>fresh</html>') {
  const outputDir = setup();
  return { outputDir, result: await refresh({ scan: async () => input, now: () => now, outputDir, buildDashboard }) };
}
test('successful refresh writes dashboard and status', async () => {
  const { outputDir, result } = await run(await validReport());
  assert.equal(result.status, 'UPDATED');
  assert.equal(fs.readFileSync(path.join(outputDir, 'LIQVERGE.html'), 'utf8'), '<html>fresh</html>');
  assert.equal(JSON.parse(fs.readFileSync(path.join(outputDir, 'status.json'))).status, 'UPDATED');
});
for (const [label, change] of [
  ['stale scan', x => { x.observedUtc = '2000-01-01T00:00:00.000Z'; }],
  ['unconfirmed scan', x => { x.verification = 'UNCONFIRMED'; }],
  ['secret-bearing scan', x => { x.attempts[0].endpoint = 'https://user:password@example.com'; }],
  ['partial scan', x => { x.attempts[0].report.rows[0].routes[0].whype = null; }],
]) {
  test(`rejects ${label} and preserves dashboard`, async () => {
    const input = await validReport(); change(input);
    const { outputDir, result } = await run(input);
    assert.equal(result.status, 'FAILED');
    assert.equal(fs.readFileSync(path.join(outputDir, 'LIQVERGE.html'), 'utf8'), 'last good dashboard');
    assert.equal(JSON.parse(fs.readFileSync(path.join(outputDir, 'status.json'))).status, 'FAILED');
  });
}
test('dashboard build failure preserves last good dashboard', async () => {
  const { outputDir, result } = await run(await validReport(), async () => { throw new Error('render failed'); });
  assert.equal(result.status, 'FAILED');
  assert.equal(fs.readFileSync(path.join(outputDir, 'LIQVERGE.html'), 'utf8'), 'last good dashboard');
});
test('success builds the real dashboard and records checked UTC', async () => {
  const input = await validReport();
  const outputDir = setup();
  const result = await refresh({ scan: async () => input, now: () => now, outputDir });
  assert.equal(result.status, 'UPDATED');
  assert.equal(result.checkedUtc, now.toISOString());
  const status = JSON.parse(fs.readFileSync(path.join(outputDir, 'status.json'), 'utf8'));
  assert.equal(status.checkedUtc, now.toISOString());
  const html = fs.readFileSync(path.join(outputDir, 'LIQVERGE.html'), 'utf8');
  assert.match(html, /LIQVERGE/);
  assert.match(html, /100,865290/);
});
