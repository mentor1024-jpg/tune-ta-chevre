// Browser check of the PID profile choice (paste a CLI, pick each profile, download). No log needed.
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const CLI = require('../src/cli.js'), SIM = require('../src/sim.js');
let fails = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };
const three = SIM.DEMO_CLI.replace(/\nrateprofile 0/, '\nprofile 1\n\n# profile 1\nset p_roll = 33\nset f_roll = 90\n\nprofile 2\n\n# profile 2\n\nrateprofile 0') + '\n# restore original profile selection\nprofile 0\n\n# save configuration\nsave\n';
(async () => {
  const b = await chromium.launch();
  for (const [name, vp] of [['bureau', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    console.log('== ' + name);
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 2, acceptDownloads: true }), pg = await ctx.newPage(), errs = [];
    pg.on('pageerror', e => errs.push(e.message));
    await pg.goto('file://' + path.resolve(__dirname, '../dist/index.html'));
    await pg.click('#pasteBtn'); await pg.fill('#cliText', three); await pg.click('#run');
    await pg.waitForFunction(() => /terminée|rreur/.test(document.querySelector('#status').textContent));
    ok(await pg.textContent('#profSeg [aria-pressed=true]') === 'Profil 1', 'profil actif présélectionné');
    ok(await pg.isHidden('#profHint'), 'pas de ligne « à vérifier » sans raison');
    // the pane shows the chosen profile first, named as in Betaflight Configurator
    const top = () => pg.evaluate(() => { const p = document.querySelector('#preNew'), y = p.getBoundingClientRect().top; const d = [...p.children].find(e => e.dataset.label && e.getBoundingClientRect().top >= y - 1); return d && d.getBoundingClientRect().top - y < 40 ? d.textContent.trim() + ' | ' + d.dataset.label : 'rien en haut'; });
    ok(await top() === 'profile 0 | Profil 1 : reçoit les réglages', 'au départ, le CLI s\'ouvre sur le profil actif : ' + await top());
    for (const n of [2, 3, 1]) {
      await pg.click(`#profSeg [data-p="${n - 1}"]`);
      ok(await top() === `profile ${n - 1} | Profil ${n} : reçoit les réglages`, 'en haut du CLI : ' + await top());
      ok(await pg.textContent('#profWarn') === `Attention : le profil ${n} sera écrasé par les réglages proposés.`, await pg.textContent('#profWarn'));
      ok(!(await pg.textContent('#preNew')).includes('reçoit'), 'le repère ne fait pas partie du CLI');
      for (const sel of ['#dlFull', '#dlChg']) {
        const [d] = await Promise.all([pg.waitForEvent('download'), pg.click(sel)]); const p = CLI.parse(fs.readFileSync(await d.path(), 'utf8'));
        ok(p.activeProfile === n - 1 && d.suggestedFilename().includes('profil' + n), `profil ${n} : ${d.suggestedFilename()}`);
      }
      const hl = await pg.$$eval('#preNew > div', els => { let s = ''; const r = {}; for (const e of els) { const t = e.textContent.trim(); if (/^(rate)?profile \d/.test(t)) s = t; if (e.classList.contains('add') && t.startsWith('set')) r[s || 'master'] = (r[s || 'master'] || 0) + 1; } return r; });
      ok(hl[`profile ${n - 1}`] > 0 && Object.keys(hl).filter(k => k.startsWith('profile')).length === 1, 'surlignage limité au profil choisi ' + JSON.stringify(hl));
      if (n === 2 && process.argv[2]) await pg.locator('.prof').evaluate(e => e.scrollIntoView()).then(() => pg.screenshot({ path: `${process.argv[2]}/prof_${name}.png` }));
    }
    ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'pas de débordement horizontal');
    ok(!errs.length, 'aucune erreur JavaScript ' + errs.join(' | ')); await ctx.close();
  }
  await b.close(); process.exit(fails ? 1 : 0);
})();
