const assert=require('node:assert/strict');
const {word,km,k,w,quoter,factory}=require('./scan.cjs');
const Q=1n<<96n,L=10n**28n;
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
module.exports={fixture,fixtureHash};
