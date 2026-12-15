const ANA=require('../src/analyze.js');
// synthetic: sp random steps, gy = first-order lag + delay
const fs=2000,N=fs*20,sp=new Float32Array(N),gy=new Float32Array(N);let v=0,y=0;
for(let i=0;i<N;i++){ if(i%900==0) v=(Math.random()-0.5)*800; sp[i]=v; }
for(let i=0;i<N;i++){ y+= ( (i>10?sp[i-10]:0) - y)*0.05; gy[i]=y + (Math.random()-0.5)*20; }
const d={timeUs:Float64Array.from({length:N},(_,i)=>i*500),'gyroADC[0]':gy,'gyroADC[1]':gy,'gyroADC[2]':gy,'setpoint[0]':sp,'setpoint[1]':sp,'setpoint[2]':sp,'setpoint[3]':new Float32Array(N).fill(500)};
const A=ANA.analyze({data:d,header:{raw:{},motorOutput:[48,2047]}},{});const s=A.step[0];
console.log(s.peak,s.t50,s.final,s.y.filter((_,k)=>k%50==0).map(v=>v.toFixed(2)).join(' '));
