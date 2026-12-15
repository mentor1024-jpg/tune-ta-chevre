// Fake Betaflight flight controller on navigator.serial (MSP v2 + CLI), flash = a real .bbl
const { chromium } = require('playwright-core'); const fs = require('fs');
const FLASH = process.argv[2] || '/tmp/real/5.bbl', CLITXT = fs.readFileSync(process.argv[3] || '/tmp/cli2025.txt', 'utf8'), MODE = process.argv[4] || 'flash';
const mock = ({ cli, mode }) => {
  const enc = new TextEncoder(); let flash = null;
  const crc8 = (b, f, t) => { let c = 0; for (let i = f; i < t; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0xD5) & 255 : (c << 1) & 255; } return c; };
  const frame = (cmd, p) => { const n = p.length, b = new Uint8Array(9 + n); b.set([36, 88, 62, 0, cmd & 255, cmd >> 8, n & 255, n >> 8]); b.set(p, 8); b[8 + n] = crc8(b, 3, 8 + n); return b; };
  const u32 = x => [x & 255, (x >> 8) & 255, (x >> 16) & 255, x >>> 24];
  class Port extends EventTarget {
    async open() {
      if (mode === 'busy') throw new DOMException('Failed to open serial port.', 'NetworkError');
      if (!flash) flash = new Uint8Array(await (await fetch('https://mock.local/flash.bin')).arrayBuffer());
      let ctl; const self = this; let inCli = false, line = '', rx = new Uint8Array(0);
      this.readable = new ReadableStream({ start(c) { ctl = c; } });
      const send = b => setTimeout(() => { try { ctl.enqueue(b); } catch { } }, 1);
      this.writable = new WritableStream({ write(chunk) {
        if (inCli) {
          const t = new TextDecoder().decode(chunk); send(enc.encode(t)); line += t;
          if (/\n/.test(line)) { const cmd = line.trim(); line = '';
            if (cmd === 'diff all') { const out = enc.encode(cli.replace(/\n/g, '\r\n') + '\r\n# '); for (let i = 0; i < out.length; i += 64) setTimeout(() => ctl.enqueue(out.slice(i, i + 64)), 2 + i / 64 * 0.3); }
            else if (cmd === 'exit') { send(enc.encode('\r\nRebooting')); setTimeout(() => { try { ctl.close(); } catch { } window.__rebooted = (window.__rebooted || 0) + 1; }, 30); }
          }
          return;
        }
        const n = new Uint8Array(rx.length + chunk.length); n.set(rx); n.set(chunk, rx.length); rx = n;
        while (rx.length) {
          if (rx[0] === 35) { inCli = true; rx = rx.slice(1); send(enc.encode("\r\nEntering CLI Mode, type 'exit' to return, or 'help'\r\n\r\n# ")); continue; }
          if (rx.length < 8) return; const cmd = rx[4] | rx[5] << 8, len = rx[6] | rx[7] << 8; if (rx.length < 9 + len) return;
          const p = rx.slice(8, 8 + len); rx = rx.slice(9 + len); window.__msp = (window.__msp || 0) + 1;
          const used = mode === 'empty' ? 0 : flash.length;
          if (mode === 'mute') continue;
          if (cmd === 1) send(frame(1, [0, 1, 47])); else if (cmd === 2) send(frame(2, [...enc.encode('BTFL')]));
          else if (cmd === 80) send(frame(80, [1, mode === 'sd' ? 2 : 1, 1, 1, 0]));
          else if (cmd === 70) send(frame(70, [3, ...u32(512), ...u32(16777216), ...u32(used)]));
          else if (cmd === 79) send(frame(79, [1, 4, 0, ...u32(1000), ...u32(2000)]));
          else if (cmd === 71) { const a = p[0] | p[1] << 8 | p[2] << 16 | p[3] << 24, sz = Math.min(p[4] | p[5] << 8, used - a); const d = flash.subarray(a, a + sz); if (mode === 'unplug' && a > used * 0.3) { try { ctl.error(new DOMException('The device has been lost.', 'NetworkError')); } catch { } return; } send(frame(71, [...u32(a), sz & 255, sz >> 8, 0, ...d])); }
        }
      } });
    }
    async close() { }
    getInfo() { return { usbVendorId: 0x0483, usbProductId: 0x5740 }; }
  }
  const port = new Port(); let granted = false;
  const serial = new EventTarget();
  serial.requestPort = async () => { granted = true; return port; };
  serial.getPorts = async () => granted ? [port] : [];
  Object.defineProperty(navigator, 'serial', { value: serial });
  window.__plug = () => { granted = true; const ev = new Event('connect'); Object.defineProperty(ev, 'target', { get: () => port }); serial.dispatchEvent(ev); };
};
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  let fails = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };
  async function scenario(name, mode, fn) {
    console.log('\n== ' + name);
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route('https://mock.local/flash.bin', r => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(FLASH) }));
    if (mode !== 'nousb') await ctx.addInitScript(mock, { cli: CLITXT, mode }); else await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'serial', { get: () => undefined, configurable: true }));
    const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message));
    await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.waitForTimeout(600);
    const hint = () => pg.textContent('#usbHint');
    const waitHint = async (re, s = 60) => { for (let i = 0; i < s * 4; i++) { const h = await hint(); if (re.test(h)) return h; await pg.waitForTimeout(250); } return await hint(); };
    await fn(pg, hint, waitHint);
    ok(!errs.length, 'aucune erreur JavaScript' + (errs.length ? ' : ' + errs.join(' | ') : ''));
    await ctx.close();
  }
  await scenario('Navigateur sans Web Serial (Firefox, Safari)', 'nousb', async (pg, hint) => { ok(await pg.isDisabled('#usbBtn') && /Chrome ou Edge/.test(await hint()), 'bouton grisé + ' + (await hint()).slice(0, 80)); });
  await scenario('Clic sur le bouton, flash pleine', 'flash', async (pg, hint, waitHint) => {
    await pg.click('#usbBtn'); const h = await waitHint(/^Drone lu|impossible/, 90); ok(/configuration et log \(16,0 Mo\)/.test(h), h.slice(0, 90));
    for (let i = 0; i < 60 && !/terminée|rreur/.test(await pg.textContent('#status')); i++) await pg.waitForTimeout(250);
    console.log('    statut : ' + (await pg.textContent('#status')).slice(0, 120));
    ok(/228.010/.test(await pg.textContent('#status')), 'analyse identique au fichier déposé à la main (228 010 échantillons)');
    ok(await pg.evaluate(() => window.__rebooted) === 1, 'une seule sortie du CLI (exit), rien d\'autre écrit');
    await pg.evaluate(() => window.__plug()); await pg.waitForTimeout(2500);
    ok(await pg.evaluate(() => window.__rebooted) === 1, 'reconnexion après le redémarrage du drone : pas de nouvel import en boucle');
  });
  await scenario('Branchement d\'un drone déjà autorisé (détection automatique)', 'flash', async (pg, hint, waitHint) => {
    await pg.evaluate(() => window.__plug()); ok(/Drone détecté/.test(await waitHint(/Drone détecté/, 3)), 'drone détecté au branchement');
    ok(/^Drone lu/.test(await waitHint(/^Drone lu|impossible/, 90)), 'import automatique terminé sans clic');
  });
  await scenario('Débranchement pendant le téléchargement', 'unplug', async (pg, hint, waitHint) => {
    await pg.click('#usbBtn'); const h = await waitHint(/^Drone lu|impossible/, 60); ok(/débranché/.test(h), h.slice(0, 100));
    ok(!(await pg.isDisabled('#usbBtn')), 'bouton de nouveau utilisable');
  });
  await scenario('Port déjà occupé (Configurator ouvert)', 'busy', async (pg, hint, waitHint) => {
    await pg.click('#usbBtn'); const h = await waitHint(/impossible/, 10); ok(/fermez Betaflight Configurator/.test(h), h.slice(0, 110));
  });
  await scenario('Contrôleur de vol muet', 'mute', async (pg, hint, waitHint) => {
    await pg.click('#usbBtn'); const h = await waitHint(/impossible/, 20); ok(/ne répond pas/.test(h), h.slice(0, 110));
  });
  await scenario('Bouton Arrêter pendant le téléchargement', 'flash', async (pg, hint, waitHint) => {
    await pg.click('#usbBtn'); await waitHint(/Téléchargement du log : [2-9]/, 30); await pg.click('#usbStop');
    const h = await waitHint(/^Drone lu|impossible/, 30); ok(/début du log/.test(h) && /arrêté/.test(h), h.slice(0, 140));
  });
  await scenario('Logs sur carte SD', 'sd', async (pg, hint, waitHint) => { await pg.click('#usbBtn'); const h = await waitHint(/^Drone lu|impossible/, 20); ok(/carte SD/.test(h), h.slice(0, 100)); });
  await scenario('Mémoire Blackbox vide', 'empty', async (pg, hint, waitHint) => { await pg.click('#usbBtn'); const h = await waitHint(/^Drone lu|impossible/, 20); ok(/vide/.test(h), h.slice(0, 100)); });
  await b.close();
  console.log(fails ? `\n${fails} en échec` : '\nTous les scénarios USB passent'); process.exit(fails ? 1 : 0);
})();
