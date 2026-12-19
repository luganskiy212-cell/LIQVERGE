'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compareExits}=require('./compare-exits.cjs');
const {assessRisk}=require('./risk.cjs');
const {km,k,w}=require('./scan.cjs');
const asOf='2026-12-18T20:00:00.000Z';
const block={number:'0x2a',hash:'0x'+'a'.repeat(64),utc:'2026-12-18T19:59:30.000Z'};
const tx='0x'+'b'.repeat(64);
function route(fee,whype,netHype){return {fees:[fee,100],status:'SIMULATED',whype,netHype,legs:[
 {pool:'0xpool1',from:km,to:k,input:'1000',out:'900',simulation:{left:'0',consumed:'1000'}},
 {pool:'0xpool2',from:k,to:w,input:'900',out:whype,simulation:{left:'0',consumed:'900'}}
]};}
function report(){return {chainId:999,block:{...block},status:'PROJECT_X_COMPLETE',rows:[
 {input:'1000',grossHype:'1200',nest:{status:'MATCH',output:'1100'},routes:[route(1000,'1000','900'),route(3000,'999','899')]}
]};}
function fixture(){return {scan:{observedUtc:'2026-12-18T19:59:50.000Z',verification:'MATCH',attempts:[
 {endpoint:'https://rpc-one.example',report:report()},{endpoint:'https://rpc-two.example',report:report()}]},history:{coverage:'COMPLETE',observations:[]}};}
function assess(f,age=3600){return assessRisk(compareExits(f.scan,f.history,{asOf,maxAgeSeconds:age}),{asOf,maxAgeSeconds:age});}

test('assesses valid verified quotes with exact gas cost and best gap',()=>{
 const f=fixture();f.scan.attempts.unshift({endpoint:'https://rpc-failed.example',report:{status:'BLOCKED',block:null,rows:[]}});
 const r=assess(f); assert.equal(r.status,'ASSESSED');
 assert.deepEqual(r.rows[0].routes.map(x=>[x.whype,x.netHype,x.gasCostWei,x.gapToBestWei]),[['1000','900','100','0'],['999','899','100','1']]);
});
test('makes stale evidence unavailable',()=>{const r=assess(fixture(),10);assert.ok(r.reasons.length);assert.equal(r.rows[0].status,'ASSESSMENT_UNAVAILABLE');});
test('rejects missing and partial leg proofs',()=>{for(const modify of [legs=>{delete legs[0].legs;},legs=>{legs[0].legs[0].simulation.left='1';}]){const f=fixture();f.scan.attempts.forEach(a=>modify(a.report.rows[0].routes));assert.equal(assess(f).rows[0].status,'ASSESSMENT_UNAVAILABLE');}});
test('rejects missing net amount and retains one wei gas cost',()=>{let f=fixture();f.scan.attempts.forEach(a=>a.report.rows[0].routes[0].netHype=null);assert.equal(assess(f).rows[0].status,'ASSESSMENT_UNAVAILABLE'); f=fixture();f.scan.attempts.forEach(a=>{a.report.rows[0].routes[0].whype='2';a.report.rows[0].routes[0].netHype='1';a.report.rows[0].routes[0].legs[1].out='2';});assert.equal(assess(f).rows[0].routes[0].gasCostWei,'1');});
test('assesses using two matching endpoints after a failed first RPC',()=>{const f=fixture();f.scan.attempts.unshift({endpoint:'https://rpc-zero.example',report:{status:'BLOCKED',block:null,rows:[]}});const r=assess(f);assert.equal(r.rows[0].status,'ASSESSED');});
test('rejects duplicate RPC hosts',()=>{const f=fixture();f.scan.attempts[1].endpoint='https://rpc-one.example/';assert.equal(assess(f).rows[0].status,'ASSESSMENT_UNAVAILABLE');});
