// Known-fault flights: the simulator injects one defect, Tune ta chèvre must detect it and correct in the right direction.
global.CLI = require('../src/cli.js'); const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), ANA = require('../src/analyze.js'), SIM = require('../src/sim.js');
const base = { P: [48, 50, 45], I: [85, 88, 80], D: [27, 30, 0], F: [110, 115, 100] };
const mk = (f) => ({ P: base.P.slice(), I: base.I.slice(), D: base.D.slice(), F: base.F.slice(), ...f });
const HW = { prop: 5, blades: 3, stator: '2306', kv: 2450, cells: 'auto', weight: 600, frame: 'x', poles: 'auto' };
async function run(opts) {
  const u8 = SIM.generate({ seconds: 24, ...opts }); const seg = BBL.split(u8)[0];
  const A = ANA.analyze(await BBL.decode(u8, seg), {});
  const pid = opts.pid || base, v = '4.5';
  const cur = { ...CLI.defaults(v), simplified_pids_mode: 'OFF', dshot_bidir: 'ON' };
  ['roll', 'pitch', 'yaw'].forEach((ax, a) => { cur['p_' + ax] = pid.P[a]; cur['i_' + ax] = pid.I[a]; cur['d_' + ax] = Math.round(pid.D[a] * 1.3); cur['d_min_' + ax] = pid.D[a]; cur['f_' + ax] = pid.F[a]; });
  const out = REC.build({ A, cur, v, hw: HW, style: 'freestyle', esc: null });
  const ch = {}; out.items.filter(i => i.on).forEach(i => i.changes.forEach(c => ch[c.key] = c));
  return { A, out, ch, cur, txt: out.items.map(i => i.why).join(' ') + ' ' + out.notes.join(' '), score: REC.score(A, out.target) };
}
const up = (r, k) => r.ch[k] && +r.ch[k].to > +r.ch[k].from, down = (r, k) => r.ch[k] && +r.ch[k].to < +r.ch[k].from;
const CASES = [
  ['Vol de référence (tune correct)', {}, r => [[r.score >= 70, `score ${r.score}`], [Math.max(r.A.step[0].ovs, r.A.step[1].ovs) < 1.08, `dépassement ${Math.round((Math.max(r.A.step[0].ovs, r.A.step[1].ovs) - 1) * 100)} %`]]],
  ['D trop faible et P fort → dépassement', { pid: mk({ P: [95, 98, 45], D: [6, 7, 0] }) }, r => [[r.A.step[0].ovs > 1.1, `dépassement roll ${Math.round((r.A.step[0].ovs - 1) * 100)} %`], [up(r, 'd_roll') || up(r, 'd_min_roll') || down(r, 'p_roll'), 'D monte ou P baisse']]],
  ['P trop faible (÷2) → rebond du terme I', { pid: mk({ P: [24, 25, 45] }) }, r => [[r.A.step[0].t90 > r.A.step[0].t50 * 3, `t50 ${r.A.step[0].t50} ms, t90 ${r.A.step[0].t90} ms`], [up(r, 'p_roll') && +r.ch.p_roll.to >= r.cur.p_roll * 1.12, 'P monte d\'au moins 12 %']]],
  ['D trop fort (×3,3) → D bruyant, réponse ralentie', { pid: mk({ D: [90, 95, 0] }) }, r => [[r.A.noise.dterm > 10, `bruit D ${r.A.noise.dterm.toFixed(1)}`], [down(r, 'd_roll') || down(r, 'd_min_roll'), 'le D baisse'], [down(r, 'dterm_lpf1_dyn_min_hz') || down(r, 'simplified_dterm_filter_multiplier'), 'filtre D renforcé']]],
  ['Bruit moteur ×5 → plus de filtrage', { noise: 5 }, r => [[r.A.noise.filt > 1.6 || r.A.noise.dterm > 6, `bruit gyro ${r.A.noise.filt.toFixed(2)}, D ${r.A.noise.dterm.toFixed(1)}`], [down(r, 'gyro_lpf1_dyn_min_hz') || down(r, 'dterm_lpf1_dyn_min_hz') || down(r, 'simplified_gyro_filter_multiplier') || down(r, 'simplified_dterm_filter_multiplier'), 'filtres abaissés']]],
  ['Drone très propre (bruit ×0,15) → moins de filtrage', { noise: 0.15, res: 0.2 }, r => [[r.A.noise.filt < 0.7, `bruit gyro ${r.A.noise.filt.toFixed(2)}`], [up(r, 'gyro_lpf1_dyn_min_hz') || up(r, 'simplified_gyro_filter_multiplier') || up(r, 'gyro_lpf2_static_hz'), 'filtres gyro relevés'], [!down(r, 'dterm_lpf1_dyn_min_hz'), 'filtre D pas renforcé']]],
  ['Résonance de châssis à 150 Hz', { resHz: 150, res: 2.5 }, r => [[r.A.resonance && Math.abs(r.A.resonance.hz - 150) <= 12, `résonance trouvée ${r.A.resonance ? r.A.resonance.hz + ' Hz' : 'aucune'}`], [r.ch.dyn_notch_min_hz ? +r.ch.dyn_notch_min_hz.to <= 140 : r.cur.dyn_notch_min_hz <= 140, 'notch dynamique descend sous 150 Hz']]],
  ['Oscillation à 45 Hz', { osc: { hz: 45, amp: 9 } }, r => [[r.A.osc.some(o => o && o.db >= 10 && Math.abs(o.hz - 45) < 6), `pic ${r.A.osc.map(o => o ? Math.round(o.hz) + ' Hz/' + Math.round(o.db) + ' dB' : '-').join(', ')}`], [/multiplicateur maître −10/.test(r.txt), 'gain global −10 %']]],
  ['Propwash fort (×3)', { wash: 3, seconds: 60 }, r => [[r.A.propwash && r.A.propwash.drop > r.A.propwash.cruise * 1.35, `propwash ×${r.A.propwash ? (r.A.propwash.drop / r.A.propwash.cruise).toFixed(2) : '-'}`], [up(r, 'd_roll') || /D dynamique|propwash/i.test(r.txt), 'plus de D dynamique']]],
  ['Moteurs saturés (gaz +45 %)', { thrAdd: 0.45 }, r => [[r.A.sat > 5, `saturation ${r.A.sat.toFixed(1)} %`], [r.A.satLow < 5 && !/multiplicateur maître −/.test(r.txt), 'saturation due au plein gaz : gain global conservé']]],
  ['Drone mou (autorité ÷2,5, moteurs lents)', { g: 15000, lag: 9 }, r => [[r.A.step[0].t50 > 16, `t50 ${r.A.step[0].t50} ms`], [/\+10 %|feedforward \+/.test(r.txt) || up(r, 'p_roll') || up(r, 'f_roll'), 'réponse renforcée (gain ou feedforward)']]],
];
(async () => {
  let fail = 0;
  for (const [name, opts, check] of CASES) {
    const r = await run(opts); const res = check(r);
    const ok = res.every(x => x[0]); if (!ok) fail++;
    console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${name}\n      ${res.map(x => (x[0] ? '✓ ' : '✗ ') + x[1]).join(' · ')}\n      changements : ${Object.values(r.ch).filter(c => !/_(rc_rate|srate|expo)$|rates_type/.test(c.key)).map(c => c.key + ' ' + c.from + '→' + c.to).join(', ')}`);
  }
  console.log(fail ? `${fail} cas en échec` : 'Tous les cas passent'); process.exit(fail ? 1 : 0);
})();
