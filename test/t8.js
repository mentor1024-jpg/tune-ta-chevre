// Closed loop: apply Tune ta chèvre's PID proposal to the simulated quad, fly again, repeat. The tune must improve and settle.
global.CLI = require('../src/cli.js'); const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), ANA = require('../src/analyze.js'), SIM = require('../src/sim.js');
const HW = { prop: 5, blades: 3, stator: '2306', kv: 2450, cells: 'auto', weight: 600, frame: 'x', poles: 'auto' };
const START = {
  'D trop faible, P fort': { P: [95, 98, 45], I: [85, 88, 80], D: [6, 7, 0], F: [110, 115, 100] },
  'P trop faible': { P: [24, 25, 45], I: [85, 88, 80], D: [27, 30, 0], F: [110, 115, 100] },
  'D trop fort': { P: [48, 50, 45], I: [85, 88, 80], D: [90, 95, 0], F: [110, 115, 100] },
  'Tout trop bas (×0,5)': { P: [24, 25, 22], I: [42, 44, 40], D: [14, 15, 0], F: [55, 58, 50] },
};
(async () => {
  let fail = 0;
  for (const [name, p0] of Object.entries(START)) {
    let pid = JSON.parse(JSON.stringify(p0)); const hist = [];
    for (let it = 0; it < 5; it++) {
      const u8 = SIM.generate({ seconds: 24, pid }); const A = ANA.analyze(await BBL.decode(u8, BBL.split(u8)[0]), {});
      const v = '4.5', cur = { ...CLI.defaults(v), simplified_pids_mode: 'OFF', dshot_bidir: 'ON' };
      ['roll', 'pitch', 'yaw'].forEach((ax, a) => { cur['p_' + ax] = pid.P[a]; cur['i_' + ax] = pid.I[a]; cur['d_' + ax] = pid.D[a]; cur['d_min_' + ax] = 0; cur['f_' + ax] = pid.F[a]; });
      const out = REC.build({ A, cur, v, hw: HW, style: 'freestyle', esc: null }), sc = REC.score(A, out.target);
      hist.push({ sc, ovs: Math.round((A.step[0].ovs - 1) * 100), t50: A.step[0].t50, t90: A.step[0].t90, pid: `P${pid.P[0]} I${pid.I[0]} D${pid.D[0]} F${pid.F[0]}` });
      const ch = out.items.find(i => i.id === 'pid').changes; if (!ch.length) break;
      ch.forEach(c => { const m = /^([pidf])_(roll|pitch|yaw)$/.exec(c.key); if (m) pid[m[1].toUpperCase()][['roll', 'pitch', 'yaw'].indexOf(m[2])] = +c.to; });
    }
    const first = hist[0].sc, best = Math.max(...hist.map(h => h.sc)), last = hist[hist.length - 1].sc;
    const ok = last >= first && last >= best - 5;
    if (!ok) fail++;
    console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${name} : score ${hist.map(h => h.sc).join(' → ')}`);
    hist.forEach((h, i) => console.log(`      vol ${i + 1} : ${h.pid} · dépassement ${h.ovs} % · t50 ${h.t50} ms · t90 ${h.t90} ms`));
  }
  console.log(fail ? `${fail} en échec` : 'Tous les réglages convergent'); process.exit(fail ? 1 : 0);
})();
