// Drone model identified from the log, and a one-shot tuner built on it.
// 1. identify(): for roll / pitch / yaw, fits how the gyro answers the PID output (pidSum = P+I+D+F logged):
//      d(rate)/dt = g · (1 + α·(thr − 0.5)) · m(t − τ) − c · rate,   m = PT1(pidSum, fm)
//    g = control authority, fm = motor + ESC lag, τ = pure delay, α = authority change with throttle.
// 2. loop(): open-loop frequency response of that model with Betaflight's controller and filters
//    (PTERM/ITERM/DTERM scales of pid.h, dynamic lowpass curve of pid.c) → crossover, phase and gain margins,
//    plus a time-domain step at the PID loop rate → overshoot, t50, t90.
// 3. tune(): searches P, D and the gyro / D-term filter sliders for the fastest loop that keeps the margins of the
//    chosen style and the D-term / gyro noise (predicted from the measured spectra) under the limits.
const MODEL = (() => {
  const PS = 0.032029, IS = 0.244381, DS = 0.000529, FS_ = 0.013754;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // ---------- small DSP helpers
  function biquadLP(fs, fc) {
    const w0 = 2 * Math.PI * fc / fs, al = Math.sin(w0) / (2 * Math.SQRT1_2), c = Math.cos(w0), a0 = 1 + al;
    return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - al) / a0];
  }
  function runBq(x, k) { const o = new Float64Array(x.length); let x1 = x[0], x2 = x[0], y1 = x[0], y2 = x[0]; for (let i = 0; i < x.length; i++) { const y = k[0] * x[i] + k[1] * x1 + k[2] * x2 - k[3] * y1 - k[4] * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = y; o[i] = y; } return o; }
  function zeroPhase(x, fs, fc) { const k = biquadLP(fs, fc); const a = runBq(x, k).reverse(); return runBq(a, k).reverse(); }
  const pt1k = (fs, fc) => { const w = 2 * Math.PI * fc / fs; return w / (w + 1); };

  // solve small linear system (normal equations), Gaussian elimination with pivoting
  function solve(M, b) {
    const n = b.length, A = M.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; if (Math.abs(A[c][c]) < 1e-12) return null;
      for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
    }
    return A.map((r, i) => r[n] / r[i]);
  }

  // ---------- 1. identification
  // 1a. Motor + ESC response from the logged command to the measured eRPM (bidirectional DShot): cross-spectrum H1 averaged
  //     over the motors, fitted with a first-order lag + pure delay on the bins where the coherence is good.
  function motorLag(dec, A) {
    const d = dec.data, fs = A.fs, nm = [0, 1, 2, 3, 4, 5, 6, 7].filter(m => d[`motor[${m}]`] && d[`eRPM[${m}]`]).length;
    if (nm < 2) return null;
    const nfft = fs > 1500 ? 512 : 256, K = nfft / 2 + 1, df = fs / nfft;
    const w = Float64Array.from({ length: nfft }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (nfft - 1)));
    const Sxy = new Float64Array(2 * K), Sxx = new Float64Array(K), Syy = new Float64Array(K);
    const re1 = new Float64Array(nfft), im1 = new Float64Array(nfft), re2 = new Float64Array(nfft), im2 = new Float64Array(nfft);
    let segs = 0;
    for (let m = 0; m < nm; m++) {
      const x = d[`motor[${m}]`], y = d[`eRPM[${m}]`];
      for (const [a0, b0] of A.activeRanges) for (let s = a0; s + nfft <= b0; s += nfft / 2) {
        let mx = 0, my = 0; for (let i = 0; i < nfft; i++) { mx += x[s + i]; my += y[s + i]; } mx /= nfft; my /= nfft;
        if (my < 30) continue; // motor stopped / no telemetry
        for (let i = 0; i < nfft; i++) { re1[i] = (x[s + i] - mx) * w[i]; im1[i] = 0; re2[i] = (y[s + i] - my) * w[i]; im2[i] = 0; }
        ANA.fft(re1, im1); ANA.fft(re2, im2);
        for (let k = 0; k < K; k++) { Sxy[2 * k] += re1[k] * re2[k] + im1[k] * im2[k]; Sxy[2 * k + 1] += re1[k] * im2[k] - im1[k] * re2[k]; Sxx[k] += re1[k] * re1[k] + im1[k] * im1[k]; Syy[k] += re2[k] * re2[k] + im2[k] * im2[k]; }
        segs++;
      }
    }
    if (segs < 20) return null;
    const pts = [];
    for (let k = Math.ceil(3 / df); k < K && k * df <= Math.min(90, fs / 4); k++) {
      const coh = (Sxy[2 * k] ** 2 + Sxy[2 * k + 1] ** 2) / (Sxx[k] * Syy[k] || 1);
      if (coh < 0.5) continue;
      pts.push({ f: k * df, ph: Math.atan2(Sxy[2 * k + 1], Sxy[2 * k]), mag: Math.hypot(Sxy[2 * k], Sxy[2 * k + 1]) / Sxx[k], coh });
    }
    if (pts.length < 5 || pts[pts.length - 1].f < 25) return null;
    let best = null;
    for (let fm = 3; fm <= 120; fm *= 1.04) for (let tau = 0; tau <= 0.008; tau += 0.0001) {
      // phase error (wrapped) + log-magnitude shape error (gain fitted in closed form)
      let e = 0, wsum = 0, lg = 0;
      const mods = pts.map(p => { const x = p.f / fm; return { ph: -Math.atan(x) - 2 * Math.PI * p.f * tau, lm: -0.5 * Math.log(1 + x * x) }; });
      for (let i = 0; i < pts.length; i++) lg += pts[i].coh * (Math.log(pts[i].mag) - mods[i].lm);
      let cw = 0; for (const p of pts) cw += p.coh; lg /= cw;
      for (let i = 0; i < pts.length; i++) {
        let dp = pts[i].ph - mods[i].ph; while (dp > Math.PI) dp -= 2 * Math.PI; while (dp < -Math.PI) dp += 2 * Math.PI;
        const dm = Math.log(pts[i].mag) - mods[i].lm - lg;
        e += pts[i].coh * (dp * dp + 0.5 * dm * dm); wsum += pts[i].coh;
      }
      e /= wsum;
      if (!best || e < best.e) best = { fm, tau, e };
    }
    const fMax = pts[pts.length - 1].f, cohM = pts.reduce((s, p) => s + p.coh, 0) / pts.length;
    return { fm: best.fm, tau: best.tau, rmsDeg: Math.sqrt(best.e) * 180 / Math.PI, fMax, coh: cohM, src: 'erpm', bins: pts.length };
  }

  // 1b. Authority g (deg/s² per unit of PID sum): instrumental-variable regression of the angular acceleration on the
  //     lagged PID sum. The instrument is the pilot's stick acceleration, which drives the PID sum but is independent of
  //     the gusts / propwash the PID sum reacts to (a plain regression is biased low by that feedback). Both 0.25 s
  //     high-passed, 25 Hz zero-phase low-passed. Split-half agreement gives the uncertainty.
  function authority(dec, A, mot) {
    const d = dec.data, N = dec.frames || d.timeUs.length, fs = A.fs;
    if (!d['axisP[0]'] || !d['setpoint[0]']) return null;
    const thr = d['setpoint[3]'], fc = 25, k = pt1k(fs, mot.fm), sh = Math.round(mot.tau * fs), W = Math.round(fs * 0.25);
    const hp = x => { const o = new Float64Array(N); let c = 0; for (let i = 0; i < N; i++) { c += x[i]; if (i >= W) c -= x[i - W]; o[i] = x[i] - c / Math.min(i + 1, W); } return o; };
    const der = x => { const o = new Float64Array(N); for (let i = 1; i < N - 1; i++) o[i] = (x[i + 1] - x[i - 1]) * fs / 2; return o; };
    const out = [];
    for (let a = 0; a < 3; a++) {
      const P = d[`axisP[${a}]`], I = d[`axisI[${a}]`], D = d[`axisD[${a}]`], F = d[`axisF[${a}]`], yR = d[`gyroUnfilt[${a}]`] || d[`gyroADC[${a}]`];
      if (!P || !yR) { out.push(null); continue; }
      const m = new Float64Array(N); let st = 0;
      for (let i = 0; i < N; i++) { const j = Math.max(0, i - sh); const u = P[j] + (I ? I[j] : 0) + (D ? D[j] : 0) + (F ? F[j] : 0); if (i === 0) st = u; st += (u - st) * k; m[i] = st; }
      const X = hp(zeroPhase(m, fs, fc)), Y = hp(der(zeroPhase(Float64Array.from(yR), fs, fc))), Z = hp(der(zeroPhase(Float64Array.from(d[`setpoint[${a}]`]), fs, fc)));
      const h = [[0, 0], [0, 0]]; let zz = 0, xx = 0, n = 0;
      for (const [a0, b0] of A.activeRanges) for (let i = a0 + W; i < b0 - 2; i += 2) {
        if (thr && thr[i] < 80) continue;
        const q = Math.floor(i / (fs * 5)) % 2; h[q][0] += Z[i] * Y[i]; h[q][1] += Z[i] * X[i]; zz += Z[i] * Z[i]; xx += X[i] * X[i]; n++;
      }
      const g = (h[0][0] + h[1][0]) / (h[0][1] + h[1][1]), g0 = h[0][0] / h[0][1], g1 = h[1][0] / h[1][1];
      const instr = (h[0][1] + h[1][1]) / Math.sqrt(zz * xx || 1); // instrument strength (correlation stick ↔ PID sum)
      const spread = Math.abs(g0 - g1) / Math.max(1e-9, Math.abs(g));
      const ok = g > 0 && g0 > 0 && g1 > 0 && spread < 0.6 && instr > 0.15 && n > fs * 4;
      out.push({ g, g0: g, gH: ok ? [g0, g1] : null, spread, instr, n, ok });
    }
    return out;
  }

  // 1c. Delay calibration: the filtered gyro spectrum is the disturbance spectrum (smooth power law) shaped by the loop's
  //     sensitivity |S|² = |1/(1+L)|² and the gyro filters. The bump it makes between ~20 and 150 Hz pins down the total
  //     loop delay (and refines g), because a smaller phase margin makes a taller, sharper bump.
  // roll and pitch share the motors, so they share one delay: it is fitted on both spectra at once, g per axis
  function calibrate(Ms, cs, fsPid, thr, specs, fsLog, tauRange = [0, 0.004]) {
    const fMax = Math.min(180, fsLog * 0.4);
    const P = specs.map(spec => { const pts = []; for (let k = 1; k < spec.P.length - 1; k++) { const f = k * spec.df; if (f < 12 || f > fMax) continue; pts.push({ f, l: Math.log((spec.P[k - 1] + spec.P[k] + spec.P[k + 1]) / 3 + 1e-12) }); } return pts; });
    if (P.some(p => p.length < 10)) return null;
    const fit = (a, g, tau) => {
      const pts = P[a], Ls = sens({ ...Ms[a], g, tau }, cs[a], fsPid, thr, pts.map(p => p.f));
      // what is left must be a smooth, convex curve in log-log (gust power law + sensor noise floor): a + b·x + c·x², c ≥ 0
      const r = pts.map((p, i) => p.l - Ls[i]), xs = pts.map(p => Math.log(p.f)), n = xs.length;
      const mx = xs.reduce((q, x) => q + x, 0) / n, X = xs.map(x => x - mx);
      let s2 = 0, s3 = 0, s4 = 0, sy = 0, sxy = 0, sx2y = 0;
      for (let i = 0; i < n; i++) { const x = X[i], x2 = x * x; s2 += x2; s3 += x2 * x; s4 += x2 * x2; sy += r[i]; sxy += x * r[i]; sx2y += x2 * r[i]; }
      let co = solve([[n, 0, s2], [0, s2, s3], [s2, s3, s4]], [sy, sxy, sx2y]);
      if (!co || co[2] < 0) co = [sy / n, s2 ? sxy / s2 : 0, 0];
      let e = 0; for (let i = 0; i < n; i++) { const q = r[i] - co[0] - co[1] * X[i] - co[2] * X[i] * X[i]; e += q * q; }
      return e / n;
    };
    let best = null;
    for (let tau = tauRange[0]; tau <= tauRange[1] + 1e-9; tau += 0.00025) {
      let e = 0; const gs = [];
      for (let a = 0; a < Ms.length; a++) { let bA = null; for (let gk = 0.85; gk <= 1.18; gk *= 1.03) { const ea = fit(a, Ms[a].g * gk, tau); if (!bA || ea < bA.e) bA = { e: ea, g: Ms[a].g * gk }; } e += bA.e; gs.push(bA); }
      if (!best || e < best.e) best = { e, tau, gs };
    }
    return Ms.map((M, a) => { const flat = fit(a, M.g * 0.05, 0); return { g: best.gs[a].g, tau: best.tau, e: best.gs[a].e, explained: flat > 0 ? 1 - best.gs[a].e / flat : 0 }; });
  }
  // ln(|S|²·|H|²) at the given frequencies: sensitivity of the loop times gyro filters
  function sens(M, c, fsPid, thr, fr) {
    return fr.map(f => {
      const L = openLoopAt(M, c, fsPid, thr, f), H = gyroF(c, f, fsPid);
      const s2 = 1 / ((1 + L[0]) ** 2 + L[1] ** 2), h2 = H[0] ** 2 + H[1] ** 2;
      return Math.log(s2 * h2 + 1e-12);
    });
  }

  // settings the flight was flown with, from the Blackbox header, in Tune ta chèvre's (CLI 4.3+) names
  function flownFromHeader(r, v) {
    const isNew = typeof CLI === 'undefined' || CLI.isNew(v);
    const L = k => (r[k] ?? '').toString().split(',').map(x => x.trim() === '' ? NaN : Number(x));
    const o = {};
    ['roll', 'pitch', 'yaw'].forEach((ax, a) => {
      const p = L(ax + 'PID'); o['p_' + ax] = p[0] || 0; o['i_' + ax] = p[1] || 0; o['d_' + ax] = p[2] || 0;
      const dm = L(isNew ? 'd_max' : 'd_min'); if (!isNaN(dm[a])) o[(isNew ? 'd_max_' : 'd_min_') + ax] = dm[a];
      const ff = L(r.ff_weight !== undefined ? 'ff_weight' : 'feedforward_weight'); o['f_' + ax] = isNaN(ff[a]) ? 0 : ff[a];
    });
    const pair = (k, lo, hi) => { const x = L(k); if (!isNaN(x[0]) && !isNaN(x[1])) { o[lo] = x[0]; o[hi] = x[1]; } };
    pair('gyro_lpf1_dyn_hz', 'gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz'); pair('gyro_lowpass_dyn_hz', 'gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz');
    pair('dterm_lpf1_dyn_hz', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz'); pair('dterm_lowpass_dyn_hz', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz');
    const one = (keys, to) => { for (const k of keys) if (r[k] !== undefined && !isNaN(+L(k)[0])) { o[to] = +L(k)[0]; return; } };
    one(['gyro_lpf1_static_hz', 'gyro_lowpass_hz'], 'gyro_lpf1_static_hz'); one(['gyro_lpf2_static_hz', 'gyro_lowpass2_hz'], 'gyro_lpf2_static_hz');
    one(['gyro_lpf1_type', 'gyro_lowpass_type'], 'gyro_lpf1_type'); one(['gyro_lpf2_type', 'gyro_lowpass2_type'], 'gyro_lpf2_type');
    one(['dterm_lpf1_static_hz', 'dterm_lowpass_hz', 'dterm_lpf_hz'], 'dterm_lpf1_static_hz'); one(['dterm_lpf2_static_hz', 'dterm_lowpass2_hz', 'dterm_lpf2_hz'], 'dterm_lpf2_static_hz');
    one(['dterm_lpf1_type', 'dterm_filter_type'], 'dterm_lpf1_type'); one(['dterm_lpf2_type', 'dterm_filter2_type'], 'dterm_lpf2_type');
    one(['gyro_lpf1_dyn_expo'], 'gyro_lpf1_dyn_expo'); one(['dterm_lpf1_dyn_expo'], 'dterm_lpf1_dyn_expo'); one(['yaw_lowpass_hz'], 'yaw_lowpass_hz');
    one(['tpa_rate'], 'tpa_rate'); one(['tpa_breakpoint'], 'tpa_breakpoint');
    if (r.tpa_mode !== undefined) o.tpa_mode = ['PD', 'D', 'PDS'][+r.tpa_mode] || 'PD'; else o.tpa_mode = CLI && CLI.ge && CLI.ge(v, '4.3') ? 'D' : 'PD';
    one(['d_max_gain', 'd_min_gain'], isNew ? 'd_max_gain' : 'd_min_gain'); one(['d_max_advance', 'd_min_advance'], isNew ? 'd_max_advance' : 'd_min_advance');
    // 4.0–4.2: one dynamic D-term lowpass when dterm_lowpass_dyn_hz is set; static filter otherwise
    if (o.dterm_lpf1_dyn_min_hz) delete o.dterm_lpf1_static_hz; if (o.gyro_lpf1_dyn_min_hz) delete o.gyro_lpf1_static_hz;
    const pd = +r.pid_process_denom || 1, lt = +r.looptime || 125;
    o._pidHz = 1e6 / (lt * pd);
    return o;
  }

  // class prior when no eRPM is logged (typical brushless + ESC response: measured on 5″ quads, slower on big props)
  const PRIOR = { whoop: { fm: 22, tau: 0.002 }, s3: { fm: 18, tau: 0.002 }, s5: { fm: 14, tau: 0.0025 }, s7: { fm: 10, tau: 0.003 }, s10: { fm: 7, tau: 0.0035 } };
  function identify(dec, A, flown, v, cls) {
    const motE = motorLag(dec, A);
    const mot = motE || { ...(PRIOR[cls] || PRIOR.s5), src: 'prior' };
    const au = authority(dec, A, mot);
    if (!au) return null;
    const fsPid = flown._pidHz || 4000, thr = clamp(A.thrMean || 0.35, 0.15, 0.7);
    const okA = [0, 1].filter(a => au[a] && au[a].ok && A.axes[a] && A.axes[a].sf);
    const cs = [0, 1].map(a => controller(flown, a, thr, v));
    const M0 = [0, 1].map(a => au[a] ? { g: au[a].g, alpha: 0, c: 0, fm: mot.fm, tau: mot.tau } : null);
    // spectra for the calibration: cruise only (throttle above 25 %, no throttle chop in the last 0.6 s): propwash
    // bursts are a disturbance with their own spectrum, which would read as a smaller stability margin
    const cruiseSpec = () => {
      const d = dec.data, N = dec.frames || d.timeUs.length, fs = A.fs, th = d['setpoint[3]']; if (!th) return null;
      const bad = new Uint8Array(N), k6 = Math.round(fs * 0.6), k3 = Math.round(fs * 0.3);
      for (let i = k3; i < N; i++) if (th[i] < 250 || th[i - k3] - th[i] > 120) { for (let j = i; j < Math.min(N, i + k6); j++) bad[j] = 1; }
      const R = []; for (const [a0, b0] of A.activeRanges) { let s0 = -1; for (let i = a0; i <= b0; i++) { const ok = i < b0 && !bad[i]; if (ok && s0 < 0) s0 = i; if (!ok && s0 >= 0) { if (i - s0 >= A.nfft) R.push([s0, i]); s0 = -1; } } }
      let n = 0; for (const [a, b] of R) n += b - a; if (n < fs * 8) return null;
      // gyro power not explained by the sticks: S·(gusts + noise) only (coherent part with the setpoint removed)
      const nfft = A.nfft, K = nfft / 2 + 1, w = Float64Array.from({ length: nfft }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (nfft - 1)));
      const wn = w.reduce((q, x) => q + x * x, 0);
      return [0, 1].map(a => {
        const x = d[`setpoint[${a}]`], y = d[`gyroADC[${a}]`], Sxx = new Float64Array(K), Syy = new Float64Array(K), Sr = new Float64Array(K), Si = new Float64Array(K);
        const xr = new Float64Array(nfft), xi = new Float64Array(nfft), yr = new Float64Array(nfft), yi = new Float64Array(nfft); let cnt = 0;
        for (const [a0, b0] of R) for (let s0 = a0; s0 + nfft <= b0; s0 += nfft / 2) {
          let mx = 0, my = 0; for (let i = 0; i < nfft; i++) { mx += x[s0 + i]; my += y[s0 + i]; } mx /= nfft; my /= nfft;
          for (let i = 0; i < nfft; i++) { xr[i] = (x[s0 + i] - mx) * w[i]; xi[i] = 0; yr[i] = (y[s0 + i] - my) * w[i]; yi[i] = 0; }
          ANA.fft(xr, xi); ANA.fft(yr, yi);
          for (let k = 0; k < K; k++) { Sxx[k] += xr[k] ** 2 + xi[k] ** 2; Syy[k] += yr[k] ** 2 + yi[k] ** 2; Sr[k] += xr[k] * yr[k] + xi[k] * yi[k]; Si[k] += xr[k] * yi[k] - xi[k] * yr[k]; }
          cnt++;
        }
        const P = new Float64Array(K);
        for (let k = 0; k < K; k++) { const coh = Sxx[k] > 0 ? (Sr[k] ** 2 + Si[k] ** 2) / (Sxx[k] * Syy[k] || 1) : 0; P[k] = Syy[k] * Math.max(0.02, 1 - coh) / (wn * fs * (cnt || 1)) * 2; }
        return { P, df: fs / nfft, cnt };
      });
    };
    const specs = okA.length === 2 ? (cruiseSpec() || [A.axes[0].sf, A.axes[1].sf]) : null;
    // the eRPM arrives after the motor has responded: the loop delay cannot exceed the command → eRPM delay, and the
    // telemetry itself accounts for at most ~1.5 ms of it
    const tauR = mot.src === 'erpm' ? [Math.max(0, Math.round((mot.tau - 0.0015) / 0.00025) * 0.00025), mot.tau + 0.00025] : [0, 0.003];
    const cal = specs ? calibrate(M0, cs, fsPid, thr, specs, A.fs, tauR) : null;
    const calOk = cal && cal[0].explained > 0.3 && cal[1].explained > 0.15;
    const axes = au.map((x, a) => {
      if (!x || !x.ok || a === 2) return x ? { ...x, ok: false } : null;
      // without a usable calibration: the command → eRPM delay minus the telemetry delay (≈ 0.8 ms on measured quads)
      // the spectrum fit may pull g down, which would hide a high loop gain: never trust a g lower than the regression's
      const M = calOk ? { ...M0[a], g: Math.max(M0[a].g, cal[a].g), tau: cal[a].tau } : { ...M0[a], tau: mot.src === 'erpm' ? Math.max(0.0003, mot.tau - 0.0005) : mot.tau };
      return { ...x, ...M, cal: cal ? cal[a] : null, calOk, loop: loop(M, cs[a], fsPid, thr), ok: true };
    });
    return { mot, axes, fsPid, thr, cls };
  }

  // ---------- controller / filter description from a settings map (header raw or CLI names)
  // ty: 0 PT1, 1 BIQUAD, 2 PT2, 3 PT3
  function lpfAt(type, minHz, maxHz, staticHz, thr, expo = 5) {
    if (+minHz > 0 && +maxHz > 0) { const e = expo / 10, cv = thr * (1 - thr) * e + thr; return { ty: +type || 0, hz: (maxHz - minHz) * cv + +minHz }; }
    return +staticHz > 0 ? { ty: +type || 0, hz: +staticHz } : null;
  }
  // frequency response (complex [re, im]) of one Betaflight lowpass at fs, frequency f
  function lpfResp(flt, f, fs) {
    if (!flt) return [1, 0];
    const w = 2 * Math.PI * f / fs, zr = Math.cos(-w), zi = Math.sin(-w); // z^-1
    const pt = (hz, n) => {
      const corr = n === 1 ? 1 : n === 2 ? 1.553773974 : 1.961459177;
      const k = pt1k(fs, hz * corr); // H = k / (1 - (1-k) z^-1)
      const dr = 1 - (1 - k) * zr, di = -(1 - k) * zi, den = dr * dr + di * di;
      let r = k * dr / den, im = -k * di / den, R = 1, I = 0;
      for (let i = 0; i < n; i++) { const t = R * r - I * im; I = R * im + I * r; R = t; }
      return [R, I];
    };
    if (flt.ty === 1) {
      const k = biquadLP(fs, flt.hz), z2r = Math.cos(-2 * w), z2i = Math.sin(-2 * w);
      const nr = k[0] + k[1] * zr + k[2] * z2r, ni = k[1] * zi + k[2] * z2i, dr = 1 + k[3] * zr + k[4] * z2r, di = k[3] * zi + k[4] * z2i, den = dr * dr + di * di;
      return [(nr * dr + ni * di) / den, (ni * dr - nr * di) / den];
    }
    return pt(flt.hz, flt.ty === 2 ? 2 : flt.ty === 3 ? 3 : 1);
  }
  const cm = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
  const cabs = a => Math.hypot(a[0], a[1]);

  // settings → controller for one axis at throttle thr. s uses CLI names (cur).
  function controller(s, ax, thr, v) {
    const AXN = ['roll', 'pitch', 'yaw'][ax];
    const isNew = typeof CLI !== 'undefined' ? CLI.isNew(v) : true;
    const baseD = isNew ? +s[`d_${AXN}`] || 0 : (+s[`d_min_${AXN}`] || +s[`d_${AXN}`] || 0);
    const peakD = isNew ? (+s[`d_max_${AXN}`] || baseD) : (+s[`d_${AXN}`] || 0);
    const tpaOn = ax < 2 || String(s.tpa_mode).toUpperCase() === 'PDS';
    const bp = clamp(((+s.tpa_breakpoint || 1350) - 1000) / 1000, 0, 0.99);
    const tpa = tpaOn && thr > bp ? 1 - (+s.tpa_rate || 0) / 100 * Math.min(1, (thr - bp) / (1 - bp)) : 1;
    const tpaP = String(s.tpa_mode).toUpperCase() === 'D' ? 1 : tpa;
    return {
      P: (+s[`p_${AXN}`] || 0) * tpaP, I: +s[`i_${AXN}`] || 0, D: baseD * tpa, Dpk: peakD * tpa, F: +s[`f_${AXN}`] || 0,
      g1: lpfAt(s.gyro_lpf1_type, s.gyro_lpf1_dyn_min_hz, s.gyro_lpf1_dyn_max_hz, s.gyro_lpf1_static_hz, thr, +s.gyro_lpf1_dyn_expo || 5),
      g2: lpfAt(s.gyro_lpf2_type, 0, 0, s.gyro_lpf2_static_hz, thr),
      d1: ax === 2 ? null : lpfAt(s.dterm_lpf1_type, s.dterm_lpf1_dyn_min_hz, s.dterm_lpf1_dyn_max_hz, s.dterm_lpf1_static_hz, thr, +s.dterm_lpf1_dyn_expo || 5),
      d2: ax === 2 ? null : lpfAt(s.dterm_lpf2_type, 0, 0, s.dterm_lpf2_static_hz, thr),
      yawLp: ax === 2 && +s.yaw_lowpass_hz ? { ty: 0, hz: +s.yaw_lowpass_hz } : null,
    };
  }

  const gyroF = (c, f, fs) => cm(lpfResp(c.g1, f, fs), lpfResp(c.g2, f, fs));
  const dF = (c, f, fs) => cm(lpfResp(c.d1, f, fs), lpfResp(c.d2, f, fs));

  // ---------- 2. loop analysis: open loop L = C·G (feedback path through gyro filters)
  function openLoopAt(M, c, fsPid, thr, f) {
    const g = M.g * (1 + (M.alpha || 0) * (thr - 0.5)), wm = 2 * Math.PI * M.fm, tau = M.tau + 0.5 / fsPid, w = 2 * Math.PI * f;
    // plant g e^{-jwτ} / ((jw + c)(1 + jw/wm)), seen on the unfiltered gyro
    let G = cm([g, 0], [Math.cos(-w * tau), Math.sin(-w * tau)]);
    const den = cm([M.c || 0, w], [1, w / wm]), dd = den[0] * den[0] + den[1] * den[1]; G = cm(G, [den[0] / dd, -den[1] / dd]);
    let H = gyroF(c, f, fsPid); if (c.yawLp) H = cm(H, lpfResp(c.yawLp, f, fsPid));
    // controller: P + I/s + D·Δ·Fd (D on measurement: same loop gain)
    const zr = Math.cos(-2 * Math.PI * f / fsPid), zi = Math.sin(-2 * Math.PI * f / fsPid);
    const Dc = cm([c.D * DS, 0], cm([(1 - zr) * fsPid, -zi * fsPid], dF(c, f, fsPid)));
    const C = [c.P * PS + Dc[0], Dc[1] - (c.I * IS) / w];
    return cm(cm(C, G), H);
  }
  function loop(M, c, fsPid, thr) {
    const F = [], L = [];
    for (let f = 2; f <= Math.min(400, fsPid / 2.2); f *= 1.045) { F.push(f); L.push(openLoopAt(M, c, fsPid, thr, f)); }
    // crossover (|L| = 1, last crossing going down) and margins
    let fc = null, pm = null, gm = null, f180 = null;
    for (let i = 1; i < L.length; i++) {
      const a0 = cabs(L[i - 1]), a1 = cabs(L[i]);
      if (a0 >= 1 && a1 < 1) { const ph = Math.atan2(L[i][1], L[i][0]) * 180 / Math.PI; fc = F[i]; pm = 180 + (ph > 0 ? ph - 360 : ph); }
    }
    // unwrap phase for the -180° crossing
    let ph0 = Math.atan2(L[0][1], L[0][0]), acc = ph0, prev = ph0;
    for (let i = 1; i < L.length; i++) {
      let ph = Math.atan2(L[i][1], L[i][0]), dph = ph - prev; while (dph > Math.PI) dph -= 2 * Math.PI; while (dph < -Math.PI) dph += 2 * Math.PI;
      const accN = acc + dph;
      if (f180 == null && acc > -Math.PI && accN <= -Math.PI) { f180 = F[i]; gm = -20 * Math.log10(cabs(L[i])); }
      acc = accN; prev = ph;
    }
    if (pm != null) { pm = ((pm % 360) + 360) % 360; if (pm > 180) pm -= 360; }
    // peak of the closed-loop sensitivity |1/(1+L)| (robustness, Ms)
    let ms = 0; for (const l of L) ms = Math.max(ms, 1 / cabs([1 + l[0], l[1]]));
    return { fc, pm, gm, f180, ms };
  }

  // ---------- Wiener estimate of the step response of y to a unit step of x (as PID-Analyzer), no normalisation
  function wienerStep(x, y, fs, active, durS = 0.25) {
    const L = Math.round(fs * 1.0), nfft = 1 << Math.ceil(Math.log2(L * 2)), R = Math.round(fs * durS);
    const tw = Float64Array.from({ length: L }, (_, i) => { const a = 0.25, q = i / (L - 1); return q < a / 2 ? 0.5 * (1 + Math.cos(2 * Math.PI / a * (q - a / 2))) : q > 1 - a / 2 ? 0.5 * (1 + Math.cos(2 * Math.PI / a * (q - 1 + a / 2))) : 1; });
    const acc = new Float64Array(R); let n = 0;
    const xr = new Float64Array(nfft), xi = new Float64Array(nfft), yr = new Float64Array(nfft), yi = new Float64Array(nfft);
    const segs = []; for (const [a0, b0] of active) for (let s = a0; s + L <= b0; s += Math.floor(L / 8)) segs.push(s);
    const stride = Math.max(1, Math.floor(segs.length / 300));
    for (let si = 0; si < segs.length; si += stride) {
      const s = segs[si]; let mx = 0; for (let i = 0; i < L; i++) mx = Math.max(mx, Math.abs(x[s + i])); if (mx < 25) continue;
      xr.fill(0); xi.fill(0); yr.fill(0); yi.fill(0);
      for (let i = 0; i < L; i++) { xr[i] = x[s + i] * tw[i]; yr[i] = y[s + i] * tw[i]; }
      ANA.fft(xr, xi); ANA.fft(yr, yi);
      let pm = 0; for (let k = 0; k < nfft; k++) pm += xr[k] * xr[k] + xi[k] * xi[k]; pm /= nfft; const lam = pm * 0.001;
      for (let k = 0; k < nfft; k++) { const den = xr[k] * xr[k] + xi[k] * xi[k] + lam, hr = (yr[k] * xr[k] + yi[k] * xi[k]) / den, hi = (yi[k] * xr[k] - yr[k] * xi[k]) / den; yr[k] = hr; yi[k] = -hi; }
      ANA.fft(yr, yi); let c = 0; for (let i = 0; i < R; i++) { c += yr[i] / nfft; acc[i] += c; } n++;
    }
    return n >= 3 ? Array.from(acc, v => v / n) : null;
  }

  // ---------- step at the PID loop rate (feedback only, no feedforward), I-term relax as Betaflight RP / SETPOINT
  function step(M, c, fsPid, thr, opts = {}) {
    const dt = 1 / fsPid, n = Math.round(fsPid * 0.25), g = M.g * (1 + M.alpha * (thr - 0.5)), km = pt1k(fsPid, M.fm);
    const delayN = M.tau * fsPid, buf = new Float64Array(Math.ceil(delayN) + 3);
    const amp = opts.amp || 300, rcK = pt1k(fsPid, opts.rcHz || 50);
    const mk = flt => { if (!flt) return x => x; if (flt.ty === 1) { const k = biquadLP(fsPid, flt.hz); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; return x => { const y = k[0] * x + k[1] * x1 + k[2] * x2 - k[3] * y1 - k[4] * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; }; }
      const nn = flt.ty === 2 ? 2 : flt.ty === 3 ? 3 : 1, corr = nn === 1 ? 1 : nn === 2 ? 1.553773974 : 1.961459177, k = pt1k(fsPid, flt.hz * corr), st = new Float64Array(nn);
      return x => { for (let i = 0; i < nn; i++) { st[i] += ((i ? st[i - 1] : x) - st[i]) * k; } return st[nn - 1]; }; };
    const fG = [mk(c.g1), mk(c.g2), mk(c.yawLp)], fD = [mk(c.d1), mk(c.d2)];
    let w = 0, m = 0, sp = 0, iT = 0, prevG = 0, spL = 0, ff = 0, spPrev = 0; const kR = pt1k(fsPid, 15), kF = pt1k(fsPid, opts.ffHz || 40);
    const y = new Float64Array(n), u = new Float64Array(n); let bi = 0;
    for (let k = 0; k < n; k++) {
      sp = opts.rcHz === 0 ? amp : sp + (amp - sp) * rcK; // logged setpoint is already smoothed: pure step (rcHz 0)
      let gf = w; for (const f of fG) gf = f(gf); if (c.gRelStep) gf = c.gRelStep(gf);
      const err = sp - gf;
      spL += (sp - spL) * kR; const relax = opts.noRelax ? 1 : Math.max(0, 1 - Math.abs(sp - spL) / (40 * amp / (opts.relaxAmp || amp)));
      iT = clamp(iT + c.I * IS * err * relax * dt, -200, 200);
      let dd = -(gf - prevG) * fsPid * c.D * DS; prevG = gf; for (const f of fD) dd = f(dd);
      if (opts.ffSeries) { const tt = k / fsPid * opts.ffFs, j = Math.floor(tt), q = tt - j, S = opts.ffSeries; ff = j + 1 < S.length ? (S[j] * (1 - q) + S[j + 1] * q) * amp * (opts.ffScale || 1) : (S[S.length - 1] || 0) * amp; }
      else if (opts.ff) { const spd = (sp - spPrev) * fsPid; ff += (c.F * FS_ / 100 * spd - ff) * kF; } spPrev = sp;
      const out = clamp(c.P * PS * err + iT + dd + (opts.ff || opts.ffSeries ? ff : 0), -500, 500); u[k] = out;
      // plant with delay line
      buf.copyWithin(1, 0, buf.length - 1); buf[0] = out;
      const i0 = Math.floor(delayN), fr = delayN - i0, ud = buf[i0] * (1 - fr) + buf[Math.min(buf.length - 1, i0 + 1)] * fr;
      m += (ud - m) * km; w += (g * m - M.c * w) * dt;
      y[k] = w / amp;
    }
    let pk = 0; for (const v of y) pk = Math.max(pk, v);
    const fin = y.slice(Math.floor(n * 0.6)).reduce((s, v) => s + v, 0) / (n - Math.floor(n * 0.6));
    const tAt = lv => { for (let k = 0; k < n; k++) if (y[k] >= lv * fin) return k * dt * 1000; return null; };
    let uPk = 0; for (const v of u) uPk = Math.max(uPk, Math.abs(v));
    return { y, t50: tAt(0.5), t90: tAt(0.9), ovs: pk / (fin || 1), fin, uPk };
  }

  // ---------- 3. one-shot tuner
  const PM_T = { race: 45, freestyle: 50, cine: 58, lr: 55 }, OV_T = { race: 1.08, freestyle: 1.06, cine: 1.04, lr: 1.05 }, MS_T = { race: 2.1, freestyle: 1.9, cine: 1.7, lr: 1.75 };
  // Overshoot read on real flights (stock tunes, feedforward included): about 25 % in the median. Below OV_OK it says nothing about the tune.
  const OV_REF = 1.25, OV_OK = 1.35;
  // filter set with all gyro (or D-term) lowpass cutoffs scaled by k
  function scaleF(s, gk, dk) {
    const o = { ...s }, sc = (key, k, lo, hi) => { if (+o[key] > 0) o[key] = clamp(Math.round(o[key] * k / 5) * 5, lo, hi); };
    for (const key of ['gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz', 'gyro_lpf1_static_hz', 'gyro_lpf2_static_hz']) sc(key, gk, 50, 1000);
    for (const key of ['dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz', 'dterm_lpf1_static_hz', 'dterm_lpf2_static_hz']) sc(key, dk, 40, 500);
    return o;
  }
  // predicted RMS above 80 Hz of a logged spectrum after changing a gain and the filters (ratio of filter responses)
  function predNoise(spec, fsLog, fsPid, c0, c1, gain, withD) {
    if (!spec) return null; let s = 0;
    for (let k = 0; k < spec.P.length; k++) {
      const f = k * spec.df; if (f < 80 || f > fsLog / 2) continue;
      const r = x => { const a = gyroF(x, f, fsPid); let m = a[0] ** 2 + a[1] ** 2; if (withD) { const b = dF(x, f, fsPid); m *= b[0] ** 2 + b[1] ** 2; } return m; };
      const r0 = r(c0); s += spec.P[k] * (r0 > 1e-12 ? r(c1) / r0 : 1) * gain * gain;
    }
    return Math.sqrt(s * spec.df);
  }
  // Search: for each gyro / D-term filter scaling, the P and D multipliers that give the fastest feedback step (t50)
  // with the sensitivity peak Ms under the style's limit (Ms is the bump the gyro spectrum shows, which calibrated the
  // model), at least 6 dB of gain margin, ≤ 10 % feedback overshoot and the D-term / motor noise within budget.
  function tune(ID, flown, v, A, style, caps) {
    if (!ID || !ID.axes || !ID.axes[0] || !ID.axes[0].ok || !ID.axes[1] || !ID.axes[1].ok) return null;
    const solve = I => { for (const extra of [0, 0.15, 0.3, 0.5, 0.8]) { const r = tune1(I, flown, v, A, style, extra, caps); if (r) return { ...r, relaxed: extra }; } return null; };
    const T = solve(ID); if (!T || T.keep) return T;
    // The same quad flown twice must get the same advice: the search is run again with the authority read on each half of the flight,
    // and a gain moves only when the three answers agree on the direction, by the smallest of the three steps.
    const halves = [0, 1].map(h => solve({ ...ID, axes: ID.axes.map((x, a) => x && a < 2 && x.gH ? { ...x, g: x.g * clamp(x.gH[h] / x.g0, 0.7, 1.4) } : x) }));
    // a half without any solution is only passed over when the measured response confirms on its own that the tune is off
    if (halves.some(x => !x) && !(T.ovsNow > OV_OK)) return null;
    const all = [T, ...halves.filter(Boolean)];
    const agree = (get, dead) => { const k = all.map(get), up = k.every(x => x > 1 + dead), dn = k.every(x => x < 1 - dead); return up ? Math.min(...k) : dn ? Math.max(...k) : 1; };
    const pick = { kp: [0, 1].map(a => agree(x => x.axes[a].kp, 0.04)), kd: [0, 1].map(a => agree(x => x.axes[a].kd, 0.06)), gk: agree(x => x.gk, 0.01), dk: agree(x => x.dk, 0.01), ffK: agree(x => x.ffK, 0.01) };
    // Large overshoot on a loop with sound margins: the feedforward makes it (same quad, F 84 -> 168: 10 -> 31 %), so it is cut alone and P / D stay
    const soundNow = T.axes.every(x => x.now.ms <= T.msT - T.relaxed + 0.1);
    const stp = [0, 1].map(a => A.step && A.step[a]), ovBoth = s => s && s.ok ? Math.min(s.ovs, ...(s.ovsH || [])) : 0; // a response the two halves do not confirm proves nothing
    for (const a of [0, 1]) if (!(stp[a] && stp[a].ok)) { pick.kp[a] = Math.min(1, pick.kp[a]); pick.kd[a] = Math.min(1, pick.kd[a]); }
    if (Math.max(...stp.map(ovBoth)) > OV_OK) {
      if (soundNow && Math.min(+flown.f_roll || 0, +flown.f_pitch || 0) >= 60) return T.at({ kp: [1, 1], kd: [1, 1], gk: 1, dk: 1, ffK: 0.8 });
      pick.kp = pick.kp.map(k => Math.min(1, k)); // never more P on a response that already overshoots
    }
    // a mix of cautious steps must not end up less stable than the search result it comes from, nor than today
    const worse = r => r.axes.some(x => (x.next.ms > x.now.ms * 1.02 && x.next.ms > r.msT) || (x.next.gm != null && x.next.gm < 5 && x.next.gm < (x.now.gm ?? 99)));
    for (const q of [pick, { ...pick, kp: pick.kp.map(k => Math.min(1, k)), kd: pick.kd.map(k => Math.max(1, k)) }]) { const r = T.at(q); if (!worse(r)) return r; }
    return T.at({ kp: [1, 1], kd: [1, 1], gk: 1, dk: 1, ffK: 1 });
  }
  function tune1(ID, flown, v, A, style, extra, caps) {
    const fsPid = ID.fsPid, thr = ID.thr, msT = (MS_T[style] || 1.9) + extra, ovT = (OV_T[style] || 1.08) + OV_REF - 1.06, gmT = 6, ax2 = [0, 1];
    const c0 = ax2.map(a => controller(flown, a, thr, v));
    const ndCur = ax2.map(a => predNoise(A.axes[a].sd, A.fs, fsPid, c0[a], c0[a], 1, true));
    const nfCur = ax2.map(a => predNoise(A.axes[a].sf, A.fs, fsPid, c0[a], c0[a], 1, false));
    const mnCur = A.mnoise || null;
    const ndAvg0 = ndCur[0] != null && ndCur[1] != null ? (ndCur[0] + ndCur[1]) / 2 : null;
    const nz = typeof CLI !== 'undefined' ? CLI.noiseScale(ID.cls) : { g: 1, d: 1, m: 1 };
    const mnCap = mnCur != null ? clamp(mnCur * 1.1, 1.0, 2.0 * nz.m) : null;
    // noise budgets: may grow 10 % on a clean drone; a noisy one (same class limits as the rules: D ≥ 6, gyro ≥ 1.6) must get cleaner
    const ndCap = ndAvg0 != null ? (ndAvg0 >= 6 * nz.d ? Math.max(5.5 * nz.d, ndAvg0 * 0.85) : Math.min(Math.max(ndAvg0 * 1.1, 4 * nz.d), 6 * nz.d)) : null;
    const nfAvg0 = nfCur[0] != null ? (nfCur[0] + nfCur[1]) / 2 : null, nfCap = nfAvg0 != null ? (nfAvg0 >= 1.6 * nz.g ? Math.max(1.5 * nz.g, nfAvg0 * 0.85) : Math.max(nfAvg0 * 1.1, 1.6 * nz.g)) : null;
    // One flight moves the tune by a bounded step: the model is good at telling the direction, not at vouching for a gain cut in half
    const trust = ID.axes[0].calOk && ID.mot.src === 'erpm' ? [0.8, 1.3] : ID.mot.src === 'erpm' ? [0.85, 1.2] : [0.9, 1.15];
    // robust: the limits must also hold if the drone has 20 % more authority and 0.25 ms more delay than measured
    const kdLo = ID.mot.src === 'erpm' ? 0.75 : 0.85;
    const dTau = ID.axes[0].calOk ? 0.00025 : 0.0005, worst = ID.axes.map(M => M && { ...M, g: M.g * 1.2, tau: M.tau + dTau });
    // measured step (with FF) moves by what the model predicts: offset by today's measured overshoot
    const ffOv = (a, c, k) => step(ID.axes[a], { ...c, F: c.F * k }, fsPid, thr, { rcHz: 0, amp: 1, relaxAmp: 100, ff: true, ffHz: 1000 }).ovs;
    const meas = ax2.map(a => A.step && A.step[a] && A.step[a].ovs > 0 ? A.step[a].ovs : null);
    const ffNow = ax2.map(a => ffOv(a, c0[a], 1));
    const evalC = (a, c) => {
      const L = loop(ID.axes[a], c, fsPid, thr);
      if (L.pm == null || L.ms > msT || (L.gm != null && L.gm < gmT)) return null;
      const Lw = loop(worst[a], c, fsPid, thr);
      if (Lw.pm == null || Lw.ms > msT + 0.3 || (Lw.gm != null && Lw.gm < gmT - 2)) return null;
      const st = step(ID.axes[a], c, fsPid, thr, { rcHz: 0, amp: 1, relaxAmp: 100 });
      if (!(st.ovs <= 1.25) || st.t50 == null) return null;
      const sf = step(ID.axes[a], c, fsPid, thr, { rcHz: 0, amp: 1, relaxAmp: 100, ff: true, ffHz: 1000 });
      if (meas[a] == null) return { L, st, ovPen: 40 * Math.max(0, st.ovs - (OV_T[style] || 1.08)), tff: sf.t50 };
      // on simulated reflights the overshoot grew ~2× more than predicted: count rises with that factor.
      // Feedforward is the other lever on overshoot: take the best FF scale (0.6–1, interpolated) for this P/D
      const d1 = sf.ovs - ffNow[a], d6 = ffOv(a, c, 0.8) - ffNow[a], adj = d => d > 0 ? 2 * d : d;
      let ovPen = Infinity;
      for (const k of [1, 0.9, 0.8]) ovPen = Math.min(ovPen, 40 * Math.max(0, meas[a] + adj(d1 + (d6 - d1) * (1 - k) / 0.2) - ovT) + 6 * (1 - k));
      return { L, st, ovPen, tff: sf.t50 };
    };
    const search = (a, cBase, kdMax) => {
      let bA = null;
      // a D far below P (defaults ≈ 0.6–0.9 × P) may need more than the trust region to reach a sane ratio
      const kdHi = Math.min(kdMax, Math.max(trust[1], c0[a].D > 0 ? Math.min(2.5, 0.5 * c0[a].P / c0[a].D) : trust[1]));
      const tryK = (kp, kd) => {
        if (kp < trust[0] || kp > trust[1] || kd < kdLo || kd > kdHi) return;
        const c = { ...cBase, P: c0[a].P * kp, I: c0[a].I * kp, D: c0[a].D * kd, Dpk: c0[a].Dpk * kd };
        const r = evalC(a, c); if (!r) return;
        // what the pilot feels: one third feedback-only response (disturbances, propwash), two thirds stick response with feedforward
        const score = -(r.st.t50 + 2 * (r.tff || r.st.t50)) / 3 - 2 * Math.abs(Math.log(kp)) - 4 * Math.abs(Math.log((c0[a].D * kd + 0.3 * c0[a].P) / (c0[a].D + 0.3 * c0[a].P))) - 40 * Math.max(0, r.st.ovs - 1.1) - r.ovPen;
        if (!bA || score > bA.score) bA = { kp, kd, score, c, ...r };
      };
      for (let kp = trust[0]; kp <= trust[1] + 1e-9; kp *= 1.1) for (let kd = kdLo; kd <= kdHi + 1e-9; kd *= 1.1) tryK(kp, kd);
      if (bA) { const { kp, kd } = bA; for (const x of [0.96, 0.98, 1, 1.02, 1.04]) for (const y of [0.96, 0.98, 1, 1.02, 1.04]) tryK(kp * x, kd * y); }
      if (bA) bA.nd = predNoise(A.axes[a].sd, A.fs, fsPid, c0[a], bA.c, bA.kd, true);
      return bA;
    };
    // cutoffs the filter sliders can really reach from where they are (caps from app.js), or the margins would be computed on filters the drone never gets
    const lim = (caps && caps.g) || [0, 9], limD = (caps && caps.d) || [0, 9];
    const room = typeof CLI !== 'undefined' ? CLI.gyroRoom(flown, A.fs) : 1.1;
    const GF = [0.85, 1, 1.1, 1.2].filter(k => k === 1 || (k >= lim[0] && k <= Math.min(lim[1], room + 0.001))), DF = [0.85, 1, 1.15].filter(k => k === 1 || (k >= limD[0] && k <= limD[1]));
    let best = null;
    for (const gk of GF) for (const dk of DF) {
      const fl2 = scaleF(flown, gk, dk), cB = ax2.map(a => controller(fl2, a, thr, v));
      const nf = nfCur[0] != null ? (predNoise(A.axes[0].sf, A.fs, fsPid, c0[0], cB[0], 1, false) + predNoise(A.axes[1].sf, A.fs, fsPid, c0[1], cB[1], 1, false)) / 2 : null;
      if (nfCap != null && nf > nfCap) continue;
      let per = ax2.map(a => search(a, cB[a], 9));
      if (per.some(x => !x)) continue;
      const noiseOf = p => { const nd = p[0].nd != null && p[1].nd != null ? (p[0].nd + p[1].nd) / 2 : null; return { nd, mn: mnCur != null && ndAvg0 && nd != null ? mnCur * nd / ndAvg0 : null }; };
      let nz = noiseOf(per);
      for (let it = 0; it < 4 && ((ndCap != null && nz.nd > ndCap) || (mnCap != null && nz.mn > mnCap)); it++) {
        const lim = Math.min(ndCap != null && nz.nd ? ndCap / nz.nd : 1, mnCap != null && nz.mn ? mnCap / nz.mn : 1) * 0.99;
        per = ax2.map(a => search(a, cB[a], per[a].kd * lim));
        if (per.some(x => !x)) break; nz = noiseOf(per);
      }
      if (per.some(x => !x) || (ndCap != null && nz.nd > ndCap * 1.001) || (mnCap != null && nz.mn > mnCap * 1.001)) continue;
      // lighter gyro filtering also helps what the step does not show (propwash, latency): prefer it while the noise budgets allow
      const tot = per[0].score + per[1].score + 2 * Math.log(gk) - 3 * Math.abs(Math.log(dk));
      if (!best || tot > best.tot) best = { tot, gk, dk, per, ...nz, nf };
    }
    if (!best) return null;
    const axes = ax2.map(a => {
      const L0 = loop(ID.axes[a], c0[a], fsPid, thr), s0 = step(ID.axes[a], c0[a], fsPid, thr, { rcHz: 0, amp: 1, relaxAmp: 100 }), p = best.per[a];
      return { kp: p.kp, kd: p.kd, now: { ...L0, ovs: s0.ovs, t50: s0.t50, y: s0.y }, next: { ...p.L, ovs: p.st.ovs, t50: p.st.t50, y: p.st.y } };
    });
    // Already sound (margins, overshoot, noise within limits) and hardly faster with the best found: leave the tune alone
    const now = axes.map(x => x.now), ov0 = Math.max(0, ...meas.filter(x => x != null)), noisy = (ndAvg0 != null && ndAvg0 >= 10 * nz.d) || (nfAvg0 != null && nfAvg0 >= 1.6 * nz.g) || (mnCur != null && mnCur > 2 * nz.m);
    const keep = now.every(n => n.ms <= msT + 0.05 && (n.gm == null || n.gm >= gmT - 0.5)) && ov0 <= OV_OK && !noisy && axes.every(x => x.next.t50 > x.now.t50 * 0.8);
    if (keep) return { axes: axes.map(x => ({ kp: 1, kd: 1, now: x.now, next: x.now })), keep, ffK: 1, ovsNow: ov0 || null, ovsNext: ov0 || null, gk: 1, dk: 1, msT, ovT, fsPid, trust, robust: { g: 1.2, tauMs: dTau * 1000 }, calibrated: !!ID.axes[0].calOk, noise: { ndCur: ndAvg0, nd: ndAvg0, mnCur, mn: mnCur, nfCur: nfAvg0, nf: nfAvg0, ndCap, mnCap } };
    // feedforward: keep the predicted measured overshoot under the style target (6 % freestyle, margin under the 8–10 % pilots accept), a 10 % FF cut must buy at least 1.5 % overshoot
    const predOv = k => Math.max(...ax2.map(a => { if (meas[a] == null) return 1; const d = ffOv(a, best.per[a].c, k) - ffNow[a]; return meas[a] + (d > 0 ? 2 * d : d); }));
    let ffK = 1, ffCost = Infinity;
    for (const k of [1, 0.9, 0.8]) { const cst = Math.max(0, predOv(k) - ovT) + 0.15 * (1 - k); if (cst < ffCost - 1e-9) { ffCost = cst; ffK = k; } }
    const ovsNow = meas.every(x => x == null) ? null : Math.max(...meas.filter(x => x != null)), ovsNext = ovsNow == null ? null : predOv(ffK);
    // the same report for any other set of multipliers (used once the halves of the flight have been compared)
    const at = q => {
      const fl2 = scaleF(flown, q.gk, q.dk), cs = ax2.map(a => { const c = controller(fl2, a, thr, v); return { ...c, P: c0[a].P * q.kp[a], I: c0[a].I * q.kp[a], D: c0[a].D * q.kd[a], Dpk: c0[a].Dpk * q.kd[a] }; });
      const nd = ndAvg0 != null ? ax2.reduce((t, a) => t + predNoise(A.axes[a].sd, A.fs, fsPid, c0[a], cs[a], q.kd[a], true), 0) / 2 : null;
      const nf = nfAvg0 != null ? ax2.reduce((t, a) => t + predNoise(A.axes[a].sf, A.fs, fsPid, c0[a], cs[a], 1, false), 0) / 2 : null;
      const ov = ovsNow == null ? null : Math.max(...ax2.map(a => { if (meas[a] == null) return 1; const d = ffOv(a, cs[a], q.ffK) - ffNow[a]; return meas[a] + (d > 0 ? 2 * d : d); }));
      const A2 = ax2.map(a => { const L = loop(ID.axes[a], cs[a], fsPid, thr), s1 = step(ID.axes[a], cs[a], fsPid, thr, { rcHz: 0, amp: 1, relaxAmp: 100 }); return { kp: q.kp[a], kd: q.kd[a], now: axes[a].now, next: { ...L, ovs: s1.ovs, t50: s1.t50, y: s1.y } }; });
      const same = q.gk === 1 && q.dk === 1 && q.ffK === 1 && A2.every(x => x.kp === 1 && x.kd === 1);
      return { axes: A2, keep: same, ffK: q.ffK, ovsNow, ovsNext: ov, gk: q.gk, dk: q.dk, msT, ovT, fsPid, trust, robust: { g: 1.2, tauMs: dTau * 1000 }, calibrated: !!ID.axes[0].calOk, noise: { ndCur: ndAvg0, nd, mnCur, mn: mnCur != null && ndAvg0 && nd != null ? mnCur * nd / ndAvg0 : null, nfCur: nfAvg0, nf, ndCap, mnCap } };
    };
    return { ...at({ kp: axes.map(x => x.kp), kd: axes.map(x => x.kd), gk: best.gk, dk: best.dk, ffK }), at };
  }

  return { tune, scaleF, predNoise, identify, wienerStep, flownFromHeader, motorLag, authority, calibrate, openLoopAt, sens, controller, loop, step, lpfAt, lpfResp, gyroF, dF, cm, cabs, PS, IS, DS, FS_ };
})();
if (typeof module !== 'undefined') module.exports = MODEL;
