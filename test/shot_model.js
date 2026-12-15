const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 }); const pg = await ctx.newPage(); const errs=[]; pg.on('pageerror', e => errs.push(e.message));
 await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl', '/tmp/e2e/cli_2025.12.txt']); await pg.waitForTimeout(300); await pg.click('#run');
 for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); if (/terminée|rreur/.test(await pg.textContent('#status'))) break; }
 const fl = await pg.$$eval('#flight option', o => o.map(x => x.value + ':' + x.textContent)).catch(()=>[]); console.log('flights', fl.join(' | '));
 const sel = await pg.$('#flight'); if (sel) { await pg.selectOption('#flight', { index: 3 }).catch(()=>{}); await pg.waitForTimeout(3000); }
 const vis = await pg.isVisible('#modelCard'); console.log('modelCard visible', vis);
 if (vis) { const el = await pg.$('#modelCard'); await el.scrollIntoViewIfNeeded(); await el.screenshot({ path: '/tmp/pw/model.png' }); console.log(await pg.textContent('#modelCard')); }
 const pid = await pg.$$eval('#recs .rec', e => e.map(x => x.textContent).filter(t => /modèle/i.test(t)).map(t=>t.slice(0,1500))); console.log(pid.join('\n---\n'));
 console.log('errs', errs); await b.close(); })();
