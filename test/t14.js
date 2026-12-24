// Lessons of the shared flights (1.0.14), on simulated quads: D too low without feedforward, overshoot made by the feedforward,
// 7″ whose D is naturally as strong as P, and proposals that stay within what pilots fly on each size.
global.CLI = require('../src/cli.js'); global.ANA = require('../src/analyze.js'); const MODEL = global.MODEL = require('../src/model.js');
const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), SIM = require('../src/sim.js'), V = '4.5', AX = ['roll', 'pitch', 'yaw'];
const HW5 = { prop: 5, blades: 3, frame: 'x', poles: 'auto', cells: 'auto' }, HW7 = { ...HW5, prop: 7 };
let bad = 0; const ok = (c, t) => { console.log((c ? 'OK    ' : 'ÉCHEC ') + t); if (!c) bad++; };
async function run(hw, q, P, D, F, tweak) {
  const pid = { P: [P, P, 45], I: [85, 88, 80], D: [D, D, 0], F: [F, F, F] }, u8 = SIM.generate({ seconds: 24, seed: 31, ...q, pid });
  const dec = await BBL.decode(u8, BBL.split(u8)[0]), A = ANA.analyze(dec, {}); if (tweak) tweak(A);
  const cur = { ...CLI.defaults(V), dshot_bidir: 'ON', simplified_pids_mode: 'OFF' };
  AX.forEach((x, a) => { cur['p_' + x] = pid.P[a]; cur['i_' + x] = pid.I[a]; cur['f_' + x] = F; cur['d_' + x] = cur['d_min_' + x] = pid.D[a]; });
  const fl = { ...MODEL.flownFromHeader(dec.header.raw, V), ...cur }, id = MODEL.identify(dec, A, fl, V, REC.hardware(hw, A, cur).cls);
  const out = REC.build({ A, cur, v: V, hw, style: 'freestyle', model: id ? { id, tune: MODEL.tune(id, fl, V, A, 'freestyle', REC.filterCaps(cur, A)), flown: fl } : null });
  const n = { ...cur }; for (const it of out.items) if (it.on) for (const c of it.changes) n[c.key] = c.to;
  return { cur, n, A };
}
const force = v => A => { for (const s of A.step) if (s) { s.ovs = v; s.ovsH = [v, v]; s.ok = true; } };
(async () => {
  const q5 = { g: 60000, lag: 15 };
  let r = await run(HW5, q5, 45, 17, 0, force(1.2));
  ok(r.n.d_min_roll > 17 && r.n.d_min_roll <= 22 && r.n.p_roll === 45, `5″ sans feedforward, D/P 0,38, dépassement 20 % : D 17→${r.n.d_min_roll}, P ${r.n.p_roll}`);
  r = await run(HW5, q5, 45, 35, 0, force(1.02));
  ok(r.n.d_min_roll <= 35 && r.n.p_roll >= 45, `même drone, D/P 0,78 : D 35→${r.n.d_min_roll}, P ${r.n.p_roll}`);
  r = await run(HW5, q5, 45, 36, 168, force(1.5));
  ok(r.n.f_roll < 168 && r.n.p_roll === 45 && r.n.d_min_roll === 36, `dépassement 50 % avec un gros feedforward : F 168→${r.n.f_roll}, P ${r.n.p_roll}, D ${r.n.d_min_roll}`);
  r = await run(HW7, { g: 24000, lag: 20 }, 60, 61, 124);
  ok(r.n.p_roll >= 60 && r.n.d_min_roll / r.n.p_roll >= 0.8, `7″ avec D/P 1,0 : P 60→${r.n.p_roll}, D 61→${r.n.d_min_roll}`);
  for (const [hw, q, P, lim] of [[HW5, q5, 78, [38, 79]], [HW5, q5, 39, [38, 79]], [HW7, { g: 24000, lag: 20 }, 46, [45, 86]]]) {
    r = await run(hw, q, P, Math.round(P * 0.8), 120); ok(r.n.p_roll >= lim[0] && r.n.p_roll <= lim[1], `${hw.prop}″ P ${P}→${r.n.p_roll}, dans la plage ${lim.join('-')}`);
  }
  console.log(bad ? `${bad} en échec` : 'Tout est bon'); process.exit(bad ? 1 : 0);
})();
