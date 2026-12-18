'use strict';
// Integer arithmetic for exact-input swaps. TickMath Q128.128 factors.
const factors = `fffcb933bd6fad37aa2d162d1a594001 fff97272373d413259a46990580e213a
fff2e50f5f656932ef12357cf3c7fdcc ffe5caca7e10e4e61c3624eaa0941cd0
ffcb9843d60f6159c9db58835c926644 ff973b41fa98c081472e6896dfb254c0
ff2ea16466c96a3843ec78b326b52861 fe5dee046a99a2a811c461f1969c3053
fcbe86c7900a88aedcffc83b479aa3a4 f987a7253ac413176f2b074cf7815e54
f3392b0822b70005940c7a398e4b70f3 e7159475a2c29b7443b29c7fa6e889d9
d097f3bdfd2022b8845ad8f792aa5825 a9f746462d870fdf8a65dc1f90e061e5
70d869a156d2a1b890bb3df62baf32f7 31be135f97d08fd981231505542fcfa6
9aa508b5b7a84e1c677de54f3e99bc9 5d6af8dedb81196699c329225ee604
2216e584f5fa1ea926041bedfe98 48a170391f7dc42444e8fa2`.split(/\s+/).map(x=>BigInt('0x'+x));
const Q=1n<<96n, MAX=(1n<<256n)-1n, D=1000000n;
const ceil=(a,b)=>(a+b-1n)/b;
function price(t) {
  if(!Number.isInteger(t)||Math.abs(t)>887272) throw Error('TICK_RANGE');
  let r=1n<<128n;
  for(let i=0;i<20;i++) if(Math.abs(t)&(1<<i)) r=r*factors[i]>>128n;
  return ceil(t>0?MAX/r:r,1n<<32n);
}
// Stop at every bitmap word boundary, including uninitialized ticks.
// Skipping these boundaries changes per-step fee rounding.
async function nextTick(t,spacing,down,bitmap) {
  const pos=Math.floor(t/spacing)+(down?0:1), word=Math.floor(pos/256);
  const bits=await bitmap(word);
  let i=pos-word*256;
  while(i>=0&&i<256) {
    if((bits>>BigInt(i))&1n) return [(word*256+i)*spacing,true];
    i+=down?-1:1;
  }
  return [(word*256+(down?0:255))*spacing,false];
}
async function simulate({sqrt,tick,spacing,liquidity,fee,bitmap,net},input,down) {
  const f=BigInt(fee), limit=down?price(-887272)+1n:price(887272)-1n;
  if(input<=0n||input>=1n<<255n||f<0n||f>=D||!Number.isInteger(spacing)||spacing<=0||
     liquidity<0n||liquidity>=1n<<128n||sqrt<price(tick)||sqrt>price(tick+1)) throw Error('INVALID_STATE');
  let left=input,out=0n,steps=0;
  while(left && sqrt!==limit) {
    if(++steps>512) throw Error('STEP_BUDGET');
    const [t,initialized]=await nextTick(tick,spacing,down,bitmap);
    const boundary=price(Math.max(-887272,Math.min(887272,t)));
    const target=(down?boundary<limit:boundary>limit)?limit:boundary;
    const L=liquidity, a=L*Q, available=left*(D-f)/D;
    const required=p=>down?ceil(a*(sqrt-p),sqrt*p):ceil(L*(p-sqrt),Q);
    let p=target;
    if(available<required(target)) {
      if(!down) p=sqrt+available*Q/L;
      else p=a+available*sqrt<=MAX?ceil(a*sqrt,a+available*sqrt):ceil(a,a/sqrt+available);
    }
    const used=required(p);
    const paid=p===target?used+ceil(used*f,D-f):left;
    if(paid>left||paid<used||used<0n) throw Error('STEP_MATH');
    left-=paid;
    out+=down?L*(sqrt-p)/Q:a*(p-sqrt)/(p*sqrt);
    sqrt=p;
    if(p===boundary) {
      if(initialized) {
        liquidity+=(down?-1n:1n)*await net(t);
        if(liquidity<0n||liquidity>=1n<<128n) throw Error('LIQUIDITY_RANGE');
      }
      tick=down?t-1:t;
    }
  }
  return {out,sqrt,consumed:input-left,left,steps};
}
module.exports={price,nextTick,simulate};
