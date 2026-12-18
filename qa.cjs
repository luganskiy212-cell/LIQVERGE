const fs = require('fs');
const assert = require('assert');
const e = JSON.parse(fs.readFileSync('explorer.json'));
const h = JSON.parse(fs.readFileSync('historical.json'));
const s = JSON.parse(fs.readFileSync('snapshot.json'));
const vals = e.EXLSTToHYPE.map(x => BigInt(x.HYPEraw));
assert.deepStrictEqual(vals, [1029368875332180433n,102936887533218043367n,1029368875332180433674n]);
assert.equal(vals[1], vals[0]*100n+67n);
assert.equal(vals[2], vals[0]*1000n+674n);
assert.equal(BigInt(h.traceWei[0])-BigInt(h.traceWei[1]), 921807707234896023n);
assert.equal(BigInt(h.traceWei[2]), 921807707234896023n);
assert.equal(vals[2]/10n,vals[1]);
assert.equal(vals[2]/1000n,vals[0]);
assert.deepStrictEqual(s.tests.map(t=>t.amountInKmHype),['1','100','1000']);
assert.equal(e.exLST.toLowerCase(),s.tokens.kmHYPE.address.toLowerCase());
for (const [i,t] of s.tests.entries()) {
 assert.equal(BigInt(t.amountInKmHype)*10n**18n, BigInt(e.EXLSTToHYPE[i].kmHYPEraw));
 assert.deepStrictEqual(Object.keys(t.routes).sort(),['direct','viaKHype']);
 for(const r of Object.values(t.routes)) {
  assert.strictEqual(r.amountOutNative,null);
  assert.strictEqual(r.gasCostNative,null);
  assert.ok(r.steps.length>=2);
  for(const step of r.steps) for(const key of ['amountIn','amountInConsumed','amountOut']) assert.strictEqual(step[key],null);
 }
}
console.log('PASS | conversion, 6 unquoted DEX routes, historical delta');
