'use strict';
const {fixture,fixtureHash}=require('./scan-fixture.cjs');
const test=require('node:test');
test('second RPC must agree to one wei on the same block',async()=>{
  const {compare}=require('./scan.cjs');
  const a=await scan(fixture(),100,fixtureHash),b=await scan(fixture(),100,fixtureHash);
  b.rows[0].routes[0].legs[0].quoterGas++;
  assert.equal(compare(a,b),'MATCH');
  b.rows[2].routes[1].whype--;
  assert.equal(compare(a,b),'DISAGREE');
  b.block.hash='0x'+'c'.repeat(64);
  assert.equal(compare(a,b),'BLOCK_MISMATCH');
});
const assert=require('node:assert/strict');
const {price,nextTick,simulate}=require('./v3.cjs');
const {scan,word,decode,km,k,w,quoter,factory,transport}=require('./scan.cjs');
const Q=1n<<96n,L=10n**28n;
const base={sqrt:Q,tick:0,liquidity:L,fee:3000,spacing:10,bitmap:async()=>0n};
test('TickMath canonical endpoints and adjacent ticks',()=>{
  assert.deepEqual([-887272,-1,0,1,887272].map(price),[4295128739n,79224201403219477170569942574n,Q,79232123823359799118286999568n,1461446703485210103287273052203988822378723970342n]);
  assert.throws(()=>price(887273));
});
test('negative bitmap rounding',async()=>{
  const bitmap=async i=>i===-1?1n<<254n:0n;
  assert.deepEqual(await nextTick(-11,10,true,bitmap),[-20,true]);
  assert.deepEqual(await nextTick(-11,10,false,bitmap),[-10,false]);
  assert.deepEqual(await nextTick(-1,10,false,bitmap),[2550,false]);
});
test('cross liquidity at zero with signed net',async()=>{
  const result=await simulate({...base,bitmap:async i=>i===0?1n:0n,net:async t=>{assert.equal(t,0);return -L}},10n**20n,true);
  assert.deepEqual(result,await simulate({...base,liquidity:L*2n},10n**20n,true));
});
test('empty pool leaves all input unspent',async()=>{
  for(const down of [true,false]){
    const r=await simulate({...base,liquidity:0n},123n,down);
    assert.deepEqual([r.out,r.left,r.consumed],[0n,123n,0n]);
  }
});
test('zero, malformed ABI, unsafe method rejected',async()=>{
  await assert.rejects(simulate(base,0n,true),/INVALID_STATE/);
  assert.throws(()=>decode('0x00',1),/ABI/);
  await assert.rejects(transport('https://invalid.invalid')('eth_sendTransaction'),/READ_ONLY/);
});
test('9 independent simulations, exact wei carried across both legs',async()=>{
  const s=await scan(fixture(),undefined,fixtureHash);
  assert.equal(s.status,'PROJECT_X_COMPLETE');
  for(const row of s.rows)for(const route of row.routes){
    assert.equal(route.legs[0].input,row.input);
    assert.equal(route.legs[0].out,route.legs[1].input);
    assert.equal(route.whype,route.legs[1].out);
    assert.equal(route.netHype,null);
    assert.equal(row.grossHype-route.whype,route.grossGapWei);
    assert.ok(route.grossGapWei>0n);
  }
});
for(const event of ['network','latest','reorg','decimals','factory','mismatch','second','partial','code']){
  test('fail closed: '+event,async()=>{
    const s=await scan(fixture(event),100,event==='code'?undefined:fixtureHash);
    for(const row of s.rows)for(const route of row.routes){
      assert.equal(route.whype,null);
      assert.equal(route.netHype,null);
      if(event==='second')assert.ok(route.legs[0].out>0n);
      if(event==='partial')assert.equal(route.error,'PARTIAL');
      if(event==='mismatch')assert.equal(route.error,'MATH_MISMATCH');
    }
    if(event==='code')assert.equal(s.dexError,'QUOTER_CODE');
    if(event==='reorg')assert.equal(s.error,'REORG');
  });
}
