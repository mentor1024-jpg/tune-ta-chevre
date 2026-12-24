// PID profile choice: the target profile must end up equal to "active profile + proposed changes", the others untouched.
global.CLI = require('../src/cli.js'); const REC = require('../src/rec.js'); const SPEC = require('./bfspec.json');
const FULL = { '4.0': '4.0.6', '4.1': '4.1.7', '4.2': '4.2.11', '4.3': '4.3.3', '4.4': '4.4.4', '4.5': '4.5.6', '2025.12': '2025.12.6', '2026.6': '2026.6.3' };
let fails = 0, n = 0; const ok = (c, m) => { n++; if (!c) { fails++; console.log('✗ ' + m); } };
const same = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
const profOf = (o, v) => Object.fromEntries(Object.entries(o).filter(([k]) => { const c = CLI.cliName(k, v); return c && k !== 'level_limit' && CLI.section(c, v) === 'profile'; }).map(([k, x]) => [k, String(x)]));
for (const v of CLI.ORDER) {
  const head = `# Betaflight / STM32F405 (S405) ${FULL[v]} Dec 1 2026\nbatch start\n# master\nset motor_poles = 14\n`;
  const tail = a => `\n# restore original profile selection\nprofile ${a}\n\n# restore original rateprofile selection\nrateprofile 1\n\n# save configuration\nsave\n`;
  const src = 'set p_roll = 51\nset i_pitch = 91\nset profile_name = VOL\n', other = 'set p_roll = 33\nset d_pitch = 21\nset profile_name = TEST\nset level_limit = 40\n';
  for (const act of [0, 1, 2]) for (const kind of ['all', 'active']) {
    const blocks = [0, 1, 2].filter(i => kind === 'all' || i === act).map(i => `\nprofile ${i}\n\n# profile ${i}\n` + (i === act ? src : i === (act + 1) % 3 ? other : '')).join('');
    const p = CLI.parse(head + blocks + '\nrateprofile 0\n\n# rateprofile 0\n\nrateprofile 1\n\n# rateprofile 1\nset roll_srate = 70\n' + tail(act));
    const cur = CLI.effective(p, v);
    const ch = REC.build({ A: null, cur, v, hw: { prop: 5, blades: 3, stator: '2306', kv: 1960, cells: 'auto', weight: 650, frame: 'x', poles: 'auto' }, style: 'race', esc: null }).items.flatMap(i => i.changes);
    ch.push({ key: 'p_pitch', from: cur.p_pitch, to: 61 });
    const ref = profOf(CLI.effective(CLI.parse(CLI.applyToFile(p, ch, v)), v), v);
    for (const to of [0, 1, 2]) {
      const id = `${v} ${kind} actif ${act} → ${to}`, t = CLI.retarget(ch, p, v, cur, to);
      const full = CLI.applyToFile(t.p, t.changes, v), q = CLI.parse(full), txt = CLI.changesText(t.changes, t.p, v, { versionLabel: 'BF', date: 'x', summary: 'y' }), c = CLI.parse(txt);
      ok(q.activeProfile === to && c.activeProfile === to, id + ' : profil actif final');
      ok(q.activeRate === 1 && (!Object.keys(c.rates).length || same(Object.keys(c.rates), ['1'])), id + ' : rateprofile conservé');
      const got = profOf(CLI.effective(q, v), v); ok(same(got, ref), id + ' : contenu du profil cible ' + JSON.stringify(Object.entries(ref).filter(([k, x]) => got[k] !== x)));
      for (const i of [0, 1, 2]) if (i !== to) ok(same(q.profiles[i], p.profiles[i]), id + ` : profil ${i} intact`);
      if (to !== act && p.profiles[to]?.profile_name) ok(q.profiles[to].profile_name === 'TEST', id + ' : nom du profil gardé');
      ok(full.trim().endsWith('save') && full.match(/^save$/mg).length === 1, id + ' : save à la fin');
      // pasting only the changes over the current config gives the same profile
      const merged = { ...q, profiles: { [to]: { ...(p.profiles[to] || {}), ...c.profiles[to] } }, master: q.master, rates: q.rates };
      ok(same(profOf(CLI.effective(merged, v), v), ref), id + ' : changements seuls');
      for (const x of t.changes) { const s = SPEC[v][x.key]; ok(s && s.sec === (x.sec || CLI.section(x.key, v)), `${id} : ${x.key} absent ou mal placé`); }
      ok(!(kind === 'all' && to === (act + 1) % 3) || t.unknown.join() === 'level_limit', id + ' : réglage inconnu signalé ' + t.unknown);
    }
  }
  const t = CLI.retarget([{ key: 'p_roll', from: 45, to: 50 }], null, v, CLI.defaults(v), 2); // no CLI
  ok(t.p.activeProfile === 2 && t.changes.length > 15 && t.changes.find(c => c.key === 'p_roll').to === 50, v + ' : sans CLI');
}
console.log(fails ? `ÉCHEC : ${fails}` : 'OK', `(${n} vérifications)`); process.exit(fails ? 1 : 0);
