// Signal analysis: spectra (Welch), throttle/frequency map, step response (Wiener deconvolution,
// as PID-Analyzer / PIDtoolbox do), tracking lag, propwash, saturation.
const ANA = (() => {
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let j = 0; j < len / 2; j++) {
          const a = i + j, b = a + len / 2;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }
  const hann = n => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
  const mean = a => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / (a.length || 1); };
  const pct = (a, p) => { const s = Float64Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(p * s.length))] || 0; };
  const median = a => pct(a, 0.5);

  // Welch PSD of segments [i0,i1) list; returns power per bin (units^2/Hz)
  function welch(x, fs, nfft, ranges) {
    const w = hann(nfft), wn = w.reduce((s, v) => s + v * v, 0);
    const P = new Float64Array(nfft / 2 + 1); let cnt = 0;
    const re = new Float64Array(nfft), im = new Float64Array(nfft);
    for (const [a, b] of ranges) {
      for (let s = a; s + nfft <= b; s += nfft / 2) {
        let m = 0; for (let i = 0; i < nfft; i++) m += x[s + i]; m /= nfft;
        for (let i = 0; i < nfft; i++) { re[i] = (x[s + i] - m) * w[i]; im[i] = 0; }
        fft(re, im);
        for (let k = 0; k <= nfft / 2; k++) P[k] += (re[k] * re[k] + im[k] * im[k]) / (wn * fs) * (k && k < nfft / 2 ? 2 : 1);
        cnt++;
      }
    }
    for (let k = 0; k < P.length; k++) P[k] /= cnt || 1;
    return { P, cnt, df: fs / nfft };
  }
  const band = (sp, f0, f1) => { let s = 0; const k0 = Math.ceil(f0 / sp.df), k1 = Math.min(sp.P.length - 1, Math.floor(f1 / sp.df)); for (let k = k0; k <= k1; k++) s += sp.P[k]; return Math.sqrt(s * sp.df); };
  const db = p => 10 * Math.log10(p + 1e-9);

  function analyze(dec, cfg, onStep) {
    const d = dec.data, h = dec.header, t = d.timeUs, N = t.length;
    if (N < 2000) throw new Error('Log trop court pour une analyse fiable (moins de 2000 échantillons).');
    const dts = []; for (let i = 1; i < Math.min(N, 5000); i++) dts.push(t[i] - t[i - 1]);
    const dt = median(dts) * 1e-6, fs = 1 / dt;
    const get = k => d[k];
    const has = k => !!d[k];
    const gyro = [0, 1, 2].map(a => get(`gyroADC[${a}]`));
    const unf = [0, 1, 2].map(a => get(`gyroUnfilt[${a}]`) || null);
    const sp = [0, 1, 2].map(a => get(`setpoint[${a}]`) || null);
    if (!gyro[0]) throw new Error('Le log ne contient pas de données gyro (gyroADC).');
    // Throttle 0..1
    const thr = new Float32Array(N);
    if (has('setpoint[3]')) for (let i = 0; i < N; i++) thr[i] = Math.min(1, Math.max(0, d['setpoint[3]'][i] / 1000));
    else if (has('rcCommand[3]')) for (let i = 0; i < N; i++) thr[i] = Math.min(1, Math.max(0, (d['rcCommand[3]'][i] - 1000) / 1000));
    // Motors 0..1
    const mo = h.motorOutput || [48, 2047], nm = [0, 1, 2, 3, 4, 5, 6, 7].filter(m => has(`motor[${m}]`)).length;
    const mot = Array.from({ length: nm }, (_, m) => d[`motor[${m}]`]);
    const mNorm = v => (v - mo[0]) / ((mo[1] - mo[0]) || 1);
    // Exclude ground time: keep where throttle > 3% (or motors spinning)
    const active = []; { let s = -1; for (let i = 0; i < N; i++) { const on = thr[i] > 0.03 || (nm && mNorm(mot[0][i]) > 0.06); if (on && s < 0) s = i; if ((!on || i === N - 1) && s >= 0) { if (i - s > fs * 0.5) active.push([s, i]); s = -1; } } }
    if (!active.length) active.push([0, N]);
    // Every measurement below uses the calm part of the flight only: a wall hit or a crash holds more noise power than a whole
    // battery of clean flight, and would read as a noisy gyro, a noisy D-term and saturated motors.
    const flown = active.map(r => r.slice()), shocks = findShocks(sp, gyro, fs, flown);
    { const cl = cleanRanges(flown, shocks, fs); active.length = 0; active.push(...cl); }
    const cleanS = active.reduce((q, [a, b]) => q + b - a, 0) / fs;
    const nfft = fs > 3000 ? 2048 : fs > 1500 ? 1024 : 512;
    onStep && onStep('Spectres de bruit');
    const axes = ['Roll', 'Pitch', 'Yaw'].map((name, a) => {
      const sf = welch(gyro[a], fs, nfft, active), su = unf[a] ? welch(unf[a], fs, nfft, active) : null;
      const dk = d[`axisD[${a}]`];
      const sd = dk ? welch(dk, fs, nfft, active) : null;
      return { name, sf, su, sd };
    });
    const nyq = fs / 2, hf0 = 80;
    const noise = {
      unf: unf[0] ? (band(axes[0].su, hf0, nyq) + band(axes[1].su, hf0, nyq)) / 2 : null,
      filt: (band(axes[0].sf, hf0, nyq) + band(axes[1].sf, hf0, nyq)) / 2,
      dterm: axes[0].sd ? (band(axes[0].sd, hf0, nyq) + (axes[1].sd ? band(axes[1].sd, hf0, nyq) : 0)) / (axes[1].sd ? 2 : 1) : null,
      dLow: axes[0].sd ? (band(axes[0].sd, 20, 80) + (axes[1].sd ? band(axes[1].sd, 20, 80) : 0)) / (axes[1].sd ? 2 : 1) : null,
    };
    // P/D oscillation: a narrow peak of the filtered gyro between 20 and 100 Hz, in dB above its local floor
    const osc = [0, 1].map(a => {
      const { P, df } = axes[a].sf; let best = null;
      const k0 = Math.ceil(20 / df), k1 = Math.min(P.length - 2, Math.floor(Math.min(100, nyq * 0.8) / df)), win = Math.max(3, Math.round(25 / df)), ex = Math.max(1, Math.round(5 / df));
      for (let k = k0; k <= k1; k++) {
        if (!(P[k] >= P[k - 1] && P[k] >= P[k + 1])) continue;
        const nb = []; for (let j = k - win; j <= k + win; j++) if (j > 0 && j < P.length && Math.abs(j - k) > ex) nb.push(P[j]);
        const db = 10 * Math.log10((P[k] + 1e-12) / (median(nb) + 1e-12));
        if (!best || db > best.db) best = { hz: k * df, db };
      }
      return best;
    });
    // Throttle x frequency map of unfiltered gyro (roll+pitch)
    onStep && onStep('Carte bruit / gaz');
    const src = unf[0] ? unf : gyro, nb = 20, hn = 512 > nfft ? nfft : 512;
    const heat = Array.from({ length: nb }, () => new Float64Array(hn / 2 + 1)), hc = new Float64Array(nb);
    { const w = hann(hn), re = new Float64Array(hn), im = new Float64Array(hn);
      for (const [a0, b0] of active) for (let s = a0; s + hn <= b0; s += hn / 2) {
        let tm = 0; for (let i = 0; i < hn; i++) tm += thr[s + i]; tm /= hn;
        const bi = Math.min(nb - 1, Math.floor(tm * nb));
        for (let ax = 0; ax < 2; ax++) {
          let m = 0; for (let i = 0; i < hn; i++) m += src[ax][s + i]; m /= hn;
          for (let i = 0; i < hn; i++) { re[i] = (src[ax][s + i] - m) * w[i]; im[i] = 0; }
          fft(re, im);
          for (let k = 0; k <= hn / 2; k++) heat[bi][k] += re[k] * re[k] + im[k] * im[k];
        }
        hc[bi] += 2;
      }
      for (let b = 0; b < nb; b++) if (hc[b]) for (let k = 0; k < heat[b].length; k++) heat[b][k] /= hc[b];
    }
    // Motor fundamental from eRPM when available
    const poles = cfg.motor_poles || +(h.raw.motor_poles || 14);
    let motorHz = null, idleHz = null, maxHz = null;
    if (has('eRPM[0]')) {
      const sum = new Float64Array(nb), c = new Float64Array(nb), allF = [];
      for (let i = 0; i < N; i += 4) {
        let e = 0; for (let m = 0; m < nm; m++) e += d[`eRPM[${m}]`]?.[i] || 0; e /= nm;
        const hz = e * 100 / (poles / 2) / 60;
        const bi = Math.min(nb - 1, Math.floor(thr[i] * nb)); sum[bi] += hz; c[bi]++;
        if (thr[i] > 0.01) allF.push(hz);
      }
      motorHz = Array.from(sum, (s, b) => c[b] ? s / c[b] : null);
      idleHz = allF.length ? pct(allF, 0.03) : null;
      maxHz = allF.length ? pct(allF, 0.99) : null;
    }
    // Peaks in unfiltered spectrum: classify throttle-independent peaks as frame resonance
    let resonance = null;
    { const df = fs / hn, used = hc.map((c, b) => c > 4 ? b : -1).filter(b => b >= 0);
      if (used.length >= 3) {
        const k0 = Math.ceil(90 / df), k1 = Math.floor(Math.min(450, nyq - 20) / df), score = new Float64Array(k1 + 1);
        for (const b of used) { const row = heat[b]; let base = 0; for (let k = k0; k <= k1; k++) base += Math.log(row[k] + 1e-9); base /= (k1 - k0 + 1); for (let k = k0; k <= k1; k++) score[k] += (Math.log(row[k] + 1e-9) - base) > 1.0 ? 1 : 0; }
        let best = -1, bs = 0; for (let k = k0; k <= k1; k++) if (score[k] > bs) { bs = score[k]; best = k; }
        if (best > 0 && bs >= used.length * 0.6) {
          const hz = best * df;
          const nearMotor = motorHz && used.filter(b => motorHz[b] && Math.abs(motorHz[b] - hz) < 25).length > used.length * 0.4;
          if (!nearMotor) resonance = { hz: Math.round(hz), bins: bs, of: used.length };
        }
      }
    }
    // Prominence of motor harmonics 1x/2x/3x in the unfiltered gyro (needs eRPM): dB above the row median
    let harm = null;
    if (motorHz && unf[0]) {
      const df = fs / hn, acc = [[], [], []];
      for (let b = 0; b < nb; b++) {
        if (hc[b] < 4 || !motorHz[b]) continue;
        const row = heat[b], lo = Math.ceil(60 / df), hiK = row.length - 2;
        const med = median(Array.from(row.subarray(lo, hiK)));
        for (let hh = 1; hh <= 3; hh++) {
          const k = Math.round(hh * motorHz[b] / df);
          if (k < lo || k > hiK - 2) continue;
          let pk = 0; for (let j = k - 2; j <= k + 2; j++) pk = Math.max(pk, row[j]);
          acc[hh - 1].push(10 * Math.log10((pk + 1e-12) / (med + 1e-12)));
        }
      }
      harm = acc.map(a => a.length >= 2 ? mean(a) : null);
    }
    // Step response (Wiener deconvolution of setpoint -> filtered gyro)
    onStep && onStep('Réponse indicielle');
    const step = [0, 1, 2].map(a => sp[a] ? stepResponse(sp[a], gyro[a], fs, active) : null);
    // Lag via cross-correlation during stick activity
    const lag = [0, 1, 2].map(a => sp[a] ? xcorrLag(sp[a], gyro[a], fs, active) : null);
    // Propwash: 20-90 Hz energy of gyro error while throttle is low after being higher
    onStep && onStep('Propwash, saturation, moteurs');
    // Propwash, event by event: 20–90 Hz tracking error in the 0.4 s after each throttle chop, against the 0.6 s before it
    // (sticks quiet in both windows); the median ratio over the chops is robust to one bad event
    let propwash = null;
    {
      const lps = [0, 1].filter(a => sp[a]).map(a => { const e = new Float32Array(N); for (let i = 0; i < N; i++) e[i] = sp[a][i] - gyro[a][i]; return bandpass(e, fs, 20, 90); });
      const k3 = Math.floor(fs * 0.3), k4 = Math.floor(fs * 0.4), k6 = Math.floor(fs * 0.6), k20 = Math.max(1, Math.floor(fs * 0.02));
      const quiet = i => [0, 1].every(a => !sp[a] || (Math.abs(sp[a][i]) < 150 && Math.abs(sp[a][i] - sp[a][Math.max(0, i - k20)]) < 60));
      const ratios = [], drops = [], befores = [];
      for (let i = k6 + k3; i < N - k4; i++) {
        if (!(thr[i] < 0.25 && thr[i - k3] > thr[i] + 0.15 && !(thr[i - 1] < 0.25 && thr[i - 1 - k3] > thr[i - 1] + 0.15))) continue; // start of a chop
        const t0 = i - k3; let pre = 0, pn = 0, post = 0, qn = 0;
        for (let j = t0 - k6; j < t0; j += 2) if (quiet(j)) for (const lp of lps) { pre += lp[j] * lp[j]; pn++; }
        for (let j = i; j < i + k4; j += 2) if (thr[j] < 0.3 && quiet(j)) for (const lp of lps) { post += lp[j] * lp[j]; qn++; }
        if (pn > fs * 0.15 && qn > fs * 0.1) { const a = Math.sqrt(post / qn), b = Math.sqrt(pre / pn); ratios.push(a / (b || 1e-6)); drops.push(a); befores.push(b); }
        i += k4;
      }
      if (ratios.length >= 2) {
        const med = x => x.slice().sort((p, q) => p - q)[Math.floor(x.length / 2)];
        // two or three chops prove nothing (public flights read ×1 to ×40 on the same quad): at least 5, and the same finding in both halves of the flight
        const h = ratios.length >> 1, sure = ratios.length >= 5 && Math.min(med(ratios.slice(0, h)), med(ratios.slice(h))) > 1.35;
        propwash = { drop: med(drops), cruise: med(drops) / med(ratios), events: ratios.length, sure };
      }
    }
    // Saturation & motor noise
    let sat = 0, satLow = 0, tot = 0, mnoise = 0; // satLow: a motor at 100 % while the throttle stick asks for less than 80 %, so the PID loop did it, not the pilot
    if (nm) {
      for (const [a0, b0] of active) for (let i = a0; i < b0; i++) {
        let any = false;
        for (let m = 0; m < nm; m++) if (mNorm(mot[m][i]) > 0.985) any = true;
        if (thr[i] > 0.03) { tot++; if (any) { sat++; if (thr[i] < 0.8) satLow++; } }
      }
      for (let m = 0; m < nm; m++) { const pctM = Float32Array.from(mot[m], v => mNorm(v) * 100); mnoise += band(welch(pctM, fs, nfft, active), hf0, nyq); }
      mnoise /= nm;
    }
    // Throttle use
    const thrHist = new Array(10).fill(0); for (let i = 0; i < N; i += 4) thrHist[Math.min(9, Math.floor(thr[i] * 10))]++;
    const thrMean = mean(thr);
    // I-term usage & punch-out error (anti-gravity indicator)
    let ag = null;
    if (sp[0]) {
      let ePunch = 0, np = 0, eAll = 0, na = 0; const L = Math.floor(fs * 0.1);
      for (const [a0, b0] of active) for (let i = a0 + L; i < b0; i += 2) {
        const e = Math.abs(sp[0][i] - gyro[0][i]) + Math.abs(sp[1][i] - gyro[1][i]);
        if (thr[i] - thr[i - L] > 0.25) { ePunch += e; np++; } else { eAll += e; na++; }
      }
      if (np > fs * 0.05) ag = { punch: ePunch / np, base: eAll / (na || 1) };
    }
    // Battery
    // Motor stalls / desyncs: one motor's eRPM collapses (< 25 % of the others) for ≥ 20 ms while it is commanded ≥ 30 %
    let desync = null;
    if (has('eRPM[0]') && nm >= 3) {
      const ev = [], minRun = Math.max(2, Math.round(fs * 0.02)), run = new Int32Array(nm), st = new Float64Array(nm);
      for (const [a0, b0] of flown) {
        run.fill(0);
        for (let i = a0; i < b0; i++) {
          for (let m = 0; m < nm; m++) {
            const e = d[`eRPM[${m}]`][i]; let o = 0; for (let j = 0; j < nm; j++) if (j !== m) o += d[`eRPM[${j}]`][i]; o /= nm - 1;
            const bad = mNorm(mot[m][i]) >= 0.3 && o * 100 > 6000 && e < 0.25 * o;
            if (bad) { if (!run[m]) st[m] = t[i]; run[m]++; }
            if ((!bad || i === b0 - 1) && run[m]) { if (run[m] >= minRun) ev.push({ m, t: (st[m] - t[0]) * 1e-6, dur: run[m] / fs }); run[m] = 0; }
          }
        }
      }
      desync = { count: ev.length, events: ev.slice(0, 20) };
    }
    // Battery current (amperageLatest, 0.01 A) when a current sensor is logged
    let amps = null; if (has('amperageLatest')) { const c = d.amperageLatest; const pk = pct(c, 0.995) / 100, mn = pct(c, 0.5) / 100; if (pk > 0.5) amps = { peak: pk, median: mn }; }
    let vbat = null; if (has('vbatLatest')) { const v = d.vbatLatest; const st = pct(v.subarray(0, Math.max(10, Math.floor(N * 0.03))), 0.9) / 100; vbat = { start: st, min: pct(v, 0.01) / 100, cells: st > 2 ? Math.ceil(st / 4.35) : null }; }
    return {
      fs, nfft, duration: (t[N - 1] - t[0]) * 1e-6, frames: N, axes, noise, heat: { m: heat, c: hc, nb, df: fs / hn }, motorHz, idleHz,
      resonance, harm, maxHz, osc, step, lag, propwash, sat: tot ? sat / tot * 100 : 0, satLow: tot ? satLow / tot * 100 : 0, mnoise, thrHist, thrMean, ag, vbat, activeRanges: active, shocks, cleanS, hasUnf: !!unf[0], hasRpm: has('eRPM[0]'), nm, desync, amps,
    };
  }

  // Impacts: the gyro leaves the setpoint by far more than the stick movement around it can explain.
  // Lighter contacts show as a burst of vibration, 20 ms long, far above the second before and after it (a punch-out lasts longer).
  // Returns [start, end] sample ranges, end including the time the drone needs to settle.
  function findShocks(sp, gy, fs, ranges) {
    if (!sp[0] || !sp[1]) return [];
    const W = Math.round(fs * 0.15), out = []; let total = 0, bad = 0;
    const H = Math.max(4, Math.round(fs * 0.02)), hp = [0, 1].map(a => bandpass(gy[a], fs, 60, fs * 0.45));
    for (const [a0, b0] of ranges) {
      total += b0 - a0;
      const n = Math.floor((b0 - a0) / H), env = new Float32Array(n), burst = new Uint8Array(n);
      for (let j = 0; j < n; j++) { let e = 0; for (let i = a0 + j * H; i < a0 + (j + 1) * H; i++) e += hp[0][i] * hp[0][i] + hp[1][i] * hp[1][i]; env[j] = Math.sqrt(e / H / 2); }
      for (let j = 0; j < n; j++) if (env[j] > 5) burst[j] = env[j] > 14 * median(env.subarray(Math.max(0, j - 50), Math.min(n, j + 51))) ? 1 : 0;
      const lim = [0, 1].map(a => slidingMax(sp[a], a0, b0, W));
      for (let i = a0; i < b0; i++) {
        if (!burst[Math.min(n - 1, Math.floor((i - a0) / H))] && ![0, 1].some(a => Math.abs(sp[a][i] - gy[a][i]) > 150 + 0.6 * lim[a][i - a0])) continue;
        const s = Math.max(a0, i - Math.round(fs * 0.15)), e = Math.min(b0, i + Math.round(fs * 0.6)), l = out[out.length - 1];
        if (l && s <= l[1] && l[0] >= a0) l[1] = e; else out.push([s, e]);
      }
    }
    for (const [s, e] of out) bad += e - s;
    // errors all along the flight are not impacts but a drone that does not hold: keep them in the measurements
    return bad > total * 0.25 ? [] : out;
  }
  // max of |x| over ±W samples, for each sample of [a0, b0)
  function slidingMax(x, a0, b0, W) {
    const n = b0 - a0, o = new Float32Array(n), q = new Int32Array(n + 1); let h = 0, t = 0;
    for (let i = 0; i < n + W; i++) {
      if (i < n) { const v = Math.abs(x[a0 + i]); while (t > h && Math.abs(x[a0 + q[t - 1]]) <= v) t--; q[t++] = i; }
      const c = i - W; if (c < 0) continue;
      while (h < t - 1 && q[h] < c - W) h++;
      o[c] = Math.abs(x[a0 + q[h]]);
    }
    return o;
  }
  // Flight ranges without the impacts, nor the first and last second (take-off, landing); the whole flight if nothing else is left
  function cleanRanges(ranges, shocks, fs) {
    const R = [], edge = Math.round(fs);
    for (const [a0, b0] of ranges) {
      let s = b0 - a0 > fs * 5 ? a0 + edge : a0; const end = b0 - a0 > fs * 5 ? b0 - edge : b0;
      for (const [x, y] of shocks) { if (y <= s || x >= end) continue; if (x - s > fs) R.push([s, x]); s = Math.max(s, y); }
      if (end - s > fs * 0.5) R.push([s, end]);
    }
    return R.length ? R : ranges;
  }

  function bandpass(x, fs, f0, f1) {
    // 2nd-order HP then LP (biquads)
    const bq = (type, fc) => {
      const w0 = 2 * Math.PI * fc / fs, al = Math.sin(w0) / (2 * 0.7071), c = Math.cos(w0);
      let b0, b1, b2; const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
      if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
      return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
    };
    const run = (inp, k) => { const o = new Float32Array(inp.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < inp.length; i++) { const y = k[0] * inp[i] + k[1] * x1 + k[2] * x2 - k[3] * y1 - k[4] * y2; x2 = x1; x1 = inp[i]; y2 = y1; y1 = y; o[i] = y; } return o; };
    return run(run(x, bq('hp', f0)), bq('lp', f1));
  }

  function stepResponse(sp, gy, fs, active) {
    const L = Math.round(fs * 1.0), nfft = 1 << Math.ceil(Math.log2(L * 2)), R = Math.round(fs * 0.5);
    const tw = Float64Array.from({ length: L }, (_, i) => { const a = 0.25, x = i / (L - 1); return x < a / 2 ? 0.5 * (1 + Math.cos(2 * Math.PI / a * (x - a / 2))) : x > 1 - a / 2 ? 0.5 * (1 + Math.cos(2 * Math.PI / a * (x - 1 + a / 2))) : 1; });
    const acc = new Float64Array(R), accHi = new Float64Array(R), half = [new Float64Array(R), new Float64Array(R)], nh = [0, 0]; let n = 0, nHi = 0, nMove = 0;
    const xr = new Float64Array(nfft), xi = new Float64Array(nfft), yr = new Float64Array(nfft), yi = new Float64Array(nfft);
    const segs = [];
    for (const [a0, b0] of active) for (let s = a0; s + L <= b0; s += Math.floor(L / 8)) segs.push(s);
    // limit work on very long logs
    const stride = Math.max(1, Math.floor(segs.length / 400));
    for (let si = 0; si < segs.length; si += stride) {
      const s = segs[si];
      let mx = 0; for (let i = 0; i < L; i++) mx = Math.max(mx, Math.abs(sp[s + i]));
      if (mx < 25) continue;
      xr.fill(0); xi.fill(0); yr.fill(0); yi.fill(0);
      for (let i = 0; i < L; i++) { xr[i] = sp[s + i] * tw[i]; yr[i] = gy[s + i] * tw[i]; }
      fft(xr, xi); fft(yr, yi);
      let pm = 0; for (let k = 0; k < nfft; k++) pm += xr[k] * xr[k] + xi[k] * xi[k]; pm /= nfft;
      const lam = pm * 0.001;
      for (let k = 0; k < nfft; k++) {
        const den = xr[k] * xr[k] + xi[k] * xi[k] + lam;
        const hr = (yr[k] * xr[k] + yi[k] * xi[k]) / den, hi = (yi[k] * xr[k] - yr[k] * xi[k]) / den;
        yr[k] = hr; yi[k] = -hi; // conj for inverse via forward FFT
      }
      fft(yr, yi);
      let c = 0; const stp = new Float64Array(R);
      for (let i = 0; i < R; i++) { c += yr[i] / nfft; stp[i] = c; }
      const fin = mean(stp.subarray(Math.floor(R * 0.4)));
      if (!(fin > 0.5 && fin < 1.5)) continue;
      for (let i = 0; i < R; i++) acc[i] += stp[i];
      n++;
      { const q = Math.floor(s / (fs * 3)) % 2; for (let i = 0; i < R; i++) half[q][i] += stp[i]; nh[q]++; }
      if (mx > 100) nMove++;
      if (mx > 300) { for (let i = 0; i < R; i++) accHi[i] += stp[i]; nHi++; }
    }
    if (n < 3) return null;
    const y = Array.from(acc, v => v / n), tms = y.map((_, i) => i / fs * 1000);
    let pk = 0, tpk = 0; for (let i = 0; i < y.length && tms[i] < 250; i++) if (y[i] > pk) { pk = y[i]; tpk = tms[i]; }
    const fin = mean(y.slice(Math.floor(y.length * 0.3)));
    // rise times are measured on the curve normalised by its final value
    let t50 = null; for (let i = 0; i < y.length; i++) if (y[i] >= 0.5 * fin) { t50 = tms[i]; break; }
    let t90 = null; for (let i = 0; i < y.length; i++) if (y[i] >= 0.9 * fin) { t90 = tms[i]; break; }
    // Can this curve drive a PID change? It needs real stick movements, and two halves of the flight that agree.
    const ovOf = (h, c) => { let p = 0, f = 0, m = 0; for (let i = 0; i < R; i++) { const v = h[i] / c; if (i / fs < 0.25) p = Math.max(p, v); if (i >= Math.floor(R * 0.3)) { f += v; m++; } } return p / (f / m); };
    const ovsH = nh[0] && nh[1] ? [ovOf(half[0], nh[0]), ovOf(half[1], nh[1])] : null, spread = ovsH ? Math.abs(ovsH[0] - ovsH[1]) : null;
    const ok = nMove >= 12 && spread != null && spread < 0.1;
    return { t: tms, y, peak: pk, tPeak: tpk, t50, t90, final: fin, ovs: pk / fin, n, nMove, spread, ovsH, ok, hi: nHi > 2 ? Array.from(accHi, v => v / nHi) : null };
  }

  // Tracking delay: lag that best aligns the rates of change of setpoint and gyro (5 ms smoothing),
  // which isolates stick movements from slow drifts; parabolic interpolation around the peak
  function xcorrLag(sp, gy, fs, active) {
    const n = sp.length, maxLag = Math.round(fs * 0.06), M = Math.max(1, Math.round(fs * 0.005));
    const smd = v => { const o = new Float64Array(n); let c = 0; for (let i = 1; i < n; i++) { c += v[i] - v[i - 1]; if (i > M) c -= v[i - M] - v[i - M - 1]; o[i] = c / M; } return o; };
    const x = smd(sp), y = smd(gy);
    const sc = new Float64Array(maxLag + 1);
    let used = 0;
    for (const [a0, b0] of active) for (let i = a0 + M + 1; i < b0 - maxLag; i++) { const v = x[i]; if (!v) continue; used++; for (let l = 0; l <= maxLag; l++) sc[l] += v * y[i + l]; }
    if (used < fs * 2) return null;
    let best = -Infinity, bl = 0;
    for (let l = 0; l <= maxLag; l++) if (sc[l] > best) { best = sc[l]; bl = l; }
    if (!(best > 0)) return null;
    if (bl === 0 || bl === maxLag) return bl / fs * 1000;
    const a = sc[bl - 1], c = sc[bl + 1], den = a - 2 * best + c, off = den ? 0.5 * (a - c) / den : 0;
    return (bl + Math.max(-0.5, Math.min(0.5, off))) / fs * 1000;
  }

  return { analyze, welch, band, db, fft };
})();
if (typeof module !== 'undefined') module.exports = ANA;
