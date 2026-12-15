// ESC firmware: target parsing, per-firmware advice, Betaflight side changes valid per version, stall detection.
global.CLI = require('../src/cli.js'); global.ESC = require('../src/esc.js');
const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), ANA = require('../src/analyze.js'), SIM = require('../src/sim.js');
const SPEC = require('./bfspec.json');
const hw = (prop, stator, kv, cells, weight, frame = 'x', blades = 3) => ({ prop, blades, stator, kv, cells, weight, frame, poles: 'auto' });
const H5 = hw(5, '2207', 1950, '6', 680), H4 = hw(5, '2306', 2450, '4', 600);
let fail = 0, n = 0;
const ok = (c, msg) => { n++; if (!c) fail++; console.log(`${c ? '✓' : '✗'} ${msg}`); };

function run({ v = '4.5', hw: h = H4, fw, cur: extra = {}, A = null, hdr = { looptime: 125, pidDenom: 2 }, style = 'freestyle', hasCli = true }) {
  const cur = { ...CLI.defaults(v), dshot_bidir: 'ON', ...extra };
  const escFw = ESC.normalize(fw, null);
  const out = REC.build({ A, cur, v, hw: h, style, esc: null, escFw, hdr, hasCli });
  const ch = {}; out.items.forEach(i => i.changes.forEach(x => ch[x.key] = { ...x, on: i.on, id: i.id }));
  const bad = Object.values(ch).filter(x => { const s = SPEC[v][x.key]; return !s || x.to === undefined || x.to === '' || (s.range && isFinite(+x.to) && (+x.to < s.range[0] || +x.to > s.range[1])); });
  const row = name => out.esc && out.esc.rows.find(r => r.name.startsWith(name));
  const txt = out.items.map(i => i.title + ' ' + i.why).join(' ') + ' ' + out.notes.join(' ') + ' ' + (out.esc ? [...out.esc.warn, ...out.esc.info].join(' ') : '');
  return { out, ch, bad, row, txt, E: out.esc };
}
let A0 = null; const fakeA = (o = {}) => ({ ...A0, desync: { count: 0, events: [] }, amps: null, ...o });

