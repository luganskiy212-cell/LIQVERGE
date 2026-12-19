'use strict';

const {execFile} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {mkdirSync, renameSync, rmSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');
const {amount, compareExits, host, list, readBlock, timeReason, utc} = require('./compare-exits.cjs');
const {buildDashboard, readJson} = require('./dashboard.cjs');
const {compare} = require('./scan.cjs');

const maxAgeSeconds = 300;
const maxAge = BigInt(maxAgeSeconds) * 1000n;
const inputs = [1n, 100n, 1000n].map(size => String(size * 10n ** 18n));
const routeFees = ['1000/100', '3000/100', '10000/100'];
const positive = value => amount(value) !== null && BigInt(value) > 0n;

function runScanner() {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [join(__dirname, 'scan.cjs')], {
      cwd: __dirname, maxBuffer: 1024 * 1024, timeout: 300000
    }, (error, stdout) => {
      if (error && error.code !== 2) return reject(new Error('SCANNER_FAILED'));
      try {
        return resolve(JSON.parse(stdout));
      } catch {
        return reject(new Error('SCANNER_FAILED'));
      }
    });
  });
}

function isComplete(report) {
  return report?.chainId === 999 && report.status === 'PROJECT_X_COMPLETE' &&
    (report.coverage == null || report.coverage === 'PROJECT_X_COMPLETE') &&
    !report.error && !report.dexError;
}

function endpointHost(endpoint) {
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return host(url);
  } catch {
    return null;
  }
}

function proofReason(scan, asOf) {
  const comparison = compareExits(scan, null, {asOf, maxAgeSeconds});
  if (comparison.rows.length !== inputs.length) return 'COVERAGE_INCOMPLETE';
  for (const attempt of scan.attempts) {
    if (attempt.report.rows.length !== inputs.length) return 'COVERAGE_INCOMPLETE';
  }
  for (const input of inputs) {
    const row = comparison.rows.find(entry => entry.input === input);
    if (!row || row.observations.length !== 2 ||
        !row.observations.every(entry => positive(entry.grossHype))) return 'COVERAGE_INCOMPLETE';
    for (const [index, attempt] of scan.attempts.entries()) {
      const routes = list(attempt.report.rows.find(entry => entry.input === input)?.routes);
      const quotes = row.quotes.filter(quote => quote.attempt === index);
      const fees = new Set(quotes.map(quote => quote.fees?.join('/')));
      if (routes.length !== routeFees.length || !routeFees.every(key => fees.has(key)))
        return 'COVERAGE_INCOMPLETE';
      for (const [routeIndex, route] of routes.entries()) {
        const quote = quotes[routeIndex];
        if (!quote.routeProof || !positive(quote.whype) || quote.error ||
            quote.reasons.some(reason => reason !== 'NET_HYPE_UNAVAILABLE') ||
            amount(route.legs[0].out) === null || !positive(route.legs[0].out) ||
            !route.legs.every((leg, legIndex) => leg.fee === route.fees[legIndex] &&
              /^0x[0-9a-f]{40}$/i.test(leg.pool) && /^(?:0x)?[0-9a-f]{64}$/i.test(leg.hash)))
          return 'ROUTE_PROOF_UNAVAILABLE';
      }
    }
  }
  return null;
}

