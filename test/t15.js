// Lessons of the third search (1.0.15): advice that rested on two throttle chops, on full throttle or on a flight full of impacts.
global.CLI = require('../src/cli.js'); global.ANA = require('../src/analyze.js'); const MODEL = global.MODEL = require('../src/model.js');
const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), SIM = require('../src/sim.js'), V = '4.5';
let bad = 0; const ok = (c, t) => { console.log((c ? 'OK    ' : 'ÉCHEC ') + t); if (!c) bad++; };
const HW = { prop: 5, blades: 3, frame: 'x', poles: 'auto', cells: 'auto' };
async function flight(q) { const u8 = SIM.generate({ seconds: 40, seed: 31, ...q }); const dec = await BBL.decode(u8, BBL.split(u8)[0]); return { dec, A: ANA.analyze(dec, {}) }; }
function advise({ dec, A }, tweak, useModel) {
  A = { ...A }; tweak(A);
  const fl = MODEL.flownFromHeader(dec.header.raw, V), cur = { ...CLI.defaults(V), ...fl, dshot_bidir: 'ON', simplified_pids_mode: 'OFF', simplified_dterm_filter: 'OFF', simplified_gyro_filter: 'OFF' };
  const id = useModel ? MODEL.identify(dec, A, fl, V, 's5') : null;
  const out = REC.build({ A, cur, v: V, hw: HW, style: 'freestyle', model: id ? { id, tune: MODEL.tune(id, fl, V, A, 'freestyle', REC.filterCaps(cur, A)), flown: fl } : null });
  const n = { ...cur }; for (const it of out.items) if (it.on) for (const c of it.changes) n[c.key] = c.to;
  return { cur, n, txt: out.items.map(i => i.why).join(' ') + out.notes.join(' ') };
}
const same = (r, ...k) => k.every(x => +r.n[x] === +r.cur[x]);
const PID = ['p_roll', 'd_roll', 'd_min_roll', 'p_pitch', 'd_pitch', 'd_min_pitch'];
(async () => {
  const F = await flight({}), Fd = await flight({ pid: { P: [48, 50, 45], I: [85, 88, 80], D: [46, 48, 0], F: [120, 125, 120] } }), still = A => { A.step = A.step.map(s => s && { ...s, ovs: 1.2, ovsH: [1.2, 1.2], ok: true, t50: 13, t90: 25 }); A.satLow = 0; A.sat = 0; A.propwash = null; A.lag = [10, 10, 10]; A.noise = { ...A.noise, dterm: 3, filt: 1 }; A.mnoise = 0.6; A.shocks = []; };
  let r = advise(F, still);
  ok(same(r, ...PID), 'vol sain : P et D conservés');
  r = advise(F, A => { still(A); A.propwash = { drop: 20.6, cruise: 0.53, events: 2, sure: false }; });
  ok(same(r, ...PID), 'propwash ×39 lu sur 2 coupures de gaz : D conservé');
  r = advise(F, A => { still(A); A.propwash = { drop: 2, cruise: 1, events: 8, sure: true }; });
  ok(+r.n.d_roll > +r.cur.d_roll && same(r, 'p_roll'), `propwash ×2 confirmé sur 8 coupures : D max ${r.cur.d_roll}→${r.n.d_roll}`);
  r = advise(F, A => { still(A); A.propwash = { drop: 2, cruise: 1, events: 8, sure: true }; A.fs = 250; });
  ok(same(r, ...PID), 'même propwash dans un log à 250 Hz, bruit du D invisible : D conservé');
  r = advise(F, A => { still(A); A.sat = 19; A.satLow = 1.4; });
  ok(same(r, ...PID, 'f_roll') && /manche des gaz en haut/.test(r.txt), 'moteurs à 100 % plein gaz : PID conservés et expliqué');
  r = advise(F, A => { still(A); A.sat = 12; A.satLow = 9; });
  ok(+r.n.p_roll < +r.cur.p_roll, `moteurs à 100 % à mi-gaz : P ${r.cur.p_roll}→${r.n.p_roll}`);
  const noisy = A => { still(A); A.step = A.step.map(s => s && { ...s, ovs: 1.07, ovsH: [1.07, 1.07] }); A.noise = { ...A.noise, dterm: 12, filt: 1.4 }; A.mnoise = 2.2; };
  r = advise(Fd, A => { noisy(A); A.cleanS = 26; A.shocks = [[0, 1], [2, 3], [4, 5], [6, 7]]; });
  ok(same(r, ...PID, 'dterm_lpf1_dyn_min_hz') && /vérifiez d’abord les hélices/.test(r.txt), 'bruit fort après 4 chocs : rien n’est affaibli, contrôle mécanique demandé');
  r = advise(Fd, noisy);
  ok(+r.n.d_roll < +r.cur.d_roll, `même bruit sans choc : D ${r.cur.d_roll}→${r.n.d_roll}`);
  const W = (await flight({ wash: 6, seconds: 90 })).A.propwash, C = F.A.propwash;
  ok(W && W.sure, `propwash fort simulé : détecté (${W && W.events} coupures)`); ok(!C || !C.sure, 'vol simulé normal : pas de propwash annoncé');
  console.log(bad ? `${bad} en échec` : 'Tout est bon'); process.exit(bad ? 1 : 0);
})();