(async () => {
  { const u8 = SIM.generate({ seconds: 12, seed: 5 }); A0 = ANA.analyze(await BBL.decode(u8, BBL.split(u8)[0]), {}); }
  console.log('— Cibles BLHeli_S / Bluejay');
  const T = s => ESC.parseTarget(s);
  ok(T('J-H-40') && T('J-H-40').layout === 'J' && T('J-H-40').mcu === 'H' && T('J-H-40').dt === 40 && T('J-H-40').dtNs === 816, 'J-H-40 : layout J, BB2 48 MHz, temps mort 40 = 816 ns');
  ok(T('BLHeli_S / Bluejay Q-H-25').code === 'Q-H-25', '« BLHeli_S / Bluejay Q-H-25 » → Q-H-25');
  ok(T('A_L_10_REV16_0.HEX').mcu === 'L' && T('A_L_10_REV16_0.HEX').mhz === 24, 'A_L_10_REV16_0.HEX : BB1 24 MHz');
  ok(T('O_X_5').mcu === 'X' && T('O_X_5').dt === 5, 'O_X_5 : BB51, temps mort 5');
  ok(T('BLHeli_32 32.9') === null && T('') === null, 'pas de cible inventée sur un texte BLHeli_32');
  ok(ESC.family('BL32') === 'blheli_32' && ESC.family('BLHeli_32 32.9') === 'blheli_32' && ESC.family('BLHeli_S J-H-40') === 'blheli_s' && ESC.family('AM32') === 'am32', 'familles : BL32, BLHeli_32, BLHeli_S, AM32');

  console.log('— BLHeli_S 16.7');
  let r = run({ fw: { fw: 'blheli_s', version: '16.7', target: 'J-H-40' }, A: fakeA({ hasRpm: false }) });
  ok(r.ch.dshot_bidir && r.ch.dshot_bidir.to === 'OFF' && r.ch.dshot_bidir.on, 'dshot_bidir ON sans eRPM → OFF proposé');
  ok(!r.out.items.some(i => i.id === 'bidir'), 'pas de filtre RPM proposé sur BLHeli_S d’origine');
  ok(/Bluejay/.test(r.txt) && r.row('Fréquence PWM').to.startsWith('24'), 'PWM 24 kHz fixe, Bluejay suggéré');
  ok(r.row('Low RPM Power Protect').to === 'On', 'Low RPM Power Protect reste On');
  r = run({ fw: { fw: 'blheli_s', version: '16.7', target: 'J-H-40' }, A: fakeA() });
  ok(/Bluejay ou JESC/.test(r.txt) && !r.ch.dshot_bidir, 'eRPM dans le log avec « BLHeli_S » → incohérence signalée, rien coupé');

  console.log('— Bluejay');
  r = run({ fw: { fw: 'bluejay', version: '0.21', target: 'Q-H-25', pwm: '48' }, A: fakeA() });
  ok(r.row('Minimum Startup Power').to === '1010' && r.row('Maximum Startup Power').to === '1020', '4S : startup 1010/1020 (tableau Bluejay)');
  ok(!r.ch.dshot_idle_value, 'ralenti 5,5 % déjà conforme en 4S : inchangé');
  ok(r.ch.dshot_edt && r.ch.dshot_edt.to === 'ON', 'EDT proposé sur BF 4.5');
  ok(r.ch.dyn_idle_min_rpm ? !r.ch.dyn_idle_min_rpm.on : true, 'ralenti dynamique décoché par défaut (pas de mesure de courant)');
  r = run({ v: '4.4', hw: hw(1.2, '0702', 28500, '1', 30, 'whoop', 4), fw: { fw: 'bluejay', version: '0.21', target: 'O-H-5', pwm: '96' }, A: fakeA() });
  ok(!r.ch.dyn_idle_min_rpm && /Ralenti dynamique non proposé/.test(r.txt), '1S + BF 4.4 : ralenti dynamique non proposé');
  ok(r.ch.dshot_idle_value && r.ch.dshot_idle_value.to === 800, `1S 0702 28 500 KV : ralenti 8 % (${r.ch.dshot_idle_value && r.ch.dshot_idle_value.to})`);
  ok(r.row('Minimum Startup Power').to === '1040' && r.row('Maximum Startup Power').to === '1060', '1S 0702 28 500 KV temps mort 5 : 1040/1060');
  ok(r.row('Fréquence PWM').to === '48 kHz' && r.row('Power Rating').to.startsWith('1S'), 'whoop : 48 kHz, Power Rating 1S à vérifier');
  r = run({ v: '2025.12', hw: hw(1.2, '0802', 19500, '1', 32, 'whoop', 4), fw: { fw: 'bluejay', version: '0.21', target: 'A-H-70' }, A: fakeA() });
  ok(r.row('Minimum Startup Power').to === '1125' && r.ch.motor_idle && r.ch.motor_idle.to === 1600, 'temps mort 70 : 1125/1200, motor_idle 16 % (nom 2025.12)');
  ok(r.row('Fréquence PWM').to === '24 kHz', 'temps mort ≥ 30 : 24 kHz');
  r = run({ fw: { fw: 'bluejay', version: '0.21', target: 'A-L-10' }, cur: { motor_pwm_protocol: 'DSHOT600' }, hdr: { looptime: 250, pidDenom: 1 } });
  ok(r.ch.motor_pwm_protocol && r.ch.motor_pwm_protocol.to === 'DSHOT300', 'MCU L : DShot600 → DShot300');
  r = run({ fw: { fw: 'bluejay', version: '0.18', target: 'Q-H-25' } });
  ok(/ne fonctionnait pas du tout/.test(r.txt) && !r.row('Power Rating'), '0.18 : protection thermique défaillante signalée, pas de Power Rating');
  r = run({ fw: { fw: 'bluejay', version: '0.21', target: 'Q-H-25' }, cur: { motor_pwm_protocol: 'MULTISHOT' } });
  ok(r.ch.motor_pwm_protocol && /DSHOT/.test(r.ch.motor_pwm_protocol.to), 'Multishot avec Bluejay → DShot');

  console.log('— BLHeli_32');
  r = run({ hw: hw(7, '2807', 1300, '6', 850), style: 'lr', fw: { fw: 'blheli_32', version: '32.9' } });
  ok(r.row('Demag Compensation').to === 'High' && r.row('Low RPM Power Protect').to === 'On Adaptive' && /By RPM/.test(r.row('PWM Frequency').to) && r.row('Rampup Power').to === '25 %', '7″ 6S LR 32.9 : demag High, On Adaptive, PWM by RPM, rampup 25 %');
  r = run({ fw: { fw: 'blheli_32', version: '32.6 ou plus ancienne' }, cur: { dshot_bidir: 'OFF' } });
  ok(r.out.items.find(i => i.id === 'bidir') && !r.out.items.find(i => i.id === 'bidir').on, '≤ 32.6 : filtre RPM non coché');
  r = run({ v: '4.3', fw: { fw: 'blheli_32', version: '32.10' } });
  ok(!r.ch.dshot_edt, 'BF 4.3 : pas de dshot_edt (n’existe pas)');
  r = run({ v: '4.5', fw: { fw: 'blheli_32', version: '32.10' } });
  ok(r.ch.dshot_edt && r.ch.dshot_edt.to === 'ON', '32.10 + BF 4.5 : EDT proposé');

  console.log('— AM32');
  r = run({ hw: H5, fw: { fw: 'am32', version: '2.21' }, cur: { motor_pwm_protocol: 'DSHOT1200' } });
  ok(r.row('Motor KV').to === '1940' && r.row('Motor Poles').to === '14', 'KV 1950 → 1940 (pas de 40), 14 pôles');
  ok(r.ch.motor_pwm_protocol && r.ch.motor_pwm_protocol.to === 'DSHOT600', 'DShot1200 non géré par AM32 → DShot600');
  ok(r.row('Bi-Directional Mode').to === 'Off' && r.row('Stall Protection').to === 'Off' && r.row('Stuck Rotor Protection').to === 'On', 'mode 3D off, stall off, stuck rotor on');

  console.log('— Boucle PID et DShot');
  r = run({ fw: { fw: 'am32', version: '2.21' }, cur: { motor_pwm_protocol: 'DSHOT300' }, hdr: { looptime: 125, pidDenom: 1 } });
  ok(r.ch.motor_pwm_protocol && r.ch.motor_pwm_protocol.to === 'DSHOT600', 'PID 8 kHz + bidir en DShot300 → DShot600');
  r = run({ fw: { fw: 'am32', version: '2.21' }, cur: { motor_pwm_protocol: 'DSHOT300' }, hdr: { looptime: 125, pidDenom: 2 } });
  ok(!r.ch.motor_pwm_protocol, 'PID 4 kHz + bidir en DShot300 : suffisant, inchangé');
  r = run({ fw: { fw: 'am32', version: '2.21' }, hasCli: false });
  ok(!r.ch.motor_pwm_protocol && !r.ch.dshot_idle_value, 'sans CLI : aucun réglage moteur deviné');

  console.log('— Courant');
  r = run({ fw: { fw: 'blheli_32', version: '32.10', amps: '35' }, A: fakeA({ amps: { peak: 168, median: 20 } }) });
  ok(/plus que les 35 A/.test(r.txt), '168 A pour 4 ESC de 35 A → alerte');
  r = run({ fw: { fw: 'blheli_32', version: '32.10', amps: '55' }, A: fakeA({ amps: { peak: 120, median: 20 } }) });
  ok(/55 % des 55 A/.test(r.txt), '120 A pour 4 ESC de 55 A → 55 %');

  console.log('— Validité Betaflight pour chaque version');
  const FWS = [{ fw: 'blheli_s', version: '16.7', target: 'J-H-40' }, { fw: 'bluejay', version: '0.21', target: 'O-H-5' }, { fw: 'bluejay', version: '0.21', target: 'A-L-70' }, { fw: 'blheli_32', version: '32.10' }, { fw: 'am32', version: '2.21' }];
  let tot = 0, badAll = [];
  for (const v of CLI.ORDER || ['4.0', '4.1', '4.2', '4.3', '4.4', '4.5', '2025.12', '2026.6']) for (const fw of FWS) for (const h of [H4, hw(1.2, '0702', 28500, '1', 30, 'whoop', 4)]) for (const proto of ['DSHOT600', 'MULTISHOT', 'DSHOT1200']) {
    const x = run({ v, fw, hw: h, A: fakeA({ hasRpm: fw.fw !== 'blheli_s' }), cur: { motor_pwm_protocol: proto } });
    tot += Object.keys(x.ch).length; badAll.push(...x.bad.map(b => `${v} ${fw.fw}: ${b.key}=${b.to}`));
  }
  ok(!badAll.length, `${tot} réglages proposés, tous valides pour leur version${badAll.length ? ' — ' + [...new Set(badAll)].slice(0, 6).join(' ; ') : ''}`);

  console.log('— Décrochages moteur mesurés dans le log');
  const fly = async o => ANA.analyze(await BBL.decode(SIM.generate({ seconds: 16, ...o }), BBL.split(SIM.generate({ seconds: 16, ...o }))[0]), {});
  let fp = 0; for (const seed of [3, 7, 11, 19, 23]) { const A = await fly({ seed }); fp += A.desync.count; }
  ok(fp === 0, `5 vols sains : ${fp} faux décrochage`);
  const Ad = await fly({ seed: 7, desync: [{ m: 2, t: 6.2, dur: 0.08 }, { m: 0, t: 11.5, dur: 0.05 }] });
  ok(Ad.desync.count === 2 && Ad.desync.events[0].m === 2 && Math.abs(Ad.desync.events[0].t - 6.2) < 0.1, `2 décrochages simulés → ${Ad.desync.count} détectés (moteur ${Ad.desync.events.map(e => e.m + 1).join(', ')} à ${Ad.desync.events.map(e => e.t.toFixed(2)).join(', ')} s)`);
  r = run({ fw: { fw: 'bluejay', version: '0.21', target: 'Q-H-25' }, A: Ad });
  ok(r.row('Motor Timing').to.startsWith('30') && r.row('Demag Compensation').to === 'High' && /griller/.test(r.txt), 'décrochage → timing 30°, demag High, alerte');
  try {
    const fs = require('fs'); const u8 = new Uint8Array(fs.readFileSync('/tmp/real/5.bbl')); const segs = BBL.split(u8);
    let c = 0; for (const s of segs) { try { const A = ANA.analyze(await BBL.decode(u8, s), {}); c += A.desync ? A.desync.count : 0; } catch (e) { } }
    ok(c === 0, `log réel de l’Apex (${segs.length} vols) : ${c} décrochage`);
  } catch (e) { console.log('  (log réel absent)'); }

  console.log(`\n${n - fail}/${n} vérifications OK`); process.exit(fail ? 1 : 0);
})();