function verifySnapshot(snapshot, asOf) {
  if (!Array.isArray(snapshot?.attempts) || snapshot.attempts.length === 0)
    return {reason: 'SCANNER_FAILED'};
  if (snapshot.verification !== 'MATCH') {
    const dnsFailure = snapshot.attempts.every(attempt =>
      typeof attempt?.report?.error === 'string' && /\bENOTFOUND\b/.test(attempt.report.error));
    return {reason: dnsFailure ? 'RPC_DNS_UNAVAILABLE' : 'VERIFICATION_NOT_MATCH'};
  }
  const attempts = snapshot.attempts.filter(attempt => isComplete(attempt?.report));
  if (attempts.length !== 2) return {reason: 'MATCHING_ATTEMPTS_UNAVAILABLE'};
  const hosts = attempts.map(attempt => endpointHost(attempt.endpoint));
  if (!hosts.every(Boolean) || hosts[0] === hosts[1])
    return {reason: 'MATCHING_ATTEMPTS_UNAVAILABLE'};
  const now = utc(asOf);
  const observedReason = timeReason(snapshot.observedUtc, 'OBSERVED_UTC', now, maxAge);
  if (observedReason) return {reason: observedReason};
  for (const {report} of attempts) {
    if (!readBlock(report.block)) return {reason: 'BLOCK_INVALID'};
    const reason = timeReason(report.block.utc, 'BLOCK_UTC', now, maxAge);
    if (reason) return {reason};
    if (utc(report.block.utc) > utc(snapshot.observedUtc)) return {reason: 'BLOCK_AFTER_OBSERVATION'};
    if (!Array.isArray(report.rows)) return {reason: 'COVERAGE_INCOMPLETE'};
  }
  if (compare(attempts[0].report, attempts[1].report) !== 'MATCH')
    return {reason: 'ATTEMPTS_NOT_MATCHING'};
  const scan = {
    observedUtc: snapshot.observedUtc,
    verification: 'MATCH',
    attempts: attempts.map(({report}, index) => ({
      endpoint: `https://rpc-${index + 1}.invalid`,
      report: {...report, rows: report.rows.map(row => ({
        ...row,
        nest: {status: 'ABI_UNVERIFIED', output: null}
      }))}
    }))
  };
  const reason = proofReason(scan, asOf);
  return reason ? {reason} : {scan};
}

function writeAtomically(target, contents) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents, {encoding: 'utf8', flag: 'wx'});
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, {force: true});
  }
}

async function refresh({
  scan = runScanner, now = () => new Date(), outputDir = join(__dirname, '.refresh'),
  buildDashboard: build = buildDashboard
} = {}) {
  let snapshot;
  try {
    snapshot = await scan();
  } catch {
    snapshot = null;
  }
  let checkedUtc = null;
  let reason = 'SCANNER_FAILED';
  let html;
  try {
    checkedUtc = new Date(now()).toISOString();
    const result = verifySnapshot(snapshot, checkedUtc);
    reason = result.reason ?? 'BUILD_FAILED';
    if (result.scan) {
      html = await build({
        explorer: readJson(join(__dirname, 'explorer.json')),
        scan: result.scan,
        history: readJson(join(__dirname, 'queue-sample.json'), true),
        asOf: checkedUtc, maxAgeSeconds, live: true
      });
      if (typeof html !== 'string' || html.trim() === '') html = undefined;
    }
  } catch {
    html = undefined;
  }

  const statusPath = join(outputDir, 'status.json');
  const writeStatus = status => writeAtomically(statusPath, JSON.stringify(status, null, 2) + '\n');
  try {
    mkdirSync(outputDir, {recursive: true});
    if (html !== undefined) {
      const status = {status: 'UPDATED', reason: null, checkedUtc};
      writeStatus(status);
      writeAtomically(join(outputDir, 'LIQVERGE.html'), html);
      return status;
    }
  } catch {
    reason = 'OUTPUT_FAILED';
  }
  const status = {status: 'FAILED', reason, checkedUtc};
  try {
    writeStatus(status);
  } catch {
    return {...status, reason: 'OUTPUT_FAILED'};
  }
  return status;
}

if (require.main === module) {
  refresh().then(status => {
    console.log(JSON.stringify(status));
    if (status.status !== 'UPDATED') process.exitCode = 2;
  }).catch(() => {
    console.log(JSON.stringify({status: 'FAILED', reason: 'REFRESH_FAILED', checkedUtc: null}));
    process.exitCode = 2;
  });
}

module.exports = {refresh};
