const BBL=require('../src/bbl.js'),ANA=require('../src/analyze.js'),fs=require('fs');
(async()=>{const u8=new Uint8Array(fs.readFileSync(process.argv[2]||'/tmp/demo.bbl'));const r=await BBL.decode(u8,BBL.split(u8)[0]);
const t0=Date.now();const A=ANA.analyze(r,{});console.log('ms',Date.now()-t0);
console.log('fs',A.fs,'dur',A.duration.toFixed(1),'noise',A.noise,'res',A.resonance,'idleHz',A.idleHz,'motorHz',A.motorHz&&A.motorHz.map(x=>x&&Math.round(x)).join(' '));
A.step.forEach((s,i)=>s&&console.log(i,'peak',s.peak.toFixed(3),'tpk',s.tPeak.toFixed(1),'t50',s.t50,'t90',s.t90,'fin',s.final.toFixed(2),'n',s.n, s.y.filter((_,k)=>k%40==0).map(v=>v.toFixed(2)).join(' ')));
console.log('lag',A.lag,'pw',A.propwash,'sat',A.sat.toFixed(2),'mnoise',A.mnoise.toFixed(2),'ag',A.ag,'vbat',A.vbat,'thr',A.thrMean.toFixed(2));
})();
