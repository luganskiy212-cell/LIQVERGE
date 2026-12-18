'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const sample=require('./queue-sample.json');
const {summarize}=require('./history.cjs');
const {collect}=require('./collect.cjs');
const {word}=require('./scan.cjs');
const data=summarize(sample);
test('selected history contains 9 batches and 4 payments',()=>{
  assert.deepEqual([data.transactions,data.logs,data.batches.length,data.observations.length],[16,21,9,4]);
  assert.equal(data.eta,null);
  assert.deepEqual(data.grossRows.map(g=>g.reconciled),[true,true]);
  assert.deepEqual(data.observations.map(p=>p.elapsedSeconds),[null,3447252,3446984,4059238]);
});
test('mixed request separates ordinary and blocked shares',()=>{
  const p=data.observations.find(x=>x.id===1n);
  assert.equal(p.ordinaryShares,96736703738472084349n);
  assert.equal(p.blockedShares,1068063761527915651n);
  assert.notEqual(p.ghostShares,p.blockedShares);
  assert.equal(p.possibleBatch,null);
});
test('manager id and per-request index differ',()=>{
  const p=data.observations.find(x=>x.id===4n);
  assert.equal(p.possibleBatch.smid,1n);
  assert.deepEqual(p.localIndexes,[0n]);
  assert.equal(p.possibleBatch.beforeSeconds,3363530);
  assert.equal(p.possibleBatch.afterSeconds,695708);
  assert.equal(p.netWei,BigInt(require('./historical.json').traceWei[1]));
});
test('do not erase two wei residual',()=>{
  const paid=data.observations.filter(p=>p.id<=3n).reduce((a,p)=>a+p.netWei,0n);
  assert.equal(data.batches[0].net-paid,2n);
});
for(const [reason,alter] of Object.entries({
  CHAIN:s=>s.chainId=1,
  CONTRACT_OR_EVENT:s=>s.transactions[0].logs[0].address='0x00',
  LOG:s=>s.transactions[0].logs[0].removed=true,
  TX:s=>s.transactions.push(s.transactions[0]),
  BATCH_ARRAY:s=>s.transactions[6].logs[0].data='0x'+word(32)+s.transactions[6].logs[0].data.slice(66),
  PAIR:s=>s.transactions[6].logs[0].topics[1]='0x'+word(42),
  GROSS_MISMATCH:s=>s.transactions[8].logs[0].data='0x'+word(7),
  POSITION:s=>s.transactions[0].logs[1].logIndex=12
})){
  test('reject '+reason,()=>{const s=structuredClone(sample);alter(s);assert.throws(()=>summarize(s),new RegExp(reason))});
}
const hex=n=>'0x'+n.toString(16);
function stub(mode){
  let reads=0;
  const hash=n=>'0x'+word(n);
  const logs=r=>r.logs.map(l=>({...l,logIndex:hex(l.logIndex),transactionHash:r.tx,blockNumber:hex(r.block),blockHash:hash(r.block)}));
  return async(method,[id]=[])=>{
    if(method==='eth_chainId')return '0x3e7';
    if(method==='eth_getBlockByNumber'){
      const r=sample.transactions.find(x=>hex(x.block)===id);
      return {number:id,hash:hash(mode==='reorg'&&++reads>17?0:r.block),timestamp:hex(Date.parse(r.utc)/1000)};
    }
    if(method==='eth_getLogs')return sample.transactions.filter(r=>r.block>=Number(id.fromBlock)&&r.block<=Number(id.toBlock)).flatMap(logs);
    assert.equal(method,'eth_getTransactionReceipt');
    const r=sample.transactions.find(x=>x.tx===id);
    return {transactionHash:id,status:'0x1',blockNumber:hex(r.block),blockHash:hash(r.block),logs:mode==='drop'?[]:logs(r)};
  };
}
test('replay all sampled receipts',async()=>assert.deepEqual(summarize(await collect(stub())),data));
test('bounded logs + receipt checks',async()=>{
  const s=await collect(stub(),[48992565,48992863]);
  assert.equal(s.transactions.length,2);
  assert.equal(summarize(s).observations.length,0);
  await assert.rejects(collect(stub(),[1,10001]),/RANGE/);
});
test('reject reorg and incomplete receipt',async()=>{
  await assert.rejects(collect(stub('reorg')),/REORG/);
  await assert.rejects(collect(stub('drop')),/LOG_MISMATCH/);
});
