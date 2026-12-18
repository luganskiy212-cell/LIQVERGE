'use strict';
const {decode,manager:exchange,json}=require('./scan.cjs');
const {queue,manager}=require('./historical.json');
const topics={
  queued:'0x6d7849d2e2bd92aa975ff6f93d19909c5bf3bc8135c9aa4636cc408f157c6719',
  live:'0x28548bbbc7cb25985be116726050dcd6cfd4e4e9ba9824b90aae4eb0ead24fb5',
  batch:'0x9507387a6e8f5ba0ea66c946814daa61ef59235f18b5c2426346ba32e7733141',
  gross:'0x7a099160986916546b56e28a205ffd6c46adbedd273beac728fc0e6faf2dfb4c',
  paid:'0x57f17451e36e19989347873b840aaf02fcdae8c19f1c3f40f3de744aa124ee53'
};
const contracts={queued:queue,live:exchange,batch:queue,gross:manager,paid:queue};
function requireOk(ok,reason){if(!ok)throw Error(reason)}
function address(n){
  requireOk(n>0n&&n<1n<<160n,'ADDRESS');
  return '0x'+n.toString(16).padStart(40,'0');
}
function parse(log){
  const [signature,...indexed]=log.topics;
  const type=Object.keys(topics).find(t=>topics[t]===signature);
  requireOk(type&&contracts[type]===log.address.toLowerCase(),'CONTRACT_OR_EVENT');
  requireOk(!log.removed&&indexed.length===({live:2,gross:2,paid:2,queued:0,batch:0})[type],'LOG');
  const [who,index]=indexed.map(x=>decode(x,1)[0]);
  const words=n=>decode(log.data,n);
  if(type==='queued'){
    const [recipient,id,ghost]=words(3);
    return {type,recipient:address(recipient),id,ghost};
  }
  if(type==='live'){
    const [ordinaryHype,ordinaryFee,ordinaryShares,ordinaryId,blockedShares,id]=words(6);
    return {type,recipient:address(index),id,ordinaryHype,ordinaryFee,ordinaryShares,ordinaryId,blockedShares};
  }
  if(type==='batch'){
    const [smid,ghost,net,fee]=words(4);
    return {type,smid,ghost,net,fee};
  }
  if(type==='gross'){
    requireOk(address(who)===queue,'WRONG_QUEUE');
    return {type,smid:index,gross:words(1)[0]};
  }
  const [offset,net,count,...indexes]=words((log.data.length-2)/64);
  requireOk(offset===64n&&count>0n&&count===BigInt(indexes.length)&&new Set(indexes).size===indexes.length,'BATCH_ARRAY');
  return {type,recipient:address(who),id:index,net,indexes};
}
function summarize(dataset){
  requireOk(dataset.chainId===999,'CHAIN');
  const seen=new Set(),positions=new Set(),batches=new Map(),requests=new Map(),payments=[];
  const unique=(map,key,value)=>{requireOk(!map.has(key),'DUPLICATE');map.set(key,value)};
  const list=[...dataset.transactions].sort((a,b)=>a.block-b.block);
  let prev=0;
  for(const {tx,block,utc,logs} of list){
    const sec=Date.parse(utc)/1000;
    requireOk(/^0x[0-9a-f]{64}$/.test(tx)&&!seen.has(tx),'TX');
    requireOk(Number.isSafeInteger(block)&&block>0&&Number.isSafeInteger(sec)&&sec>=prev&&utc.endsWith('Z'),'TIME');
    prev=sec;seen.add(tx);
    const events=logs.map(log=>{
      const key=block+'/'+log.logIndex;
      requireOk(Number.isSafeInteger(log.logIndex)&&log.logIndex>=0&&!positions.has(key),'POSITION');
      positions.add(key);
      return {...parse(log),tx,block,utc,sec,logIndex:log.logIndex};
    });
    for(const e of events){
      if(e.type==='batch')unique(batches,e.smid,e);
      if(e.type==='queued'){
        const matching=events.filter(l=>l.type==='live'&&l.id===e.id&&l.recipient===e.recipient);
        requireOk(matching.length<=1,'AMBIGUOUS');
        unique(requests,e.id,{...e,live:matching[0]??null});
      }
      if(e.type==='paid')payments.push(e);
    }
  }
  const claimed=new Set();
  const observations=payments.map(p=>{
    const q=requests.get(p.id);
    if(q)requireOk(q.recipient===p.recipient&&(q.block<p.block||q.block===p.block&&q.logIndex<p.logIndex),'PAIR');
    for(const i of p.indexes){
      const key=p.id+'/'+i;
      requireOk(!claimed.has(key),'REPEATED_BATCH');claimed.add(key);
    }
    // A user batch index is local to the request. Never treat it as a manager ID.
    // Infer a possible single-request batch only from exact share and payout equality.
    const candidates=q&&p.indexes.length===1?[...batches.values()].filter(b=>
      b.ghost===q.ghost&&b.net===p.net&&q.block<b.block&&b.block<p.block):[];
    const b=candidates.length===1?candidates[0]:null;
    return {id:p.id,requested:q?.utc??null,paid:p.utc,requestTx:q?.tx??null,paymentTx:p.tx,
      blockedShares:q?.live?.blockedShares??null,ordinaryShares:q?.live?.ordinaryShares??null,
      ghostShares:q?.ghost??null,netWei:p.net,localIndexes:p.indexes,
      elapsedSeconds:q?p.sec-q.sec:null,possibleBatch:b?{smid:b.smid,tx:b.tx,utc:b.utc,
        beforeSeconds:b.sec-q.sec,afterSeconds:p.sec-b.sec}:null};
  });
  const grossRows=list.flatMap(({logs,tx})=>logs.filter(l=>l.topics[0]===topics.gross).map(l=>{
    const g=parse(l),b=batches.get(g.smid);
    if(b)requireOk(g.gross===b.net+b.fee,'GROSS_MISMATCH');
    return {smid:g.smid,tx,gross:g.gross,reconciled:!!b};
  }));
  return {coverage:dataset.coverage,transactions:seen.size,logs:positions.size,
    batches:[...batches.values()],grossRows,observations,eta:null};
}
if(require.main===module){
  const data=process.argv[2]?JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,'')):require('./queue-sample.json');
  console.log(json(summarize(data)));
}
module.exports={summarize,parse,contracts,topics};
