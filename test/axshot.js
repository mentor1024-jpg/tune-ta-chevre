const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 for (const [w, h, touch] of [[1280, 900, false], [375, 800, true]]) {
 const pg = await (await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 2 : 1 })).newPage(); const errs=[]; pg.on('pageerror', e => errs.push(e.message));
 await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl', '/tmp/e2e/cli_2025.12.txt']); await pg.waitForTimeout(300); await pg.click('#run');
 for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); if (/terminée|rreur/.test(await pg.textContent('#status'))) break; }
 await pg.waitForTimeout(600);
 const go = async sel => { await pg.$eval(sel, e => { document.documentElement.style.scrollBehavior='auto'; scrollTo(0, e.getBoundingClientRect().top + scrollY - 90); }); await pg.waitForTimeout(300); };
 await go('.axhead'); await pg.screenshot({ path: `/tmp/pw/ax_${w}.png` });
 if (touch) await pg.tap('#axInfoBtn'); else await pg.click('#axInfoBtn'); await pg.waitForTimeout(300); await pg.screenshot({ path: `/tmp/pw/axi_${w}.png` });
 await go('#tune'); await pg.screenshot({ path: `/tmp/pw/fc_${w}.png` });
 const order = await pg.$$eval('section', s => s.map(x => x.id).join(',')); const nav = await pg.$$eval('nav .links a', a => a.map(x => x.textContent).join('|'));
 console.log(w, order, nav, 'overflow', await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth), errs); }
 await b.close(); })();
