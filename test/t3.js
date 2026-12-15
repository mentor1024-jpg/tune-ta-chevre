const BBL=require('../src/bbl.js'),ANA=require('../src/analyze.js'),SIM=require('../src/sim.js');
(async()=>{for (const [g,gy,lag] of [[38000,22000,15],[42000,25000,16]]){
const u8=SIM.generate({seconds:24,g,gy,lag});const r=await BBL.decode(u8,BBL.split(u8)[0]);const A=ANA.analyze(r,{});
console.log(g,gy,lag,'gyro max',Math.max(...r.data['gyroADC[0]']), A.step.map(s=>s&&[s.ovs.toFixed(2),s.peak.toFixed(2),s.t50,s.final.toFixed(2)].join('/')).join(' | '),'lag',A.lag.join(','),'sat',A.sat.toFixed(1),'dlow',A.noise.dLow.toFixed(2),'filt',A.noise.filt.toFixed(2))}})();
