'use strict';
const {transport,json}=require('./scan.cjs');
const {contracts,topics,summarize}=require('./history.cjs');
const sample=require('./queue-sample.json');
const hex=n=>'0x'+n.toString(16);
const ensure=(ok,msg)=>{if(!ok)throw Error(msg)};
const canonical=log=>({logIndex:Number(BigInt(log.logIndex)),address:log.address.toLowerCase(),
  topics:log.topics.map(x=>x.toLowerCase()),data:log.data.toLowerCase()});
function relevant(log){
  const key=Object.keys(topics).find(k=>topics[k]===log.topics[0]?.toLowerCase());
  if(!key||contracts[key]!==log.address.toLowerCase())return false;
  return key!=='gross'||log.topics[1]?.toLowerCase()==='0x'+contracts.queued.slice(2).padStart(64,'0');
}
async function collect(rpc,range){
  if(range)ensure(range.length===2&&range.every(n=>Number.isSafeInteger(n)&&n>0)&&range[0]<=range[1]&&range[1]-range[0]<10000,'RANGE_1_TO_10000');
  ensure(BigInt(await rpc('eth_chainId'))===999n,'NETWORK');
  const end=range?range[1]:Math.max(...sample.transactions.map(x=>x.block));
  const readBlock=async n=>{
    const b=await rpc('eth_getBlockByNumber',[hex(n),false]);
    ensure(b.number===hex(n)&&/^0x[0-9a-f]{64}$/.test(b.hash),'BLOCK');
    return b;
  };
  const anchor=await readBlock(end);
  const expected=new Map();
  if(!range){
    for(const row of sample.transactions)expected.set(row.tx,row);
  }else{
    for(let i=range[0];i<=end;i+=500){
      const last=Math.min(i+499,end);
      const logs=await rpc('eth_getLogs',[{fromBlock:hex(i),toBlock:hex(last),
        address:[...new Set(Object.values(contracts))],topics:[Object.values(topics)]}]);
      ensure(Array.isArray(logs),'LOG_RESPONSE');
      for(const l of logs){
        if(!relevant(l))continue;
        const tx=l.transactionHash,block=Number(BigInt(l.blockNumber));
        ensure(!l.removed&&block>=i&&block<=last,'LOG_RANGE');
        if(!expected.has(tx))expected.set(tx,{tx,block,logs:[]});
        const row=expected.get(tx);
        ensure(row.block===block,'CONFLICT');
        row.logs.push(canonical(l));
      }
    }
  }
  const transactions=[];
  for(const row of expected.values()){
    const receipt=await rpc('eth_getTransactionReceipt',[row.tx]);
    ensure(receipt.transactionHash===row.tx&&receipt.status==='0x1'&&receipt.blockNumber===hex(row.block),'RECEIPT');
    const block=await readBlock(row.block);
    ensure(block.hash===receipt.blockHash,'BLOCK_HASH');
    const utc=new Date(Number(BigInt(block.timestamp))*1000).toISOString();
    if(row.utc)ensure(row.utc===utc,'TIME_MISMATCH');
    const logs=receipt.logs.filter(relevant).map(l=>{
      ensure(!l.removed&&l.transactionHash===row.tx&&l.blockHash===block.hash,'LOG_IDENTITY');
      return canonical(l);
    });
    const sort=a=>a.slice().sort((x,y)=>x.logIndex-y.logIndex);
    ensure(json(sort(row.logs))===json(sort(logs)),'LOG_MISMATCH '+row.tx);
    transactions.push({tx:row.tx,block:row.block,blockHash:block.hash,utc,logs});
  }
  ensure((await readBlock(end)).hash===anchor.hash,'REORG');
  const result={chainId:999,coverage:range?'range':'selected',range:range??null,anchor:anchor.hash,transactions};
  summarize(result);
  return result;
}
if(require.main===module){
  const args=process.argv.slice(2);
  collect(transport(process.env.LV_RPC||'https://rpc.hyperliquid.xyz/evm'),args.length?args.map(Number):null)
    .then(data=>console.log(json(data))).catch(e=>{console.error('BLOCKED',e.message);process.exitCode=2});
}
module.exports={collect};
