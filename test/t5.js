global.CLI=require('../src/cli.js');const REC=require('../src/rec.js'),BBL=require('../src/bbl.js'),ANA=require('../src/analyze.js'),SIM=require('../src/sim.js'),fs=require('fs');
(async()=>{const u8=new Uint8Array(fs.readFileSync('/tmp/demo.bbl'));const r=await BBL.decode(u8,BBL.split(u8)[0]);const A=ANA.analyze(r,{});
const txt=process.argv[2]?fs.readFileSync(process.argv[2],'utf8'):SIM.DEMO_CLI;
const p=CLI.parse(txt);const v=CLI.versionId(p.version)||'4.5';console.log('ver',p.version,v,'prof',p.activeProfile,p.activeRate);
const cur=CLI.effective(p,v);const out=REC.build({A,cur,v,hw:{prop:5,blades:3,stator:'2306',kv:2450,cells:'auto',weight:600,frame:'x',poles:'auto'},style:'freestyle',esc:null});
for(const it of out.items){console.log(`[${it.on?'x':' '}] ${it.group} — ${it.title}\n   ${it.why}\n   ${it.changes.map(c=>c.key+': '+c.from+' → '+c.to).join(' | ')}`)}
console.log(out.notes,'score',REC.score(A,out.target),'\nHW',JSON.stringify(out.hw,null,0),'\nharm',JSON.stringify(A.harm),'mnoise',JSON.stringify(A.mnoise),'maxHz',A.maxHz,'cells',A.vbat&&A.vbat.cells);
const ch=out.items.filter(i=>i.on).flatMap(i=>i.changes);
fs.writeFileSync('/tmp/full.txt',CLI.applyToFile(p,ch,v));fs.writeFileSync('/tmp/chg.txt',CLI.changesText(ch,p,v,{versionLabel:'BF',date:'x',summary:'y'}));
})();
