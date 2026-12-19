'use strict';

const {readFileSync} = require('node:fs');
const {amount, fees, host, list, readBlock, timeReason, utc} = require('./compare-exits.cjs');

const partial = new Set(['PARTIAL', 'PARTIAL_COVERAGE', 'BEST_AMONG_VERIFIED_QUOTES']);
const unavailable = 'ASSESSMENT_UNAVAILABLE';
const deduplicate = reasons => [...new Set(reasons.filter(Boolean))];
const feeKey = value => fees(value)?.join('/') ?? null;
const sameBlock = (a, b) => a && b &&
  a.number === b.number && a.hash === b.hash && utc(a.utc) === utc(b.utc);
const noReasons = entry => Array.isArray(entry?.reasons) && entry.reasons.length === 0;

function scanEvidence(scan, now, maxAge) {
  const attempts = list(scan?.attempts);
  const verified = attempts.filter(attempt => noReasons(attempt) &&
    Number.isSafeInteger(attempt.attempt) && attempt.attempt >= 0 && host(attempt.endpoint));
  const hosts = new Set(verified.map(attempt => host(attempt.endpoint)));
  const indices = new Set(verified.map(attempt => attempt.attempt));
  const block = readBlock(verified[0]?.block);
  const observed = utc(scan?.observedUtc);
  const reasons = [
    !scan && 'SCAN_UNAVAILABLE',
    scan?.verification !== 'MATCH' && 'VERIFICATION_NOT_MATCH',
    partial.has(scan?.coverage) && 'COVERAGE_INCOMPLETE',
    timeReason(scan?.observedUtc, 'OBSERVED_UTC', now, maxAge),
    (hosts.size < 2 || indices.size !== verified.length) && 'MATCHING_ATTEMPTS_UNAVAILABLE'
  ];
  for (const attempt of verified) {
    const observedBlock = readBlock(attempt.block);
    reasons.push(
      attempt.status !== 'PROJECT_X_COMPLETE' || partial.has(attempt.coverage) ? 'COVERAGE_INCOMPLETE' : null,
      observedBlock ? timeReason(observedBlock.utc, 'BLOCK_UTC', now, maxAge) : 'BLOCK_INVALID',
      !sameBlock(block, observedBlock) && 'ATTEMPT_BLOCKS_DISAGREE',
      observed !== null && observedBlock && utc(observedBlock.utc) > observed && 'BLOCK_AFTER_OBSERVATION'
    );
  }
  if (hosts.size < 2) {
    for (const attempt of attempts) reasons.push(...list(attempt?.reasons));
  }
  return {verified, block, observed, reasons: deduplicate(reasons)};
}

function routeResult(quote, proof) {
  const whype = amount(quote?.whype);
  const netHype = amount(quote?.netHype);
  const gasCostReason = whype === null ? 'GROSS_WHYPE_UNAVAILABLE' :
    netHype === null ? 'NET_HYPE_UNAVAILABLE' :
    BigInt(netHype) > BigInt(whype) ? 'NET_HYPE_EXCEEDS_GROSS_WHYPE' : null;
  const routeFees = fees(quote?.fees);
  const reasons = deduplicate([
    ...list(quote?.reasons),
    !Array.isArray(quote?.reasons) && 'QUOTE_EVIDENCE_UNAVAILABLE',
    !routeFees && 'FEES_UNAVAILABLE',
    quote?.status !== 'SIMULATED' && 'QUOTE_NOT_SIMULATED',
    quote?.routeProof !== true && 'ROUTE_PROOF_UNAVAILABLE',
    !sameBlock(readBlock(quote?.block), proof.block) && 'QUOTE_BLOCK_DISAGREES',
    (proof.observed === null || utc(quote?.observedUtc) !== proof.observed) && 'QUOTE_OBSERVATION_DISAGREES',
    whype === null && 'GROSS_WHYPE_UNAVAILABLE',
    netHype === null && 'NET_HYPE_UNAVAILABLE',
    gasCostReason
  ]);
  return {
    fees: routeFees,
    whype,
    netHype,
    gasCostWei: gasCostReason ? null : String(BigInt(whype) - BigInt(netHype)),
    gasCostReason,
    gapToBestWei: null,
    reasons
  };
}

