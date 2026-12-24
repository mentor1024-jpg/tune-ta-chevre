// Direct USB link to a Betaflight flight controller (Web Serial).
// readBoard reads only: MSP v2 (blackbox config, dataflash summary and content), then CLI "diff all", then "exit"
// (leaves the CLI and reboots the board, like Betaflight Configurator; nothing is saved or changed).
// openInjection writes settings through the CLI, and saves only if the board accepted every one of them.
const USB = (() => {
  const MSP = { API_VERSION: 1, FC_VARIANT: 2, DATAFLASH_SUMMARY: 70, DATAFLASH_READ: 71, SDCARD_SUMMARY: 79, BLACKBOX_CONFIG: 80 };
  // Web Serial on computers. On Android, Web Serial only lists wired ports from Android 17 on, so there
  // the flight controller's USB serial (CDC-ACM: STM32 / AT32 virtual COM port) is driven over WebUSB instead.
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const android = /Android/i.test(nav.userAgent || '');
  const viaUsb = () => !!nav.usb && (android || !nav.serial);
  const present = () => !!nav.serial || !!nav.usb;
  const feature = () => viaUsb() ? 'usb' : 'serial';
  // Allowed in this page? (an embedding frame can block it with a permissions policy)
  function allowed() {
    if (!present()) return false;
    try { const fp = document.permissionsPolicy || document.featurePolicy; if (fp && fp.allowsFeature && !fp.allowsFeature(feature())) return false; } catch { }
    return true;
  }
  // A WebUSB CDC-ACM device dressed as a Web Serial port (open, readable, writable, close)
  const FILTERS = [{ classCode: 2 }, { classCode: 10 }, { vendorId: 0x0483 }, { vendorId: 0x2e3c }];
  const ports = new Map();
  class UsbPort {
    constructor(dev) { this.dev = dev; }
    getInfo() { return { usbVendorId: this.dev.vendorId, usbProductId: this.dev.productId }; }
    async open({ baudRate = 115200 } = {}) {
      const d = this.dev;
      await d.open();
      if (!d.configuration) await d.selectConfiguration(1);
      const ifs = d.configuration.interfaces;
      const data = ifs.find(i => i.alternates.some(a => a.interfaceClass === 10 && a.endpoints.some(e => e.type === 'bulk')))
        || ifs.find(i => i.alternates.some(a => a.endpoints.filter(e => e.type === 'bulk').length >= 2));
      if (!data) { try { await d.close(); } catch { } throw new Error('ce périphérique USB n\'est pas un port série de contrôleur de vol'); }
      const alt = data.alternates.find(a => a.endpoints.some(e => e.type === 'bulk')) || data.alternates[0];
      const ctrl = ifs.find(i => i.alternates[0].interfaceClass === 2);
      if (ctrl) { try { await d.claimInterface(ctrl.interfaceNumber); } catch { } }
      await d.claimInterface(data.interfaceNumber);
      if (alt.alternateSetting) await d.selectAlternateInterface(data.interfaceNumber, alt.alternateSetting);
      const epIn = alt.endpoints.find(e => e.type === 'bulk' && e.direction === 'in');
      const epOut = alt.endpoints.find(e => e.type === 'bulk' && e.direction === 'out');
      if (ctrl) {
        const idx = ctrl.interfaceNumber, lc = new Uint8Array(7);
        new DataView(lc.buffer).setUint32(0, baudRate, true); lc[6] = 8;
        try { await d.controlTransferOut({ requestType: 'class', recipient: 'interface', request: 0x20, value: 0, index: idx }, lc); } catch { }
        try { await d.controlTransferOut({ requestType: 'class', recipient: 'interface', request: 0x22, value: 3, index: idx }); } catch { }
      }
      const size = Math.max(64, epIn.packetSize || 64) * 256;
      this.readable = new ReadableStream({
        async pull(c) {
          for (;;) {
            const r = await d.transferIn(epIn.endpointNumber, size);
            if (r.data && r.data.byteLength) { c.enqueue(new Uint8Array(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength))); return; }
            if (r.status === 'stall') await d.clearHalt('in', epIn.endpointNumber);
          }
        }
      });
      this.writable = new WritableStream({ write: chunk => d.transferOut(epOut.endpointNumber, chunk).then(() => { }) });
    }
    async close() { try { await this.dev.close(); } catch { } }
  }
  const wrap = dev => { if (!ports.has(dev)) ports.set(dev, new UsbPort(dev)); return ports.get(dev); };
  const usbSerial = {
    requestPort: async () => wrap(await nav.usb.requestDevice({ filters: FILTERS })),
    getPorts: async () => (await nav.usb.getDevices()).map(wrap),
    addEventListener: (type, fn) => nav.usb.addEventListener(type, e => fn({ target: wrap(e.device) }))
  };
  // The serial API the page uses: navigator.serial, or the WebUSB stand-in
  const api = () => viaUsb() ? usbSerial : nav.serial;
  function crc8(bytes, from, to) {
    let c = 0;
    for (let i = from; i < to; i++) { c ^= bytes[i]; for (let k = 0; k < 8; k++) c = (c & 0x80) ? ((c << 1) ^ 0xD5) & 0xFF : (c << 1) & 0xFF; }
    return c;
  }
  function mspFrame(cmd, payload = []) {
    const n = payload.length, b = new Uint8Array(9 + n);
    b.set([36, 88, 60, 0, cmd & 255, cmd >> 8, n & 255, n >> 8]); b.set(payload, 8);
    b[8 + n] = crc8(b, 3, 8 + n); return b;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  class Link {
    constructor(port) { this.port = port; this.buf = new Uint8Array(0); this.waiters = []; this.closed = false; }
    async open() {
      await this.port.open({ baudRate: 115200, bufferSize: 1 << 16 });
      this.writer = this.port.writable.getWriter();
      this.reader = this.port.readable.getReader();
      this.loop = (async () => {
        try { for (;;) { const { value, done } = await this.reader.read(); if (done) break; if (value && value.length) this.push(value); } }
        catch { } finally { this.closed = true; this.wake(); }
      })();
    }
    push(v) { const n = new Uint8Array(this.buf.length + v.length); n.set(this.buf); n.set(v, this.buf.length); this.buf = n; this.wake(); }
    wake() { const w = this.waiters; this.waiters = []; w.forEach(f => f()); }
    waitData(ms) { return new Promise(res => { const t = setTimeout(res, ms); this.waiters.push(() => { clearTimeout(t); res(); }); }); }
    take(n) { const out = this.buf.slice(0, n); this.buf = this.buf.slice(n); return out; }
    async write(bytes) { await this.writer.write(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes); }
    // Send an MSP v2 request and wait for its answer (payload)
    async msp(cmd, payload = [], timeout = 1500) {
      this.buf = new Uint8Array(0);
      await this.write(mspFrame(cmd, payload));
      const end = Date.now() + timeout;
      for (;;) {
        const b = this.buf;
        let i = 0; while (i + 2 < b.length && !(b[i] === 36 && b[i + 1] === 88 && (b[i + 2] === 62 || b[i + 2] === 33))) i++;
        if (i > 0) { this.take(i); continue; }
        if (b.length >= 8) {
          const c = b[4] | (b[5] << 8), n = b[6] | (b[7] << 8);
          if (b.length >= 9 + n) {
            const f = this.take(9 + n);
            if (crc8(f, 3, 8 + n) !== f[8 + n]) throw Object.assign(new Error('MSP checksum'), { code: 'crc' });
            if (c !== cmd) continue;
            if (f[2] === 33) throw Object.assign(new Error('MSP refusé (' + cmd + ')'), { code: 'unsupported' });
            return f.slice(8, 8 + n);
          }
        }
        if (this.closed) throw Object.assign(new Error('port fermé'), { code: 'closed' });
        const left = end - Date.now(); if (left <= 0) throw Object.assign(new Error('pas de réponse MSP'), { code: 'timeout' });
        await this.waitData(left);
      }
    }
    // Read text until the predicate holds on the accumulated text, or quiet/timeout
    async readText(until, timeout, quiet = 350) {
      const end = Date.now() + timeout; let txt = '';
      for (;;) {
        if (this.buf.length) txt += new TextDecoder('latin1').decode(this.take(this.buf.length));
        if (until(txt)) { // the prompt can also look like a comment line cut mid-transfer: wait for silence
          await this.waitData(quiet);
          if (!this.buf.length) return txt;
          continue;
        }
        if (this.closed) return txt;
        const left = end - Date.now(); if (left <= 0) return txt;
        await this.waitData(Math.min(left, 500));
      }
    }
    async close() {
      try { await this.reader.cancel(); } catch { }
      try { this.reader.releaseLock(); } catch { }
      try { this.writer.releaseLock(); } catch { }
      try { await this.loop; } catch { }
      try { await this.port.close(); } catch { }
    }
  }
  const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;

  const fail = (code, msg, more) => Object.assign(new Error(msg), { code }, more);
  // First contact; returns the firmware family ("BTFL") or null
  async function hello(L) {
    // The board may still be booting: retry the first request for a few seconds
    let api = null;
    for (let t = 0; t < 8 && !api; t++) { try { api = await L.msp(MSP.API_VERSION, [], 700); } catch (e) { if (e.code === 'closed') throw e; await sleep(300); } }
    if (!api) throw fail('noreply', 'le contrôleur de vol ne répond pas');
    try { const v = await L.msp(MSP.FC_VARIANT); return new TextDecoder().decode(v.slice(0, 4)); } catch { return null; }
  }
  async function enterCli(L) {
    L.buf = new Uint8Array(0);
    await L.write('#');
    const hi = await L.readText(t => /\n# ?$/.test(t) || /CLI/i.test(t) && /# ?$/.test(t), 3000);
    if (!/# ?$/.test(hi.trimEnd() + ' ') && !/CLI/i.test(hi)) throw fail('cli', 'le CLI ne répond pas');
    await sleep(100); L.buf = new Uint8Array(0);
  }
  const PROMPT = /\r?\n# ?$/;
  async function diffAll(L) {
    await L.write('diff all\r\n');
    const txt = await L.readText(t => PROMPT.test(t) && t.length > 40, 20000);
    if (!PROMPT.test(txt)) throw fail(L.closed ? 'closed' : 'cli', 'lecture du CLI incomplète');
    return txt.replace(/\r/g, '').replace(/^diff all\n/, '').replace(/\n# ?$/, '\n');
  }
  // Did the board accept this command? ("p_roll set to 50", "profile 1" printed back after the echo)
  function accepted(cmd, out) {
    if (/###\s*ERROR|UNKNOWN COMMAND|INVALID/i.test(out)) return false;
    const set = /^set\s+(\S+)\s*=/.exec(cmd);
    if (set) return out.includes(`${set[1]} set to `);
    return out.split(cmd).length > 2;
  }
  // Opens the board's CLI and reads its current configuration. The board then waits for either
  // write(commands): sends "set", "profile" and "rateprofile" lines one by one, then "save" (reboots). At the first
  //   refusal it leaves the CLI without saving, which drops everything sent before.
  // cancel(): leaves the CLI without saving (reboots).
  async function openInjection(port, { progress = () => { } } = {}) {
    const L = new Link(port);
    await L.open();
    const leave = async () => { try { if (!L.closed) { await L.write('exit\r\n'); await sleep(150); } } catch { } await L.close(); };
    let inCli = false;
    try {
      const fw = await hello(L);
      if (fw !== 'BTFL') throw fail('firmware', `Firmware ${fw || 'inconnu'}, pas Betaflight.`);
      progress('Lecture de la configuration actuelle…', null);
      inCli = true;
      await enterCli(L);
      const cli = await diffAll(L);
      return {
        cli, closed: L.loop, cancel: leave,
        async write(commands) {
          let saving = false;
          try {
            for (let i = 0; i < commands.length; i++) {
              const cmd = commands[i];
              progress(`Injection : ${i + 1} / ${commands.length}`, i / commands.length);
              L.buf = new Uint8Array(0);
              await L.write(cmd + '\n');
              const out = await L.readText(t => PROMPT.test(t), 3000, 25);
              if (L.closed) throw fail('closed', 'port fermé');
              if (!PROMPT.test(out)) throw fail('cli', 'le CLI ne répond pas');
              if (!accepted(cmd, out)) throw fail('refused', cmd, { command: cmd });
            }
            progress('Enregistrement dans le drone…', 1);
            L.buf = new Uint8Array(0);
            saving = true;
            await L.write('save\n');
            const out = await L.readText(t => /\bsaving\b|ERROR/i.test(t), 10000, 50);
            if (/ERROR/i.test(out)) { saving = false; throw fail('refused', 'save', { command: 'save' }); }
            if (!/\bsaving\b/i.test(out)) throw fail('unsure', 'enregistrement non confirmé');
            await L.close();
          } catch (e) {
            if (saving) { await L.close(); throw e.code === 'unsure' ? e : fail('unsure', 'enregistrement non confirmé'); }
            const closed = L.closed;
            await leave();
            throw closed ? fail('closed', 'port fermé') : e;
          }
        }
      };
    } catch (e) { if (inCli) await leave(); else await L.close(); throw e; }
  }

  // Everything Tune ta chèvre needs from the board. progress(text, fraction); signal.aborted stops the flash download.
  async function readBoard(port, { progress = () => { }, signal = {} } = {}) {
    const L = new Link(port); const res = { cli: null, log: null, logNote: null, fw: null };
    await L.open();
    try {
      res.fw = await hello(L);
      if (res.fw && res.fw !== 'BTFL') res.logNote = `firmware ${res.fw}, pas Betaflight`;
      // Where does the blackbox go?
      let device = null;
      try { const bc = await L.msp(MSP.BLACKBOX_CONFIG); if (bc[0]) device = bc[1]; } catch { }
      if (device === 1 || device == null) {
        let sum = null; try { sum = await L.msp(MSP.DATAFLASH_SUMMARY); } catch { }
        if (sum && (sum[0] & 2)) {
          const used = u32(sum, 9), total = u32(sum, 5);
          if (!(sum[0] & 1)) res.logNote = 'la mémoire flash n\'est pas prête (effacement en cours ?)';
          else if (!used) res.logNote = 'la mémoire Blackbox du drone est vide';
          else {
            const out = new Uint8Array(used); let addr = 0, t0 = Date.now(), fails = 0;
            while (addr < used) {
              if (signal.aborted) { res.logNote = 'téléchargement du log arrêté'; break; }
              const want = Math.min(4096, used - addr);
              let d;
              try { d = await L.msp(MSP.DATAFLASH_READ, [addr & 255, (addr >> 8) & 255, (addr >> 16) & 255, addr >>> 24, want & 255, want >> 8, 0], 2000); }
              catch (e) { if (e.code === 'closed' || ++fails > 5) throw e; continue; }
              if (u32(d, 0) !== addr) { if (++fails > 5) throw new Error('adresse flash inattendue'); continue; }
              const n = d[4] | (d[5] << 8), comp = d[6];
              if (comp) throw new Error('données compressées non prises en charge');
              if (!n) break;
              out.set(d.subarray(7, 7 + Math.min(n, used - addr)), addr); addr += n; fails = 0;
              const s = (Date.now() - t0) / 1000, rate = addr / Math.max(s, 0.1);
              progress(`Téléchargement du log : ${(addr / 1048576).toFixed(1).replace('.', ',')} / ${(used / 1048576).toFixed(1).replace('.', ',')} Mo${s > 2 ? `, environ ${Math.ceil((used - addr) / rate)} s` : ''}`, addr / used);
            }
            if (addr > 0) res.log = { bytes: out.subarray(0, addr), total, used, partial: addr < used };
          }
        } else if (device === 1) res.logNote = 'pas de mémoire flash Blackbox détectée';
      }
      if (device === 2) {
        let ok = false; try { const sd = await L.msp(MSP.SDCARD_SUMMARY); ok = !!(sd[0] & 1); } catch { }
        res.logNote = ok ? 'les logs sont sur la carte SD' : 'Blackbox réglé sur carte SD';
        res.sd = true;
      } else if (device === 3) res.logNote = 'le Blackbox est enregistré sur un port série (OpenLager / OpenLog)';
      else if (device === 0) res.logNote = 'le Blackbox est désactivé sur ce drone';
      // CLI: enter, diff all, exit (reboots without saving)
      progress('Lecture de la configuration (diff all)…', null);
      await enterCli(L);
      res.cli = await diffAll(L);
      await L.write('exit\r\n');
      await sleep(150);
    } finally { await L.close(); }
    return res;
  }
  return { present, allowed, api, viaUsb, readBoard, openInjection, mspFrame, crc8 };
})();
if (typeof module !== 'undefined') module.exports = USB;
