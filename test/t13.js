// Successive injections: fly, analyse, apply EVERYTHING proposed (PIDs and filters), fly again, five times. The tune must never drift:
// stability margins on the true drone, D-term filter and P/D balance stay sound, whatever the walls the drone bumps into.
global.CLI = require('../src/cli.js'); global.ANA = require('../src/analyze.js'); const MODEL = global.MODEL = require('../src/model.js');
const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), SIM = require('../src/sim.js'), AX = ['roll', 'pitch', 'yaw'];
const f = (x, n = 1) => x == null ? '–' : (+x).toFixed(n);
const WHOOP = { hw: { prop: 1.6, blades: 2, stator: '1102', kv: 22000, cells: '1', weight: 32, frame: 'whoop', poles: '12' }, q: { g: 60000, lag: 20, delay: 0.001, noise: 0.4 } };
const FIVE = { hw: { prop: 5, blades: 3, stator: '2306', kv: 1960, cells: '6', weight: 650, frame: 'x', poles: 'auto' }, q: { g: 124000, lag: 9.4, delay: 0.001 } };
// Marc's Meteor75 Pro before any injection (Dec 24)
const METEOR = { simplified_pids_mode: 'RPY', simplified_master_multiplier: 120, simplified_i_gain: 90, simplified_d_gain: 120, simplified_pi_gain: 120, simplified_dmax_gain: 40, simplified_feedforward_gain: 30, simplified_pitch_d_gain: 120, simplified_pitch_pi_gain: 95, simplified_dterm_filter_multiplier: 110,
  p_roll: 64, i_roll: 103, d_roll: 48, d_min_roll: 43, f_roll: 43, p_pitch: 64, i_pitch: 103, d_pitch: 67, d_min_pitch: 58, f_pitch: 42, p_yaw: 64, i_yaw: 103, f_yaw: 43, tpa_rate: 80,
  gyro_lpf1_static_hz: 0, gyro_lpf1_dyn_min_hz: 0, gyro_lpf1_dyn_max_hz: 500, dterm_lpf1_dyn_min_hz: 82, dterm_lpf1_dyn_max_hz: 165, dterm_lpf1_static_hz: 82, dterm_lpf2_static_hz: 165, dyn_notch_count: 1, dyn_notch_q: 400, dyn_notch_min_hz: 150, dyn_notch_max_hz: 300, dyn_idle_min_rpm: 30, iterm_relax_cutoff: 15 };
