// real-phone conditions: no Web Serial, coarse pointer only
const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
 const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
 await ctx.addInitScript(() => { try { Object.defineProperty(Navigator.prototype, 'serial', { get: () => undefined }); } catch (e) {} });
 const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
 await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.waitForTimeout(500);
 console.log('usb hidden', await pg.isHidden('#usbBox'), 'ou hidden', await pg.isHidden('#orUsb'), 'hint', await pg.isVisible('.mhint'), 'drop text', await pg.textContent('.drop h3'));
 await pg.screenshot({ path: '/tmp/pw/mobreal.png' });
 await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl']); await pg.waitForTimeout(300); await pg.click('#run'); for (let i = 0; i < 80; i++) { await pg.waitForTimeout(250); if (/terminée|rreur/.test(await pg.textContent('#status'))) break; }
 const cv = await pg.$('#cSpec'); await cv.scrollIntoViewIfNeeded(); const bb = await cv.boundingBox(); await pg.touchscreen.tap(bb.x + bb.width * 0.4, bb.y + bb.height * 0.4); await pg.waitForTimeout(300);
 const tipShown = await pg.$eval('#cSpec', c => c.parentElement.querySelector('.tip').style.display); console.log('tooltip after tap', tipShown);
 await pg.screenshot({ path: '/tmp/pw/mobtip.png' });
 console.log('errs', errs); await b.close(); })();
