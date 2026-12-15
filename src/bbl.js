// Betaflight Blackbox (.bbl/.bfl) decoder — written from the documented format
// (encodings, predictors and frame layout as used by Betaflight's blackbox.c).
const BBL = (() => {
  const MARK = 'H Product:Blackbox flight data recorder by Nicholas Sherlock\n';
  const MAXF = 256, MAXT = 10e6, MAXI = 5000;
  const s2 = v => (v & 2) ? v | ~3 : v, s4 = v => (v & 8) ? v | ~15 : v, s5 = v => (v & 16) ? v | ~31 : v,
    s6 = v => (v & 32) ? v | ~63 : v, s7 = v => (v & 64) ? v | ~127 : v, s8 = v => (v & 128) ? v | ~255 : v,
    s14 = v => (v & 0x2000) ? v | ~0x3fff : v, s16 = v => (v & 0x8000) ? v | ~0xffff : v,
    s24 = v => (v & 0x800000) ? v | ~0xffffff : v;

  // Split a file into individual logs (one per arm when several are stored)
  function split(u8) {
    const m = new TextEncoder().encode(MARK), out = [];
    const first = m[0];
    for (let i = 0; i <= u8.length - m.length; i++) {
      if (u8[i] !== first) continue;
      let ok = true;
      for (let j = 1; j < m.length; j++) if (u8[i + j] !== m[j]) { ok = false; break; }
      if (ok) { out.push(i); i += m.length; }
    }
    return out.map((s, k) => ({ start: s, end: k + 1 < out.length ? out[k + 1] : u8.length }));
  }

  function parseHeader(u8, start, end) {
    const h = { raw: {}, defs: {}, dataStart: end };
    let p = start;
    while (p < end && u8[p] === 72 /* H */ && u8[p + 1] === 32) {
      let q = p; while (q < end && u8[q] !== 10) q++;
      const line = new TextDecoder('latin1').decode(u8.subarray(p + 2, q));
      const c = line.indexOf(':');
      if (c > 0) {
        const k = line.slice(0, c), v = line.slice(c + 1);
        h.raw[k] = v;
        const fm = /^Field (.) (.+)$/.exec(k);
        if (fm) {
          const d = h.defs[fm[1]] || (h.defs[fm[1]] = {});
          d[fm[2]] = fm[2] === 'name' ? v.split(',') : v.split(',').map(Number);
        }
      }
      p = q + 1;
    }
    h.dataStart = p;
    const r = h.raw, num = (k, d) => (r[k] !== undefined ? parseFloat(r[k]) : d);
    h.dataVersion = num('Data version', 2);
    h.iInterval = Math.max(1, num('I interval', 32));
    const pi = (r['P interval'] || '1/1');
    if (pi.includes('/')) { const [a, b] = pi.split('/').map(Number); h.pNum = a; h.pDen = b; } else { h.pNum = 1; h.pDen = +pi || 1; }
    h.minthrottle = num('minthrottle', 1070);
    h.motorOutput = (r['motorOutput'] || `${h.minthrottle},2000`).split(',').map(Number);
    h.vbatref = num('vbatref', 0);
    h.firmware = r['Firmware revision'] || '';
    h.craft = r['Craft name'] || '';
    h.looptime = num('looptime', 125);
    h.pidDenom = num('pid_process_denom', 1);
    const P = h.defs.P, I = h.defs.I;
    if (!I || !I.name) throw new Error("En-tête Blackbox incomplet : définitions de trames I manquantes.");
    if (P) { P.name = I.name; P.signed = I.signed; }
    h.fields = I.name;
    h.idx = Object.fromEntries(I.name.map((n, i) => [n, i]));
    return h;
  }

  // Decode one log. onProgress(fraction) is called periodically. Returns columnar Float32 arrays.
  async function decode(u8, seg, onProgress) {
    const h = parseHeader(u8, seg.start, seg.end);
    const I = h.defs.I, P = h.defs.P || I, n = I.name.length;
    const S = h.defs.S;
    let pos = h.dataStart, end = seg.end, eof = false;
    const rb = () => { if (pos < end) return u8[pos++]; eof = true; return 0; };
    const ruvb = () => {
      let res = 0, sh = 0;
      for (let i = 0; i < 5; i++) {
        const b = rb(); if (eof) return 0;
        res |= (b & 0x7f) << sh;
        if (b < 128) return res >>> 0;
        sh += 7;
      }
      return 0;
    };
    const rsvb = () => { const u = ruvb(); return (u >>> 1) ^ -(u & 1); };
    const vals = new Array(8).fill(0);
    function tag2_3s32() {
      let l = rb();
      switch (l >> 6) {
        case 0: vals[0] = s2((l >> 4) & 3); vals[1] = s2((l >> 2) & 3); vals[2] = s2(l & 3); break;
        case 1: vals[0] = s4(l & 15); l = rb(); vals[1] = s4(l >> 4); vals[2] = s4(l & 15); break;
        case 2: vals[0] = s6(l & 63); l = rb(); vals[1] = s6(l & 63); l = rb(); vals[2] = s6(l & 63); break;
        case 3:
          for (let i = 0; i < 3; i++) {
            switch (l & 3) {
              case 0: vals[i] = s8(rb()); break;
              case 1: { const a = rb(), b = rb(); vals[i] = s16(a | (b << 8)); break; }
              case 2: { const a = rb(), b = rb(), c = rb(); vals[i] = s24(a | (b << 8) | (c << 16)); break; }
              case 3: { const a = rb(), b = rb(), c = rb(), d = rb(); vals[i] = a | (b << 8) | (c << 16) | (d << 24); break; }
            }
            l >>= 2;
          }
      }
    }
    function tag2_3svar() {
      const l = rb();
      switch (l >> 6) {
        case 0: vals[0] = s2((l >> 4) & 3); vals[1] = s2((l >> 2) & 3); vals[2] = s2(l & 3); break;
        case 1: { const l2 = rb(); vals[0] = s5((l & 0x3e) >> 1); vals[1] = s5(((l & 1) << 4) | (l2 >> 4)); vals[2] = s4(l2 & 15); break; }
        case 2: { const l2 = rb(), l3 = rb(); vals[0] = s8(((l & 0x3f) << 2) | (l2 >> 6)); vals[1] = s7(((l2 & 0x3f) << 1) | (l3 >> 7)); vals[2] = s7(l3 & 0x7f); break; }
        case 3: { let x = l; for (let i = 0; i < 3; i++) { switch (x & 3) { case 0: vals[i] = s8(rb()); break; case 1: { const a = rb(), b = rb(); vals[i] = s16(a | (b << 8)); break; } case 2: { const a = rb(), b = rb(), c = rb(); vals[i] = s24(a | (b << 8) | (c << 16)); break; } case 3: { const a = rb(), b = rb(), c = rb(), d = rb(); vals[i] = a | (b << 8) | (c << 16) | (d << 24); break; } } x >>= 2; } }
      }
    }
    function tag8_4s16() {
      let sel = rb();
      if (h.dataVersion < 2) {
        for (let i = 0; i < 4; i++) {
          switch (sel & 3) {
            case 0: vals[i] = 0; break;
            case 1: { const c = rb(); vals[i] = s4(c & 15); i++; sel >>= 2; vals[i] = s4(c >> 4); break; }
            case 2: vals[i] = s8(rb()); break;
            case 3: { const a = rb(), b = rb(); vals[i] = s16(a | (b << 8)); break; }
          }
          sel >>= 2;
        }
        return;
      }
      let nib = 0, buf = 0;
      for (let i = 0; i < 4; i++) {
        switch (sel & 3) {
          case 0: vals[i] = 0; break;
          case 1: if (!nib) { buf = rb(); vals[i] = s4(buf >> 4); nib = 1; } else { vals[i] = s4(buf & 15); nib = 0; } break;
          case 2: if (!nib) vals[i] = s8(rb()); else { let c = (buf & 15) << 4; buf = rb(); c |= buf >> 4; vals[i] = s8(c); } break;
          case 3: if (!nib) { const a = rb(), b = rb(); vals[i] = s16((a << 8) | b); } else { const a = rb(), b = rb(); vals[i] = s16(((buf & 15) << 12) | (a << 4) | (b >> 4)); buf = b; } break;
        }
        sel >>= 2;
      }
    }
    function tag8_8svb(count) {
      if (count === 1) { vals[0] = rsvb(); return; }
      let hd = rb();
      for (let i = 0; i < 8; i++, hd >>= 1) vals[i] = (hd & 1) ? rsvb() : 0;
    }
    const iM0 = h.idx['motor[0]'];
    const ring = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    let cur = 0, prev = -1, prev2 = -1;
    const slow = S ? new Float64Array(S.name.length) : null;
    function predict(i, pr, v, c, p1, p2) {
      switch (pr) {
        case 0: return v;
        case 1: return p1 ? v + p1[i] : v;
        case 2: return p1 ? v + 2 * p1[i] - p2[i] : v;
        case 3: return p1 ? v + Math.trunc((p1[i] + p2[i]) / 2) : v;
        case 4: return v + h.minthrottle;
        case 5: return v + c[iM0];
        case 6: return v;
        case 8: return v + 1500;
        case 9: return v + h.vbatref;
        case 11: return v + h.motorOutput[0];
        default: return v;
      }
    }
    function parseFrame(def, c, p1, p2, skipped) {
      const pr = def.predictor, en = def.encoding, cnt = def.name ? def.name.length : n;
      let i = 0;
      while (i < cnt) {
        if (pr[i] === 6) { c[i] = skipped + 1 + (p1 ? p1[i] : 0); i++; continue; }
        const e = en[i];
        if (e === 8) { tag8_4s16(); for (let j = 0; j < 4; j++, i++) c[i] = predict(i, pr[i], vals[j], c, p1, p2); continue; }
        if (e === 7) { tag2_3s32(); for (let j = 0; j < 3; j++, i++) c[i] = predict(i, pr[i], vals[j], c, p1, p2); continue; }
        if (e === 10) { tag2_3svar(); for (let j = 0; j < 3; j++, i++) c[i] = predict(i, pr[i], vals[j], c, p1, p2); continue; }
        if (e === 6) {
          let j = i + 1; while (j < i + 8 && j < cnt && en[j] === 6) j++;
          const g = j - i; tag8_8svb(g);
          for (let k = 0; k < g; k++, i++) c[i] = predict(i, pr[i], vals[k], c, p1, p2);
          continue;
        }
        let v;
        switch (e) {
          case 0: v = rsvb(); break;
          case 1: v = ruvb(); break;
          case 3: v = -s14(ruvb()); break;
          case 9: v = 0; break;
          default: throw new Error('Encodage de champ non supporté : ' + e);
        }
        c[i] = predict(i, pr[i], v, c, p1, p2); i++;
      }
    }
    const shouldHave = k => ((k % h.iInterval) + h.pNum - 1) % h.pDen < h.pNum;
    // Output: only the fields the analysis uses, stored in fixed-size blocks (no large reallocations)
    const KEEP = /^(time|loopIteration|gyroADC\[|gyroUnfilt\[|setpoint\[|rcCommand\[|axis[PIDF]\[|motor\[|eRPM\[|vbatLatest|amperageLatest)/;
    const keep = I.name.map((nm, i) => KEEP.test(nm) ? i : -1).filter(i => i >= 0);
    const BS = 1 << 15; let blocks = [], tblocks = [], len = 0, blk = null, tb = null;
    const iT = h.idx['time'], iIt = h.idx['loopIteration'];
    let valid = false, lastIt = -1, lastT = -1, corrupt = 0, events = [];
    const MAXFR = 4e6; // safety cap (~30 min at 2 kHz)
    function push(fr) {
      if (len >= MAXFR) return;
      const o = len % BS;
      if (o === 0) { blk = keep.map(() => new Float32Array(BS)); tb = new Float64Array(BS); blocks.push(blk); tblocks.push(tb); }
      for (let k = 0; k < keep.length; k++) blk[k][o] = fr[keep[k]];
      tb[o] = fr[iT];
      len++;
    }
    let frameStart = 0, lastType = null, chunk = 0;
    const total = end - h.dataStart;
    while (true) {
      const cmdPos = pos;
      const cmd = pos < end ? String.fromCharCode(u8[pos++]) : null;
      if (lastType) {
        const size = cmdPos - frameStart;
        const looks = cmd === null || 'IPEGHS'.includes(cmd);
        if (size <= MAXF && looks && !eof) {
          if (lastType === 'I') {
            const f = ring[cur];
            const ok = lastIt === -1 || (f[iIt] >= lastIt && f[iIt] < lastIt + MAXI && f[iT] >= lastT && f[iT] < lastT + MAXT);
            if (ok) { valid = true; lastIt = f[iIt]; lastT = f[iT]; push(f); } else valid = false;
            prev = cur; prev2 = cur; cur = (cur + 1) % 3;
          } else if (lastType === 'P') {
            const f = ring[cur];
            if (valid && (f[iT] > lastT + MAXT || f[iIt] > lastIt + MAXI)) valid = false;
            if (valid) { lastIt = f[iIt]; lastT = f[iT]; push(f); prev2 = prev; prev = cur; cur = (cur + 1) % 3; }
          }
        } else {
          valid = false; corrupt++;
          pos = frameStart + 1; lastType = null; eof = false;
          continue;
        }
      }
      if (cmd === null) break;
      frameStart = pos - 1;
      if (++chunk % 20000 === 0) { onProgress && onProgress((pos - h.dataStart) / total); await new Promise(r => setTimeout(r, 0)); }
      if (cmd === 'I') {
        lastType = 'I'; parseFrame(I, ring[cur], prev >= 0 ? ring[prev] : null, null, 0);
      } else if (cmd === 'P') {
        if (!valid || prev < 0) { lastType = 'P'; const tmp = new Float64Array(n); try { parseFrame(P, tmp, ring[prev >= 0 ? prev : 0], ring[prev2 >= 0 ? prev2 : 0], 0); } catch (e) { } lastType = 'X'; continue; }
        let sk = 0; for (let k = lastIt + 1; !shouldHave(k); k++) { sk++; if (sk > 1000) break; }
        lastType = 'P'; parseFrame(P, ring[cur], ring[prev], ring[prev2], sk);
      } else if (cmd === 'S' && S) {
        lastType = 'S'; parseFrame(S, slow, null, null, 0);
      } else if (cmd === 'G' && h.defs.G) {
        lastType = 'G'; const g = new Float64Array(h.defs.G.name.length);
        // GPS home prediction is skipped: GPS data is not needed for tuning
        const pr = h.defs.G.predictor.map(x => x === 7 ? 0 : x);
        parseFrame({ ...h.defs.G, predictor: pr }, g, null, null, 0);
      } else if (cmd === 'H' && h.defs.H) {
        lastType = 'H'; parseFrame(h.defs.H, new Float64Array(h.defs.H.name.length), null, null, 0);
      } else if (cmd === 'E') {
        lastType = 'E';
        const ev = rb();
        if (ev === 0) ruvb();
        else if (ev === 13) { const t = rb(); if (t < 128) rsvb(); else { rb(); rb(); rb(); rb(); } }
        else if (ev === 14) { const it = ruvb(), t = ruvb(); lastIt = it; lastT = t; }
        else if (ev === 15) { ruvb(); events.push({ type: 'disarm' }); }
        else if (ev === 30) { ruvb(); ruvb(); }
        else if (ev === 40) { rb(); rb(); rb(); rb(); rb(); }
        else if (ev === 255) {
          const s = 'End of log\0'; let okE = true;
          for (let k = 0; k < s.length; k++) if (rb() !== s.charCodeAt(k)) okE = false;
          if (okE) { end = pos; }
        } else lastType = null;
      } else {
        // garbage byte: resync
        valid = false; lastType = null;
      }
    }
    onProgress && onProgress(1);
    const data = {};
    keep.forEach((fi, k) => {
      const a = new Float32Array(len);
      for (let b = 0; b < blocks.length; b++) { const src = blocks[b][k]; const off = b * BS; a.set(off + BS <= len ? src : src.subarray(0, len - off), off); }
      data[I.name[fi]] = a;
    });
    const t = new Float64Array(len);
    for (let b = 0; b < tblocks.length; b++) { const off = b * BS; t.set(off + BS <= len ? tblocks[b] : tblocks[b].subarray(0, len - off), off); }
    data.timeUs = t; blocks = tblocks = null;
    return { header: h, data, frames: len, corrupt };
  }

  return { split, parseHeader, decode, MARK };
})();
if (typeof module !== 'undefined') module.exports = BBL;
