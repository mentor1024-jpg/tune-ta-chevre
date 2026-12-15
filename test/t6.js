// For every Betaflight version: every proposed setting must exist in that version's settings.c,
// sit in the right CLI section and stay inside its limits.
global.CLI = require('../src/cli.js'); const REC = require('../src/rec.js'), BBL = require('../src/bbl.js'), ANA = require('../src/analyze.js'), fs = require('fs');
const SPEC = require('./bfspec.json');
const LOOK = { TABLE_RATES_TYPE: v => CLI.hasActual(v) ? ['BETAFLIGHT', 'RACEFLIGHT', 'KISS', 'ACTUAL', 'QUICK'] : ['BETAFLIGHT', 'RACEFLIGHT'], TABLE_OFF_ON: () => ['OFF', 'ON'], TABLE_BLACKBOX_SAMPLE_RATE: () => ['1/1', '1/2', '1/4', '1/8', '1/16'] };
const FULL = { '4.0': '4.0.6', '4.1': '4.1.7', '4.2': '4.2.11', '4.3': '4.3.3', '4.4': '4.4.4', '4.5': '4.5.6', '2025.12': '2025.12.6', '2026.6': '2026.6.3' };
(async () => {
  const As = [];
  for (const f of ['/tmp/demo.bbl', '/tmp/real/5.bbl']) { if (!fs.existsSync(f)) continue; const u8 = new Uint8Array(fs.readFileSync(f)); const segs = BBL.split(u8); const r = await BBL.decode(u8, segs[Math.min(3, segs.length - 1)]); As.push([f, ANA.analyze(r, {})]); }
  As.push(['cli seul', null]);
  let fails = 0, checked = 0;
  for (const v of CLI.ORDER) {
    const sp = SPEC[v];
    // a typical diff for this version, written with its own names
    const L = isL => isL ? ['set gyro_lowpass2_hz = 300', 'set dyn_lpf_gyro_min_hz = 220', 'set dshot_bidir = ON', 'set motor_poles = 14', 'profile 0', 'set d_min_boost_gain = 30', 'set dterm_lowpass2_hz = 140', 'rateprofile 0', 'set rates_type = BETAFLIGHT']
      : ['set gyro_lpf2_static_hz = 300', 'set dshot_bidir = ON', 'profile 0', 'set d_max_gain = 30', 'rateprofile 0'];
    const txt = `# Betaflight / STM32F405 (S405) ${FULL[v]} Dec 1 2026\n# master\n` + L(CLI.isLegacy(v)).join('\n') + '\n';
    const p = CLI.parse(txt), vid = CLI.versionId(p.version);
    if (vid !== v) { console.log('VERSION', v, vid); fails++; }
    const cur = CLI.effective(p, v);
    if (CLI.isLegacy(v) && (cur.gyro_lpf2_static_hz !== 300 || cur.d_max_gain !== 30)) { console.log('EFFECTIVE', v, cur.gyro_lpf2_static_hz, cur.d_max_gain); fails++; }
    for (const [name, A] of As) for (const style of Object.keys(REC.STYLES)) for (const esc of [null, { firmware: 'BLHeli_32' }]) for (const bid of ['ON', 'OFF']) {
      const c2 = { ...cur, dshot_bidir: bid };
      const out = REC.build({ A: A && bid === 'OFF' ? { ...A, hasRpm: false } : A, cur: c2, v, hw: { prop: 5, blades: 3, stator: '2306', kv: 1960, cells: 'auto', weight: 650, frame: 'x', poles: 'auto' }, style, esc });
      for (const it of out.items) for (const c of it.changes) {
        checked++;
        const s = sp[c.key];
        if (!s) { console.log(`ABSENT ${v} ${c.key} (${it.id}, ${name})`); fails++; continue; }
        const sec = CLI.section(c.key, v);
        if (sec !== s.sec) { console.log(`SECTION ${v} ${c.key}: ${sec} != ${s.sec}`); fails++; }
        if (s.range && isFinite(+c.to) && (+c.to < s.range[0] || +c.to > s.range[1])) { console.log(`RANGE ${v} ${c.key}=${c.to} not in ${s.range}`); fails++; }
        if (s.lookup && LOOK[s.lookup] && !LOOK[s.lookup](v).includes(String(c.to))) { console.log(`ENUM ${v} ${c.key}=${c.to}`); fails++; }
        if (String(c.from) === String(c.to)) { console.log(`NOOP ${v} ${c.key}`); fails++; }
      }
      // generated files must parse back to the proposed values
      const ch = out.items.filter(i => i.on).flatMap(i => i.changes), full = CLI.parse(CLI.applyToFile(p, ch, v));
      for (const c of ch) { const sec = CLI.section(c.key, v), t = sec === 'master' ? full.master : sec === 'profile' ? full.profiles[0] : full.rates[0]; if (!t || String(t[c.key]) !== String(c.to)) { console.log(`APPLY ${v} ${c.key}`); fails++; } }
    }
    // defaults: every default key exists on that version (simplified_*_mode OFF placeholders excepted)
    for (const k of Object.keys(CLI.defaults(v))) { const n = CLI.cliName(k, v); if (n && !sp[n] && !(CLI.isLegacy(v) && /^simplified_/.test(k))) { console.log(`DEFAULT ${v} ${k} -> ${n} absent`); fails++; } }
  }
  console.log(fails ? `ÉCHEC : ${fails}` : 'OK', `(${checked} réglages vérifiés)`);
  process.exit(fails ? 1 : 0);
})();
