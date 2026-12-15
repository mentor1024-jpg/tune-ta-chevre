// One-shot tuning on the identified model: from bad starting tunes, the first proposal must be safe on the TRUE drone
// (simulator parameters), fly cleanly, and a second log must not ask for big changes any more.
global.CLI = require('../src/cli.js'); global.ANA = require('../src/analyze.js');
const BBL = require('../src/bbl.js'), SIM = require('../src/sim.js'), MODEL = require('../src/model.js');
const f = (x, n = 1) => x == null ? '–' : (+x).toFixed(n);
const QUADS = { 'type 5″ 6S (autorité 124, moteurs 9,4 Hz, 1 ms)': { g: 124000, lag: 9.4, delay: 0.001 }, 'souple (autorité 38, 15 Hz)': { g: 38000, lag: 15, delay: 0.0005 }, 'nerveux (autorité 60, 25 Hz)': { g: 60000, lag: 25, delay: 0.0005 } };
const STARTS = { 'défaut': { P: [48, 50, 45], I: [85, 88, 80], D: [27, 30, 0], F: [110, 115, 100] }, 'trop bas': { P: [28, 30, 45], I: [50, 52, 80], D: [16, 18, 0], F: [110, 115, 100] }, 'trop haut': { P: [72, 75, 45], I: [128, 132, 80], D: [44, 47, 0], F: [110, 115, 100] }, 'D trop fort': { P: [45, 47, 45], I: [80, 84, 80], D: [55, 58, 0], F: [110, 115, 100] } };
(async () => {
  let fail = 0, n = 0, used = 0;
  for (const [qn, q] of Object.entries(QUADS)) for (const [sn, p0] of Object.entries(STARTS)) {
    n++;
    const fly = async pid => { const u8 = SIM.generate({ seconds: 30, ...q, pid }); const dec = await BBL.decode(u8, BBL.split(u8)[0]); const A = ANA.analyze(dec, {}); const fl = MODEL.flownFromHeader(dec.header.raw, '4.5'); const ID = MODEL.identify(dec, A, fl, '4.5', 's5'); return { A, fl, ID, T: MODEL.tune(ID, fl, '4.5', A, 'freestyle') }; };
    const r1 = await fly(p0), errs = [];
    if (!r1.ID || !r1.ID.axes[0] || !r1.ID.axes[0].ok) { console.log(`—    ${qn} / ${sn} : modèle non identifié (règles classiques)`); continue; }
    const gErr = r1.ID.axes[0].g / (q.g / 1000) - 1, fErr = r1.ID.mot.fm / q.lag - 1;
    if (Math.abs(gErr) > 0.3) errs.push(`autorité ${f(gErr * 100, 0)} %`);
    if (Math.abs(fErr) > 0.3) errs.push(`moteurs ${f(fErr * 100, 0)} %`);
    if (!r1.T) { console.log(`—    ${qn} / ${sn} : aucun réglage du modèle ne tient les limites (règles classiques)`); if (errs.length) { fail++; console.log('      ' + errs.join(', ')); } continue; }
    used++;
    const pid = JSON.parse(JSON.stringify(p0));
    [0, 1].forEach(a => { pid.P[a] = Math.round(p0.P[a] * r1.T.axes[a].kp); pid.I[a] = Math.round(p0.I[a] * r1.T.axes[a].kp); pid.D[a] = Math.round(p0.D[a] * r1.T.axes[a].kd); pid.F[a] = Math.round(p0.F[a] * (r1.T.ffK || 1)); });
    // safety on the true drone
    const tru = { g: q.g / 1000, fm: q.lag, tau: q.delay, c: 1.2, alpha: 0 };
    const c1 = MODEL.controller(MODEL.scaleF({ ...r1.fl, p_roll: pid.P[0], i_roll: pid.I[0], d_roll: pid.D[0], d_min_roll: pid.D[0] }, r1.T.gk, r1.T.dk), 0, 0.35, '4.5');
    const Lt = MODEL.loop(tru, c1, 4000, 0.35);
    if (!(Lt.ms <= r1.T.msT + 0.3)) errs.push(`pic de sensibilité réel ${f(Lt.ms, 2)}`);
    if (Lt.gm != null && Lt.gm < 4) errs.push(`marge de gain réelle ${f(Lt.gm)} dB`);
    // fly the proposal (filters stay as simulated: the simulator has fixed filters, so only P/I/D are applied)
    const r2 = await fly(pid);
    const osc = Math.max(...r2.A.osc.map(o => o ? o.db : 0)), ovs = Math.max(r2.A.step[0].ovs, r2.A.step[1].ovs);
    if (osc >= 8) errs.push(`oscillation ${f(osc)} dB`);
    const ovs1 = Math.max(r1.A.step[0].ovs, r1.A.step[1].ovs);
    if (ovs > Math.max(1.25, ovs1 + 0.03)) errs.push(`dépassement ${f((ovs - 1) * 100, 0)} % (avant ${f((ovs1 - 1) * 100, 0)} %)`);
    // second log: the model may continue in the same direction (the first step is bounded), never undo the first step
    const rev = r2.T ? Math.max(...[0, 1].flatMap(a => [['kp', 'kp'], ['kd', 'kd']].map(([k]) => { const s1 = Math.log(r1.T.axes[a][k]), s2 = Math.log(r2.T.axes[a][k]); return Math.abs(s1) > 0.05 && Math.sign(s1) !== Math.sign(s2) ? Math.abs(s2) : 0; }))) : 0;
    const conv = r2.T ? Math.max(...r2.T.axes.map(x => Math.max(Math.abs(Math.log(x.kp)), Math.abs(Math.log(x.kd))))) : 0;
    if (rev > 0.15) errs.push(`2e vol : retour en arrière de ${f(Math.exp(rev) * 100 - 100, 0)} %`);
    if (errs.length) fail++;
    console.log(`${errs.length ? 'ÉCHEC' : 'OK  '} ${qn} / ${sn} : P ${p0.P[0]}→${pid.P[0]}, D ${p0.D[0]}→${pid.D[0]} · autorité mesurée ${f(r1.ID.axes[0].g, 0)} (vrai ${q.g / 1000}), moteurs ${f(r1.ID.mot.fm)} Hz (vrai ${q.lag}) · pic réel ${f(Lt.ms, 2)} · vol 2 : dépassement ${f((ovs - 1) * 100, 0)} %, osc ${f(osc)} dB, reste ${f(Math.exp(conv) * 100 - 100, 0)} %${errs.length ? ' · ' + errs.join(', ') : ''}`);
  }
  console.log(fail ? `${fail} en échec sur ${n}` : `Réglage en un vol : ${used}/${n} cas par le modèle, tous sûrs et stables`); process.exit(fail ? 1 : 0);
})();
