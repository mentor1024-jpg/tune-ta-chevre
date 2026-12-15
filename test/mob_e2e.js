const { chromium } = require('playwright-core'); const fs = require('fs');
let fails = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 for (const [name, w, h, dsf, ua] of [['iPhone 14', 390, 844, 3, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'], ['Android', 412, 915, 2.6, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36']]) {
  console.log('== ' + name);
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf, isMobile: true, hasTouch: true, userAgent: ua, acceptDownloads: true });
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  const cdp = await ctx.newCDPSession(pg); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.waitForTimeout(500);
  const [fc] = await Promise.all([pg.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null), pg.tap('#iAll', { force: true }).catch(e => console.log(e.message))]);
  ok(!!fc, 'tap sur « Choisir des fichiers » ouvre le sélecteur');
  const t0 = Date.now();
  if (fc) await fc.setFiles(['/tmp/real/5.bbl', '/tmp/e2e/cli_2025.12.txt']); else await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl', '/tmp/e2e/cli_2025.12.txt']);
  await pg.waitForTimeout(300); await pg.click('#run');
  let st = ''; for (let i = 0; i < 240; i++) { await pg.waitForTimeout(250); st = await pg.textContent('#status'); if (/terminée|rreur/.test(st)) break; }
  ok(/terminée/.test(st), `analyse (CPU ×4 plus lent) en ${((Date.now() - t0) / 1000).toFixed(1)} s : ${st.slice(0, 70)}`);
  ok(await pg.isVisible('#summary') && await pg.isVisible('#tune'), 'résultats affichés');
  const over = await pg.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; const bad = []; document.querySelectorAll('body *').forEach(e => { const r = e.getBoundingClientRect(); if (r.width && r.right > document.documentElement.clientWidth + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('.scroll,.code,pre,table,.cmp')) bad.push(e.tagName + '#' + e.id + '.' + e.className); }); return { sw: document.documentElement.scrollWidth - document.documentElement.clientWidth, bad: bad.slice(0, 6) }; });
  ok(over.sw <= 0, 'pas de débordement horizontal ' + JSON.stringify(over));
  const tg = await pg.$('#recs .rec .tog'); await tg.scrollIntoViewIfNeeded(); const n0 = await pg.$$eval('#recs .tog:checked', x => x.length); await tg.tap(); await pg.waitForTimeout(300);
  ok(await pg.$$eval('#recs .tog:checked', x => x.length) === n0 - 1, 'interrupteur au doigt');
  await tg.tap();
  const dlBtns = await pg.$$eval('button', bs => bs.filter(b => /Télécharger/.test(b.textContent) && b.offsetParent).map(b => '#' + b.id));
  for (const sel of dlBtns.slice(0, 2)) { const el = await pg.$(sel); await el.scrollIntoViewIfNeeded(); const [d] = await Promise.all([pg.waitForEvent('download', { timeout: 8000 }).catch(() => null), el.tap()]); ok(!!d, `téléchargement ${sel} : ${d ? d.suggestedFilename() : 'rien'}`); }
  const usb = await pg.textContent('#usbHint'); console.log('  USB :', usb.slice(0, 120));
  const mem = await pg.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) + ' Mo' : '?'); console.log('  mémoire JS', mem);
  ok(!errs.length, 'aucune erreur JS ' + errs.slice(0, 3).join(' | '));
  await pg.screenshot({ path: `/tmp/pw/mob_${w}.png` }); await ctx.close(); }
 console.log(fails ? fails + ' échecs' : 'Mobile : tout passe'); await b.close(); })();
