const { chromium } = require('playwright-core');
(async () => { const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] }); let fails = 0;
for (const [w, h, dpr, dark] of [[390, 844, 3, 1], [768, 1024, 2, 0], [1440, 900, 2, 1]]) {
  const pg = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, colorScheme: dark ? 'dark' : 'light' }); const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.waitForTimeout(500);
  await pg.screenshot({ path: `/tmp/e2e/m${w}_start.png` });
  await pg.setInputFiles('#iAll', ['/tmp/real/5.bbl', '/tmp/e2e/cli_2025.12.txt']); await pg.waitForTimeout(300); await pg.click('#run');
  for (let i = 0; i < 60 && !/terminée|rreur/.test(await pg.textContent('#status')); i++) await pg.waitForTimeout(250);
  for (let k = 0; k < 3; k++) { await pg.evaluate(() => window.dispatchEvent(new Event('resize'))); await pg.waitForTimeout(300); }
  const over = await pg.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const cv = await pg.evaluate(() => [...document.querySelectorAll('canvas')].map(c => [c.id, c.width, c.height, c.getBoundingClientRect().width]));
  const okc = cv.every(([, cw, ch, bw]) => ch < 4000 && cw <= Math.ceil(bw * dpr) + 2);
  console.log(`${w}×${h} @${dpr}x ${dark ? 'sombre' : 'clair'} : débordement horizontal ${over}px, canvas ${cv.map(c => c[0] + ' ' + c[1] + '×' + c[2]).join(', ')}, erreurs ${errs.length}`);
  if (over > 0 || !okc || errs.length) fails++;
  for (const s of ['summary', 'noise', 'step', 'tune', 'compare']) { await pg.locator('#' + s).scrollIntoViewIfNeeded(); await pg.waitForTimeout(200); await pg.screenshot({ path: `/tmp/e2e/m${w}_${s}.png` }); }
  await pg.close();
}
await b.close(); console.log(fails ? fails + ' en échec' : 'Affichage correct partout'); })();
