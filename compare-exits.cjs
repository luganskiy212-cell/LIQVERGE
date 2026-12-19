'use strict';

const {readFileSync} = require('node:fs');
const {summarize} = require('./history.cjs');
const {km, k, w} = require('./scan.cjs');

const txBase = 'https://hyperevmscan.io/tx/';
const availableStates = new Set(['PROJECT_X_COMPLETE', 'PARTIAL_COVERAGE']);
const list = value => Array.isArray(value) ? value : [];
const amount = value => typeof value === 'string' && value.length > 0 && !/\D/.test(value) ? value : null;
const equalAmount = (value, expected) =>
  amount(value) !== null && amount(expected) !== null && BigInt(value) === BigInt(expected);
const equalAsset = (value, expected) => typeof value === 'string' && value.toLowerCase() === expected;
const fees = value => Array.isArray(value) && value.length === 2 &&
  value.every(fee => Number.isSafeInteger(fee) && fee >= 0) ? value : null;

function utc(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match || match[0] !== value) return null;
  const canonical = match[1] + '.' + (match[2] ?? '').padEnd(3, '0') + 'Z';
  const ms = Date.parse(canonical);
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : null;
}

function readBlock(value) {
  if (typeof value?.number !== 'string' || !/^0x[0-9a-f]+$/i.test(value.number) ||
      typeof value.hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value.hash)) return null;
  return {number: value.number, hash: value.hash, utc: value.utc ?? null};
}

