'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {compareExits} = require('./compare-exits.cjs');

const asOf = '2026-12-18T20:00:00.000Z';
const block = {number: '0x2a', hash: '0x' + 'a'.repeat(64), utc: '2026-12-18T19:59:30.000Z'};
const tx = '0x' + 'b'.repeat(64);
function makeReport() {
  return {chainId:999, block:{...block}, status:'PROJECT_X_COMPLETE', rows:[
    {input:'1000000000000000000',grossHype:'1200',nest:{status:'MATCH',output:'1100'},routes:[
      {fees:[1000,100],status:'SIMULATED',whype:'1000',netHype:'900'},
      {fees:[3000,100],status:'SIMULATED',whype:'999',netHype:'901',legs:[]}
    ]},
    {input:'2000000000000000000',grossHype:'500',nest:{status:'BLOCKED',output:null},routes:[
      {fees:[10000,100],status:'UNAVAILABLE',whype:null,netHype:null,error:'POOL_ABSENT',legs:[]}
    ]}
  ]};
}
function fixture(opts={}) {
  const report1=makeReport(), report2=makeReport();
  if(opts.different) report2.rows[0].routes[0].netHype='899';
  if(opts.blockMismatch) report2.block.hash='0x'+'c'.repeat(64);
  const scan={observedUtc:opts.observedUtc??'2026-12-18T19:59:50.000Z',verification:opts.verification??'MATCH',
    attempts:[{endpoint:'https://rpc-one.example',report:report1},{endpoint:'https://rpc-two.example',report:report2}]};
  const history={coverage:'COMPLETE',observations:[{id:'4',requested:'2026-12-01T00:00:00Z',paid:'2026-12-02T00:00:00Z',netWei:'2',requestTx:tx,paymentTx:tx}]};
  return {scan,history};
}
const compare=(f,age=3600)=>compareExits(f.scan,f.history,{asOf,maxAgeSeconds:age});

test('requires a match from two distinct RPC hostnames before ranking',()=>{
  const out=compare(fixture());
  assert.deepEqual(out.rows[0].ranking.map(x=>x.netHype),['901','900']);
  assert.equal(out.rows[0].rankingScope,'VERIFIED_QUOTES');
  const sameHost=fixture(); sameHost.scan.attempts[1].endpoint='https://rpc-one.example/other';
  const unverified=compare(sameHost);
  assert.equal(unverified.rows[0].ranking,null);
  assert.ok(unverified.rows[0].quotes.every(q=>q.reasons.includes('ATTEMPTS_NOT_MATCHING')));
});

test('flags quote disagreement and block mismatch as unverified evidence',()=>{
  for (const f of [fixture({different:true}),fixture({blockMismatch:true})]) {
    const out=compare(f);
    assert.equal(out.rows[0].ranking,null);
    assert.ok(out.scan.attempts.every(a=>a.reasons.includes('ATTEMPTS_NOT_MATCHING')));
  }
});

test('marks stale or future block and stale observation',()=>{
  const stale=compare(fixture(),10);
  assert.ok(stale.scan.attempts.every(a=>a.reasons.includes('BLOCK_UTC_STALE')));
  assert.ok(stale.rows[0].quotes.every(q=>q.reasons.includes('BLOCK_UTC_STALE')));
  const future=fixture({observedUtc:'2026-12-18T20:01:00Z'});
  const f=compare(future);
  assert.ok(f.scan.attempts.every(a=>a.reasons.includes('OBSERVED_UTC_IN_FUTURE')));
  assert.ok(f.scan.attempts.every(a=>!a.reasons.includes('BLOCK_AFTER_OBSERVATION')));
  const after=fixture({observedUtc:'2026-12-18T19:58:00Z'});
  const a=compare(after);
  assert.ok(a.scan.attempts.every(x=>x.reasons.includes('BLOCK_AFTER_OBSERVATION')));
});

test('preserves a one wei gross gap exactly and exposes blocked route reasons',()=>{
  const f=fixture();
  f.scan.attempts.forEach(a=>a.report.rows[0].routes[0].whype='1199');
  const out=compare(f);
  assert.deepEqual(out.rows[0].quotes.filter(q=>q.fees?.[0]===1000).map(q=>q.grossGapWei),['1','1']);
  const blocked=out.rows[1].quotes[0];
  assert.equal(blocked.grossGapWei,null);
  assert.ok(blocked.reasons.includes('QUOTE_NOT_SIMULATED'));
  assert.ok(blocked.reasons.includes('GROSS_WHYPE_UNAVAILABLE'));
});

test('reports exact ties across verified routes',()=>{
  const f=fixture();
  f.scan.attempts.forEach(a=>{
    a.report.rows[0].routes.forEach(route=>{delete route.legs;});
    a.report.rows[0].routes[1].netHype='900';
  });
  const row=compare(f).rows[0];
  assert.equal(row.tie,true);
  assert.deepEqual(row.best.map(q=>q.netHype),['900','900']);
  assert.deepEqual(row.ranking.map(q=>q.gapToBestWei),['0','0']);
});

test('preserves a one wei ranking difference exactly',()=>{
  const f=fixture();
  f.scan.attempts.forEach(a=>a.report.rows[0].routes.forEach(route=>{delete route.legs;}));
  const row=compare(f).rows[0];
  assert.deepEqual(row.ranking.map(q=>q.gapToBestWei),['0','1']);
  assert.equal(row.tie,false);
});

test('accepts zero-valued simulated quotes and ranks their tie',()=>{
  const f=fixture();
  f.scan.attempts.forEach(a=>a.report.rows[0].routes.forEach(route=>{
    delete route.legs;
    route.whype='0';
    route.netHype='0';
  }));
  const row=compare(f).rows[0];
  assert.deepEqual(row.ranking.map(q=>q.netHype),['0','0']);
  assert.equal(row.tie,true);
  assert.deepEqual(row.ranking.map(q=>q.gapToBestWei),['0','0']);
});

test('retains independently useful history when scan evidence is missing',()=>{
  const out=compare({scan:null,history:{coverage:'PARTIAL',observations:[]}});
  assert.equal(out.scanReason,'SCAN_UNAVAILABLE');
  assert.equal(out.history.coverage,'PARTIAL');
  assert.equal(out.history.observations.length,0);
});

test('excludes impossible net quotes and rejects altered route identity or partial fills',()=>{
  const f=fixture();
  f.scan.attempts.forEach(a=>{
    a.report.rows[0].routes[0].netHype='1001';
    a.report.rows[0].routes[1].legs=[{pool:'0xpool',hash:'0x'+'d'.repeat(64),from:'km',to:'k',input:'5',out:'2'}];
  });
  const out=compare(f);
  assert.equal(out.rows[0].ranking,null);
  assert.equal(out.rows[0].rankingReason,'NO_COMPARABLE_QUOTES');
});
