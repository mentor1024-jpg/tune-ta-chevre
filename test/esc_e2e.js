// ESC firmware block: every firmware, real log + CLI, rendering, downloads, mobile, persistence.
const { chromium } = require('playwright-core'); const fs = require('fs');
global.CLI = require('/home/user/betatune/src/cli.js'); const SPEC = require('/home/user/betatune/test/bfspec.json');
const PAGE = 'file:///home/user/betatune/dist/index.html', LOG = '/tmp/real/5.bbl';
let fails = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };
const waitDone = async pg => { for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); const s = await pg.textContent('#status'); if (/terminée|rreur/.test(s)) return s; } return await pg.textContent('#status'); };
const CASES = [
  { fw: 'blheli_s', ver: '16.7', target: 'J-H-40', v: '2025.12' },
  { fw: 'bluejay', ver: '0.21', target: 'Q-H-25', pwm: '48', v: '2025.12' },
  { fw: 'blheli_32', ver: '32.9', amps: '45', v: '2025.12' },
  { fw: 'am32', ver: '2.21', amps: '55', v: '4.5' },
  { fw: 'bluejay', ver: '0.20', target: 'O_X_5', v: '4.3' },
];
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const c of CASES) {
    console.log(`\n== ${c.fw} ${c.ver} ${c.target || ''} · BF ${c.v}`);
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
    const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await pg.goto(PAGE); await pg.waitForTimeout(400);
    await pg.fill('#hwKv', '1960'); await pg.fill('#hwStator', '2207'); await pg.selectOption('#hwCells', '6');
    await pg.selectOption('#escFw', c.fw);
    const vers = await pg.$$eval('#escVer option', o => o.map(x => x.value)); ok(vers.includes(c.ver), `versions proposées : ${vers.filter(Boolean).join(', ')}`);
    await pg.selectOption('#escVer', c.ver);
    ok(await pg.isVisible('#escTargetF') === (c.fw === 'blheli_s' || c.fw === 'bluejay'), 'champ « Cible » visible seulement pour BLHeli_S / Bluejay');
    if (c.target) { await pg.fill('#escTarget', c.target); await pg.dispatchEvent('#escTarget', 'change'); ok(/temps mort/.test(await pg.textContent('#escNote')), 'cible décodée : ' + (await pg.textContent('#escNote')).slice(0, 90)); }
    if (c.pwm) await pg.selectOption('#escPwm', c.pwm);
    if (c.amps) { await pg.fill('#escAmps', c.amps); await pg.dispatchEvent('#escAmps', 'change'); }
    await pg.setInputFiles('#iAll', [LOG, `/tmp/e2e/cli_${c.v}.txt`]); await pg.waitForTimeout(300); await pg.click('#run');
    const st = await waitDone(pg); ok(/terminée/.test(st), 'analyse : ' + st.slice(0, 70));
    ok(await pg.isVisible('#esc'), 'section ESC affichée');
    const title = await pg.textContent('#escTitle'); ok(title.includes(c.ver), 'titre : ' + title);
    const rows = await pg.$$eval('.esctab tbody tr', e => e.length); ok(rows >= 5, `${rows} réglages ESC listés`);
    const notes = await pg.$$eval('#escBody .notes p', e => e.map(x => x.textContent)); console.log('     notes : ' + notes.map(n => n.slice(0, 80)).join(' | '));
    // Betaflight side changes valid
    const ch = await pg.$$eval('#cmpT tbody tr:not(.cat) td.k', e => e.map(x => x.textContent));
    const bad = ch.filter(k => !SPEC[c.v][k]); ok(!bad.length, `${ch.length} réglages Betaflight, tous existants en ${c.v}${bad.length ? ' — ' + bad.join(',') : ''}`);
    const escRecs = await pg.$$eval('#recs .rec', e => e.map(x => x.querySelector('h3').textContent).filter(t => /DShot|Ralenti moteur|EDT|bidirectionnel/.test(t))); console.log('     propositions moteurs/ESC : ' + (escRecs.join(' | ') || 'aucune'));
    await pg.locator('#dlEsc').scrollIntoViewIfNeeded(); await pg.waitForTimeout(900); const [d] = await Promise.all([pg.waitForEvent('download', { timeout: 8000 }), pg.click('#dlEsc')]);
    const txt = fs.readFileSync(await d.path(), 'utf8'); ok(/réglages ESC conseillés/.test(txt) && d.suggestedFilename().includes('esc'), `fiche ESC téléchargée : ${d.suggestedFilename()} (${txt.split('\n').length} lignes)`);
    await pg.locator('#esc').screenshot({ path: `/tmp/esc_${c.fw}_${c.ver}.png` });
    // persistence
    await pg.reload(); await pg.waitForTimeout(400);
    ok(await pg.inputValue('#escFw') === c.fw && await pg.inputValue('#escVer') === c.ver, 'firmware et version mémorisés après rechargement');
    ok(!errs.length, 'aucune erreur JavaScript' + (errs.length ? ' : ' + errs.join(' | ') : ''));
    await ctx.close();
  }
  // mobile
  console.log('\n== mobile 390 px, sombre');
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark', isMobile: true, hasTouch: true });
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(PAGE); await pg.waitForTimeout(400);
  await pg.selectOption('#escFw', 'bluejay'); await pg.selectOption('#escVer', '0.21'); await pg.fill('#escTarget', 'Q-H-25');
  await pg.setInputFiles('#iAll', [LOG, '/tmp/e2e/cli_2025.12.txt']); await pg.waitForTimeout(300); await pg.click('#run'); await waitDone(pg);
  const ov = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(ov <= 0, `débordement horizontal ${ov}px`);
  await pg.locator('#esc').screenshot({ path: '/tmp/esc_mobile.png' });
  await pg.goto(PAGE); await pg.waitForTimeout(300); await pg.locator('#escFw').scrollIntoViewIfNeeded(); await pg.screenshot({ path: '/tmp/esc_form_mobile.png' });
  ok(!errs.length, 'aucune erreur JavaScript');
  await b.close(); console.log(fails ? `\n${fails} échec(s)` : '\nToutes les vérifications passent'); process.exit(fails ? 1 : 0);
})();
