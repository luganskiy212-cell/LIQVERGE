const h = require('./historical.json');
const assert = require('node:assert/strict');
const [gross, net, delta] = h.traceWei.map(BigInt);
const words = h.confirmedData.slice(2).match(/.{64}/g).map(x=>BigInt('0x'+x));
assert.equal(BigInt(h.withdrawalData), gross);
assert.deepEqual(words,[64n,net,1n,0n]);
assert.equal(net+delta,gross);
assert.equal(gross/1000n,delta);
console.log('PASS | block',h.block,'| gross, net, delta in wei:', gross, net, delta);
