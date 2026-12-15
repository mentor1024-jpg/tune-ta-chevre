const { chromium } = require('playwright-core');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const [scheme, w] of [['light', 1280], ['dark', 390], ['dark', 375], ['dark', 360], ['dark', 320]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: 800 }, colorScheme: scheme, deviceScaleFactor: 1 });
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto('file:///home/user/betatune/dist/index.html'); await p.waitForTimeout(400);
    const t0 = await p.evaluate(() => document.documentElement.dataset.theme);
    const bg0 = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await p.screenshot({ path: `/tmp/th_${scheme}_0.png` });
    await p.click('#theme'); await p.waitForTimeout(200);
    const t1 = await p.evaluate(() => document.documentElement.dataset.theme);
    const bg1 = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await p.screenshot({ path: `/tmp/th_${scheme}_1.png` });
    await p.reload(); await p.waitForTimeout(300);
    const t2 = await p.evaluate(() => document.documentElement.dataset.theme);
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    console.log(scheme, w, t0, bg0, '->', t1, bg1, 'reload', t2, 'overflow', ov, errs);
  }
  await b.close();
})();