function host(endpoint) {
  try {
    return new URL(endpoint).hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

function timeReason(value, prefix, now, maxAge) {
  const ms = utc(value);
  if (ms === null) return prefix + (value == null ? '_MISSING' : '_INVALID');
  if (ms > now) return prefix + '_IN_FUTURE';
  if (BigInt(now - ms) > maxAge) return prefix + '_STALE';
  return null;
}

function snapshotKey(report, block) {
  const rows = report.rows.map(row => [
    row?.input, row?.grossHype, row?.nest?.status, row?.nest?.output,
    list(row?.routes).map(route => [
      fees(route?.fees), route?.status, route?.whype, route?.netHype,
      list(route?.legs).map(leg => [
        leg?.pool, leg?.hash, leg?.fee, leg?.from, leg?.to, leg?.input, leg?.out,
        leg?.simulation?.left, leg?.simulation?.consumed
      ]),
      route?.legs !== undefined && !Array.isArray(route.legs)
    ])
  ]);
  return JSON.stringify([report.chainId, report.status, block, rows]);
}

function matchingAttempts(attempts) {
  const groups = new Map();
  for (const [index, attempt] of attempts.entries()) {
    const report = attempt?.report;
    const block = readBlock(report?.block);
    const hostname = host(attempt?.endpoint);
    if (!block || !hostname || report.chainId !== 999 ||
        !availableStates.has(report.status) || !Array.isArray(report.rows)) continue;
    const key = snapshotKey(report, block);
    const peers = groups.get(key) ?? [];
    peers.push({index, hostname});
    groups.set(key, peers);
  }
  const matches = [...groups.values()].filter(peers => new Set(peers.map(peer => peer.hostname)).size > 1);
  return matches.length === 1 ? matches[0].map(peer => peer.index) : [];
}

function scanAttempt(attempt, index, proof, cutoff, now, maxAge) {
  const report = attempt?.report;
  const block = readBlock(report?.block);
  const blockReason = block ?
    timeReason(block.utc, 'BLOCK_UTC', now, maxAge) :
    report?.block == null ? 'BLOCK_MISSING' : 'BLOCK_INVALID';
  return {
    attempt: index,
    endpoint: attempt?.endpoint ?? null,
    status: report?.status ?? null,
    coverage: report?.coverage ?? report?.status ?? null,
    block,
    error: report?.error ?? report?.dexError ?? null,
    reasons: [cutoff, blockReason,
      block && utc(block.utc) > proof.observed ? 'BLOCK_AFTER_OBSERVATION' : null,
      !proof.verified ? 'VERIFICATION_NOT_MATCH' : null,
      proof.verified && !proof.matches.includes(index) ? 'ATTEMPTS_NOT_MATCHING' : null
    ].filter(Boolean)
  };
}

function legProofReason(legs, input, whype) {
  if (legs === undefined || (Array.isArray(legs) && legs.length === 0)) return null;
  if (!Array.isArray(legs) || legs.length !== 2) return 'LEG_PROOF_INCOMPLETE';
  const [first, second] = legs;
  if (legs.some(leg => leg?.simulation?.left != null && !equalAmount(leg.simulation.left, '0')))
    return 'LEG_INPUT_UNSPENT';
  if (!legs.every(leg => equalAmount(leg?.simulation?.left, '0') &&
      equalAmount(leg?.simulation?.consumed, leg?.input)) ||
      !equalAmount(first?.input, input) ||
      !equalAmount(first?.out, second?.input) ||
      !equalAmount(second?.out, whype) ||
      !equalAsset(first?.from, km) || !equalAsset(first?.to, k) ||
      !equalAsset(second?.from, k) || !equalAsset(second?.to, w))
    return 'LEG_PROOF_INCOMPLETE';
  return null;
}

function quoteResult(route, input, grossHype, attempt, observedUtc) {
  const whype = amount(route?.whype);
  const netHype = amount(route?.netHype);
  const routeFees = fees(route?.fees);
  const reasons = [...attempt.reasons];
  if (!routeFees) reasons.push('FEES_UNAVAILABLE');
  if (route?.status !== 'SIMULATED') reasons.push('QUOTE_NOT_SIMULATED');
  if (whype === null) reasons.push('GROSS_WHYPE_UNAVAILABLE');
  if (netHype === null) reasons.push('NET_HYPE_UNAVAILABLE');
  if (netHype !== null && whype !== null && BigInt(netHype) > BigInt(whype))
    reasons.push('NET_HYPE_EXCEEDS_GROSS_WHYPE');
  const proofReason = legProofReason(route?.legs, input, whype);
  if (proofReason) reasons.push(proofReason);
  return {
    attempt: attempt.attempt,
    fees: routeFees,
    status: route?.status ?? null,
    block: attempt.block,
    observedUtc,
    whype,
    netHype,
    routeProof: proofReason === null && Array.isArray(route?.legs) && route.legs.length === 2,
    grossGapWei: grossHype === null || whype === null ? null : String(BigInt(grossHype) - BigInt(whype)),
    grossGapReason: grossHype === null || whype === null ? 'GROSS_HYPE_OR_WHYPE_UNAVAILABLE' : null,
    error: route?.error ?? null,
    reasons
  };
}

function rank(row, verified, attempts) {
  if (verified.length === 0) return {ranking: null, rankingReason: 'NO_COMPARABLE_QUOTES'};
  const representative = verified[0];
  const quotes = row.quotes.filter(quote => quote.attempt === representative);
  const seen = new Set();
  const candidates = quotes.filter(quote => {
    if (quote.reasons.length) return false;
    const key = quote.fees.join('/');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  candidates.sort((a, b) => BigInt(a.netHype) === BigInt(b.netHype) ? 0 :
    BigInt(a.netHype) > BigInt(b.netHype) ? -1 : 1);
  if (candidates.length === 0) return {ranking: null, rankingReason: 'NO_COMPARABLE_QUOTES'};
  const highest = BigInt(candidates[0].netHype);
  const ranking = candidates.map(({fees, netHype}) => ({
    fees, netHype, gapToBestWei: String(highest - BigInt(netHype))
  }));
  const best = ranking.filter(quote => quote.gapToBestWei === '0');
  return {
    ranking, rankingReason: null, best, tie: best.length > 1,
    rankingScope: verified.some(index => attempts[index].status !== 'PROJECT_X_COMPLETE') ||
      candidates.length < quotes.length ? 'BEST_AMONG_VERIFIED_QUOTES' : 'VERIFIED_QUOTES'
  };
}

function scanResult(scan, now, maxAge) {
  if (!Array.isArray(scan?.attempts) || scan.attempts.length === 0 ||
      !scan.attempts.some(attempt => Array.isArray(attempt?.report?.rows)))
    return {scan: null, scanReason: 'SCAN_UNAVAILABLE', rows: []};
  const observedUtc = scan.observedUtc ?? null;
  const cutoff = timeReason(observedUtc, 'OBSERVED_UTC', now, maxAge);
  const verified = scan.verification === 'MATCH';
  const matches = verified ? matchingAttempts(scan.attempts) : [];
  const proof = {verified, matches, observed: utc(observedUtc) ?? Infinity};
  const attempts = scan.attempts.map((attempt, index) => scanAttempt(attempt, index, proof, cutoff, now, maxAge));
  const rows = new Map();
  for (const [index, attempt] of scan.attempts.entries()) {
    for (const source of list(attempt?.report?.rows)) {
      const input = amount(source?.input);
      if (input === null) continue;
      const key = String(BigInt(input));
      if (!rows.has(key)) rows.set(key, {input, observations: [], quotes: []});
      const row = rows.get(key);
      const grossHype = amount(source.grossHype);
      const nestOutput = amount(source.nest?.output);
      row.observations.push({
        attempt: index,
        grossHype,
        grossHypeReason: grossHype === null ? attempt.report.error ?? 'GROSS_HYPE_UNAVAILABLE' : null,
        nest: {
          status: source.nest?.status ?? null,
          output: nestOutput,
          reason: nestOutput === null ? source.nest?.status ?? 'NEST_UNAVAILABLE' : null
        }
      });
      for (const route of list(source.routes)) {
        row.quotes.push(quoteResult(route, input, grossHype, attempts[index], observedUtc));
      }
    }
  }
  return {
    scan: {observedUtc, verification: scan.verification ?? null, coverage: scan.coverage ?? null, attempts},
    scanReason: null,
    rows: [...rows.values()].map(row => ({...row, ...rank(row, matches, attempts)}))
  };
}

function txLink(hash) {
  return typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash) ? txBase + hash : null;
}

function historyResult(history) {
  let summary = history;
  if (Array.isArray(history?.transactions) && !Array.isArray(history?.observations)) {
    try {
      summary = JSON.parse(JSON.stringify(summarize(history), (_, value) =>
        typeof value === 'bigint' ? String(value) : value));
    } catch {
      return null;
    }
  }
  if (!Array.isArray(summary?.observations)) return null;
  return {
    coverage: summary.coverage ?? null,
    coverageReason: summary.coverage == null ? 'COVERAGE_UNAVAILABLE' : null,
    eta: null,
    etaReason: 'HISTORICAL_ONLY',
    observations: summary.observations.map(observation => {
      const requested = utc(observation?.requested);
      const paid = utc(observation?.paid);
      const elapsedSeconds = requested !== null && paid !== null && paid >= requested ?
        (paid - requested) / 1000 : null;
      const netWei = amount(observation?.netWei);
      const requestUrl = txLink(observation?.requestTx);
      const paymentUrl = txLink(observation?.paymentTx);
      return {
        ...observation,
        requested: observation?.requested ?? null,
        paid: observation?.paid ?? null,
        netWei,
        elapsedSeconds,
        elapsedReason: elapsedSeconds === null ? 'EVENT_TIME_UNAVAILABLE' : null,
        paymentReason: netWei === null ? 'HISTORICAL_PAYMENT_UNAVAILABLE' : null,
        requestUrl,
        paymentUrl,
        requestUrlReason: requestUrl === null ? 'REQUEST_TX_UNAVAILABLE' : null,
        paymentUrlReason: paymentUrl === null ? 'PAYMENT_TX_UNAVAILABLE' : null
      };
    })
  };
}

function compareExits(scan, history, {asOf, maxAgeSeconds}) {
  const now = utc(asOf);
  if (now === null || !Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0)
    throw Error('Expected UTC --as-of and a nonnegative integer --max-age-seconds');
  const historical = historyResult(history);
  return {
    asOf, maxAgeSeconds,
    ...scanResult(scan, now, BigInt(maxAgeSeconds) * 1000n),
    history: historical,
    historyReason: historical === null ? 'HISTORY_UNAVAILABLE' : null
  };
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function run([scanPath, historyPath, ...args]) {
  const options = new Map([[args[0], args[1]], [args[2], args[3]]]);
  const maxAge = options.get('--max-age-seconds');
  if (!scanPath || !historyPath || args.length !== 4 || !options.has('--as-of') ||
      typeof maxAge !== 'string' || !/^\d+$/.test(maxAge))
    throw Error('Usage: node compare-exits.cjs <scan.json> <history.json> --as-of <UTC> --max-age-seconds <N>');
  const result = compareExits(readJson(scanPath), readJson(historyPath), {
    asOf: options.get('--as-of'), maxAgeSeconds: Number(maxAge)
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.scan === null && result.history === null) process.exitCode = 1;
}

if (require.main === module) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

module.exports = {compareExits, amount, fees, host, list, readBlock, timeReason, utc};
