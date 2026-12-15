const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 const pg = await (await b.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true })).newPage();
 await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl']); await pg.waitForTimeout(300); await pg.click('#run');
 for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); if (/terminée|rreur/.test(await pg.textContent('#status'))) break; }
 await pg.tap('#axInfoBtn'); await pg.waitForTimeout(300);
 console.log(await pg.evaluate(() => { const p = document.getElementById('axInfo'), r = p.getBoundingClientRect(), h = p.parentElement.getBoundingClientRect(); return { left: p.style.left, r: [r.left, r.right, r.width], h: [h.left, h.right], iw: innerWidth, cw: document.documentElement.clientWidth }; }));
 await b.close(); })();
