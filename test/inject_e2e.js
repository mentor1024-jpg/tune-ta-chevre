// Browser check of the direct injection, against a simulated flight controller that keeps its settings like the real CLI
// (RAM vs saved, refusals, "exit" drops changes, "save" writes). Usage: node test/inject_e2e.js [screenshot folder]
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const CLI = require('../src/cli.js'), SIM = require('../src/sim.js'), SPEC = require('./bfspec.json');
let fails = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fails++; };
const three = SIM.DEMO_CLI.replace(/\nrateprofile 0/, '\nprofile 1\n\n# profile 1\nset p_roll = 33\nset f_roll = 90\n\nprofile 2\n\n# profile 2\n\nrateprofile 0') + '\n# restore original profile selection\nprofile 0\n\n# save configuration\nsave\n';
const NAMES = Object.keys(SPEC['4.5'].settings || SPEC['4.5']);
const mock = ({ names, cli, mode }) => {
  const enc = new TextEncoder(), known = new Set(names), fc = window.__fc = { cli, log: [], saved: null, exits: 0, opens: 0, ram: [] };
  const crc8 = (b, f, t) => { let c = 0; for (let i = f; i < t; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0xD5) & 255 : (c << 1) & 255; } return c; };
  const frame = (cmd, p) => { const n = p.length, b = new Uint8Array(9 + n); b.set([36, 88, 62, 0, cmd & 255, cmd >> 8, n & 255, n >> 8]); b.set(p, 8); b[8 + n] = crc8(b, 3, 8 + n); return b; };
  const port = {
    async open() {
      if (mode === 'busy') throw new DOMException('Failed to open serial port.', 'NetworkError');
      fc.opens++; fc.ram = [];
      let ctl, inCli = false, line = '', q = Promise.resolve();
      port.readable = new ReadableStream({ start(c) { ctl = c; } });
      // split answers in small packets, like USB
      const send = b => { b = typeof b === 'string' ? enc.encode(b) : b; q = q.then(async () => { for (let i = 0; i < b.length; i += 64) { try { ctl.enqueue(b.slice(i, i + 64)); } catch { } if (i % 1024 === 0) await new Promise(r => setTimeout(r, 1)); } }); return q; };
      const drop = () => { try { ctl.error(new DOMException('The device has been lost.', 'NetworkError')); } catch { } };
      fc.unplug = drop;
      const run = cmd => {
        fc.log.push(cmd); let m;
        if (cmd === 'diff all') send(fc.cli.replace(/\n/g, '\r\n'));
        else if (cmd === 'exit') { fc.exits++; fc.ram = []; send('\r\n# leaving CLI mode, unsaved changes lost\r\n').then(() => setTimeout(drop, 20)); return; }
        else if (cmd === 'save') { if (mode === 'mutesave') { setTimeout(drop, 20); return; } fc.saved = fc.ram.slice(); send('\r\n# saving\r\n').then(() => setTimeout(drop, 20)); return; }
        else if ((m = /^(rate)?profile (\d)$/.exec(cmd))) { fc.ram.push(cmd); send(cmd + '\r\n'); }
        else if ((m = /^set (\S+) = (.*)$/.exec(cmd))) {
          if (mode === 'unplug' && fc.ram.length > 4) { drop(); return; }
          if (!known.has(m[1]) || (mode === 'refuse' && fc.ram.length > 4)) send('###ERROR IN set: INVALID NAME: ' + m[1] + '###\r\n'); else { fc.ram.push(cmd); send(`${m[1]} set to ${m[2]}\r\n`); }
        } else send('###ERROR IN input: UNKNOWN COMMAND, TRY \'HELP\'###');
        send('\r\n# ');
      };
      port.writable = new WritableStream({ write(chunk) {
        if (!inCli) {
          if (chunk[0] === 35) { inCli = true; send("\r\nEntering CLI Mode, type 'exit' to reboot, or 'help'\r\n\r\n# "); return; }
          const cmd = chunk[4] | chunk[5] << 8; send(frame(cmd, cmd === 1 ? [0, 1, 46] : cmd === 2 ? [...enc.encode(mode === 'inav' ? 'INAV' : 'BTFL')] : [0, 0, 0, 0, 0])); return;
        }
        for (const ch of new TextDecoder().decode(chunk)) { if (ch === '\r' || ch === '\n') { if (line) { const c = line; line = ''; send('\r\n'); run(c); } } else { line += ch; send(ch); } }
      } });
    },
    async close() { }, getInfo() { return {}; }
  };
  let granted = false; const serial = new EventTarget();
  serial.requestPort = async () => { if (mode === 'none') throw new DOMException('No port selected.', 'NotFoundError'); granted = true; return port; };
  serial.getPorts = async () => granted ? [port] : [];
  Object.defineProperty(navigator, 'serial', { value: serial });
  window.__plug = () => { const ev = new Event('connect'); Object.defineProperty(ev, 'target', { get: () => port }); serial.dispatchEvent(ev); };
};
// Profile contents once the CLI text (then the saved commands) is applied
const state = text => { const p = CLI.parse(text), d = CLI.defaults('4.5'); return n => { const o = {}; for (const k in d) { const c = CLI.cliName(k, '4.5'); if (c && CLI.section(c, '4.5') === 'profile') o[c] = String((p.profiles[n] || {})[c] ?? d[k]); } return o; }; };
(async () => {
  const b = await chromium.launch(), shots = process.argv[2];
  async function scenario(name, { mode = '', live = three, vp = { width: 1280, height: 900 }, nousb } = {}, fn) {
    console.log('== ' + name);
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: shots ? 2 : 1, acceptDownloads: true }), pg = await ctx.newPage(), errs = [], dls = [];
    pg.on('pageerror', e => errs.push(e.message)); pg.on('download', d => dls.push(d));
    if (nousb) await pg.addInitScript(() => { for (const k of ['serial', 'usb']) Object.defineProperty(Navigator.prototype, k, { get: () => undefined, configurable: true }); });
    else await pg.addInitScript(mock, { names: NAMES, cli: live, mode });
    await pg.goto('file://' + path.resolve(__dirname, '../dist/index.html'));
    await pg.click('#pasteBtn'); await pg.fill('#cliText', three); await pg.click('#run');
    await pg.waitForFunction(() => /terminée|rreur/.test(document.querySelector('#status').textContent));
    const h = { pg, dls, hint: () => pg.textContent('#injHint'), fc: () => pg.evaluate(() => ({ ...window.__fc, unplug: 0 })),
      wait: re => pg.waitForFunction(s => new RegExp(s).test(document.querySelector('#injHint').textContent), re, { timeout: 20000 }).catch(() => { }),
      start: async () => { await pg.click('#inject'); await h.wait('prêt|impossible'); } };
    await fn(h);
    ok(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'pas de débordement horizontal');
    ok(!errs.length, 'aucune erreur JavaScript ' + errs.join(' | ')); await ctx.close();
  }
  const untouched = async h => { const f = await h.fc(); ok(f.saved === null && !f.log.includes('save'), 'rien d\'enregistré sur le drone'); return f; };
  for (const n of [1, 2, 3]) await scenario(`injection dans le profil ${n}`, {}, async h => {
    const { pg } = h, box = async s => { const r = await pg.locator(s).boundingBox(); return r.height; };
    ok(await box('#inject') === await box('#run'), 'même hauteur que « Chèvre-moi ce vol ! »');
    await pg.click(`#profSeg [data-p="${n - 1}"]`); await h.start();
    ok(/« DEMO 5IN » prêt/.test(await h.hint()) && (await h.hint()).includes(`profil ${n} sera écrasé`), await h.hint());
    ok((await h.fc()).ram.length === 0, 'rien d\'écrit avant la confirmation');
    if (n === 2 && shots) await pg.locator('.inj').screenshot({ path: `${shots}/confirmation.png` });
    await pg.waitForTimeout(200);
    ok(h.dls.length === 1 && fs.readFileSync(await h.dls[0].path(), 'utf8').trim() === three.trim(), 'sauvegarde téléchargée avant, identique au diff all : ' + (h.dls[0] && h.dls[0].suggestedFilename()));
    const t = Date.now(); await pg.click('#injGo'); await h.wait('injectée|refus|interrompue|confirmé');
    ok(/Chèvre injectée/.test(await h.hint()), (await h.hint()) + ` (${Date.now() - t} ms)`);
    if (n === 2 && shots) await pg.locator('.inj').screenshot({ path: `${shots}/injectee.png` });
    const f = await h.fc(), after = state(three.replace(/\nsave\n[^]*$/, '\n') + f.saved.join('\n')), before = state(three), [d] = await Promise.all([pg.waitForEvent('download'), pg.click('#dlFull')]), want = state(fs.readFileSync(await d.path(), 'utf8'));
    ok(JSON.stringify(after(n - 1)) === JSON.stringify(want(n - 1)), 'le profil du drone est celui du CLI proposé');
    ok([0, 1, 2].filter(i => i !== n - 1).every(i => JSON.stringify(after(i)) === JSON.stringify(before(i))), 'les autres profils sont intacts');
    ok(f.saved.filter(c => /^profile/.test(c)).pop() === `profile ${n - 1}`, 'le drone finit sur le profil choisi');
    ok(!(await pg.isDisabled('#inject')), 'bouton de nouveau disponible');
  });
  await scenario('annulation', {}, async h => { await h.start(); await h.pg.click('#injNo'); await h.wait('annulée'); await h.pg.waitForTimeout(300); const f = await untouched(h); ok(f.exits === 1 && f.ram.length === 0, 'CLI quitté proprement'); await h.start(); ok(/prêt/.test(await h.hint()), 'on peut recommencer'); });
  await scenario('changement de profil pendant la confirmation', {}, async h => { await h.start(); await h.pg.click('#profSeg [data-p="2"]'); await h.wait('annulée'); ok(await h.pg.isHidden('#injGo'), 'confirmation retirée'); await untouched(h); });
  await scenario('réglage refusé', { mode: 'refuse' }, async h => { await h.start(); await h.pg.click('#injGo'); await h.wait('refusé'); ok(/Commande refusée : set /.test(await h.hint()), await h.hint()); const f = await untouched(h); ok(f.exits === 1, 'sortie sans enregistrer'); });
  await scenario('débranché pendant l\'écriture', { mode: 'unplug' }, async h => { await h.start(); await h.pg.click('#injGo'); await h.wait('interrompue'); ok(/débranché.*Rien n'a été enregistré/.test(await h.hint()), await h.hint()); await untouched(h); });
  await scenario('débranché avant la confirmation', {}, async h => { await h.start(); await h.pg.evaluate(() => window.__fc.unplug()); await h.wait('débranché'); ok(await h.pg.isHidden('#injGo'), await h.hint()); await untouched(h); });
  await scenario('enregistrement sans réponse', { mode: 'mutesave' }, async h => { await h.start(); await h.pg.click('#injGo'); await h.wait('confirmé'); ok(/non confirmé/.test(await h.hint()), await h.hint()); });
  await scenario('autre drone', { live: three.replace(/mcu_id \S+/, 'mcu_id ffff') }, async h => { await h.start(); ok(/pas le drone de l'analyse/.test(await h.hint()), await h.hint()); await untouched(h); });
  await scenario('autre version', { live: three.replace('4.5.1', '4.3.2') }, async h => { await h.start(); ok(/4\.3\.2/.test(await h.hint()), await h.hint()); await untouched(h); });
  await scenario('firmware INAV', { mode: 'inav' }, async h => { await h.start(); ok(/pas Betaflight/.test(await h.hint()), await h.hint()); ok(!(await h.fc()).log.length, 'aucune commande envoyée'); });
  await scenario('port occupé', { mode: 'busy' }, async h => { await h.start(); ok(/déjà utilisé/.test(await h.hint()), await h.hint()); });
  await scenario('choix du port fermé', { mode: 'none' }, async h => { await h.pg.click('#inject'); await h.pg.waitForTimeout(300); ok(await h.pg.isHidden('#injBox') && !(await h.pg.isDisabled('#inject')), 'aucun message, bouton disponible'); });
  await scenario('drone branché après l\'analyse', {}, async h => { await h.pg.evaluate(() => window.__plug()); await h.pg.waitForTimeout(2000); ok(await h.pg.isVisible('#compare') && (await h.fc()).opens === 0, 'résultats conservés'); });
  await scenario('la lecture USB marche toujours', {}, async h => { await h.pg.click('#usbBtn'); await h.pg.waitForFunction(() => /Drone lu|impossible/.test(document.querySelector('#usbHint').textContent)); const f = await untouched(h); ok(/^Drone lu/.test(await h.pg.textContent('#usbHint')) && f.log.join() === 'diff all,exit', await h.pg.textContent('#usbHint')); });
  await scenario('mobile', { vp: { width: 360, height: 780 } }, async h => { await h.start(); const r = await h.pg.locator('#inject').evaluate(e => e.scrollWidth <= e.clientWidth); ok(r, 'texte dans le bouton'); if (shots) await h.pg.locator('.inj').screenshot({ path: `${shots}/mobile.png` }); });
  await scenario('sans USB', { nousb: true }, async h => { ok(await h.pg.isDisabled('#inject') && /indisponible/.test(await h.hint()), await h.hint()); });
  await b.close(); console.log(fails ? `\n${fails} échec(s)` : '\nTout est bon'); process.exit(fails ? 1 : 0);
})();
