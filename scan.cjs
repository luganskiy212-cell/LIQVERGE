'use strict';
const {createHash}=require('node:crypto');
const {simulate}=require('./v3.cjs');
const [km,k,w]=['kmHYPE','kHYPE','WHYPE'].map(n=>require('./snapshot.json').tokens[n].address.toLowerCase());
const factory='0xff7b3e8c00e57ea31477c32a5b52a58eea47b072';
const quoter='0x239f11a7a3e08f2b8110d4ca9f6b95d4c8865258';
const manager='0x4ef8bbacee867efd6faa684b30ecd12df74c4a48';
const multi='0xca11bde05977b3631167028862be2a173976ca11';
const fingerprint='c39b2420ccee9b6299df3aa75448716d7cf2c01cb92e50cb33da7f9ba7e20788';
const endpoints=['https://rpc.hyperliquid.xyz/evm','https://hyperliquid.api.onfinality.io/evm/public','https://999.rpc.thirdweb.com'];
const word=x=>BigInt.asUintN(256,BigInt(x)).toString(16).padStart(64,'0');
const check=(ok,message)=>{if(!ok)throw Error(message)};
const hex=n=>'0x'+n.toString(16);
const json=data=>JSON.stringify(data,(_,v)=>typeof v==='bigint'?String(v):v,2);
function transport(url) {
  let seq=0;
  return async(method,params=[])=>{
    const id=++seq;
    check(['eth_chainId','eth_getBlockByNumber','eth_call','eth_getCode','eth_getTransactionReceipt','eth_getLogs'].includes(method),'READ_ONLY');
    try {
      const r=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
        headers:{'content-type':'application/json'},body:JSON.stringify({id,method,params,jsonrpc:'2.0'})});
      check(r.ok,'HTTP_'+r.status);
      const b=await r.json();
      check(b.id===id&&b.jsonrpc==='2.0','RPC_RESPONSE');
      if(b.error) throw Error('RPC_'+b.error.code);
      check(b.result!=null,'EMPTY_RESULT');
      return b.result;
    } catch(e) {throw Error(method+' '+(e.cause?.code||e.message))}
  };
}
function decode(s,count) {
  check(typeof s==='string'&&/^0x([a-fA-F0-9]{64})+$/.test(s)&&s.length===2+64*count,'ABI_LENGTH');
  return s.slice(2).match(/.{64}/g).map(x=>BigInt('0x'+x));
}
function reader(rpc,tag) {
  const cache=new Map();
  async function call(to,selector,args=[],count=1) {
    const data='0x'+selector+args.map(word).join(''),key=to+data;
    if(!cache.has(key))cache.set(key,rpc('eth_call',[{to,data},tag]).then(s=>decode(s,count)));
    return cache.get(key);
  }
  async function one(...args){return (await call(...args))[0]}
  async function code(to) {
    const raw=await rpc('eth_getCode',[to,tag]);
    check(/^0x([a-fA-F0-9]{2})+$/.test(raw),'NO_CODE '+to);
    return createHash('sha256').update(Buffer.from(raw.slice(2),'hex')).digest('hex');
  }
  return {call,one,code};
}
async function loadPool(r,a,b,fee) {
  const n=await r.one(factory,'1698ee82',[a,b,fee]);
  check(n>0n&&n<1n<<160n,'POOL_ABSENT');
  const pool='0x'+word(n).slice(-40), [t0,t1]=[a,b].sort();
  const hash=await r.code(pool);
  for(const [sel,value] of [['c45a0155',factory],['0dfe1681',t0],['d21220a7',t1],['ddca3f43',fee]])
    check(await r.one(pool,sel)===BigInt(value),'POOL_IDENTITY '+sel);
  const [sqrt,t]=await r.call(pool,'3850c7bd',[],7);
  const spacing=Number(await r.one(pool,'d0c93a7c'));
  const liquidity=await r.one(pool,'1a686502');
  return {pool,hash,a,b,fee,sqrt,tick:Number(BigInt.asIntN(256,t)),spacing,liquidity,
    bitmap:i=>r.one(pool,'5339c296',[i]),
    net:async i=>{
      const fields=await r.call(pool,'f30dba93',[i],8);
      check(fields[7]===1n,'TICK_UNINITIALIZED');
      return BigInt.asIntN(256,fields[1]);
    }};
}
async function leg(r,p,input,trace) {
  const entry={pool:p.pool,hash:p.hash,from:p.a,to:p.b,input,fee:p.fee};
  trace.push(entry);
  const [out,sqrt,crossed,quoterGas]=await r.call(quoter,'c6a5026a',[p.a,p.b,input,p.fee,0],4);
  Object.assign(entry,{out,sqrt,crossed,quoterGas});
  entry.simulation=await simulate(p,input,p.a<p.b);
  check(entry.simulation.left===0n,'PARTIAL');
  check(out>0n&&entry.simulation.out===out&&entry.simulation.sqrt===sqrt,'MATH_MISMATCH');
  return out;
}
function blank() {
  return [1n,100n,1000n].map(size=>({input:size*10n**18n,grossHype:null,nest:{status:'ABI_UNVERIFIED',output:null},
    routes:[1000,3000,10000].map(fee=>({fees:[fee,100],status:'BLOCKED',legs:[],whype:null,netHype:null}))}));
}
async function scan(rpc,requested,expectedHash=fingerprint) {
  const report={chainId:999,km,k,w,quoter,factory,manager,block:null,status:'BLOCKED',rows:blank()};
  try {
    check(BigInt(await rpc('eth_chainId'))===999n,'NETWORK');
    const getBlock=id=>rpc('eth_getBlockByNumber',[id,false]);
    const tag=requested==null?hex(BigInt((await getBlock('latest')).number)-1n):hex(BigInt(requested));
    const block=await getBlock(tag);
    check(block.number===tag&&/^0x[0-9a-f]{64}$/i.test(block.hash),'BLOCK');
    report.block={number:tag,hash:block.hash,utc:new Date(Number(BigInt(block.timestamp))*1000).toISOString()};
    async function pin(){
      check(await reader(rpc,tag).one(multi,'42cbb15c')===BigInt(tag),'BLOCK_IGNORED');
      check((await getBlock(tag)).hash===block.hash,'REORG');
    }
    await pin();
    const r=reader(rpc,tag);
    for(const a of [km,k,w,manager,factory]) await r.code(a);
    for(const a of [km,k,w]) check(await r.one(a,'313ce567')===18n,'DECIMALS');
    check(await r.one(manager,'551a5436')===BigInt(km),'MANAGER');
    const rows=blank();
    for(const row of rows) {
      row.grossHype=await r.one(manager,'2d55c5bf',[row.input]);
      check(row.grossHype>0n,'GROSS_ZERO');
    }
    try {
      report.quoterHash=await r.code(quoter);
      check(report.quoterHash===expectedHash,'QUOTER_CODE');
      check(await r.one(quoter,'c45a0155')===BigInt(factory),'QUOTER_FACTORY');
      check(await r.one(quoter,'4aa4a4fc')===BigInt(w),'QUOTER_WRAPPER');
      for(const row of rows) for(const route of row.routes) {
        try {
          const intermediate=await leg(r,await loadPool(r,km,k,route.fees[0]),row.input,route.legs);
          const out=await leg(r,await loadPool(r,k,w,100),intermediate,route.legs);
          route.whype=out;
          route.grossGapWei=row.grossHype-out;
          route.grossGapPpm=route.grossGapWei*1000000n/row.grossHype;
          route.status='SIMULATED';
        } catch(e){route.status='UNAVAILABLE';route.error=e.message}
      }
    } catch(e){report.dexError=e.message}
    await pin();
    report.rows=rows;
    const count=rows.flatMap(x=>x.routes).filter(x=>x.whype!=null).length;
    report.status=count===9?'PROJECT_X_COMPLETE':count?'PARTIAL_COVERAGE':'NO_QUOTES';
  }catch(e){report.error=e.message}
  return report;
}
function compare(a,b){
  if(!a.block||!b.block||a.block.hash!==b.block.hash||a.block.number!==b.block.number)return 'BLOCK_MISMATCH';
  if(a.status!=='PROJECT_X_COMPLETE'||b.status!=='PROJECT_X_COMPLETE')return 'INCOMPLETE';
  const normalize=r=>json(r.rows).replace(/"quoterGas": "\d+"/g,'"quoterGas": null');
  return normalize(a)===normalize(b)?'MATCH':'DISAGREE';
}
async function run(){
  const attempts=[];
  const sources=process.env.LV_RPC?[process.env.LV_RPC,process.env.LV_RPC_2].filter(Boolean):endpoints;
  let reference,verification='UNCONFIRMED';
  const seen=new Set();
  for(const endpoint of sources){
    const host=new URL(endpoint).hostname;
    if(seen.has(host))continue;
    seen.add(host);
    const report=await scan(transport(endpoint),reference?.block.number??process.argv[2]);
    attempts.push({endpoint:new URL(endpoint).origin,report});
    if(report.status==='PROJECT_X_COMPLETE'){
      if(reference){verification=compare(reference,report);break}
      reference=report;
    }
  }
  console.log(json({observedUtc:new Date().toISOString(),verification,attempts}));
  if(verification!=='MATCH')process.exitCode=2;
}
if(require.main===module)run();
module.exports={scan,reader,word,decode,leg,loadPool,transport,km,k,w,factory,quoter,manager,multi,fingerprint,json,compare};
