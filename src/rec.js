// Recommendation engine: turns analysis + current config into proposed Betaflight settings.
// Rules follow the usual blackbox tuning workflow (RPM filter -> dyn notch -> gyro LPF -> D LPF -> P/D balance
// -> master multiplier -> feedforward -> I / anti-gravity / TPA), with thresholds stated in each explanation.
const REC = (() => {
  const SIZES = {
    whoop: { label: 'Whoop 65–75 mm', t50: 20, idle: 40, lag: 16 },
    s3: { label: '2,5–3,5″', t50: 14, idle: 35, lag: 12 },
    s5: { label: '5″', t50: 13, idle: 30, lag: 12 },
    s7: { label: '6–7″', t50: 18, idle: 22, lag: 16 },
    s10: { label: '8–10″', t50: 25, idle: 18, lag: 22 },
  };
  const STYLES = {
    freestyle: { label: 'Freestyle', relax: 15, smooth: 30, ffMul: 1.0, lagT: 0, rates: { rc: 18, sr: 72, ex: 40, yrc: 18, ysr: 60, yex: 30 } },
    race: { label: 'Race', relax: 30, smooth: 20, ffMul: 1.15, lagT: -3, rates: { rc: 20, sr: 85, ex: 25, yrc: 20, ysr: 65, yex: 20 } },
    cine: { label: 'Cinématique', relax: 10, smooth: 50, ffMul: 0.75, lagT: 6, rates: { rc: 12, sr: 45, ex: 35, yrc: 10, ysr: 30, yex: 30 } },
    lr: { label: 'Long range', relax: 10, smooth: 40, ffMul: 0.9, lagT: 4, rates: { rc: 12, sr: 50, ex: 30, yrc: 12, ysr: 40, yex: 25 } },
  };
  // What pilots really fly with an RPM filter, by size (1129 shared CLIs, 5 to 95 %, stock tunes left out): roll P, D-term lowpass 1 minimum,
  // peak D / P on roll and pitch; dpT = usual peak D / P, also found in the tunes published by known authors and brands (7″: 1.0, 5″: 0.8).
  // They describe use, not quality: a proposal never leaves them, and a tune far outside is brought back.
  const RANGE = {
    whoop: { p: [33, 85], dlp: [75, 105], dp: [[0.6, 1.3], [0.6, 1.3]], dpT: 0.9 },
    s3: { p: [34, 85], dlp: [63, 105], dp: [[0.55, 1.1], [0.55, 1.2]], dpT: 0.8 },
    s5: { p: [38, 79], dlp: [70, 105], dp: [[0.55, 1.1], [0.55, 1.2]], dpT: 0.8 },
    s7: { p: [45, 86], dlp: [60, 105], dp: [[0.8, 1.15], [0.85, 1.3]], dpT: 1 },
    s10: { p: [35, 86], dlp: [60, 105], dp: [[0.8, 1.3], [0.8, 1.35]], dpT: 1 },
  };
  const OV_HI = 1.35; // overshoot (feedforward included) above which the tune itself is suspect: stock tunes read about 25 % on real flights
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const r5 = x => Math.round(x / 5) * 5;
  const f1 = x => (Math.round(x * 10) / 10).toLocaleString('fr-FR');
  const AX = ['roll', 'pitch', 'yaw'];


  // ---------- Hardware model: class, motor poles, authority, expected motor frequencies, consistency checks
  const REF = { whoop: 80000, s3: 54000, s5: 61000, s7: 45000, s10: 48000 }; // (stator d²·h)·KV·cells / weight of a typical build
  function hardware(hw, A, cur) {
    hw = hw || {};
    const prop = +hw.prop || 5, blades = +hw.blades || 3, frame = hw.frame || 'x';
    const cell1 = !!(A && A.vbat && A.vbat.cells === 1 && prop >= 4); // a 1S battery never flies 4″ and up: the size was left on its default
    const cls = (frame === 'whoop' || prop <= 2.05 || cell1) ? 'whoop' : prop <= 3.6 ? 's3' : prop <= 5.6 ? 's5' : prop <= 7.6 ? 's7' : 's10';
    const m = /^(\d{2})(\d{2})$/.exec(String(hw.stator || '').trim());
    const sd = m ? +m[1] : null, sh = m ? +m[2] : null;
    const kv = +hw.kv || null, weight = +hw.weight || null;
    const logCells = A && A.vbat && A.vbat.cells;
    const cells = hw.cells && hw.cells !== 'auto' ? +hw.cells : logCells || null;
    const polesAuto = sd ? (sd <= 16 ? 12 : 14) : null;
    const poles = hw.poles && hw.poles !== 'auto' ? +hw.poles : polesAuto || +cur.motor_poles || 14;
    const checks = [], facts = [];
    const vmax = cells ? cells * 4.2 : null;
    const fMax = kv && vmax ? kv * vmax * 0.85 / 60 : null; // loaded top speed ≈ 85 % of KV × full-charge voltage
    let auth = null;
    if (sd && sh && kv && cells && weight) auth = (sd * sd * sh * kv * cells / weight) / REF[cls];
    if (cell1) checks.push(`Vous avez indiqué des hélices de ${String(prop).replace('.', ',')}″, mais le log montre une batterie 1S : Tune ta chèvre le traite comme un tiny whoop. Corrigez la taille d'hélice pour un calcul juste.`);
    if (auth != null) facts.push(`Rapport puissance / poids estimé : ${f1(auth)} × un ${SIZES[cls].label} typique`);
    if (fMax) facts.push(`Fréquence moteur max attendue ≈ ${Math.round(fMax)} Hz (${kv} KV${hw.kvFromLog ? ', lu dans le log' : ''} × ${cells} S)`);
    facts.push(`Hélices ${String(prop).replace('.', ',')}″ ${blades} pales, châssis ${FRAMES[frame] || frame}`);
    if (hw.cells && hw.cells !== 'auto' && logCells && +hw.cells !== logCells) checks.push(`Vous avez indiqué ${hw.cells} S mais la tension du log (${f1(A.vbat.start)} V au départ) correspond à ${logCells} S. Tune ta chèvre utilise ${hw.cells} S : vérifiez.`);
    if (A && A.maxHz && kv && cells) {
      const usedPoles = +cur.motor_poles || 14, ratio = A.maxHz / (kv * vmax / 60);
      const implied = usedPoles * ratio / 0.8;
      if (ratio > 1.02) checks.push(`D'après l'eRPM, les moteurs dépassent leur vitesse théorique (${Math.round(A.maxHz * 60)} tr/min mesurés contre ${Math.round(kv * vmax)} max) : motor_poles = ${usedPoles} est probablement trop bas${implied > usedPoles ? ` (≈ ${Math.round(implied / 2) * 2} pôles ?)` : ''}, ou le KV saisi est faux.`);
      else if (ratio < 0.3) checks.push(`Les moteurs n'atteignent que ${Math.round(ratio * 100)} % de leur vitesse à vide théorique : vérifiez motor_poles (${usedPoles}) et le KV${hw.kvFromLog ? ' (lu dans le log)' : ''}, à moins que ce vol ne contienne aucun passage plein gaz.`);
      else facts.push(`Cohérence eRPM / KV : ${Math.round(ratio * 100)} % de la vitesse à vide théorique au maximum, motor_poles plausible`);
    }
    if (polesAuto && hw.poles === 'auto' && +cur.motor_poles && +cur.motor_poles !== polesAuto) checks.push(`Un moteur ${hw.stator} a le plus souvent ${polesAuto} pôles, le CLI indique motor_poles = ${cur.motor_poles}. Comptez les aimants de la cloche : un mauvais nombre décale tout le filtre RPM.`);
    if (weight && cls === 's5' && (weight < 350 || weight > 1100)) checks.push(`${weight} g est inhabituel pour un 5″ : vérifiez le poids saisi (batterie comprise).`);
    return { cls, prop, blades, frame, kv, cells, weight, poles, polesAuto, auth, fMax, checks, facts, stator: hw.stator };
  }
  const FRAMES = { x: 'X standard', stretch: 'stretched X', deadcat: 'deadcat', cine: 'cinewhoop à conduits', whoop: 'whoop à conduits' };

  // Betaflight simplified tuning formula (simplified_tuning.c) for the selected version
  function slidersToPids(v, s, mode) {
    const old = !CLI.isNew(v);
    const Pd = [45, 47, 45], Id = [80, 84, 80], Fd = [120, 125, 120];
    const out = {};
    const m = s.simplified_master_multiplier / 100, pi = s.simplified_pi_gain / 100, dg = s.simplified_d_gain / 100,
      ff = s.simplified_feedforward_gain / 100, ig = s.simplified_i_gain / 100;
    const last = mode === 'RP' ? 1 : 2;
    const t = x => Math.trunc(Math.fround(x));
    for (let a = 0; a <= last; a++) {
      const pdg = a === 1 ? s.simplified_pitch_d_gain / 100 : 1, ppi = a === 1 ? s.simplified_pitch_pi_gain / 100 : 1;
      out[`p_${AX[a]}`] = clamp(t(Pd[a] * m * pi * ppi), 0, 250);
      out[`i_${AX[a]}`] = clamp(t(Id[a] * m * pi * ig * ppi), 0, 250);
      out[`f_${AX[a]}`] = clamp(t(Fd[a] * m * ppi * ff), 0, 1000);
      if (old) {
        const Dp = [40, 46, 0][a], Dm = [30, 34, 0][a], r = s.simplified_dmax_gain / 100;
        const ratio = Dm > 0 ? 1 + ((Dp - Dm) / Dm) * r : 1;
        out[`d_${AX[a]}`] = clamp(t(Dm * m * dg * pdg * ratio), 0, 250);
        out[`d_min_${AX[a]}`] = clamp(t(Dm * m * dg * pdg), 0, 250);
      } else {
        const Db = [30, 34, 0][a], Dx = [40, 46, 0][a], g = s.simplified_d_max_gain / 100;
        const gain = Dx > 0 ? g + (1 - g) * Db / Dx : 1;
        out[`d_${AX[a]}`] = clamp(t(Db * m * dg * pdg), 0, 250);
        out[`d_max_${AX[a]}`] = clamp(t(Dx * m * dg * pdg * gain), 0, 250);
      }
    }
    return out;
  }
  function gyroFilters(cur, mult) {
    const o = {};
    if (cur.gyro_lpf1_dyn_min_hz) { o.gyro_lpf1_dyn_min_hz = Math.min(1000, Math.floor(250 * mult / 100)); o.gyro_lpf1_dyn_max_hz = Math.min(1000, Math.floor(500 * mult / 100)); }
    if (cur.gyro_lpf1_static_hz) o.gyro_lpf1_static_hz = Math.min(1000, Math.floor(250 * mult / 100));
    if (cur.gyro_lpf2_static_hz) o.gyro_lpf2_static_hz = Math.min(1000, Math.floor(500 * mult / 100));
    return o;
  }
  function dtermFilters(cur, mult) {
    const o = {};
    if (cur.dterm_lpf1_dyn_min_hz) { o.dterm_lpf1_dyn_min_hz = Math.min(1000, Math.floor(75 * mult / 100)); o.dterm_lpf1_dyn_max_hz = Math.min(1000, Math.floor(150 * mult / 100)); }
    if (cur.dterm_lpf1_static_hz) o.dterm_lpf1_static_hz = Math.min(1000, Math.floor(75 * mult / 100));
    if (cur.dterm_lpf2_static_hz) o.dterm_lpf2_static_hz = Math.min(1000, Math.floor(150 * mult / 100));
    return o;
  }

  function build({ A, cur, v, hw, style, esc, escFw, hdr, hasCli, model }) {
    const H = hardware(hw, A, cur), size = H.cls, St = STYLES[style], items = [], notes = [...H.checks];
    const kAuth = H.auth ? clamp(Math.pow(H.auth, -0.35), 0.8, 1.35) : 1;
    const S = { ...SIZES[size], t50: Math.round(SIZES[size].t50 * kAuth), lag: Math.round(SIZES[size].lag * kAuth) };
    const ducted = H.frame === 'cine' || H.frame === 'whoop';
    const ch = (key, to) => ({ key, from: cur[key], to });
    const diff = obj => Object.entries(obj).filter(([k, x]) => String(cur[k]) !== String(x)).map(([k, x]) => ch(k, x));
    const add = (it) => { it.changes = (it.changes || []).filter(c => String(c.from) !== String(c.to)); items.push({ on: true, ...it }); };
    // Sliders that do not give the PIDs actually flown (edited by hand since) must not be used: the proposal would start from the wrong tune
    const slidersOn = CLI.hasSimplified(v) && String(cur.simplified_pids_mode).toUpperCase() !== 'OFF';
    const slidersTrue = slidersOn && (() => { const g = {}; for (const k of ['master_multiplier', 'pi_gain', 'i_gain', 'd_gain', 'feedforward_gain', 'pitch_d_gain', 'pitch_pi_gain']) g['simplified_' + k] = cur['simplified_' + k] ?? 100;
      const dm = cur[CLI.dmaxSlider(v)] ?? 100, w = slidersToPids(v, { ...g, simplified_dmax_gain: dm, simplified_d_max_gain: dm }, 'RP'); return Object.entries(w).every(([k, x]) => cur[k] === undefined || Math.abs(+cur[k] - x) <= 1); })();
    const simplePid = slidersOn && slidersTrue;
    const bidir = String(cur.dshot_bidir).toUpperCase() === 'ON' || (A && A.hasRpm);
    const escFwTxt = esc && esc.firmware ? esc.firmware.toLowerCase() : '';
    const E = escFw && typeof ESC !== 'undefined' ? ESC.advise({ fw: escFw, H, A, cur, v, style, hdr, hasCli }) : null;
    const escLabel = escFw ? `${escFw.label}${escFw.version ? ' ' + escFw.version : ''}` : esc && esc.firmware;
    const escSupportsBidir = E ? !!E.fwBidir : /blheli_?32|am32|bluejay/.test(escFwTxt.replace(/\s/g, '_')) || /blheli.?32|am32|bluejay/.test(escFwTxt);
    const sFamily = escFw && (escFw.id === 'bluejay' || escFw.id === 'blheli_s');

    // ---------- Measurements
    const stp = A ? A.step : [null, null, null];
    const RG = RANGE[size] || RANGE.s5;
    // both halves of the flight must say the same thing: the milder of the two decides
    const ovs = stp.map(s => s ? (s.ovsH && s.ok ? (Math.min(...s.ovsH) > OV_HI ? s.ovs : Math.min(s.ovs, OV_HI)) : s.ovs) : null), t50 = stp.map(s => s ? s.t50 : null);
    const nf = A ? A.noise.filt : null, nd = A ? A.noise.dterm : null, nu = A ? A.noise.unf : null;
    const NZ = CLI.noiseScale(size), mLim = 2 * NZ.m;
    const cls4 = (x, a, b, c) => x == null ? null : x < a ? 0 : x < b ? 1 : x < c ? 2 : 3;
    const gyroCls = cls4(nf == null ? null : nf / NZ.g, 0.7, 1.6, 3), dCls = cls4(nd == null ? null : nd / NZ.d, 2, 6, 10);
    // Several impacts in a short flight: the noise may come from a bent prop or a loose screw, no reason to weaken the tune for it
    const bumped = !!(A && A.shocks && A.shocks.length >= 3 && A.cleanS < 60);
    // Under 600 Hz the log hides most of the D-term noise (nothing above 300 Hz is recorded): a clean reading proves nothing, so D and its filter only stay or go down
    const blind = !!(A && A.fs < 600);
    const hotRisk = A && (dCls >= 2 || A.mnoise > mLim);
    // A PID change needs a trustworthy step response: real stick movements and two halves of the flight that agree
    const stepOk = stp.map(s => !!(s && s.ok)), pidOk = stepOk[0] || stepOk[1];
    // D far above P (Betaflight ships ≈ 0.9) is a drifted tune only when something measured goes with it: a D-term filter heavier than
    // anything pilots fly, a noisy D-term or a large overshoot. Some quads fly well with a high D / P, those are left alone.
    const ratioDP = AX.map(ax => { const k = CLI.dKeys(v, ax), pv = +cur[`p_${ax}`] || 0; return pv ? Math.max(+cur[k.peak] || 0, +cur[k.base] || 0) / pv : 0; });
    const dHz = +cur.dterm_lpf1_dyn_min_hz || +cur.dterm_lpf1_static_hz || 0, sick = a => (dHz > 0 && dHz < RG.dlp[0] * 0.85) || (dCls != null && dCls >= 2) || (stepOk[a] && ovs[a] > OV_HI);
    const drift = [0, 1].map(a => ratioDP[a] > 1.5 && sick(a) ? clamp(Math.sqrt(ratioDP[a]), 1.05, 1.4) : 1);
    if (A && A.shocks && A.shocks.length) notes.push(`${A.shocks.length} choc${A.shocks.length > 1 ? 's' : ''} ou à-coup${A.shocks.length > 1 ? 's' : ''} détecté${A.shocks.length > 1 ? 's' : ''} dans le vol : ces passages sont exclus des mesures, sinon ils seraient pris pour du bruit.`);
    if (bumped && (dCls >= 2 || A.mnoise > mLim)) notes.push('Le bruit est élevé, mais ce vol contient plusieurs chocs : vérifiez d’abord les hélices, les vis des moteurs et du châssis, puis refaites un vol. Les réglages ne sont pas affaiblis sur la foi de ce seul vol.');
    if (drift[0] > 1 || drift[1] > 1) notes.push('Ce réglage a dérivé loin de ce que volent les autres pilotes (D trop fort par rapport au P). Si vous avez une sauvegarde du réglage d’origine du drone, la remettre est le point de départ le plus sûr.');
    if ([0, 1].some(a => ratioDP[a] && (ratioDP[a] < RG.dp[a][0] * 0.8 || ratioDP[a] > RG.dp[a][1] * 1.2)) || (+cur.p_roll && (+cur.p_roll < RG.p[0] * 0.8 || +cur.p_roll > RG.p[1] * 1.2)))
      notes.push(`Repère pour un ${S.label} : la plupart des pilotes volent avec un P roll entre ${RG.p[0]} et ${RG.p[1]}, et un D max autour de ${f1(RG.dpT)} × le P. Votre réglage en est loin : si vous avez le réglage d’origine du drone, comparez-le.`);
    if (A && !pidOk && drift[0] === 1 && drift[1] === 1) notes.push('PID conservés : ce vol contient trop peu de mouvements de manche nets en roll et en pitch pour juger la réponse. Refaites un log d’au moins 30 s avec des virages francs et quelques flips ou rolls, sans toucher d’obstacle.');

    // the model describes a healthy linear loop: a visible oscillation or saturated motors are outside it → classic rules
    const oscBig = (A && A.osc || []).some(o => o && o.db >= 10), satBig = A && A.satLow > 5; // full throttle puts motors at 100 % on any tune: only what the PID loop does below it counts
    const noD = [0, 1].some(a => ratioDP[a] > 0 && ratioDP[a] < 0.4 && stepOk[a] && ovs[a] > 1.1); // almost no D: the rules rebalance P and D
    // D clearly too low with no feedforward to blame for the overshoot: on a quad flown with D as the only change, D / P 0.38 -> 0.78 took it from 20 to 2 %
    const dShort = [0, 1].map(a => +cur[`f_${AX[a]}`] <= 10 && ratioDP[a] > 0 && ratioDP[a] < 0.6 && stepOk[a] && Math.min(...(stp[a].ovsH || [stp[a].ovs])) > 1.15 && dCls != null && dCls <= 1);
    const modelTune = model && model.tune && !(blind && (model.tune.dk > 1 || model.tune.axes.some(x => x.kd > 1))) && !noD && !dShort[0] && !dShort[1] && pidOk && !oscBig && !satBig && drift[0] === 1 && drift[1] === 1 ? model.tune : null;

    // ---------- 1. RPM filter / bidirectional DShot
    if (!bidir && !(escFw && escFw.id === 'blheli_s')) {
      const ok = escSupportsBidir;
      add({ id: 'bidir', group: 'Filtres', title: 'Activer le filtre RPM (DShot bidirectionnel)',
        why: ok ? `Votre ESC (${escLabel}) gère la télémétrie RPM. Le filtre RPM retire le bruit moteur avec très peu de latence : c'est le gain le plus important pour un tune propre.`
          : `Aucune donnée eRPM dans le log : le filtre RPM est désactivé. Il faut un firmware ESC compatible (BLHeli_32, AM32 ou Bluejay sur BLHeli_S). Vérifiez avant d'appliquer, sinon les moteurs ne s'armeront pas.`,
        on: ok, changes: diff({ dshot_bidir: 'ON', motor_poles: esc && esc.motor_poles ? esc.motor_poles : (hw && hw.poles && hw.poles !== 'auto') ? H.poles : (+cur.motor_poles || H.poles), rpm_filter_harmonics: 3, rpm_filter_q: 500 }) });
    } else if (H.poles && +cur.motor_poles !== H.poles && (hw && hw.poles !== 'auto' || (esc && esc.motor_poles))) {
      add({ id: 'poles', group: 'Filtres', title: `Nombre de pôles moteur : ${H.poles}`, why: `Vous avez indiqué ${H.poles} pôles, le CLI en déclare ${cur.motor_poles}. Le filtre RPM et le ralenti dynamique calculent la vitesse des moteurs à partir de cette valeur.`, changes: diff({ motor_poles: H.poles }) });
    }
    if (bidir && A && A.idleHz) {
      // never above the default 100 Hz: in a throttle chop the motors go below the idle seen in flight
      const minHz = clamp(Math.round((A.idleHz - 20) / 5) * 5, CLI.range('rpm_filter_min_hz', v)[0], 100);
      add({ id: 'rpmmin', group: 'Filtres', title: `Filtre RPM : fréquence minimale à ${minHz} Hz`,
        why: `Au ralenti, vos moteurs tournent autour de ${Math.round(A.idleHz)} Hz (mesuré via eRPM). On place le plancher du filtre RPM environ 20 Hz en dessous pour suivre le bruit moteur dès le ralenti sans filtrer inutilement plus bas.`,
        changes: diff({ rpm_filter_min_hz: minHz, rpm_filter_q: cur.rpm_filter_q > 1000 ? 500 : cur.rpm_filter_q }) });
    }
    // RPM harmonic weights (4.5+): measured prominence of each harmonic, else Betaflight's documented examples by blade count
    if ((bidir || (items.find(i => i.id === 'bidir') || {}).on) && CLI.ge(v, '4.5')) {
      let w = null, why, meas = false;
      if (A && A.harm && A.harm[1] != null && A.harm[2] != null) {
        const wt = db => db < 4 ? 0 : db < 9 ? 80 : 100;
        w = [100, wt(A.harm[1]), wt(A.harm[2])]; meas = true;
        why = `Mesuré sur le gyro brut, au-dessus du bruit de fond : fondamentale ${f1(A.harm[0])} dB, 2e harmonique ${f1(A.harm[1])} dB, 3e ${f1(A.harm[2])} dB. Une harmonique sous 4 dB n'a pas besoin de notch (0 = moins de retard), 4–9 dB : 80 %, au-delà : 100 %.`;
      } else if (H.blades === 3) { w = [100, 0, 80]; why = 'Avec des tripales, la 2e harmonique est faible et la 3e forte : 100, 0, 80 est la valeur donnée en exemple dans les notes de version Betaflight 4.5. Un log avec gyro brut et eRPM permettra de la mesurer.'; }
      else if (H.blades === 2) { w = [100, 80, 0]; why = 'Avec des bipales, la 2e harmonique domine et la 3e est faible : 100, 80, 0 est l’exemple des notes de version Betaflight 4.5.'; }
      if (w) {
        const curW = String(cur.rpm_filter_weights || '100,100,100').replace(/\s/g, '');
        if (curW !== w.join(',')) add({ id: 'rpmw', group: 'Filtres', on: meas, title: `Poids des harmoniques RPM : ${w.join(', ')}`, why, changes: [{ key: 'rpm_filter_weights', from: curW, to: w.join(',') }] });
      }
    }
    // ---------- 2. Dynamic notch
    if (A) {
      const res = A.resonance;
      let cnt, q, mn, mx;
      if (bidir || (items.find(i => i.id === 'bidir') || {}).on) {
        cnt = res ? 2 : 1; q = res ? 450 : 500;
        mn = res ? clamp(Math.round((res.hz - 60) / 10) * 10, 60, 250) : (ducted ? 150 : 100);
        mx = res ? clamp(Math.round((res.hz + 200) / 50) * 50, 350, 1000) : 600;
      } else {
        cnt = size === 'whoop' ? 5 : 3; q = size === 'whoop' ? 350 : 300; mn = 100; mx = H.fMax ? clamp(Math.round(H.fMax * 1.1 / 50) * 50, 350, 1000) : 600;
      }
      // a notch the pilot has already set, wide enough for what the log shows, is left alone: moving it at each flight only follows measurement scatter
      const dN = CLI.defaults(v), custom = ['dyn_notch_count', 'dyn_notch_q', 'dyn_notch_min_hz', 'dyn_notch_max_hz', 'dyn_notch_width_percent'].some(k => dN[k] !== undefined && +cur[k] !== dN[k]);
      const covered = !res || (res.hz >= +cur.dyn_notch_min_hz && res.hz <= (+cur.dyn_notch_max_hz || 1000));
      add({ id: 'dyn', group: 'Filtres', title: 'Filtre notch dynamique', on: !(custom && covered && bidir),
        why: (res ? `Une résonance de châssis apparaît vers ${res.hz} Hz quel que soit le niveau de gaz (${res.bins}/${res.of} tranches de gaz). ` : 'Pas de résonance de châssis marquée dans le log. ')
          + (!bidir && H.fMax ? `Vos moteurs montent vers ${Math.round(H.fMax)} Hz : la plage du notch va jusqu'à ${mx} Hz. ` : '') + (bidir ? `Avec le filtre RPM actif, ${cnt} notch${cnt > 1 ? 's' : ''} suffi${cnt > 1 ? 'sent' : 't'} pour les résonances restantes ; un Q de ${q} reste étroit pour limiter le retard.` : `Sans filtre RPM, le notch dynamique doit suivre le bruit moteur : ${cnt} notches, Q ${q}.`),
        changes: diff(CLI.isLegacy(v)
          // 4.0–4.2 have no notch count: one notch per axis = width 0, two = width 8 (Q is per notch, default 120)
          ? { dyn_notch_width_percent: cnt <= 1 ? 0 : 8, dyn_notch_q: cnt <= 1 ? 250 : 120, dyn_notch_min_hz: Math.max(60, mn), dyn_notch_max_hz: mx }
          : { dyn_notch_count: cnt, dyn_notch_q: q, dyn_notch_min_hz: mn, dyn_notch_max_hz: mx }) });
      if (CLI.isLegacy(v)) items[items.length - 1].why += ` Sur ${v}, le nombre de notches se règle par dyn_notch_width_percent (0 = un notch, 8 = deux)${CLI.ge(v, '4.2') ? '' : ' et la plage haute par dyn_notch_range'}.`;
    }
    // ---------- 3. Gyro & D-term lowpass (sliders)
    if (A) {
      const gm0 = +cur.simplified_gyro_filter_multiplier || 100;
      const gf = [1.5, 1.0, 1.0, 0.8][gyroCls] * (bidir ? 1 : 0.9);
      let gm;
      const MT = modelTune;
      // Each lowpass step down adds delay, and delay is paid in stability: never below 80 % with the RPM filter, and never on a loop that already overshoots
      const floorF = bidir ? 80 : 60, ovsMax = Math.max(0, ...[0, 1].map(a => stepOk[a] ? ovs[a] : 0));
      const filt = (m0, f, noise, budget, extra) => {
        if (m0 < 100 && noise * extra < budget) { // heavier than stock without the noise to justify it: back up as far as the budget allows
          for (let m = 100; m > m0; m -= 5) if (noise * extra * Math.pow(m / m0, 1.5) <= budget && (A.mnoise || 0) * extra * Math.pow(m / m0, 1.5) <= mLim) return m;
          return m0;
        }
        const m = r5(m0 * f); if (f >= 1) return m;
        return ovsMax >= OV_HI || m0 <= floorF ? m0 : Math.max(m, floorF);
      };
      gm = filt(gm0, hotRisk ? Math.min(gf, 1) : gf, nf, 1.6 * NZ.g, 1);
      if (MT && gm0 >= 80) gm = clamp(r5(gm0 * MT.gk), 50, 200);
      if (gm > gm0) gm = Math.max(gm0, Math.min(gm, Math.floor(gm0 * CLI.gyroRoom(cur, A.fs) / 5 + 1e-6) * 5));
      const gyroTxt = ['très propre', 'propre', 'moyen', 'bruyant'][gyroCls];
      const gch = String(cur.simplified_gyro_filter).toUpperCase() === 'OFF'
        ? (() => { const o = {}; const k = gm / gm0; if (k !== 1) for (const key of ['gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz', 'gyro_lpf1_static_hz', 'gyro_lpf2_static_hz']) if (+cur[key]) o[key] = clamp(Math.round(cur[key] * k / 5) * 5, 50, 1000); return o; })()
        : { simplified_gyro_filter_multiplier: gm, ...gyroFilters(cur, gm) };
      add({ id: 'gyrolpf', group: 'Filtres', title: gm > gm0 ? 'Moins de filtrage gyro (moins de latence)' : gm < gm0 ? 'Plus de filtrage gyro' : 'Filtrage gyro : garder le réglage actuel',
        why: `Bruit gyro filtré au-dessus de ${80} Hz : ${f1(nf)} °/s RMS (${gyroTxt})${nu != null ? `, ${f1(nu)} °/s avant filtres` : ''}. ` + (gm > gm0 && gm0 < 100 ? 'Vos passe-bas gyro sont plus forts que ceux de Betaflight sans que le bruit le demande : ils ajoutent du retard, et le retard fait osciller. On les remonte.' : gm > gm0 ? 'La marge permet de relever les coupures des passe-bas gyro : moins de retard, meilleure réponse au propwash.' : gm < gm0 ? 'Trop de bruit traverse les filtres : on abaisse les coupures pour protéger le D et les moteurs.' : 'Le niveau de bruit est cohérent avec le filtrage actuel.') + (hotRisk && gf > 1 ? ' Bruit D/moteurs élevé : on ne réduit pas le filtrage cette fois.' : ''),
        changes: diff(gch) });
      if (MT) items[items.length - 1].why += ` Modèle du drone : le compromis bruit / retard le plus rapide est obtenu avec les passe-bas gyro ×${f1(MT.gk)} (bruit gyro filtré prévu ${f1(MT.noise.nf)} °/s).`;
      const dm0 = +cur.simplified_dterm_filter_multiplier || 100;
      let dfac = [pidOk && !blind ? 1.2 : 1, 1.0, 1.0, bumped ? 1 : 0.8][dCls]; // class 2 (6–10) is common on healthy quads: no extra delay for it unless it reaches the motors
      if (A.mnoise > mLim && !bumped) dfac = Math.min(dfac, 0.9);
      let dm = MT && dm0 >= 80 ? clamp(r5(dm0 * MT.dk), 50, 150) : clamp(filt(dm0, dfac, nd, 6 * NZ.d, 1 / Math.max(drift[0], drift[1])), 50, 150);
      { // stay within the cutoffs pilots really use for this size, or move back towards them
        const hz = +cur.dterm_lpf1_dyn_min_hz || +cur.dterm_lpf1_static_hz;
        if (hz) { const lo = Math.ceil(dm0 * Math.min(1, RG.dlp[0] / hz) / 5 - 1e-6) * 5, hi = Math.floor(dm0 * Math.max(1, RG.dlp[1] / hz) / 5 + 1e-6) * 5; dm = clamp(dm, Math.min(lo, dm0), Math.max(hi, dm0)); }
      }
      const dch = String(cur.simplified_dterm_filter).toUpperCase() === 'OFF'
        ? (() => { const o = {}; const k = dm / dm0; if (k !== 1) for (const key of ['dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz', 'dterm_lpf1_static_hz', 'dterm_lpf2_static_hz']) if (+cur[key]) o[key] = clamp(Math.round(cur[key] * k / 5) * 5, 40, 500); return o; })()
        : { simplified_dterm_filter_multiplier: dm, ...dtermFilters(cur, dm) };
      add({ id: 'dlpf', group: 'Filtres', title: dm > dm0 ? 'Filtre D plus léger' : dm < dm0 ? 'Filtre D plus fort' : 'Filtre D : garder le réglage actuel',
        why: `Bruit du terme D au-dessus de 80 Hz : ${f1(nd)} (unités PID, ${['faible', 'modéré', 'élevé', 'très élevé'][dCls]}). Bruit haute fréquence sur les sorties moteur : ${f1(A.mnoise)} %. ` + (dm > dm0 && dm0 < 100 ? 'Votre filtre D est plus fort que celui de Betaflight sans que le bruit le demande : on le remonte pour enlever du retard.' : dm > dm0 ? 'Le D est propre : un filtre plus léger réduit le retard et améliore l’amortissement.' : dm < dm0 ? 'Un D bruyant chauffe les moteurs : on renforce le passe-bas du D. Vérifiez la température des moteurs après le prochain vol.' : 'Pas de raison de toucher au filtre D.'),
        changes: diff(dch) });
      if (MT) items[items.length - 1].why += ` Modèle du drone : passe-bas du terme D ×${f1(MT.dk)} ; bruit D prévu ${f1(MT.noise.nd)} contre ${f1(MT.noise.ndCur)} aujourd’hui, bruit moteur prévu ${MT.noise.mn != null ? f1(MT.noise.mn) + ' %' : 'non mesuré'}.`;
    }
    // ---------- 4. PID balance (P/D), master, FF, I
    // the style factor is applied once, on a stock feedforward: on top of a tuned value it would grow (or shrink) at every flight
    const Dv = CLI.defaults(v), ffStock = simplePid ? (+cur.simplified_feedforward_gain || 100) === 100 : +cur.f_roll === Dv.f_roll && +cur.f_pitch === Dv.f_pitch;
    const ffStyle = ffStock ? St.ffMul : 1;
    let fac = { P: [1, 1, 1], I: [1, 1, 1], D: [1, 1, 1], F: [ffStyle, ffStyle, ffStyle], master: 1, dmaxGain: 1 };
    const pidWhy = [];
    const MT = modelTune, MF = model && model.flown;
    if (model && model.tune && !MT && (oscBig || satBig)) notes.push(`Modèle du drone mis de côté pour les PID : ${oscBig ? 'une oscillation est visible dans le log' : 'les moteurs saturent trop souvent'}, le modèle linéaire ne s'applique plus. Règles classiques utilisées ; refaites un log une fois corrigé pour un réglage fin.`);
    if (A && MT && MF) {
      // Model-based roll / pitch: targets are flown gains × the multipliers found on the identified model
      for (const a of [0, 1]) {
        const ax = AX[a], x = MT.axes[a], dk = CLI.dKeys(v, ax);
        const pT = (+MF[`p_${ax}`] || 0) * x.kp, dFl = +MF[`d_${ax}`] || 0, dT = dFl * x.kd;
        const pC = +cur[`p_${ax}`] || 0, dC = +cur[dk.base] || +cur[`d_${ax}`] || 0, dFlBase = CLI.isNew(v) ? dFl : (+MF[`d_min_${ax}`] || dFl);
        fac.P[a] = pC ? pT / pC : x.kp; fac.I[a] = simplePid ? 1 : fac.P[a];
        fac.D[a] = dC && dFlBase ? (dFlBase * x.kd) / dC : x.kd;
        const n = x.now, q = x.next, pct = k => (k >= 1 ? '+' : '−') + Math.round(Math.abs(k - 1) * 100) + ' %';
        pidWhy.push(`${ax} : modèle mesuré (autorité ${Math.round(model.id.axes[a].g)} °/s² par unité PID, moteurs ${Math.round(model.id.mot.fm)} Hz, retard ${f1(model.id.axes[a].tau * 1000)} ms). Aujourd’hui : bande passante ${Math.round(n.fc)} Hz, pic de sensibilité ${f1(n.ms)} (marge de phase ${Math.round(n.pm)}°). Proposé : P ${pct(x.kp)}, D ${pct(x.kd)} → ${Math.round(q.fc)} Hz, pic ${f1(q.ms)} (limite ${f1(MT.msT)} en ${St.label.toLowerCase()}), réponse à 50 % en ${f1(q.t50)} ms au lieu de ${f1(n.t50)} ms sans feedforward`);
      }
      // Feedforward: the model predicts how the measured overshoot (with FF) moves with the new P/D
      if (MT.ffK < 0.999) { fac.ffCut = MT.ffK; pidWhy.push(`dépassement mesuré ${Math.round((MT.ovsNow - 1) * 100)} % ; avec les nouveaux P et D le modèle le prévoit à ${Math.round((MT.ovsNext - 1) * 100)} % avec feedforward −${Math.round((1 - MT.ffK) * 100)} % (cible ≤ ${Math.round((MT.ovT - 1) * 100)} %)`); }
      else if (MT.ovsNext != null) pidWhy.push(`dépassement prévu avec le feedforward actuel : ${Math.max(0, Math.round((MT.ovsNext - 1) * 100))} % (mesuré ${Math.max(0, Math.round((MT.ovsNow - 1) * 100))} %)`);
    }
    const lowDP = a => ratioDP[a] > 0 && ratioDP[a] < 0.55, heavyF = +cur.simplified_dterm_filter_multiplier < 80 || +cur.simplified_gyro_filter_multiplier < 80;
    // very slow, clean response: the gains are too low for this drone, less feedforward would only make it slower
    const tSlow = [t50[0], t50[1]].filter(x => x), sluggish = !!A && tSlow.length > 0 && tSlow.reduce((q, x) => q + x, 0) / tSlow.length > S.t50 * 1.8 && gyroCls <= 1 && dCls <= 1 && !heavyF && drift[0] === 1 && drift[1] === 1;
    const ffFirst = !sluggish && +cur.f_roll >= 85 && !lowDP(0) && !lowDP(1);
    let lowP = false;
    if (A && !(MT && MF)) {
      for (const a of [0, 1]) {
        if (drift[a] > 1) { fac.P[a] *= Math.min(drift[a], 1.25); fac.D[a] /= drift[a]; pidWhy.push(`${AX[a]} : D très au-dessus du P (D/P = ${f1(ratioDP[a])}, environ 0,9 par défaut) : ce déséquilibre rend le drone nerveux et bruyant → P +${Math.round((Math.min(drift[a], 1.25) - 1) * 100)} % et D −${Math.round((1 - 1 / drift[a]) * 100)} %`); continue; }
        const o = ovs[a]; if (o == null) continue;
        if (!stepOk[a]) { pidWhy.push(`${AX[a]} : trop peu de mouvements de manche nets pour juger la réponse, P et D conservés`); continue; }
        // I far above P and a slow tail: the overshoot is the I-term finishing a job P should have done
        const ip = (+cur[`i_${AX[a]}`] || 0) / (+cur[`p_${AX[a]}`] || 1);
        if (ip > 2.5 && stp[a].t90 > stp[a].t50 * 3) { fac.P[a] *= 1.2; lowP = true; pidWhy.push(`${AX[a]} : la réponse traîne (${Math.round(stp[a].t50)} ms pour 50 %, ${Math.round(stp[a].t90)} ms pour 90 %) et le I est très au-dessus du P : c'est le I qui finit le travail → P +20 %`); continue; }
        // a D below 0.4 × P is under anything pilots fly: there an ordinary overshoot is already a symptom
        if (dShort[a] && ratioDP[a] >= 0.25) { const kd = clamp(0.9 * RG.dpT / ratioDP[a], 1.1, 1.25); fac.D[a] *= kd; pidWhy.push(`${AX[a]} : dépassement ${Math.round((o - 1) * 100)} % sans feedforward, avec un D bas par rapport au P (D/P = ${f1(ratioDP[a])}, ${f1(RG.dpT)} en moyenne sur cette taille) → D +${Math.round((kd - 1) * 100)} %, P conservé`); continue; }
        if (o > OV_HI || (ratioDP[a] > 0 && ratioDP[a] < 0.4 && o > 1.1)) {
          const k = clamp(1 + (o - 1.25) * 1.6, 1.05, 1.3);
          // never more D on a noisy D-term or on a D already at the level of P: the extra delay and noise would make the next flight worse
          // feedforward first: it is the usual source of overshoot on stick moves, and cutting it costs no stability
          if (ffFirst) pidWhy.push(`${AX[a]} : dépassement ${Math.round((o - 1) * 100)} % avec un feedforward fort → on baisse d'abord le feedforward, P et D conservés`);
          else if (dCls >= 2 || ratioDP[a] >= RG.dpT + 0.25) { const kp = Math.min(Math.sqrt(k), 1.1); fac.P[a] /= kp; pidWhy.push(`${AX[a]} : dépassement ${Math.round((o - 1) * 100)} %, ${dCls >= 2 ? 'D bruyant' : 'D déjà au niveau du P'} → P −${Math.round((1 - 1 / kp) * 100)} %, D inchangé`); }
          else {
            const dk = CLI.dKeys(v, AX[a]), dPk = +cur[dk.peak] || +cur[dk.base] || 0, pv = +cur[`p_${AX[a]}`] || 0, ratio = pv ? dPk / pv : 1, kd = Math.min(k, 1.15);
            if (ratio < 0.55) { // D far below P (defaults ≈ 0.9): correct both, or D alone would take many flights
              const kp = clamp(Math.sqrt(RG.dpT / Math.max(ratio, 0.1)), 1.1, 1.6);
              fac.P[a] /= Math.sqrt(kp); fac.D[a] *= kp;
              pidWhy.push(`${AX[a]} : dépassement de ${Math.round((o - 1) * 100)} % avec un D très bas par rapport au P (D/P = ${f1(ratio)}, environ 0,9 par défaut) → P −${Math.round((1 - 1 / Math.sqrt(kp)) * 100)} % et D +${Math.round((kp - 1) * 100)} %`);
            } else { fac.D[a] *= kd; pidWhy.push(`${AX[a]} : dépassement de ${Math.round((o - 1) * 100)} % (habituel : 10 à 30 %) → D +${Math.round((kd - 1) * 100)} %`); }
          }
        } else if (o < 1.02 && t50[a] && t50[a] > S.t50 * 1.1) {
          fac.D[a] *= 0.9; pidWhy.push(`${AX[a]} : réponse sur-amortie (pas de dépassement, ${Math.round(t50[a])} ms pour 50 %) → D −10 %`);
        } else if (dCls === 3 && !bumped && o < 1.1 && ratioDP[a] > 0.8) {
          fac.D[a] *= 0.9; pidWhy.push(`${AX[a]} : peu de dépassement (${Math.max(0, Math.round((o - 1) * 100))} %) mais terme D très bruyant → D −10 % (moins de chaleur moteur, le D ne sert plus à amortir${stp[a].t90 > stp[a].t50 * 3 ? ', et un D trop fort freine aussi la fin de la réponse' : ''})`);
        } else if (stp[a].t90 && stp[a].t50 && stp[a].t90 > stp[a].t50 * 3 && !heavyF && +cur[`p_${AX[a]}`] < 60) {
          fac.P[a] *= 1.15; pidWhy.push(`${AX[a]} : la réponse traîne (${Math.round(stp[a].t50)} ms pour 50 %, ${Math.round(stp[a].t90)} ms pour 90 %) : c'est le terme I qui finit le travail, signe d'un P trop faible → P +15 %`);
        } else pidWhy.push(`${AX[a]} : dépassement ${Math.max(0, Math.round((o - 1) * 100))} %, équilibre P/D correct`);
      }
    }
    if (A) {
      if (!(MT && MF)) {
      // Master multiplier
      const t = [t50[0], t50[1]].filter(x => x), tm = t.length ? t.reduce((s, x) => s + x, 0) / t.length : null;
      const oscAx = (A.osc || []).map((o, a) => o && o.db >= 10 ? { ...o, a } : null).filter(Boolean).sort((x, y) => y.db - x.db)[0], dOsc = !!oscAx;
      if (satBig || dOsc) { fac.master = 0.9; pidWhy.push(satBig ? `moteurs saturés ${f1(A.satLow)} % du temps sans être plein gaz → multiplicateur maître −10 %` : `oscillation ${oscAx.a ? 'pitch' : 'roll'} vers ${Math.round(oscAx.hz)} Hz (pic de ${Math.round(oscAx.db)} dB au-dessus du fond) → multiplicateur maître −10 %`); }
      else if (tm && stepOk[0] && stepOk[1] && drift[0] === 1 && drift[1] === 1 && (sluggish || ovs[0] < 1.08 && ovs[1] < 1.08) && !lowP && tm > S.t50 * 1.15 && gyroCls <= 1 && dCls <= 1 && !(H.auth && H.auth < 0.8)) { fac.master = 1.1; pidWhy.push(`latence ${Math.round(tm)} ms à 50 % (cible ≈ ${S.t50} ms pour ce drone${H.auth ? ', ajustée à son rapport puissance/poids' : ''}) et bruit faible → multiplicateur maître +10 %`); }
      }
      // Yaw
      if (ovs[2] && stepOk[2] && ovs[2] > 1.2 && +cur.p_yaw * 0.9 >= 45) { fac.P[2] *= 0.9; pidWhy.push(`yaw : dépassement ${Math.round((ovs[2] - 1) * 100)} % → P yaw −10 %`); }
      // Feedforward from tracking lag
      const lagT = S.lag + St.lagT, lags = [A.lag[0], A.lag[1]].filter(x => x != null);
      const lag = lags.length ? lags.reduce((s, x) => s + x, 0) / lags.length : null;
      let ffk = ffStyle;
      if (fac.ffCut) ffk *= fac.ffCut;
      else if (lag != null && !(MT && MF)) { 
        // feedforward shortens the lag but adds overshoot: only when the response has room for it
        const om = Math.max(...[0, 1].filter(a => stepOk[a]).map(a => ovs[a]), 0);
        if (!pidOk || drift[0] > 1 || drift[1] > 1) ffk = ffStyle; else if (lowP || sluggish) ffk = ffStyle; else if (om > OV_HI) ffk *= ffFirst ? 0.8 : 0.9; else if (lag > lagT + 3 && om < 1.06) ffk *= 1.1; else if (lag < 3) ffk *= 0.9; }
      fac.F = [ffk, ffk, ffStyle]; // lag and overshoot were measured on roll and pitch only
      if (lag != null) pidWhy.push(`retard gyro / consigne ${f1(lag)} ms (cible ≤ ${lagT} ms en ${St.label.toLowerCase()}) → feedforward ${ffk > 1.001 ? '+' + Math.round((ffk - 1) * 100) + ' %' : ffk < 0.999 ? '−' + Math.round((1 - ffk) * 100) + ' %' : 'inchangé'}`);
      // Propwash → more dynamic D
      if (A.propwash && A.propwash.sure && dCls < 2 && Math.max(ratioDP[0], ratioDP[1]) < RG.dpT + 0.2) { fac.dmaxGain = 1.25; pidWhy.push(`propwash : erreur 20–90 Hz ×${f1(A.propwash.drop / A.propwash.cruise)} lors des coupures de gaz → plus de D dynamique`); }
    }
    if (blind) {
      if (Math.max(fac.D[0], fac.D[1]) > 1 || fac.dmaxGain > 1) { pidWhy.push(`log à ${Math.round(A.fs)} Hz : le bruit du D n'y est pas visible, le D n'est donc pas monté`); notes.push(`Ce log est enregistré à ${Math.round(A.fs)} Hz : trop lent pour voir le bruit du D. Le D et son filtre ne sont pas poussés. Réglez le Blackbox à 1 kHz ou plus pour le prochain vol.`); }
      fac.dmaxGain = 1; for (const a of [0, 1]) fac.D[a] = Math.min(1, fac.D[a]);
    }
    // D / P stays within what pilots fly on this size: a proposal never leaves the range, nor moves further out of it
    for (const a of [0, 1]) if (ratioDP[a] && drift[a] === 1) {
      const r0 = ratioDP[a], r1 = r0 * fac.D[a] / fac.P[a], lo = Math.min(RG.dp[a][0], r0), hi = Math.max(RG.dp[a][1], r0);
      if (r1 < lo || r1 > hi) fac.D[a] *= clamp(r1, lo, hi) / r1;
    }
    // same for P: no proposal below or above what this size flies (P and D move together, their balance is kept)
    for (const a of [0, 1]) {
      const p0 = +cur[`p_${AX[a]}`] || 0, up = a ? 1.15 : 1; if (!p0) continue;
      const p1 = p0 * fac.P[a] * fac.master, k = clamp(p1, Math.min(RG.p[0], p0), Math.max(RG.p[1] * up, p0)) / p1;
      if (Math.abs(k - 1) > 0.01) { fac.P[a] *= k; fac.D[a] *= k; fac.I[a] *= k; }
    }
    {
      let sl = {}, pids = {};
      const dmxKey = CLI.dmaxSlider(v);
      if (simplePid) {
        const g = k => +cur[k] || 100;
        sl = {
          simplified_master_multiplier: clamp(r5(g('simplified_master_multiplier') * fac.master), 50, 200),
          simplified_pi_gain: clamp(r5(g('simplified_pi_gain') * fac.P[0]), 10, 200),
          simplified_i_gain: clamp(r5(g('simplified_i_gain') * fac.I[0]), 10, 200),
          simplified_d_gain: clamp(r5(g('simplified_d_gain') * fac.D[0]), 10, 200),
          simplified_pitch_d_gain: clamp(r5(g('simplified_pitch_d_gain') * fac.D[1] / fac.D[0]), 10, 200),
          simplified_pitch_pi_gain: clamp(r5(g('simplified_pitch_pi_gain') * fac.P[1] / fac.P[0]), 10, 200),
          simplified_feedforward_gain: clamp(r5(g('simplified_feedforward_gain') * fac.F[0]), 0, 200),
          [dmxKey]: clamp(r5(g(dmxKey) * fac.dmaxGain), 0, 200),
        };
        pids = slidersToPids(v, { ...cur, ...sl, simplified_dmax_gain: sl[dmxKey], simplified_d_max_gain: sl[dmxKey] }, String(cur.simplified_pids_mode).toUpperCase());
        // yaw follows only what was measured on yaw: the sliders then drive roll and pitch alone (mode RP)
        if (String(cur.simplified_pids_mode).toUpperCase() === 'RPY') {
          const yk = { p_yaw: clamp(Math.round(cur.p_yaw * fac.P[2] * fac.master), 0, 250), i_yaw: clamp(Math.round(cur.i_yaw * fac.master), 0, 250), f_yaw: clamp(Math.round(cur.f_yaw * ffStyle), 0, 1000) };
          if (Object.entries(yk).some(([k, x]) => String(pids[k]) !== String(x))) { sl.simplified_pids_mode = 'RP'; for (const k in pids) if (/_yaw$/.test(k)) delete pids[k]; Object.assign(pids, yk); }
        }
      } else {
        for (let a = 0; a < 3; a++) {
          const ax = AX[a], dk = CLI.dKeys(v, ax);
          const mm = fac.master;
          pids[`p_${ax}`] = clamp(Math.round(cur[`p_${ax}`] * fac.P[a] * mm), 0, 250);
          pids[`i_${ax}`] = clamp(Math.round(cur[`i_${ax}`] * fac.I[a] * mm), 0, 250);
          pids[`f_${ax}`] = clamp(Math.round(cur[`f_${ax}`] * fac.F[a] * mm), 0, 1000);
          // D max (2025.12) / D min (4.x) at 0 means the dynamic D is off: a single D value applies
          const dynOff = CLI.isNew(v) ? !+cur[dk.peak] : !+cur[dk.base];
          const boost = a < 2 && fac.dmaxGain !== 1 && dynOff ? Math.pow(fac.dmaxGain, 0.25) : 1;
          if (boost !== 1 && a === 0) pidWhy.push(`D dynamique désactivé (${CLI.isNew(v) ? "d_max" : "d_min"} à 0) : le D fixe monte de ${Math.round((boost - 1) * 100)} % à la place`);
          if (+cur[dk.base]) pids[dk.base] = clamp(Math.round(cur[dk.base] * fac.D[a] * mm * (CLI.isNew(v) ? boost : 1)), 0, 250);
          if (+cur[dk.peak]) pids[dk.peak] = clamp(Math.round(cur[dk.peak] * fac.D[a] * mm * (a < 2 ? (dynOff ? boost : Math.sqrt(fac.dmaxGain)) : 1)), 0, 250);
        }
      }
      if (slidersOn && !simplePid) sl.simplified_pids_mode = 'OFF';
      // 2026.6 ships d_max_gain = 0: D only rises with stick movement (d_max_advance), not in propwash
      if (fac.dmaxGain > 1 && CLI.isNew(v) && cur.d_max_gain !== undefined && !+cur.d_max_gain) {
        pids.d_max_gain = 37;
        pidWhy.push(`d_max_gain est à 0 (valeur par défaut de 2026.6) : le D ne monte qu'avec les mouvements de manche. À 37 (valeur de 2025.12), il monte aussi quand le gyro s'agite en propwash`);
      }
      add({ id: 'pid', group: 'PID', title: 'Équilibre P/D, multiplicateur maître et feedforward',
        why: A ? pidWhy.map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('. ') + '.' : `Sans log Blackbox, seul le feedforward est adapté au style ${St.label.toLowerCase()} (×${f1(St.ffMul)}).`,
        changes: diff({ ...sl, ...pids }) });
    }
    // ---------- 5. Dynamic idle (needs RPM)
    const lowVsFam = sFamily && H.cells && H.cells <= 2 && !CLI.ge(v, '4.5');
    if (bidir && !(+cur.dyn_idle_min_rpm) && lowVsFam) notes.push(`Ralenti dynamique non proposé : avec ${escFw.label} en ${H.cells} S et Betaflight avant 4.5, l’équipe Bluejay le déconseille (démarrages difficiles, qui poussent à monter la puissance de démarrage et suppriment la protection des moteurs).`);
    else if (bidir && !(+cur.dyn_idle_min_rpm)) {
      const meas = A && A.idleHz ? clamp(Math.round(A.idleHz * 60 / 100 * 0.9), 10, 80) : null;
      const val = meas || S.idle;
      add({ id: 'idle', group: 'Moteurs', title: `Ralenti dynamique à ${val * 100} tr/min`, on: !sFamily,
        why: `Le ralenti dynamique empêche les moteurs de descendre trop bas en coupure de gaz : meilleure tenue en propwash, moins de désynchronisations. ` + (meas ? `Vos moteurs tournent à ${Math.round(A.idleHz * 60)} tr/min au ralenti (eRPM) : on garantit 90 % de cette vitesse.` : `Valeur de départ habituelle pour un ${S.label} : ${S.idle}.`)
          + (sFamily ? ` Désactivé par défaut : ${escFw.label} ne mesure pas le courant, et en cas de crash ou d’hélice bloquée le ralenti dynamique continue de pousser le moteur. L’équipe Bluejay le juge plus risqué que le ralenti fixe.` : ''),
        changes: diff({ dyn_idle_min_rpm: val }) });
    }
    if (E) for (const it of E.bf) add({ ...it, changes: it.changes.filter(c => String(c.from) !== String(c.to)) });
    // Thrust linearisation for ducted / tiny quads (non-linear thrust at low throttle)
    if ((ducted || size === 'whoop') && !(+cur.thrust_linear)) {
      const tl = size === 'whoop' ? 25 : 20;
      add({ id: 'thrust', group: 'Moteurs', title: `Linéarisation de la poussée à ${tl} %`, why: 'Les petites hélices et les conduits donnent une poussée très peu linéaire à bas régime : thrust_linear rend le gain PID plus constant sur toute la plage de gaz. Baissez le multiplicateur maître si les moteurs chauffent.', changes: diff({ thrust_linear: tl }) });
    }
    // Battery sag compensation keeps the same feel from full to empty pack
    if (!(+cur.vbat_sag_compensation)) add({ id: 'sag', group: 'Moteurs', title: 'Compensation de la chute de tension', on: style === 'race', why: `Avec vbat_sag_compensation à 100, la réponse moteur reste la même du début à la fin de la batterie${A && A.vbat ? ` (votre log passe de ${f1(A.vbat.start)} V à ${f1(A.vbat.min)} V)` : ''}. Très utile en course, optionnel ailleurs.`, changes: diff({ vbat_sag_compensation: 100 }) });
    // ---------- 6. I-term relax, anti-gravity, RC smoothing by style
    const sty = { iterm_relax_cutoff: St.relax, rc_smoothing_auto_factor: St.smooth };
    const styCustom = Object.keys(sty).some(k => cur[k] !== undefined && +cur[k] !== Dv[k]);
    if (A && A.ag && A.ag.punch > A.ag.base * 1.6) {
      const g0 = +cur.anti_gravity_gain || 0, top = CLI.ge(v, '4.4') ? 110 : 6000, step = CLI.ge(v, '4.4') ? 5 : 500;
      if (g0 && g0 === +Dv.anti_gravity_gain && g0 < top) sty.anti_gravity_gain = Math.min(top, Math.round(g0 * 1.25 / step) * step); // from the stock value only: it must not climb flight after flight, nor override the pilot's choice
    }
    add({ id: 'style', group: 'Comportement', title: `Réglages de comportement pour le ${St.label.toLowerCase()}`, on: !styCustom,
      why: `I-term relax ${St.relax} et lissage RC (${CLI.isLegacy(v) ? `rc_smoothing_auto_smoothness ${Math.round(St.smooth / 3)}` : `auto factor ${St.smooth}`}) sont les valeurs usuelles en ${St.label.toLowerCase()}.` + (sty.anti_gravity_gain ? ` Les montées de gaz font grimper l'erreur de suivi ×${f1(A.ag.punch / A.ag.base)} : anti-gravity renforcé.` : ''),
      changes: diff(sty) });
    // ---------- 7. Rates (optional, preference)
    {
      const R = St.rates, D = CLI.defaults(v);
      const isDef = String(cur.rates_type).toUpperCase() === String(D.rates_type) && ['roll', 'pitch', 'yaw'].every(x => +cur[x + '_rc_rate'] === D[x + '_rc_rate'] && +cur[x + '_srate'] === D[x + '_srate'] && +cur[x + '_expo'] === D[x + '_expo']);
      let ch, title, extra = '';
      if (CLI.hasActual(v)) {
        ch = { rates_type: 'ACTUAL', roll_rc_rate: R.rc, pitch_rc_rate: R.rc, yaw_rc_rate: R.yrc, roll_srate: R.sr, pitch_srate: R.sr, yaw_srate: R.ysr, roll_expo: R.ex, pitch_expo: R.ex, yaw_expo: R.yex };
        title = `Rates « ${St.label} » (Actual)`;
      } else {
        // 4.0 / 4.1 only have Betaflight rates: centre = 200 × rc_rate, max = centre / (1 − srate)
        const bf = (c, m) => ({ rc: Math.round(c * 5), sr: Math.round(100 * (1 - c / m)) });
        const rp = bf(R.rc, R.sr), y = bf(R.yrc, R.ysr);
        ch = { rates_type: 'BETAFLIGHT', roll_rc_rate: rp.rc, pitch_rc_rate: rp.rc, yaw_rc_rate: y.rc, roll_srate: rp.sr, pitch_srate: rp.sr, yaw_srate: y.sr, roll_expo: 0, pitch_expo: 0, yaw_expo: 0 };
        title = `Rates « ${St.label} » (Betaflight)`;
        extra = ` Betaflight ${v} n'a pas les rates Actual : elles sont converties en rates Betaflight (rc_rate ${rp.rc}, super rate ${rp.sr}) avec les mêmes vitesses au centre et au maximum, expo à 0 ; ajoutez de l'expo selon votre goût.`;
      }
      add({ id: 'rates', group: 'Rates', title, on: isDef,
        why: `Centre ${R.rc * 10} °/s, max ${R.sr * 10} °/s${CLI.hasActual(v) ? `, expo ${(R.ex / 100).toFixed(2).replace('.', ',')}` : ''} en roll/pitch. Les rates sont une préférence personnelle : ${isDef ? 'vous utilisez les rates par défaut, ce preset est activé.' : 'vos rates sont personnalisées, ce preset est désactivé par défaut.'}` + extra,
        changes: diff(ch) });
    }
    // ---------- 8. Blackbox quality
    if (A && (A.fs < 1500 || !A.hasUnf)) {
      add({ id: 'bb', group: 'Blackbox', title: 'Améliorer la qualité du prochain log', on: false,
        why: `${A.fs < 1500 ? `Le log est échantillonné à ${Math.round(A.fs)} Hz : le bruit au-delà de ${Math.round(A.fs / 2)} Hz est invisible. ` : ''}${!A.hasUnf ? 'Le gyro non filtré n’est pas enregistré, l’efficacité des filtres ne peut pas être mesurée. ' : ''}Un log à 2 kHz est un bon compromis.`,
        changes: diff({ blackbox_sample_rate: '1/2' }) });
    }
    // ---------- The log must have been flown with the settings being corrected, or the same correction would be applied twice
    if (A && hdr && hdr.raw && hasCli && typeof MODEL !== 'undefined') {
      const fl = MODEL.flownFromHeader(hdr.raw, v), dif = ['p_roll', 'i_roll', 'd_roll', 'f_roll', 'p_pitch', 'i_pitch', 'd_pitch', 'f_pitch', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf2_static_hz', 'gyro_lpf2_static_hz'].filter(k => fl[k] !== undefined && cur[k] !== undefined && +cur[k] !== +fl[k]);
      if (dif.length) {
        const why = `Ce vol n'a pas été fait avec les réglages de ce CLI (${dif.slice(0, 3).map(k => `${k} = ${fl[k]} dans le log, ${cur[k]} dans le CLI`).join(' ; ')}).`;
        for (const it of items) if (['pid', 'gyrolpf', 'dlpf', 'style'].includes(it.id)) { it.changes = []; it.why = `${why} Rien n'est proposé ici : corriger un réglage d'après le vol d'un autre le rendrait moins bon.`; }
        notes.unshift(`${why} PID et filtres ne sont pas modifiés. Choisissez dans la liste un vol fait avec ces réglages, ou refaites un vol puis relancez l'analyse.`);
      }
    }
    // ---------- Never less stable than what flies today
    if (A) {
      const G = guard(items, cur, v, A, model, dShort[0] || dShort[1]);
      for (const it of G.dropped) { it.on = false; it.why += ' Désactivé : combiné au reste, ce changement réduirait la marge de stabilité par rapport à votre réglage actuel.'; }
    }
    if (A && items.some(it => it.on && it.id === 'pid' && it.changes.some(c => /^d_(min_|max_)?(roll|pitch)$/.test(c.key) && +c.to > +c.from)))
      notes.push(`Le D monte dans cette proposition : au premier essai, volez une minute puis touchez les moteurs${size === 's7' || size === 's10' ? ' (les grandes hélices chauffent vite, même avec un D habituel)' : ''}. S'ils sont trop chauds pour y laisser les doigts 5 s, ou s'ils l'étaient déjà, revenez au D précédent.`);
    // What the score must see besides the curves: how close the tune flies to instability, and a D / P gone astray
    S.nz = NZ;
    if (A) {
      const ms = model && model.id ? [0, 1].map(a => { const x = model.id.axes[a]; return x && x.ok && x.loop ? x.loop.ms : null; }).filter(x => x != null) : [];
      S.risk = (ms.length ? Math.min(20, Math.max(0, Math.max(...ms) - 2.1) * 20) : 0) + (drift[0] > 1 || drift[1] > 1 ? 20 : 0);
    }
    // ---------- Notes
    if (satBig) notes.push(`Moteurs à 100 % pendant ${f1(A.satLow)} % du vol sans être plein gaz : hélices trop agressives, batterie faible ou PID trop élevés.`);
    else if (A && A.sat > 5) notes.push(`Moteurs à 100 % pendant ${f1(A.sat)} % du vol, presque toujours manche des gaz en haut : c'est normal, les PID ne sont pas baissés pour ça.`);
    if (A && A.mnoise > mLim) notes.push('Sorties moteur bruyantes : touchez les moteurs après 1 minute de vol. Trop chauds à tenir 5 s = revenir au filtrage précédent.');
    if (A && A.vbat && A.vbat.min && A.vbat.start) { const cells = H.cells || A.vbat.cells; if (cells >= 1 && A.vbat.min / cells < 3.3) notes.push(`Tension minimale ${f1(A.vbat.min)} V (${f1(A.vbat.min / cells)} V/élément) : la batterie s'effondre en charge, cela fausse le tune à haut régime.`); }
    // ---------- Version: names, ranges and availability of each setting on the selected Betaflight
    for (const it of items) {
      const had = it.changes.length, r = CLI.adapt(it.changes, v);
      it.changes = r.changes;
      if (had && !r.changes.length) it.na = true;
      else if (r.dropped.length) it.why += ` (${r.dropped.join(', ')} : absent de Betaflight ${v}, ignoré.)`;
    }
    const na = items.filter(i => i.na);
    if (na.length) notes.push(`Non proposé car absent de Betaflight ${v} : ${na.map(i => i.title.charAt(0).toLowerCase() + i.title.slice(1)).join(' ; ')}.`);
    return { items: items.filter(i => !i.na), notes, hw: H, target: S, esc: E };
  }

  // Stability of the whole proposal (gains and filters together) against the current tune, on every drone this one could plausibly be:
  // motor lag around the measured or typical value, authority such that the current tune crosses over between 15 and 45 Hz.
  // Items that make the worst sensitivity peak grow by more than 5 % are switched off, the smallest set first.
  function guard(items, cur, v, A, model, measured) {
    const Mo = typeof MODEL !== 'undefined' ? MODEL : null, none = { dropped: [], before: null, after: null }; if (!Mo) return none;
    const ids = ['pid', 'dlpf', 'gyrolpf'], act = items.filter(i => i.on && ids.includes(i.id) && i.changes.length); if (!act.length) return none;
    const fsPid = (model && model.id && model.id.fsPid) || 4000, thr = clamp(A.thrMean || 0.35, 0.15, 0.7);
    const mot = model && model.id && model.id.mot, fm0 = mot && mot.fm > 4 ? mot.fm : 18, base = { ...cur, ...((model && model.flown) || {}) };
    const ctl = (s, a) => Mo.controller(s, a, thr, v), mags = a => { // open loop of the current tune for g = 1
      const c = ctl(base, a), out = [];
      // only for a D raised because it is clearly missing: the drone as measured on this flight, ±20 % on authority and motors. Everywhere else
      // the whole range of plausible drones is kept, it holds back changes that a good tune does not need.
      const X = model && model.id && model.id.axes && model.id.axes[a];
      if (measured && X && X.ok && X.spread < 0.3) {
        for (const kg of [0.8, 1, 1.2]) for (const km of [0.85, 1, 1.15]) { const P = { g: X.g * kg, alpha: 0, c: 0, fm: X.fm * km, tau: X.tau + 0.00025 }, L = Mo.loop(P, c, fsPid, thr); if (L.gm > 0 && L.ms < 8) out.push({ P, ms: L.ms }); }
        if (out.length) return out;
      }
      for (const fm of [fm0 * 0.7, fm0, fm0 * 1.4]) for (const fc of [15, 25, 35, 45]) { const M = { g: 1, alpha: 0, c: 0, fm, tau: 0.0015 }; const g = 1 / Mo.cabs(Mo.openLoopAt(M, c, fsPid, thr, fc)); const P = { ...M, g }, L = Mo.loop(P, c, fsPid, thr); if (L.gm > 2 && L.ms < 6) out.push({ P, ms: L.ms }); }
      return out;
    };
    const plants = [0, 1].map(mags); if (plants.some(p => !p.length)) return none;
    const worse = list => {
      const s = { ...base }; for (const it of list) for (const c of it.changes) s[c.key] = c.to;
      let w = 0; for (const a of [0, 1]) { const c = ctl(s, a); for (const { P, ms } of plants[a]) { const L = Mo.loop(P, c, fsPid, thr), m = L.gm != null && L.gm <= 0 ? 99 : L.ms; w = Math.max(w, m / Math.max(ms * 1.05, 1.8)); } }
      return w;
    };
    const subsets = [act, ...act.map(x => act.filter(y => y !== x)).reverse(), ...act.map(x => [x]), []];
    // D 17 -> 23 -> 30 on a real quad (P kept): the overshoot fell from 20 to 5 % while the sensitivity peak grew by 10 %, so that much is allowed there
    const pick = subsets.find(l => !l.length || worse(l) <= (measured ? 1.04 : 1));
    return { dropped: act.filter(i => !pick.includes(i)), ratio: worse(pick) };
  }

  // How far the lowpass sliders can still move from the current settings (multiplier range used by build)
  function filterCaps(cur, A) {
    const g = +cur.simplified_gyro_filter_multiplier || 100, d = +cur.simplified_dterm_filter_multiplier || 100, on = k => String(cur[k]).toUpperCase() !== 'OFF';
    const room = CLI.gyroRoom(cur, A && A.fs);
    return { g: on('simplified_gyro_filter') ? [80 / g, Math.min(200 / g, room)] : [0, room], d: on('simplified_dterm_filter') ? [80 / d, 150 / d] : null };
  }

  // Health score 0..100 from analysis
  function score(A, S) {
    if (!A) return null;
    let s = 100 - (S.risk || 0); const nz = S.nz || { g: 1, d: 1 };
    for (const a of [0, 1]) { const st = A.step[a]; if (!st) continue; const o = Math.max(0, st.ovs - OV_HI); s -= Math.min(15, o * 100); if (st.t50) s -= Math.min(10, Math.max(0, st.t50 - S.t50) * 0.8); }
    s -= Math.min(15, Math.max(0, A.noise.filt / nz.g - 1) * 6);
    if (A.noise.dterm != null) s -= Math.min(15, Math.max(0, A.noise.dterm / nz.d - 3) * 2);
    s -= Math.min(10, A.satLow);
    if (A.propwash && A.propwash.sure) s -= Math.min(10, Math.max(0, A.propwash.drop / A.propwash.cruise - 1.2) * 12);
    return Math.round(clamp(s, 0, 100));
  }
  return { build, guard, filterCaps, score, hardware, SIZES, STYLES, FRAMES, slidersToPids };
})();
if (typeof module !== 'undefined') module.exports = REC;