function rankingsAgree(ranking, routes) {
  if (!Array.isArray(ranking) || ranking.length !== routes.length) return false;
  const ranked = new Map(ranking.map(entry => [feeKey(entry?.fees), entry]));
  return ranked.size === routes.length && routes.every(route => {
    const entry = ranked.get(feeKey(route.fees));
    return amount(entry?.netHype) !== null && BigInt(entry.netHype) === BigInt(route.netHype) &&
      amount(entry?.gapToBestWei) !== null && BigInt(entry.gapToBestWei) === BigInt(route.gapToBestWei);
  });
}

function assessRow(row, proof) {
  const input = amount(row?.input);
  const quotes = list(row?.quotes);
  const representative = proof.verified[0]?.attempt ?? quotes[0]?.attempt;
  const quotesByAttempt = attempt => quotes.filter(quote => quote?.attempt === attempt);
  const routes = quotesByAttempt(representative).map(quote => routeResult(quote, proof));
  const comparable = new Map(routes.map(route => [feeKey(route.fees), route]));
  const reasons = [...proof.reasons];
  if (input === null) reasons.push('INPUT_UNAVAILABLE');
  if (row?.rankingScope !== 'VERIFIED_QUOTES') reasons.push('COVERAGE_INCOMPLETE');
  if (routes.length === 0) reasons.push('QUOTES_UNAVAILABLE');
  if (routes.length !== comparable.size) reasons.push('DUPLICATE_ROUTES');
  for (const route of routes) reasons.push(...route.reasons);
  for (const peer of proof.verified.slice(1)) {
    const peerRoutes = quotesByAttempt(peer.attempt).map(quote => routeResult(quote, proof));
    const peerKeys = new Set(peerRoutes.map(route => feeKey(route.fees)));
    if (peerRoutes.length !== routes.length || peerKeys.size !== routes.length)
      reasons.push('ATTEMPT_QUOTES_DISAGREE');
    for (const route of peerRoutes) {
      reasons.push(...route.reasons);
      const expected = comparable.get(feeKey(route.fees));
      if (!expected || route.whype !== expected.whype || route.netHype !== expected.netHype)
        reasons.push('ATTEMPT_QUOTES_DISAGREE');
    }
  }
  if (reasons.length === 0) {
    const highest = routes.reduce((best, route) => {
      const netHype = BigInt(route.netHype);
      return netHype > best ? netHype : best;
    }, 0n);
    const ranked = routes.map(route => ({...route, gapToBestWei: String(highest - BigInt(route.netHype))}));
    if (rankingsAgree(row.ranking, ranked)) return {input, status: 'ASSESSED', reasons: [], routes: ranked};
    reasons.push('RANKING_DISAGREES');
  }
  return {input, status: unavailable, reasons: deduplicate(reasons), routes};
}

function assessRisk(comparison, {asOf, maxAgeSeconds} = {}) {
  const now = utc(asOf);
  if (now === null || !Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0)
    throw Error('Expected UTC --as-of and a nonnegative integer --max-age-seconds');
  const proof = scanEvidence(comparison?.scan, now, BigInt(maxAgeSeconds) * 1000n);
  const rows = list(comparison?.rows).map(row => assessRow(row, proof));
  const reasons = deduplicate([
    ...proof.reasons,
    rows.length === 0 && 'ROWS_UNAVAILABLE',
    ...rows.flatMap(row => row.reasons)
  ]);
  return {asOf, maxAgeSeconds, status: reasons.length ? unavailable : 'ASSESSED', reasons, rows};
}

function run([path, ...args]) {
  const options = new Map([[args[0], args[1]], [args[2], args[3]]]);
  const maxAge = options.get('--max-age-seconds');
  if (!path || args.length !== 4 || !options.has('--as-of') || !/^\d+$/.test(maxAge ?? ''))
    throw Error('Usage: node risk.cjs <comparison.json> --as-of <UTC> --max-age-seconds <N>');
  const comparison = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  console.log(JSON.stringify(assessRisk(comparison, {
    asOf: options.get('--as-of'), maxAgeSeconds: Number(maxAge)
  }), null, 2));
}

if (require.main === module) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

module.exports = {assessRisk};
