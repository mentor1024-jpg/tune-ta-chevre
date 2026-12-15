const BBL=require('../src/bbl.js'), SIM=require('../src/sim.js'), fs=require('fs');
(async()=>{
const t0=Date.now(); const u8=SIM.generate({seconds:24}); console.log('bytes',u8.length,'gen ms',Date.now()-t0);
fs.writeFileSync('/tmp/demo.bbl',u8);
const segs=BBL.split(u8); console.log(segs);
const t1=Date.now(); const r=await BBL.decode(u8,segs[0]); console.log('frames',r.frames,'corrupt',r.corrupt,'ms',Date.now()-t1);
const d=r.data; for (const k of ['loopIteration','time','gyroADC[0]','gyroUnfilt[0]','setpoint[0]','motor[0]','motor[3]','eRPM[0]','vbatLatest','rcCommand[3]']) { const a=d[k]; let mn=1e9,mx=-1e9; for(const v of a){mn=Math.min(mn,v);mx=Math.max(mx,v);} console.log(k,a.slice(0,3).join(','),'..',mn,mx); }
})();
