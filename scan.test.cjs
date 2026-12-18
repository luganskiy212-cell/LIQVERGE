'use strict';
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
const fixtureHash=require('node:crypto').createHash('sha256').update(Buffer.from([1])).digest('hex');
const encode=(...args)=>'0x'+args.map(word).join('');
// Simulated provider. Compute one-range constant-product outputs directly,
// without calling the scanner's tick or swap functions.
function fixture(mode='ok'){
  const pools=new Map();
  let reads=0;
  return async(method,params=[])=>{
    if(method==='eth_chainId')return mode==='network'?'0x1':'0x3e7';
    if(method==='eth_getBlockByNumber'){
      if(params[0]==='latest')return {number:'0x65'};
      assert.equal(params[0],'0x64');
      return {number:'0x64',hash:'0x'+(mode==='reorg'&&reads++?'b':'a').repeat(64),timestamp:'0x10'};
    }
    assert.equal(params[1],'0x64');
    if(method==='eth_getCode')return '0x01';
    assert.equal(method,'eth_call');
    const {to,data}=params[0],sel=data.slice(2,10),args=(data.slice(10).match(/.{64}/g)||[]).map(x=>BigInt('0x'+x));
    const pool=pools.get(BigInt(to));
    switch(sel){
      case '42cbb15c':return encode(mode==='latest'?101:100);
      case '313ce567':return encode(mode==='decimals'?6:18);
      case '551a5436':return encode(km);
      case '2d55c5bf':return encode(args[0]);
      case 'c45a0155':return encode(mode==='factory'&&to===quoter?0:factory);
      case '4aa4a4fc':return encode(w);
      case '1698ee82':{
        const [a,b,f]=args;
        assert.equal(to,factory);
        pools.set(f,{a:a<b?a:b,b:a<b?b:a,f});
        return encode(f);
      }
      case '0dfe1681':return encode(pool.a);
      case 'd21220a7':return encode(pool.b);
      case 'ddca3f43':return encode(pool.f);
      case '3850c7bd':return encode(Q,0,0,0,0,0,1);
      case 'd0c93a7c':return encode(10);
      case '1a686502':return encode(mode==='partial'?0:L);
      case '5339c296':return encode(0);
      case 'c6a5026a':{
        const [a,b,amount,fee,limit]=args;
        assert.equal(limit,0n);
        if(mode==='second'&&a===BigInt(k))throw Error('SECOND_FAILED');
        const x=amount*(1000000n-fee)/1000000n;
        if(a===BigInt(km)){
          assert.equal(b,BigInt(k));
          const dy=Q*x/(L+x);
          return encode(L*dy/Q+(mode==='mismatch'?1n:0n),Q-dy,0,100);
        }
        assert.equal(b,BigInt(w));
        const dy=Q*x/L;
        return encode(L*dy/(Q+dy),Q+dy,0,100);
      }
      default:throw Error(sel);
    }
  };
}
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
