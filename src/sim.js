// Demo flight: simulates a 5" quad flown in acro (rigid-body + motor lag + PID + filters + motor noise)
// and writes it as a genuine Blackbox log, so the demo goes through the same decoder as a real file.
const SIM = (() => {
  function writer() {
    let buf = new Uint8Array(1 << 20), n = 0;
    const b = x => { if (n === buf.length) { const t = new Uint8Array(buf.length * 2); t.set(buf); buf = t; } buf[n++] = x & 255; };
    const uvb = v => { v = v >>> 0; while (v >= 128) { b((v & 127) | 128); v >>>= 7; } b(v); };
    const svb = v => uvb(((v << 1) ^ (v >> 31)) >>> 0);
    const str = s => { for (let i = 0; i < s.length; i++) b(s.charCodeAt(i)); };
    const fits = (v, bits) => v >= -(1 << (bits - 1)) && v < (1 << (bits - 1));
    function tag2_3s32(v) {
      const mx = Math.max(...v.map(Math.abs));
      if (v.every(x => fits(x, 2))) b((0 << 6) | ((v[0] & 3) << 4) | ((v[1] & 3) << 2) | (v[2] & 3));
      else if (v.every(x => fits(x, 4))) { b((1 << 6) | (v[0] & 15)); b(((v[1] & 15) << 4) | (v[2] & 15)); }
      else if (v.every(x => fits(x, 6))) { b((2 << 6) | (v[0] & 63)); b(v[1] & 63); b(v[2] & 63); }
      else {
        const sz = v.map(x => fits(x, 8) ? 0 : fits(x, 16) ? 1 : fits(x, 24) ? 2 : 3);
        b((3 << 6) | (sz[2] << 4) | (sz[1] << 2) | sz[0]);
        v.forEach((x, i) => { for (let k = 0; k <= sz[i]; k++) b(x >> (8 * k)); });
      }
      return mx;
    }
    function tag8_4s16(v) {
      const sel = v.map(x => x === 0 ? 0 : fits(x, 4) ? 1 : fits(x, 8) ? 2 : 3);
      b(sel[0] | (sel[1] << 2) | (sel[2] << 4) | (sel[3] << 6));
      let nib = 0, cur = 0;
      for (let i = 0; i < 4; i++) {
        const x = v[i];
        if (sel[i] === 0) continue;
        if (sel[i] === 1) { if (!nib) { cur = (x & 15) << 4; nib = 1; } else { b(cur | (x & 15)); nib = 0; } }
        else if (sel[i] === 2) { if (!nib) b(x); else { b(cur | ((x >> 4) & 15)); cur = (x & 15) << 4; } }
        else { if (!nib) { b(x >> 8); b(x); } else { b(cur | ((x >> 12) & 15)); b(x >> 4); cur = (x & 15) << 4; } }
      }
      if (nib) b(cur);
    }
    return { b, uvb, svb, str, tag2_3s32, tag8_4s16, out: () => buf.subarray(0, n) };
  }

  // Field table: [name, Ipred, Ienc, Ppred, Penc, signed]
  const F = [];
  const add = (nm, ip, ie, pp, pe, sg = 1) => F.push([nm, ip, ie, pp, pe, sg]);
  add('loopIteration', 0, 1, 6, 9, 0); add('time', 0, 1, 2, 0, 0);
  for (let i = 0; i < 3; i++) add(`axisP[${i}]`, 0, 0, 1, 0);
  for (let i = 0; i < 3; i++) add(`axisI[${i}]`, 0, 0, 1, 7);
  for (let i = 0; i < 2; i++) add(`axisD[${i}]`, 0, 0, 1, 0);
  for (let i = 0; i < 3; i++) add(`axisF[${i}]`, 0, 0, 1, 0);
  for (let i = 0; i < 4; i++) add(`rcCommand[${i}]`, 0, i === 3 ? 1 : 0, 1, 8, i === 3 ? 0 : 1);
  for (let i = 0; i < 4; i++) add(`setpoint[${i}]`, 0, 0, 1, 8);
  add('vbatLatest', 9, 3, 1, 6, 0);
  for (let i = 0; i < 3; i++) add(`gyroADC[${i}]`, 0, 0, 3, 0);
  for (let i = 0; i < 3; i++) add(`gyroUnfilt[${i}]`, 0, 0, 3, 0);
  for (let i = 0; i < 4; i++) add(`motor[${i}]`, i ? 5 : 11, i ? 0 : 1, 3, 0, 0);
  for (let i = 0; i < 4; i++) add(`eRPM[${i}]`, 0, 1, 1, 0, 0);

  function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

  function generate(opts = {}) {
    const dur = opts.seconds || 24, pidHz = 4000, dt = 1 / pidHz, logDiv = 2;
    const R = rng(opts.seed || 7), gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += R(); return (u - 3) * 1.4; };
    const pid = opts.pid || { P: [48, 50, 45], I: [85, 88, 80], D: [27, 30, 0], F: [110, 115, 100] };
    const nMul = opts.noise ?? 1, rMul = opts.res ?? 1, rHz = opts.resHz || 205, wMul = opts.wash ?? 1, thrAdd = opts.thrAdd || 0, osc = opts.osc || null;
    const vbatref = 1680, poles = 14, motorMin = 48, motorMax = 2047;
    const N = Math.floor(dur * pidHz);
    // Pilot program: setpoints (deg/s) and throttle (0..1)
    const sp = [new Float32Array(N), new Float32Array(N), new Float32Array(N)], thr = new Float32Array(N);
    const moves = [];
    for (let t = 1.2; t < dur - 1; t += 0.55 + R() * 0.6) moves.push({ t, ax: R() < 0.5 ? 0 : (R() < 0.8 ? 1 : 2), a: (R() < 0.5 ? -1 : 1) * (250 + R() * 450) * (opts.sticks ?? 1), d: 0.18 + R() * 0.35 });
    for (let k = 0; k < N; k++) {
      const t = k * dt;
      let th = 0.32 + 0.06 * Math.sin(t * 0.7) + 0.05 * Math.sin(t * 2.3);
      if ((t % 6) > 4.2 && (t % 6) < 5.0) th = 0.85; // punch-outs
      if ((t % 6) > 5.0 && (t % 6) < 5.5) th = 0.12; // chops: propwash
      thr[k] = Math.min(1, Math.max(0.05, th + thrAdd));
      for (let a = 0; a < 3; a++) sp[a][k] = opts.quiet ? 0 : 18 * Math.sin(t * (1.3 + a) + a) + 10 * Math.sin(t * 4.1 + 2 * a);
    }
    if (opts.quiet) moves.length = 0;
    for (const m of moves) {
      const k0 = Math.floor(m.t * pidHz), k1 = Math.min(N, k0 + Math.floor(m.d * pidHz)), ramp = Math.floor(0.025 * pidHz);
      for (let k = k0; k < k1; k++) { const e = Math.min(1, (k - k0) / ramp, (k1 - k) / ramp); sp[m.ax][k] += m.a * e; }
    }
    // State
    const w = [0, 0, 0], wf = [0, 0, 0], torque = [0, 0, 0], iT = [0, 0, 0], dPrev = [0, 0, 0], dF = [0, 0, 0], dF2 = [0, 0, 0];
    const l1 = [0, 0, 0], l2 = [0, 0, 0], spPrev = [0, 0, 0], ff = [0, 0, 0];
    const rpm = [8000, 8000, 8000, 8000], phase = [0, 0, 0, 0], motorOut = [0, 0, 0, 0], motorCmd = [0, 0, 0, 0];
    let resPh = 0, res = [0, 0, 0];
    const dq = [], dN = Math.round((opts.delay ?? 0.0005) * pidHz), rq = [], tN = Math.round(0.001 * pidHz);
    const pt1 = (fc) => { const rc = 1 / (2 * Math.PI * fc); return dt / (rc + dt); };
    const turb = [0, 0, 0], kTurb = pt1(40);
    const spL = [0, 0, 0], kRelax = pt1(15);
    const FI = { g1: 250, g2: 500, d1: 90, d2: 150, ...(opts.filt || {}) }; // lowpass cutoffs, Hz
    const kG1 = pt1(FI.g1), kG2 = pt1(FI.g2), kD1 = pt1(FI.d1), kD2 = pt1(FI.d2);
    const W = writer();
    const hdr = [
      'Product:Blackbox flight data recorder by Nicholas Sherlock', 'Data version:2', 'I interval:64', 'P interval:1/2', 'P ratio:32',
      'Firmware type:Cleanflight', 'Firmware revision:Betaflight 4.5.1 (77d01ba3b) STM32F7X2', 'Firmware date:Nov  1 2024 10:00:00',
      'Board information:DEMO F722', 'Craft name:DEMO 5IN',
      'Field I name:' + F.map(f => f[0]).join(','), 'Field I signed:' + F.map(f => f[5]).join(','),
      'Field I predictor:' + F.map(f => f[1]).join(','), 'Field I encoding:' + F.map(f => f[2]).join(','),
      'Field P predictor:' + F.map(f => f[3]).join(','), 'Field P encoding:' + F.map(f => f[4]).join(','),
      'minthrottle:1070', 'maxthrottle:2000', `motorOutput:${motorMin},${motorMax}`, `vbatref:${vbatref}`, 'looptime:125', 'gyro_sync_denom:1', 'pid_process_denom:2',
      'gyro_scale:0x3f800000', 'acc_1G:2048', 'vbatscale:110', 'vbatcellvoltage:330,350,430', 'currentSensor:0,400',
      `rollPID:${pid.P[0]},${pid.I[0]},${pid.D[0]}`, `pitchPID:${pid.P[1]},${pid.I[1]},${pid.D[1]}`, `yawPID:${pid.P[2]},${pid.I[2]},${pid.D[2]}`,
      `d_min:${pid.D.join(',')}`, `ff_weight:${pid.F.join(',')}`, 'dshot_bidir:1', 'motor_poles:14', 'debug_mode:0',
      `gyro_lowpass_hz:${FI.g1}`, `gyro_lowpass2_hz:${FI.g2}`, `dterm_lpf_hz:${FI.d1}`, `dterm_lpf2_hz:${FI.d2}`, 'dyn_notch_count:3', 'dyn_notch_q:300', 'dyn_notch_min_hz:100', 'dyn_notch_max_hz:600',
      'gyro_rpm_notch_harmonics:3', 'rates_type:3', 'rc_rates:7,7,7', 'rc_expo:0,0,0', 'rates:67,67,67', 'tpa_rate:65', 'tpa_breakpoint:1350',
      'motor_pwm_protocol:6', 'features:541130760',
    ];
    hdr.forEach(l => W.str('H ' + l + '\n'));
    const hist = [null, null];
    let logIt = 0, vbat = 1650;
    for (let k = 0; k < N; k++) {
      const t = k * dt;
      // Motors & noise sources
      const meanM = motorOut.reduce((a, b) => a + b, 0) / 4;
      let noise = [0, 0, 0];
      for (let m = 0; m < 4; m++) {
        const stall = opts.desync && opts.desync.some(e => e.m === m && t >= e.t && t < e.t + e.dur);
        const target = stall ? 0 : 3500 + 26000 * Math.pow(Math.max(0.02, motorOut[m]), 0.75);
        rpm[m] += (target - rpm[m]) * pt1(stall ? 80 : (opts.lag || 15)); // motor + ESC response (same lag as the torque)
        const f = rpm[m] / 60; phase[m] += 2 * Math.PI * f * dt;
        const amp = 6 + 26 * motorOut[m];
        const s = amp * Math.sin(phase[m]) + 0.55 * amp * Math.sin(2 * phase[m] + 0.7) + 0.25 * amp * Math.sin(3 * phase[m] + 1.3);
        noise[0] += s * (m % 2 ? 1 : -1) * 0.5; noise[1] += s * (m < 2 ? 1 : -1) * 0.5; noise[2] += s * 0.15;
      }
      resPh += 2 * Math.PI * rHz * dt;
      const resAmp = (4 + 22 * Math.max(0, meanM - 0.25)) * rMul;
      res = [resAmp * Math.sin(resPh), 0.8 * resAmp * Math.sin(resPh + 1), 0.2 * resAmp * Math.sin(resPh + 2)];
      const wash = (thr[k] < 0.2 && t % 6 > 5.0) ? 1 : 0;
      for (let a = 0; a < 3; a++) turb[a] = gauss() * 110; // gusts: white torque noise (rate spectrum ∝ 1/f², shaped by the loop)
      for (let a = 0; a < 3; a++) {
        // Plant: rate responds to lagged torque, drag, propwash disturbance
        const sd = opts.desync ? opts.desync.filter(e => t >= e.t && t < e.t + e.dur) : [];
        const stallD = sd.reduce((acc, e) => acc + 900 * (a === 0 ? (e.m < 2 ? 1 : -1) : a === 1 ? (e.m % 2 ? 1 : -1) : 0), 0);
        const dist = stallD + wash * 160 * wMul * Math.sin(2 * Math.PI * 38 * t + a) * (a < 2 ? 1 : 0.3) + turb[a] * (opts.turb ?? 1) + (opts.hits ? opts.hits.reduce((q, h) => q + (t >= h && t < h + 0.04 ? 9000 * (a === 1 ? 1 : -0.8) * Math.sin(2 * Math.PI * 90 * (t - h) + 0.8) : 0), 0) : 0); // hits: wall contacts
        const acc = torque[a] * (a === 2 ? (opts.gy || 22000) : (opts.g || 38000)) - w[a] * 1.2 + dist * 2.5;
        w[a] += acc * dt;
        const oscV = osc && a < 2 ? osc.amp * Math.sin(2 * Math.PI * osc.hz * t + a) : 0;
        const raw = w[a] + noise[a] * nMul + res[a] + gauss() * 1.2 * nMul + oscV;
        // Filters: RPM notches remove most motor noise; dyn notch catches the 205 Hz resonance partially; then 2 PT1s
        const afterNotch = w[a] + noise[a] * 0.08 * nMul + res[a] * 0.35 + gauss() * 1.2 * nMul + oscV;
        l1[a] += (afterNotch - l1[a]) * kG1; l2[a] += (l1[a] - l2[a]) * kG2; wf[a] = l2[a];
        unf[a] = raw;
      }
      // PID (Betaflight scaling)
      const pidSum = [0, 0, 0], tp = [0, 0, 0], tI = [0, 0, 0], tD = [0, 0, 0], tF = [0, 0, 0];
      const tpa = thr[k] > 0.35 ? 1 - 0.65 * Math.min(1, (thr[k] - 0.35) / 0.65) : 1; // TPA 65 from 1350, on D (tpa_mode D)
      for (let a = 0; a < 3; a++) {
        const err = sp[a][k] - wf[a];
        tp[a] = pid.P[a] * 0.032029 * err;
        // I-term relax (Betaflight RP / SETPOINT, cutoff 15 Hz, threshold 40 deg/s)
        spL[a] += (sp[a][k] - spL[a]) * kRelax;
        const relax = a < 2 && !opts.noRelax ? Math.max(0, 1 - Math.abs(sp[a][k] - spL[a]) / 40) : 1;
        iT[a] = Math.max(-200, Math.min(200, iT[a] + pid.I[a] * 0.244381 * err * relax * dt));
        tI[a] = iT[a];
        const dRaw = -(wf[a] - dPrev[a]) * pidHz * pid.D[a] * 0.000529 * tpa; dPrev[a] = wf[a];
        dF[a] += (dRaw - dF[a]) * kD1; dF2[a] += (dF[a] - dF2[a]) * kD2; tD[a] = dF2[a];
        const spd = (sp[a][k] - spPrev[a]) * pidHz; spPrev[a] = sp[a][k];
        ff[a] += (pid.F[a] * 0.013754 * spd * 0.01 - ff[a]) * pt1(40); tF[a] = ff[a];
        pidSum[a] = Math.max(-500, Math.min(500, tp[a] + tI[a] + tD[a] + tF[a]));
      }
      // Mixer (quad X) and motor lag
      dq.push(pidSum.slice()); const pd = dq.length > dN ? dq.shift() : [0, 0, 0]; // actuation delay (ESC / DShot), seen by motors and torque
      const mix = [[-1, 1, -1], [-1, -1, 1], [1, 1, 1], [1, -1, -1]];
      for (let m = 0; m < 4; m++) {
        let o = thr[k] + (mix[m][0] * pd[0] + mix[m][1] * pd[1] + mix[m][2] * pd[2]) / 1000;
        motorOut[m] = Math.max(0, Math.min(1, o)); // what the motor receives (after the ESC / DShot delay)
        motorCmd[m] = Math.max(0, Math.min(1, thr[k] + (mix[m][0] * pidSum[0] + mix[m][1] * pidSum[1] + mix[m][2] * pidSum[2]) / 1000)); // logged: command of this loop
      }
      for (let a = 0; a < 3; a++) torque[a] += (pd[a] / 1000 - torque[a]) * pt1(opts.lag || 15);
      rq.push(rpm.slice()); if (rq.length > tN) rq.shift(); // eRPM telemetry arrives ~1 ms late
      vbat = 1680 - 120 * (t / dur) - 90 * meanM;
      // Log every logDiv iterations
      if (k % logDiv !== 0) continue;
      const it = k;
      const rcc = [0, 1, 2].map(a => Math.round(sp[a][k] / 670 * 500));
      const fr = [it, Math.round(t * 1e6) + 1000000,
        ...tp.map(Math.round), ...tI.map(Math.round), Math.round(tD[0]), Math.round(tD[1]), ...tF.map(Math.round),
        ...rcc, Math.round(1000 + thr[k] * 1000),
        ...[0, 1, 2].map(a => Math.round(sp[a][k])), Math.round(thr[k] * 1000),
        Math.round(vbat),
        ...wf.map(Math.round), ...unf.map(Math.round),
        ...motorCmd.map(m => Math.round(motorMin + m * (motorMax - motorMin))),
        ...(rq[0] || rpm).map(r => Math.round(r * poles / 2 / 100))];
      const isI = (it % (64)) === 0;
      if (isI) {
        W.b(73);
        F.forEach((f, i) => {
          let v = fr[i];
          if (f[1] === 11) v -= motorMin; else if (f[1] === 5) v -= fr[F.findIndex(x => x[0] === 'motor[0]')]; else if (f[1] === 9) v = (vbatref - v) & 0x3fff;
          if (f[2] === 1 || f[2] === 3) W.uvb(v); else W.svb(v);
        });
        hist[0] = fr; hist[1] = fr;
      } else {
        W.b(80);
        const p1 = hist[0], p2 = hist[1];
        const d = F.map((f, i) => {
          switch (f[3]) { case 1: return fr[i] - p1[i]; case 2: return fr[i] - (2 * p1[i] - p2[i]); case 3: return fr[i] - Math.trunc((p1[i] + p2[i]) / 2); default: return fr[i]; }
        });
        let i = 0;
        while (i < F.length) {
          const e = F[i][4];
          if (F[i][3] === 6) { i++; continue; }
          if (e === 7) { W.tag2_3s32(d.slice(i, i + 3)); i += 3; continue; }
          if (e === 8) { W.tag8_4s16(d.slice(i, i + 4)); i += 4; continue; }
          if (e === 6) { W.svb(d[i]); i++; continue; }
          W.svb(d[i]); i++;
        }
        hist[1] = hist[0]; hist[0] = fr;
      }
      logIt++;
    }
    W.b(69); W.b(255); W.str('End of log\0');
    return W.out();
  }
  const unf = [0, 0, 0];

  const DEMO_CLI = `# version
# Betaflight / STM32F7X2 (S7X2) 4.5.1 Nov  1 2024 / 10:00:00 (77d01ba3b) MSP API: 1.46
# config rev: 3c8f1a2
board_name DEMOF722
mcu_id 0032003a3131510b33363538
# name: DEMO 5IN

# feature
feature -AIRMODE
feature TELEMETRY
feature OSD

# beeper
beeper -ON_USB

# serial
serial 20 1 115200 57600 0 115200
serial 1 64 115200 57600 0 115200

# master
set gyro_lpf1_static_hz = 0
set gyro_lpf1_dyn_min_hz = 250
set gyro_lpf1_dyn_max_hz = 500
set gyro_lpf2_static_hz = 500
set dyn_notch_count = 3
set dyn_notch_q = 300
set dyn_notch_min_hz = 100
set dyn_notch_max_hz = 600
set acc_calibration = 12,-30,41,1
set rpm_filter_harmonics = 3
set rpm_filter_min_hz = 100
set dshot_bidir = ON
set motor_pwm_protocol = DSHOT600
set motor_poles = 14
set blackbox_sample_rate = 1/2
set blackbox_device = SPIFLASH
set craft_name = DEMO 5IN
set pid_process_denom = 2

profile 0

# profile 0
set dterm_lpf1_dyn_min_hz = 75
set dterm_lpf1_dyn_max_hz = 150
set dterm_lpf2_static_hz = 150
set tpa_rate = 65
set tpa_breakpoint = 1350
set anti_gravity_gain = 80
set iterm_relax_cutoff = 15
set p_pitch = 50
set i_pitch = 88
set d_pitch = 37
set f_pitch = 115
set p_roll = 48
set i_roll = 85
set d_roll = 34
set f_roll = 110
set d_min_roll = 27
set d_min_pitch = 30
set f_yaw = 100
set simplified_pids_mode = OFF
set feedforward_boost = 15
set dyn_idle_min_rpm = 0

rateprofile 0

# rateprofile 0
set rates_type = ACTUAL
set roll_rc_rate = 7
set pitch_rc_rate = 7
set yaw_rc_rate = 7
set roll_srate = 67
set pitch_srate = 67
set yaw_srate = 67
`;
  return { generate, DEMO_CLI };
})();
if (typeof module !== 'undefined') module.exports = SIM;
