// End-to-end in Chrome: drop the real log + a CLI of each Betaflight version, check results, toggles, downloads.
const { chromium } = require('playwright-core'); const fs = require('fs');
global.CLI = require('/home/user/betatune/src/cli.js'); const SPEC = require('/home/user/betatune/test/bfspec.json');
const PAGE = 'file:///home/user/betatune/dist/index.html', LOG = '/tmp/real/5.bbl';
let fails = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };
const waitDone = async pg => { for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); const s = await pg.textContent('#status'); if (/terminée|rreur/.test(s)) return s; } return await pg.textContent('#status'); };
async function download(pg, sel) { const [d] = await Promise.all([pg.waitForEvent('download', { timeout: 8000 }), pg.click(sel)]); return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), 'utf8') }; }
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const v of CLI.ORDER) {
    console.log(`\n== Betaflight ${v}`);
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
    const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
    await pg.goto(PAGE); await pg.waitForTimeout(500);
    ok(await pg.isHidden('#summary'), 'page vide au départ (résultats cachés)');
    await pg.setInputFiles('#iAll', [LOG, `/tmp/e2e/cli_${v}.txt`]); await pg.waitForTimeout(300); await pg.click('#run');
    const st = await waitDone(pg); ok(/terminée/.test(st), 'analyse : ' + st.slice(0, 90));
    const hint = await pg.textContent('#verHint'); ok(hint.includes(`Betaflight ${v}`), 'version : ' + hint.slice(0, 140));
    ok(await pg.isVisible('#summary') && await pg.isVisible('#compare'), 'sections de résultats affichées');
    const recs = await pg.$$eval('#recs .rec', e => e.length); ok(recs >= 4, `${recs} recommandations`);
    const rows0 = await pg.$$eval('#cmpT tbody tr:not(.cat)', e => e.length); ok(rows0 > 3, `${rows0} lignes dans la comparaison`);
    // downloads
    const full = await download(pg, '#dlFull'), chg = await download(pg, '#dlChg');
    ok(full.name.includes(v) && chg.name.includes(v), `fichiers : ${full.name}, ${chg.name}`);
    const pf = CLI.parse(full.text), sets = [...chg.text.matchAll(/^set (\S+) = (.*)$/mg)];
    const bad = sets.filter(([, k, x]) => { const s = SPEC[v][k]; if (!s) return true; if (s.range && isFinite(+x) && (+x < s.range[0] || +x > s.range[1])) return true; const sec = CLI.section(k, v), t = sec === 'master' ? pf.master : sec === 'profile' ? pf.profiles[0] : pf.rates[0]; return !t || String(t[k]) !== x.trim(); });
    ok(sets.length > 3 && !bad.length, `${sets.length} « set » dans le fichier de changements, tous valides pour ${v} et présents dans le CLI complet${bad.length ? ' — en erreur : ' + bad.map(x => x[1]).join(',') : ''}`);
    ok(/^save$/m.test(full.text) && full.text.includes('# name: Apex'), 'CLI complet : contenu d\'origine conservé + save');
    ok(/batch start[\s\S]*batch end[\s\S]*save/.test(chg.text), 'fichier de changements : batch start / batch end / save');
    // toggle the first active recommendation off
    const togs = await pg.$$('#recs .tog:checked');
    if (togs.length) { await togs[0].click(); await pg.waitForTimeout(300); const rows1 = await pg.$$eval('#cmpT tbody tr:not(.cat)', e => e.length); ok(rows1 < rows0, `décocher une recommandation retire ses lignes (${rows0} → ${rows1})`); await togs[0].click(); }
    ok(!errs.length, 'aucune erreur JavaScript' + (errs.length ? ' : ' + errs.join(' | ') : ''));
    if (v === '4.1') await pg.screenshot({ path: '/tmp/e2e/v41_recs.png', fullPage: false, clip: undefined }).catch(() => { });
    await ctx.close();
  }
  // Extra paths: paste, manual version, wrong files, removal, big file
  console.log('\n== Autres parcours');
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }); const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto(PAGE); await pg.waitForTimeout(400);
  await pg.click('#pasteBtn'); await pg.fill('#cliText', fs.readFileSync('/tmp/e2e/cli_4.4.txt', 'utf8'));
  let st = await waitDone(pg); ok(/terminée/.test(st) && (await pg.textContent('#verHint')).includes('4.4'), 'CLI collé (sans log) : analyse en 4.4');
  await pg.selectOption('#ver', '2026.6'); await pg.waitForTimeout(300);
  ok((await pg.textContent('#verHint')).includes('2026.6'), 'choix manuel de version pris en compte : ' + (await pg.textContent('#verHint')).slice(0, 120));
  fs.writeFileSync('/tmp/e2e/random.txt', 'hello world\nnot a config\n');
  await pg.setInputFiles('#iAll', ['/tmp/e2e/random.txt']); await pg.waitForTimeout(500);
  ok(/ni un log/.test(await pg.textContent('#status')), 'fichier inconnu refusé avec un message clair');
  await pg.setInputFiles('#iAll', ['/tmp/big20.bbl']); await pg.waitForTimeout(300); await pg.click('#run'); const t = Date.now(); st = await waitDone(pg);
  ok(/terminée/.test(st), `log de 19,4 Mo : ${((Date.now() - t) / 1000).toFixed(1)} s, ${st.slice(0, 70)}`);
  await pg.click('#xBbl'); await pg.click('#xCli'); ok((await pg.textContent('#fBbl')).includes('pas encore') && (await pg.textContent('#fCli')).includes('pas encore'), 'boutons × : log et CLI retirés');
  await pg.click('#run'); await pg.waitForTimeout(300); ok(/Ajoutez au moins/.test(await pg.textContent('#status')), 'Analyser sans fichier : message clair');
  ok(!errs.length, 'aucune erreur JavaScript' + (errs.length ? ' : ' + errs.join(' | ') : ''));
  await b.close();
  console.log(fails ? `\n${fails} vérification(s) en échec` : '\nToutes les vérifications passent'); process.exit(fails ? 1 : 0);
})();
