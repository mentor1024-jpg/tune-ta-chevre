const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 for (const [w,h,touch,theme] of [[1280,900,false,'dark'],[375,800,true,'light']]) {
 const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch }); const pg = await ctx.newPage(); const errs=[]; pg.on('pageerror', e => errs.push(e.message));
 await pg.addInitScript(t => localStorage.setItem('bt_theme', t), theme);
 await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.waitForTimeout(400);
 const btn = await pg.$('#frameInfoBtn'); await btn.scrollIntoViewIfNeeded();
 console.log(w, 'hidden before', await pg.isHidden('#frameInfo'));
 if (touch) await btn.tap(); else await btn.click(); await pg.waitForTimeout(200);
 console.log(w, 'visible after', await pg.isVisible('#frameInfo'), 'overflow', await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth));
 await pg.screenshot({ path: `/tmp/pw/finfo_${w}.png` });
 await pg.mouse.click(5, 5); await pg.waitForTimeout(150); console.log(w, 'closed by outside click', await pg.isHidden('#frameInfo'), errs); }
 await b.close(); })();
