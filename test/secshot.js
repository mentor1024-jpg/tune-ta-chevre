const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 const pg = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); const errs=[]; pg.on('pageerror', e => errs.push(e.message));
 await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl', '/tmp/e2e/cli_2025.12.txt']); await pg.waitForTimeout(300); await pg.click('#run');
 for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); if (/terminée|rreur/.test(await pg.textContent('#status'))) break; }
 await pg.waitForTimeout(800);
 for (const id of ['#summary', '#noiseTitle', '#stepTitle']) { await pg.$eval(id, e => { document.documentElement.style.scrollBehavior='auto'; scrollTo(0, e.getBoundingClientRect().top + scrollY - 80); }); await pg.waitForTimeout(400); await pg.screenshot({ path: `/tmp/pw/sec_${id.slice(1)}.png` }); }
 console.log('stepLead hidden', await pg.isHidden('#stepLead'), errs); await b.close(); })();