// what three injections of 1.0.11 had made of it (flight of 16:45)
const DRIFTED = { ...METEOR, simplified_pi_gain: 80, simplified_d_gain: 175, simplified_feedforward_gain: 45, simplified_gyro_filter_multiplier: 50, simplified_dterm_filter_multiplier: 50, gyro_lpf2_static_hz: 250, p_roll: 43, i_roll: 69, d_roll: 71, d_min_roll: 63, f_roll: 64, p_pitch: 42, i_pitch: 68, d_pitch: 97, d_min_pitch: 85, f_pitch: 64, dterm_lpf1_dyn_min_hz: 37, dterm_lpf1_dyn_max_hz: 75, dterm_lpf1_static_hz: 37, dterm_lpf2_static_hz: 75 };
const hits = [6, 13.2, 21];
const CASES = [
  ['75 mm, réglage d’origine, 3 chocs par vol', WHOOP, METEOR, { hits, sticks: 0.4 }],
  ['75 mm, réglage d’origine, vol propre', WHOOP, METEOR, {}],
  ['75 mm, presque pas de manche, 3 chocs', WHOOP, METEOR, { hits, sticks: 0.05, wash: 0 }],
  ['75 mm, réglage dérivé par 1.0.11, 3 chocs', WHOOP, DRIFTED, { hits, sticks: 0.4 }],
  ['5″ 6S, défauts Betaflight', FIVE, {}, {}],
  ['5″ 6S, 3 chocs par vol', FIVE, {}, { hits }],
];
const V = '4.5', only = process.argv[2];
async function one([name, d, s0, sim]) {
  let cur = { ...CLI.defaults(V), dshot_bidir: 'ON', ...s0 }; const hist = [];
  for (let i = 0; i < 6; i++) {
    const c = [0, 1].map(a => MODEL.controller(cur, a, 0.35, V));
    const tru = a => MODEL.loop({ g: d.q.g / 1000, fm: d.q.lag, tau: d.q.delay, c: 1.2, alpha: 0 }, c[a], 4000, 0.35);
    const L = [tru(0), tru(1)], h = { ms: Math.max(L[0].ms, L[1].ms), pm: Math.min(L[0].pm, L[1].pm), p: cur.p_roll, d: cur.d_min_roll, dp: cur.d_pitch / cur.p_pitch, df: cur.simplified_dterm_filter_multiplier, gf: cur.simplified_gyro_filter_multiplier, ff: cur.f_roll, yaw: cur.p_yaw };
    hist.push(h); if (i === 5) break;
    const u8 = SIM.generate({ seconds: 26, seed: 7 + i, ...d.q, ...sim, pid: { P: AX.map(x => cur['p_' + x]), I: AX.map(x => cur['i_' + x]), D: AX.map(x => cur['d_min_' + x]), F: AX.map(x => cur['f_' + x]) }, filt: { g1: c[0].g1 ? c[0].g1.hz : 3000, g2: cur.gyro_lpf2_static_hz, d1: c[0].d1.hz, d2: cur.dterm_lpf2_static_hz } });
    const dec = await BBL.decode(u8, BBL.split(u8)[0]), A = ANA.analyze(dec, {}); h.osc = Math.max(...A.osc.map(o => o ? o.db : 0)); h.ovs = Math.max(A.step[0] ? A.step[0].ovs : 0, A.step[1] ? A.step[1].ovs : 0);
    const fl = MODEL.flownFromHeader(dec.header.raw, V); Object.assign(fl, cur); const cls = REC.hardware(d.hw, A, cur).cls, id = MODEL.identify(dec, A, fl, V, cls);
    const T = id && MODEL.tune(id, fl, V, A, 'freestyle', REC.filterCaps ? REC.filterCaps(cur, A) : undefined);
    h.nd = A.noise.dterm; h.src = T ? 'modèle' : 'règles';
    const out = REC.build({ A, cur, v: V, hw: d.hw, style: 'freestyle', esc: null, model: id ? { id, tune: T, flown: fl } : null });
    cur = { ...cur }; for (const it of out.items) if (it.on) for (const x of it.changes) cur[x.logical || x.key] = x.to;
  }
  const a = hist[0], z = hist[5], errs = [], worst = Math.max(...hist.map(h => h.ms)), lim = Math.max(2.1, a.ms * 1.1);
  if (worst > lim) errs.push(`pic de sensibilité ${f(a.ms, 2)} → ${f(worst, 2)}`);
  if (hist.some(h => h.dp > Math.max(1.35, a.dp + 0.05))) errs.push(`D/P pitch monte à ${f(Math.max(...hist.map(h => h.dp)), 2)}`);
  if (Math.min(...hist.map(h => h.df)) < Math.min(80, a.df)) errs.push('filtre D trop fort');
  if (hist.some(h => h.yaw < 45 || h.yaw > a.yaw)) errs.push(`P yaw à ${Math.min(...hist.map(h => h.yaw))}`);
  if (a.ms > 2.6 && z.ms > a.ms * 0.75) errs.push('réglage dérivé non réparé');
  if (/presque pas/.test(name) && hist.some(h => h.p !== a.p || h.d !== a.d)) errs.push('PID modifiés sans mouvement de manche');
  console.log(`${errs.length ? 'ÉCHEC' : 'OK   '} ${name}${errs.length ? ' : ' + errs.join(', ') : ''}`);
  hist.forEach((h, i) => console.log(`      ${i ? 'après ' + i : 'départ '} : P ${h.p} D ${h.d} F ${h.ff} · D/P pitch ${f(h.dp, 2)} · filtres gyro ${h.gf} D ${h.df} · marge ${f(h.pm, 0)}° pic ${f(h.ms, 2)}${h.src ? ` · bruit D ${f(h.nd)} · dépassement ${f((h.ovs - 1) * 100, 0)} % (${h.src})` : ''}`));
  return errs.length;
}
(async () => { let bad = 0; for (const [i, c] of CASES.entries()) if (only === undefined || +only === i) bad += (await one(c)) ? 1 : 0; console.log(bad ? `${bad} en échec` : 'Aucune dérive'); process.exit(bad ? 1 : 0); })();
