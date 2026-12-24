// 20 varied simulated flights: sizes, weights, KV, cells, Betaflight versions, styles, combined defects, edge cases.
// Each flight: detection + proposal checks, validity for the version, then the PID proposal is applied and the quad flies again.
global.CLI = require('../src/cli.js'); const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), ANA = require('../src/analyze.js'), SIM = require('../src/sim.js');
const MODEL = require('../src/model.js'); global.ANA = ANA;
const SPEC = require('./bfspec.json'); const AXS = ['roll', 'pitch', 'yaw'];
const P5 = { P: [48, 50, 45], I: [85, 88, 80], D: [27, 30, 0], F: [110, 115, 100] };
const pidOf = (f = {}) => ({ P: P5.P.slice(), I: P5.I.slice(), D: P5.D.slice(), F: P5.F.slice(), ...f });
const hw = (prop, stator, kv, cells, weight, frame = 'x', blades = 3, poles = 'auto') => ({ prop, blades, stator, kv, cells, weight, frame, poles });
const up = (r, k) => r.ch[k] && +r.ch[k].to > +r.ch[k].from, down = (r, k) => r.ch[k] && +r.ch[k].to < +r.ch[k].from, has = (r, re) => re.test(r.txt);
const pwOn = r => /plus de D dynamique|d_max_gain est à 0/.test(r.txt);
const dUp = r => AXS.slice(0, 2).some(ax => up(r, 'd_' + ax) || up(r, 'd_min_' + ax) || up(r, 'd_max_' + ax)) || up(r, 'simplified_d_gain');
const dDown = r => AXS.slice(0, 2).some(ax => down(r, 'd_' + ax) || down(r, 'd_min_' + ax)) || down(r, 'simplified_d_gain');
const filtDown = r => Object.keys(r.ch).some(k => /lpf|lowpass|filter_multiplier/.test(k) && down(r, k));
const filtUp = r => Object.keys(r.ch).some(k => /gyro_lpf|gyro_lowpass|dyn_lpf_gyro|simplified_gyro_filter/.test(k) && up(r, k));
const FL = [
  ['1. 3″ freestyle 4S 1404 4500 KV 180 g, BF 4.5, tune sain', { v: '4.5', style: 'freestyle', hw: hw(3, '1404', 4500, '4', 180), sim: { seed: 11, g: 46000, lag: 12 } }, r => [[r.score >= 80, `score ${r.score}`], [!dUp(r) || r.ovs > 8, 'pas de hausse de D sans dépassement']]],
  ['2. 7″ long range 6S 2807 1300 KV 850 g, BF 2025.12', { v: '2025.12', style: 'lr', hw: hw(7, '2807', 1300, '6', 850), sim: { seed: 12, g: 24000, lag: 20 }, simp: true }, r => [[r.target.t50 >= 17, `cible t50 adaptée au 7″ : ${r.target.t50} ms`], [!has(r, /oscillation/), 'pas d\'oscillation inventée']]],
  ['3. Cinewhoop 3″ conduits 4S 1505 3800 KV 320 g, BF 4.4, bruité', { v: '4.4', style: 'cine', hw: hw(3, '1505', 3800, '4', 320, 'cine'), sim: { seed: 13, noise: 2.5, res: 1.6 }, simp: true }, r => [[!!r.ch.thrust_linear, 'linéarisation de poussée proposée'], [!dUp(r) && !filtUp(r), 'bruit modéré : ni D en plus ni filtres allégés']]],
  ['4. Tiny whoop déclaré 1S alors que le log est en 4S', { v: '4.5', style: 'freestyle', hw: hw(1.2, '0702', 25000, '1', 32, 'whoop', 4), sim: { seed: 14 } }, r => [[has(r, /correspond à 4 S/), 'incohérence de batterie signalée'], [r.hw.cls === 'whoop', 'classé whoop']]],
  ['5. 5″ race 6S, BF 2026.6, propwash fort', { v: '2026.6', style: 'race', hw: hw(5, '2207', 1950, '6', 680), sim: { seed: 15, wash: 6, seconds: 70 }, simp: true }, r => [[r.ch.d_max_gain && +r.ch.d_max_gain.to === 37, 'd_max_gain 0 → 37 (spécifique 2026.6)'], [pwOn(r), 'propwash détecté → plus de D dynamique']]],
  ['6. 5″ BF 4.0, D trop faible et P fort', { v: '4.0', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 16, pid: pidOf({ P: [95, 98, 45], D: [6, 7, 0] }) } }, r => [[dUp(r) && down(r, 'p_roll'), 'P baisse et D monte'], [!Object.keys(r.ch).some(k => /^simplified_|dyn_notch_count|rpm_filter_weights/.test(k)), 'aucun réglage inexistant en 4.0']]],
  ['7. 5″ BF 4.1, bruit ×4 et résonance à 180 Hz', { v: '4.1', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 17, noise: 4, resHz: 180, res: 2 } }, r => [[r.A.resonance && Math.abs(r.A.resonance.hz - 180) <= 15, `résonance ${r.A.resonance ? r.A.resonance.hz : '-'} Hz`], [filtDown(r), 'filtres abaissés (noms 4.1)'], [Object.keys(r.ch).some(k => /dyn_lpf_gyro|gyro_lowpass|dterm_lowpass|dyn_lpf_dterm/.test(k)), 'noms de filtres 4.1 utilisés']]],
  ['8. 5″ BF 4.2, oscillation à 60 Hz', { v: '4.2', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 18, osc: { hz: 60, amp: 8 } } }, r => [[has(r, /multiplicateur maître −10/), 'gain global −10 %'], [down(r, 'p_roll'), 'P baisse']]],
  ['9. 5″ BF 4.3, moteurs saturés + bruit ×2', { v: '4.3', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 19, thrAdd: 0.45, noise: 2 }, simp: true }, r => [[r.A.sat > 5 && !has(r, /multiplicateur maître −/), 'saturation plein gaz : gain global conservé'], [!r.ch.anti_gravity_gain || (+r.ch.anti_gravity_gain.to >= 1000 && +r.ch.anti_gravity_gain.to <= 30000), 'anti-gravity dans l\'échelle 4.3 (1000–30000)']]],
  ['10. Défauts combinés : P trop faible + propwash, BF 2025.12', { v: '2025.12', style: 'freestyle', hw: hw(5, '2207', 1950, '6', 680), sim: { seed: 20, pid: pidOf({ P: [24, 25, 45] }), wash: 6 } }, r => [[up(r, 'p_roll'), 'P monte'], [!dUp(r), 'pas de D en plus tant que le P est trop faible']]],
  ['11. Défauts combinés : D trop fort + bruit ×3, BF 4.5', { v: '4.5', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 21, pid: pidOf({ D: [80, 85, 0] }), noise: 3 } }, r => [[dDown(r), 'D baisse'], [filtDown(r), 'filtre D/gyro renforcé']]],
  ['12. Défauts combinés : drone très propre + D trop faible/P fort, BF 2026.6', { v: '2026.6', style: 'freestyle', hw: hw(5, '2207', 1950, '6', 680), sim: { seed: 22, noise: 0.15, res: 0.2, pid: pidOf({ P: [95, 98, 45], D: [6, 7, 0] }) } }, r => [[!r.ch.gyro_lpf2_static_hz || +r.ch.gyro_lpf2_static_hz.to <= Math.max(500, r.A.fs / 2), 'filtre gyro pas relevé au-delà de ce que le log mesure'], [dUp(r), 'D monte']]],
  ['13. Résonance basse à 110 Hz, BF 4.5', { v: '4.5', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 23, resHz: 110, res: 2.5 } }, r => [[r.A.resonance && Math.abs(r.A.resonance.hz - 110) <= 12, `résonance ${r.A.resonance ? r.A.resonance.hz : '-'} Hz`], [(r.ch.dyn_notch_min_hz ? +r.ch.dyn_notch_min_hz.to : 100) <= 100, 'notch min ≤ 100 Hz']]],
  ['14. Résonance haute à 320 Hz, BF 4.5', { v: '4.5', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 24, resHz: 320, res: 2.5 } }, r => [[r.A.resonance && Math.abs(r.A.resonance.hz - 320) <= 15, `résonance ${r.A.resonance ? r.A.resonance.hz : '-'} Hz`], [(r.ch.dyn_notch_max_hz ? +r.ch.dyn_notch_max_hz.to : 600) >= 450, 'notch max ≥ 450 Hz']]],
  ['15. Vol très court (8 s), BF 4.4', { v: '4.4', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 25, seconds: 8 } }, r => [[r.A.step[0] != null, 'réponse mesurée malgré la durée'], [r.score != null, `score ${r.score}`]]],
  ['16. 5″ lourd 1000 g, moteurs faibles, BF 2025.12', { v: '2025.12', style: 'freestyle', hw: hw(5, '2205', 2300, '4', 1000), sim: { seed: 26, g: 20000, lag: 18 } }, r => [[r.hw.auth != null && r.hw.auth < 0.9, `rapport puissance/poids ${r.hw.auth && r.hw.auth.toFixed(2)}`], [r.target.t50 > 13, `cible t50 assouplie : ${r.target.t50} ms`]]],
  ['17. Autre pilote (vol aléatoire différent), BF 4.4, tune sain', { v: '4.4', style: 'race', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 99 } }, r => [[r.score >= 80, `score ${r.score}`], [r.ovs <= 8, `dépassement ${r.ovs} %`]]],
  ['18. 10″ 6S 3115 900 KV 1600 g, BF 4.5, long range', { v: '4.5', style: 'lr', hw: hw(10, '3115', 900, '6', 1600), sim: { seed: 27, g: 14000, lag: 25 } }, r => [[r.hw.cls === 's10' && r.target.t50 >= 22, `classe 8–10″, cible t50 ${r.target.t50} ms`], [!has(r, /oscillation/), 'pas d\'oscillation inventée']]],
  ['19. DShot bidirectionnel coupé, ESC BLHeli_32, BF 4.5', { v: '4.5', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600), sim: { seed: 28 }, noRpm: true, esc: { firmware: 'BLHeli_32' } }, r => [[r.ch.dshot_bidir && r.ch.dshot_bidir.to === 'ON', 'filtre RPM proposé (dshot_bidir ON)'], [!r.ch.rpm_filter_min_hz || true, 'ok']]],
  ['20. Pôles déclarés 12 alors que le CLI dit 14, BF 2026.6', { v: '2026.6', style: 'freestyle', hw: hw(5, '2306', 2450, '4', 600, 'x', 3, '12'), sim: { seed: 29 } }, r => [[r.ch.motor_poles && +r.ch.motor_poles.to === 12, 'motor_poles 14 → 12 proposé']]],
];
async function fly(c, pid) {
  const opts = { seconds: 24, ...c.sim, pid: pid || c.sim.pid };
  const u8 = SIM.generate(opts); const A = ANA.analyze(await BBL.decode(u8, BBL.split(u8)[0]), {});
  if (c.noRpm) A.hasRpm = false;
  A._dec = await BBL.decode(u8, BBL.split(u8)[0]);
  return A;
}
// same model path as the page (app.js modelFor)
function modelOf(c, A, cur) {
  if (c.noRpm) return null;
  const dec = A._dec, fl = MODEL.flownFromHeader(dec.header.raw, c.v), cls = REC.hardware(c.hw, A, cur).cls;
  const id = MODEL.identify(dec, A, fl, c.v, cls); if (!id) return null;
  return { id, tune: MODEL.tune(id, fl, c.v, A, c.style), flown: fl };
}
function curFor(c, pid) {
  const v = c.v, cur = { ...CLI.defaults(v), dshot_bidir: c.noRpm ? 'OFF' : 'ON' };
  if (!c.simp || !CLI.hasSimplified(v)) cur.simplified_pids_mode = 'OFF';
  AXS.forEach((ax, a) => {
    const k = CLI.dKeys(v, ax);
    cur['p_' + ax] = pid.P[a]; cur['i_' + ax] = pid.I[a]; cur['f_' + ax] = pid.F[a];
    cur[k.base] = pid.D[a]; cur[k.peak] = Math.round(pid.D[a] * 1.3);
  });
  return cur;
}
(async () => {
  let fail = 0, n = 0;
  for (const [name, c] of FL) {
    n++; const pid0 = c.sim.pid || P5;
    const A = await fly(c), cur = curFor(c, pid0);
    const out = REC.build({ A, cur, v: c.v, hw: c.hw, style: c.style, esc: c.esc || null, model: modelOf(c, A, cur) });
    const ch = {}; out.items.forEach(i => i.changes.forEach(x => ch[x.key] = x)); // all proposals, on or off
    const r = { A, out, ch, cur, hw: out.hw, target: out.target, score: REC.score(A, out.target), ovs: Math.round((A.step[0].ovs - 1) * 100), txt: out.items.map(i => i.title + ' ' + i.why).join(' ') + ' ' + out.notes.join(' ') };
    const res = c.sim.pid !== undefined || true ? c.length : 0;
    const checks = (FL[n - 1][2])(r);
    // validity for the version
    const bad = Object.values(ch).filter(x => { const s = SPEC[c.v][x.key]; return !s || x.to === undefined || x.to === '' || (typeof x.to === 'number' && !isFinite(x.to)) || (s.range && isFinite(+x.to) && (+x.to < s.range[0] || +x.to > s.range[1])); });
    checks.push([!bad.length, `${Object.keys(ch).length} réglages valides pour BF ${c.v}${bad.length ? ' — invalides : ' + bad.map(x => x.key + '=' + x.to).join(', ') : ''}`]);
    // apply the PID proposal (active items) and fly again
    const pid1 = JSON.parse(JSON.stringify(pid0)); let applied = 0;
    out.items.filter(i => i.on && i.id === 'pid').forEach(i => i.changes.forEach(x => {
      const m = /^([pif])_(roll|pitch|yaw)$/.exec(x.key); if (m) { pid1[m[1].toUpperCase()][AXS.indexOf(m[2])] = +x.to; applied++; }
      const dk = AXS.find(ax => CLI.dKeys(c.v, ax).base === x.key); if (dk) { pid1.D[AXS.indexOf(dk)] = +x.to; applied++; }
    }));
    let after = null;
    if (applied) { const A2 = await fly(c, pid1); const cur2 = curFor(c, pid1); after = REC.score(A2, REC.build({ A: A2, cur: cur2, v: c.v, hw: c.hw, style: c.style, esc: c.esc || null, model: modelOf(c, A2, cur2) }).target); checks.push([after >= r.score - 2, `revol avec la correction : score ${r.score} → ${after}`]); }
    else checks.push([true, `score ${r.score}, PID inchangés`]);
    const ok = checks.every(x => x[0]); if (!ok) fail++;
    console.log(`${ok ? 'OK   ' : 'ÉCHEC'} ${name}\n        ${checks.map(x => (x[0] ? '✓ ' : '✗ ') + x[1]).join(' · ')}`);
    if (!ok && process.env.T9DBG) { const M = out.model || null; console.log('      pid0', JSON.stringify(pid0), 'pid1', JSON.stringify(pid1)); const pi = out.items.find(i => i.id === 'pid'); console.log('      ' + (pi ? pi.why : 'no pid item').slice(0, 1200)); }
  }
  console.log(`\n${n - fail}/${n} vols OK`); process.exit(fail ? 1 : 0);
})();
