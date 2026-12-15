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
          if (cmd === 1) send(frame(1, [0, 1, 47])); else if (cmd === 2) send(frame(2, [...enc.encode('BTFL')]));
          else if (cmd === 80) send(frame(80, [1, mode === 'sd' ? 2 : 1, 1, 1, 0]));
          else if (cmd === 70) send(frame(70, [3, ...u32(512), ...u32(16777216), ...u32(used)]));
          else if (cmd === 79) send(frame(79, [1, 4, 0, ...u32(1000), ...u32(2000)]));
          else if (cmd === 71) { const a = p[0] | p[1] << 8 | p[2] << 16 | p[3] << 24, sz = Math.min(p[4] | p[5] << 8, used - a); const d = flash.subarray(a, a + sz); send(frame(71, [...u32(a), sz & 255, sz >> 8, 0, ...d])); }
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
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  await ctx.route('https://mock.local/flash.bin', r => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: fs.readFileSync(FLASH) }));
  await ctx.addInitScript(mock, { cli: CLITXT, mode: MODE });
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  await pg.goto('file:///home/user/betatune/dist/index.html'); await pg.waitForTimeout(1000);
  console.log('hint:', await pg.textContent('#usbHint'));
  const t = Date.now();
  if (process.env.AUTO) await pg.evaluate(() => window.__plug()); else await pg.click('#usbBtn');
  let last = '';
  for (let i = 0; i < 240; i++) { await pg.waitForTimeout(500); const h = await pg.textContent('#usbHint'); if (h !== last && i % 4 === 0) { console.log(((Date.now() - t) / 1000).toFixed(1) + 's', h.slice(0, 160)); last = h; } if (/^Drone lu|impossible/.test(h)) break; }
  console.log('final:', await pg.textContent('#usbHint'));
  for (let i = 0; i < 30; i++) { await pg.waitForTimeout(500); if (/terminée|rreur/.test(await pg.textContent('#status'))) break; }
  console.log('status:', await pg.textContent('#status'));
  for (const r of ['#fBbl', '#fCli', '#verHint']) console.log(r, '=>', await pg.textContent(r));
  console.log('rebooted', await pg.evaluate(() => window.__rebooted), 'msp', await pg.evaluate(() => window.__msp));
  await pg.locator('#start').scrollIntoViewIfNeeded(); await pg.screenshot({ path: '/tmp/usb1.png' });
  console.log('errs', errs.join(' // ')); await b.close();
})();
