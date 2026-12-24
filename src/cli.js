// Betaflight CLI: parse diff/dump, version-aware defaults, apply changes, generate files.
const CLI = (() => {
  const VERSIONS = [
    { id: '2026.6', label: 'Betaflight 2026.6' },
    { id: '2025.12', label: 'Betaflight 2025.12' },
    { id: '4.5', label: 'Betaflight 4.5' },
    { id: '4.4', label: 'Betaflight 4.4' },
    { id: '4.3', label: 'Betaflight 4.3' },
    { id: '4.2', label: 'Betaflight 4.2' },
    { id: '4.1', label: 'Betaflight 4.1' },
    { id: '4.0', label: 'Betaflight 4.0' },
  ];
  const ORDER = ['4.0', '4.1', '4.2', '4.3', '4.4', '4.5', '2025.12', '2026.6'];
  const rank = v => ORDER.indexOf(v);
  const ge = (v, x) => rank(v) >= rank(x);
  const isNew = v => ge(v, '2025.12');       // d_<ax> = base D, d_max_<ax> = peak D, new slider formula
  const isLegacy = v => !ge(v, '4.3');       // 4.0–4.2: old setting names, no simplified tuning
  const hasSimplified = v => ge(v, '4.3');
  const hasActual = v => ge(v, '4.2');       // rates_type ACTUAL/KISS/QUICK exist from 4.2

  // Settings Tune ta chèvre uses, with their names before 4.3 (from settings.c of each maintenance branch).
  // Logical names are the 4.3+ ones; null = the setting does not exist on that version.
  const LEGACY = {
    gyro_lpf1_static_hz: 'gyro_lowpass_hz', gyro_lpf2_static_hz: 'gyro_lowpass2_hz',
    gyro_lpf1_dyn_min_hz: 'dyn_lpf_gyro_min_hz', gyro_lpf1_dyn_max_hz: 'dyn_lpf_gyro_max_hz',
    dterm_lpf1_static_hz: 'dterm_lowpass_hz', dterm_lpf2_static_hz: 'dterm_lowpass2_hz',
    dterm_lpf1_dyn_min_hz: 'dyn_lpf_dterm_min_hz', dterm_lpf1_dyn_max_hz: 'dyn_lpf_dterm_max_hz',
    rpm_filter_harmonics: 'gyro_rpm_notch_harmonics', rpm_filter_min_hz: 'gyro_rpm_notch_min', rpm_filter_q: 'gyro_rpm_notch_q',
    dyn_idle_min_rpm: 'idle_min_rpm', feedforward_boost: 'ff_boost',
    d_max_gain: 'd_min_boost_gain', d_max_advance: 'd_min_advance',
    rc_smoothing_auto_factor: 'rc_smoothing_auto_smoothness',
  };
  const REV = Object.fromEntries(Object.entries(LEGACY).map(([a, b]) => [b, a]));
  function cliName(k, v) {
    if (/^simplified_/.test(k)) {
      if (!hasSimplified(v)) return null;
      if (k === 'simplified_dmax_gain' || k === 'simplified_d_max_gain') return isNew(v) ? 'simplified_d_max_gain' : 'simplified_dmax_gain';
      return k;
    }
    if (/^d_max_(roll|pitch|yaw)$/.test(k) && !isNew(v)) return null;
    if (k === 'rpm_filter_weights' && !ge(v, '4.5')) return null;
    if (k === 'vbat_sag_compensation' && !ge(v, '4.2')) return null;
    if ((k === 'dyn_idle_min_rpm' || k === 'feedforward_boost') && v === '4.0') return null;
    if (k === 'dyn_notch_max_hz' && !ge(v, '4.2')) return null;
    if (k === 'dshot_edt' && !ge(v, '4.4')) return null;
    if (k === 'dshot_idle_value' && isNew(v)) return 'motor_idle';
    if (isLegacy(v)) {
      if (/^(dyn_notch_count|feedforward_jitter_factor|feedforward_averaging|rc_smoothing|blackbox_sample_rate)$/.test(k)) return null;
      return LEGACY[k] || k;
    }
    if (/^(dyn_notch_width_percent|dyn_notch_range|rc_smoothing_type)$/.test(k)) return null;
    return k;
  }
  // [min, max] of a logical setting on a version (settings.c ranges, macros resolved)
  function range(k, v) {
    const L = isLegacy(v);
    if (/^[pid]_(roll|pitch|yaw)$/.test(k)) return [0, L ? 200 : 250];
    if (/^d_min_(roll|pitch|yaw)$/.test(k)) return [0, L ? 100 : 250];
    if (/^d_max_(roll|pitch|yaw)$/.test(k)) return [0, 250];
    if (/^f_(roll|pitch|yaw)$/.test(k)) return [0, L ? 2000 : 1000];
    if (/^simplified_(gyro|dterm)_filter_multiplier$/.test(k)) return [10, 200];
    if (/^simplified_.*(multiplier|gain)$/.test(k)) return [0, 200];
    if (/_rc_rate$/.test(k)) return [1, 255];
    if (/_srate$/.test(k)) return [0, 255];
    if (/_expo$/.test(k)) return [0, 100];
    if (/^(gyro|dterm)_lpf/.test(k)) return [0, 1000];
    const R = {
      anti_gravity_gain: ge(v, '4.4') ? [0, 250] : [1000, 30000],
      dyn_notch_min_hz: v === '4.0' || v === '4.1' ? [60, 1000] : v === '4.2' ? [60, 250] : [20, 250],
      dyn_notch_max_hz: [200, 1000], dyn_notch_q: [1, 1000], dyn_notch_count: [0, 5], dyn_notch_width_percent: [0, 20],
      rpm_filter_harmonics: [0, 3], rpm_filter_min_hz: L ? [50, 200] : [30, 200], rpm_filter_q: v === '4.0' || v === '4.1' ? [1, 3000] : [250, 3000],
      dyn_idle_min_rpm: L ? [0, 100] : [0, 200], iterm_relax_cutoff: v === '4.0' || v === '4.1' ? [1, 100] : [1, 50],
      thrust_linear: L ? [0, 100] : [0, 150], vbat_sag_compensation: [0, 150], feedforward_boost: [0, 50],
      rc_smoothing_auto_factor: L ? [0, 50] : [0, 250], d_max_gain: [0, 100], d_max_advance: [0, 200], motor_poles: [4, 255],
      tpa_rate: [0, 100], motor_output_limit: [1, 100], dshot_idle_value: [0, 2000],
    };
    return R[k] || null;
  }
  // Scale changes between the logical value and the value written on that version
  const toCli = (k, x, v) => k === 'rc_smoothing_auto_factor' && isLegacy(v) && x !== '' && isFinite(+x) ? Math.round(+x / 3) : x;
  const fromCli = (k, x, v) => k === 'rc_smoothing_auto_factor' && isLegacy(v) && x !== '' && isFinite(+x) ? +x * 3 : x;

  // Defaults (from each version's source: flight/pid.c, sensors/gyro.c, rpm_filter.c, controlrate_profile.c, rx.c), logical names
  function defaults(v) {
    const d = {
      p_roll: 45, i_roll: 80, f_roll: 120, p_pitch: 47, i_pitch: 84, f_pitch: 125, p_yaw: 45, i_yaw: 80, f_yaw: 120,
      simplified_pids_mode: 'RPY', simplified_master_multiplier: 100, simplified_pi_gain: 100, simplified_i_gain: 100, simplified_d_gain: 100,
      simplified_feedforward_gain: 100, simplified_pitch_d_gain: 100, simplified_pitch_pi_gain: 100,
      simplified_gyro_filter: 'ON', simplified_gyro_filter_multiplier: 100, simplified_dterm_filter: 'ON', simplified_dterm_filter_multiplier: 100,
      gyro_lpf1_static_hz: 250, gyro_lpf1_dyn_min_hz: 250, gyro_lpf1_dyn_max_hz: 500, gyro_lpf2_static_hz: 500,
      dterm_lpf1_static_hz: 75, dterm_lpf1_dyn_min_hz: 75, dterm_lpf1_dyn_max_hz: 150, dterm_lpf2_static_hz: 150,
      dyn_notch_count: 3, dyn_notch_q: 300, dyn_notch_min_hz: v === '4.3' ? 150 : 100, dyn_notch_max_hz: 600,
      rpm_filter_harmonics: 3, rpm_filter_q: 500, rpm_filter_min_hz: 100,
      dshot_bidir: 'OFF', dshot_idle_value: 550, motor_poles: 14, motor_pwm_protocol: 'DSHOT600', pid_process_denom: 1, gyro_hardware_lpf: 'NORMAL',
      tpa_rate: 65, tpa_breakpoint: 1350, tpa_mode: 'D',
      anti_gravity_gain: v === '4.3' ? 3500 : 80, iterm_relax: 'RP', iterm_relax_type: 'SETPOINT', iterm_relax_cutoff: 15,
      feedforward_boost: 15, feedforward_jitter_factor: 7, feedforward_averaging: isNew(v) ? '2_POINT' : 'OFF', dyn_idle_min_rpm: 0, thrust_linear: 0, vbat_sag_compensation: 0,
      rates_type: 'ACTUAL', roll_rc_rate: 7, pitch_rc_rate: 7, yaw_rc_rate: 7, roll_expo: 0, pitch_expo: 0, yaw_expo: 0, roll_srate: 67, pitch_srate: 67, yaw_srate: 67,
      rc_smoothing: 'ON', rc_smoothing_auto_factor: 30, motor_output_limit: 100,
      d_max_gain: 37, d_max_advance: 20,
    };
    if (ge(v, '4.5')) d.rpm_filter_weights = '100,100,100';
    if (ge(v, '4.4')) d.dshot_edt = 'OFF';
    if (isNew(v)) Object.assign(d, { d_roll: 30, d_pitch: 34, d_yaw: 0, d_max_roll: 40, d_max_pitch: 46, d_max_yaw: 0, simplified_d_max_gain: 100 });
    else Object.assign(d, { d_roll: 40, d_pitch: 46, d_yaw: 0, d_min_roll: 30, d_min_pitch: 34, d_min_yaw: 0, simplified_dmax_gain: 100 });
    if (v === '2026.6') Object.assign(d, { d_max_gain: 0, d_max_advance: 35 });
    if (isLegacy(v)) {
      for (const k of Object.keys(d)) if (/^simplified_/.test(k)) delete d[k];
      delete d.dyn_notch_count; delete d.feedforward_jitter_factor; delete d.feedforward_averaging; delete d.rc_smoothing;
      Object.assign(d, {
        simplified_pids_mode: 'OFF', simplified_gyro_filter: 'OFF', simplified_dterm_filter: 'OFF',
        rates_type: 'BETAFLIGHT', roll_rc_rate: 100, pitch_rc_rate: 100, yaw_rc_rate: 100, roll_srate: 70, pitch_srate: 70, yaw_srate: 70,
        rpm_filter_harmonics: 3, rpm_filter_min_hz: 100, rpm_filter_q: 500, dyn_notch_width_percent: 8, dyn_notch_q: 120, dyn_notch_min_hz: 150,
        rc_smoothing_auto_factor: 30, // smoothness 10 on these versions (stored here ×3)
      });
      if (v === '4.0') Object.assign(d, {
        p_roll: 42, i_roll: 60, d_roll: 35, f_roll: 70, p_pitch: 46, i_pitch: 70, d_pitch: 38, f_pitch: 75, p_yaw: 35, i_yaw: 100, d_yaw: 0, f_yaw: 0,
        d_min_roll: 20, d_min_pitch: 22, d_min_yaw: 0, d_max_gain: 27, d_max_advance: 20,
        gyro_lpf1_static_hz: 150, gyro_lpf1_dyn_min_hz: 150, gyro_lpf1_dyn_max_hz: 450, gyro_lpf2_static_hz: 150,
        dterm_lpf1_static_hz: 150, dterm_lpf1_dyn_min_hz: 150, dterm_lpf1_dyn_max_hz: 250, dterm_lpf2_static_hz: 100,
        dyn_notch_range: 'AUTO', anti_gravity_gain: 5000, iterm_relax_cutoff: 20, tpa_rate: 50, tpa_breakpoint: 1500,
      });
      else Object.assign(d, {
        p_roll: 42, i_roll: 85, d_roll: 35, f_roll: 90, p_pitch: 46, i_pitch: 90, d_pitch: 38, f_pitch: 95, p_yaw: v === '4.1' ? 30 : 45, i_yaw: 90, d_yaw: 0, f_yaw: 90,
        d_min_roll: v === '4.1' ? 20 : 23, d_min_pitch: v === '4.1' ? 22 : 25, d_min_yaw: 0, d_max_gain: v === '4.1' ? 27 : 37, d_max_advance: 20,
        gyro_lpf1_static_hz: 200, gyro_lpf1_dyn_min_hz: 200, gyro_lpf1_dyn_max_hz: 500, gyro_lpf2_static_hz: 250,
        dterm_lpf1_static_hz: 150, dterm_lpf1_dyn_min_hz: 70, dterm_lpf1_dyn_max_hz: 170, dterm_lpf2_static_hz: 150,
        anti_gravity_gain: v === '4.1' ? 5000 : 3500, iterm_relax_cutoff: v === '4.1' ? 20 : 15,
        tpa_rate: 65, tpa_breakpoint: v === '4.1' ? 1250 : 1350,
      });
      if (v === '4.1') d.dyn_notch_range = 'MEDIUM';
      if (v === '4.2') d.dyn_notch_max_hz = 600; else delete d.dyn_notch_max_hz;
      if (v === '4.0') { delete d.dyn_idle_min_rpm; delete d.feedforward_boost; }
      if (!ge(v, '4.2')) delete d.vbat_sag_compensation;
    }
    return d;
  }
  // Canonical D names: base D and peak D for an axis
  const dKeys = (v, ax) => isNew(v) ? { base: `d_${ax}`, peak: `d_max_${ax}` } : { base: `d_min_${ax}`, peak: `d_${ax}` };
  const dmaxSlider = v => isNew(v) ? 'simplified_d_max_gain' : 'simplified_dmax_gain';

  // Logical change list -> names, scales and limits of the version; drops what the version lacks
  function adapt(changes, v) {
    const out = [], dropped = [];
    for (const c of changes) {
      const key = cliName(c.key, v);
      if (!key) { dropped.push(c.key); continue; }
      let to = toCli(c.key, c.to, v);
      const r = range(c.key, v);
      if (r && to !== '' && isFinite(+to)) to = Math.max(r[0], Math.min(r[1], Math.round(+to)));
      const from = c.from === undefined ? c.from : toCli(c.key, c.from, v);
      if (String(from) === String(to)) continue;
      out.push({ ...c, key, from, to, logical: c.key });
    }
    return { changes: out, dropped };
  }

  const PROFILE_KEYS = /^(p_|i_|d_|f_|d_min|d_max|simplified_(pids_mode|master|pi_|i_gain|d_gain|feedforward|pitch|dmax|d_max|dterm)|dterm_|dyn_lpf_dterm|anti_gravity|iterm_|feedforward_|dyn_idle|idle_min_rpm|thrust_linear|tpa_|motor_output_limit|throttle_boost|vbat_sag|pid_at_min|level_|horizon|angle_|acro_trainer|abs_control|use_integrated|launch_|crash_|pidsum|yaw_lowpass|integrated_yaw|ff_|d_min_|tpa)/;
  function section(key, v) {
    if (/^tpa_/.test(key)) return ge(v, '4.4') ? 'profile' : 'rate';
    if (key === 'thrust_linear' && isLegacy(v)) return 'master';
    if (/^(roll_|pitch_|yaw_)(rc_rate|expo|srate|rate_limit)$/.test(key) || key === 'rates_type' || /^thr_(mid|expo)$/.test(key)) return 'rate';
    if (/^(simplified_gyro|gyro_|dyn_notch|dyn_lpf_gyro|rpm_filter|dshot|motor_poles|motor_pwm|motor_idle|rc_smoothing|blackbox|debug_mode|pid_process_denom)/.test(key)) return 'master';
    if (PROFILE_KEYS.test(key)) return 'profile';
    return 'master';
  }

  function parse(text) {
    const lines = text.replace(/\r/g, '').split('\n');
    const res = { master: {}, profiles: {}, rates: {}, activeProfile: 0, activeRate: 0, seenProfiles: [], version: null, board: '', craft: '', features: [], isDump: /^# dump/m.test(text), lines, otherFw: (/^#\s*(INAV|EmuFlight|Cleanflight|Rotorflight|Butterflight|Ardupilot)\b/im.exec(text) || [])[1] || null };
    let sec = 'master', pi = 0, ri = 0;
    for (const raw of lines) {
      const l = raw.trim();
      let m;
      if ((m = /^#\s*Betaflight\s*\/\s*(\S+)\s*\(([^)]*)\)\s*([0-9.]+)/i.exec(l))) { res.version = m[3]; res.target = m[1]; }
      if ((m = /^board_name\s+(\S+)/.exec(l))) res.board = m[1];
      if ((m = /^profile\s+(\d+)/.exec(l))) { sec = 'profile'; pi = +m[1]; res.activeProfile = pi; if (!res.seenProfiles.includes(pi)) res.seenProfiles.push(pi); continue; }
      if ((m = /^rateprofile\s+(\d+)/.exec(l))) { sec = 'rate'; ri = +m[1]; res.activeRate = ri; continue; }
      if (/^#\s*master/.test(l)) { sec = 'master'; continue; }
      if ((m = /^feature\s+(-?)(\S+)/.exec(l))) res.features.push((m[1] ? '-' : '') + m[2]);
      if ((m = /^set\s+(\S+)\s*=\s*(.*)$/.exec(l))) {
        const k = m[1], v = m[2].trim();
        const tgt = sec === 'profile' ? (res.profiles[pi] = res.profiles[pi] || {}) : sec === 'rate' ? (res.rates[ri] = res.rates[ri] || {}) : res.master;
        tgt[k] = v;
        if (k === 'craft_name' || k === 'name') res.craft = v;
      }
    }
    return res;
  }
  // Version id from a version string ("4.5.1" -> "4.5", "2025.12.1" -> "2025.12", "2026.6.3" -> "2026.6")
  function versionId(s) {
    const m = /(\d+)\.(\d+)/.exec(s || ''); if (!m) return null;
    const a = +m[1], b = +m[2];
    if (a === 2025 && b === 12) return '2025.12';
    if (a === 2026 && b === 6) return '2026.6';
    return a === 4 && b <= 5 ? `4.${b}` : null;
  }
  // Closest supported naming for any version string, with a flag when it is not one Tune ta chèvre knows
  function versionNear(s) {
    const id = versionId(s); if (id) return { id, exact: true };
    const m = /(\d+)\.(\d+)/.exec(s || ''); if (!m) return null;
    const a = +m[1], b = +m[2];
    if (a > 2026 || (a === 2026 && b > 6)) return { id: '2026.6', exact: false };
    if (a >= 2025 || (a === 4 && b > 5)) return { id: '2025.12', exact: false };
    return { id: '4.0', exact: false };
  }
  // Effective settings (active profile + defaults), in logical names
  function effective(p, v) {
    const d = defaults(v), out = { ...d };
    const pr = p.profiles[p.activeProfile] || {}, rr = p.rates[p.activeRate] || {};
    const legacy = isLegacy(v);
    for (const src of [p.master, pr, rr]) for (const k0 in src) {
      let k = k0;
      if (legacy && REV[k0]) k = REV[k0];
      else if (!isNew(v) && k0 === 'd_min_boost_gain') k = 'd_max_gain';
      else if (k0 === 'motor_idle') k = 'dshot_idle_value';
      const raw = src[k0], val = isNaN(+raw) || raw === '' ? raw : +raw;
      out[k] = fromCli(k, val, v);
    }
    return out;
  }

  // Same proposal, aimed at another PID profile (0-based). The tune was computed on top of the active profile, so the
  // target must become "active profile + changes": its own differing values are replaced too, or two tunes would be mixed.
  // cur: logical settings of the active profile (effective() or the log header).
  // Returns the parsed config and change list to give to changesText/applyToFile, plus target settings that could not be reset.
  const KEEP = /^(profile_name|auto_profile_cell_count)$/; // identity of the target profile, not part of a tune
  function retarget(changes, p, v, cur, n) {
    const from = p ? p.activeProfile : 0;
    if (n === from) return { p, changes, unknown: [] };
    const base = p || { profiles: {}, activeRate: 0, seenProfiles: [] };
    const src = base.profiles[from] || {}, dst = base.profiles[n] || {}, known = base.seenProfiles.includes(n);
    const named = o => { const r = {}; for (const k of Object.keys(defaults(v))) { const c = cliName(k, v); if (c && o[k] !== undefined && section(c, v) === 'profile') r[c] = toCli(k, o[k], v); } return r; };
    const def = named(defaults(v)), want = {}, unknown = [];
    if (known) { for (const k in dst) if (!(k in src) && !KEEP.test(k)) { if (k in def) want[k] = def[k]; else unknown.push(k); } }
    else Object.assign(want, named(cur)); // target content unknown: write every tuning setting
    for (const k in src) if (!KEEP.test(k)) want[k] = src[k];
    const rest = [];
    for (const c of changes) if (section(c.key, v) === 'profile') want[c.key] = c.to; else rest.push(c);
    const list = [];
    for (const k in want) {
      const now = k in dst ? dst[k] : known ? def[k] : undefined;
      if (now === undefined || String(now) !== String(want[k])) list.push({ key: k, from: now, to: want[k], sec: 'profile' });
    }
    return { p: { ...base, activeProfile: n }, changes: [...rest, ...list], unknown: unknown.filter(k => !(k in want)) };
  }

  // Build a change list into CLI text
  function changesText(changes, p, v, meta) {
    const by = { master: [], profile: [], rate: [] };
    for (const c of changes) by[c.sec || section(c.key, v)].push(c);
    const L = [];
    L.push(`# Tune ta chèvre — réglages proposés pour ${meta.versionLabel}`);
    L.push(`# ${meta.date} — ${meta.summary}`);
    if (meta.profileNote) L.push(`# ${meta.profileNote}`);
    L.push('# Coller dans l\'onglet CLI de Betaflight Configurator, puis Entrée.');
    L.push('');
    L.push('batch start');
    L.push('');
    if (by.master.length) { L.push('# master'); by.master.forEach(c => L.push(`set ${c.key} = ${c.to}`)); L.push(''); }
    if (by.profile.length) { L.push(`profile ${p ? p.activeProfile : 0}`); L.push(''); L.push(`# profile ${p ? p.activeProfile : 0}`); by.profile.forEach(c => L.push(`set ${c.key} = ${c.to}`)); L.push(''); }
    if (by.rate.length) { L.push(`rateprofile ${p ? p.activeRate : 0}`); L.push(''); L.push(`# rateprofile ${p ? p.activeRate : 0}`); by.rate.forEach(c => L.push(`set ${c.key} = ${c.to}`)); L.push(''); }
    L.push('batch end');
    L.push('');
    L.push('save');
    return L.join('\n') + '\n';
  }

  // The same change list as bare commands, for a direct injection. Always selects the PID profile, so the drone ends on it.
  function commands(changes, p, v) {
    const by = { master: [], profile: [], rate: [] };
    for (const c of changes) by[c.sec || section(c.key, v)].push(`set ${c.key} = ${c.to}`);
    return [...by.master, `profile ${p.activeProfile}`, ...by.profile, ...(by.rate.length ? [`rateprofile ${p.activeRate}`, ...by.rate] : [])];
  }

  // Where to add lines at the end of a file: before "batch end" or "save", since nothing after "save" is read
  const endOf = lines => { const at = lines.findIndex(l => /^(batch end|save)\s*$/.test(l.trim())); return at < 0 ? lines.length : at; };
  // Apply changes to the user's original file, keeping everything else intact
  function applyToFile(p, changes, v) {
    const lines = p.lines.slice();
    // Locate section ranges
    const ranges = { master: null, profile: null, rate: null };
    let cur = 'master', start = 0, pi = -1, ri = -1;
    const marks = [];
    lines.forEach((raw, i) => {
      const l = raw.trim(); let m;
      if ((m = /^profile\s+(\d+)/.exec(l))) marks.push({ i, type: 'profile', n: +m[1] });
      else if ((m = /^rateprofile\s+(\d+)/.exec(l))) marks.push({ i, type: 'rate', n: +m[1] });
      else if (/^#\s*master/.test(l)) marks.push({ i, type: 'master' });
      else if (/^#\s*(restore|end the command batch)/.test(l) || /^batch end/.test(l) || /^save$/.test(l)) marks.push({ i, type: 'end' });
    });
    marks.push({ i: lines.length, type: 'end' });
    const want = { master: { type: 'master' }, profile: { type: 'profile', n: p.activeProfile }, rate: { type: 'rate', n: p.activeRate } };
    for (const s in want) {
      // pick the block with most "set" lines for this section (dump repeats headers)
      let best = null, bestSets = -1;
      for (let k = 0; k < marks.length - 1; k++) {
        const mk = marks[k];
        if (mk.type !== want[s].type || (mk.n !== undefined && mk.n !== want[s].n)) continue;
        const a = mk.i, b = marks[k + 1].i;
        let sets = 0; for (let j = a; j < b; j++) if (/^set\s/.test(lines[j].trim())) sets++;
        if (sets > bestSets) { bestSets = sets; best = [a, b]; }
      }
      ranges[s] = best;
    }
    const inserts = { master: [], profile: [], rate: [] };
    for (const c of changes) {
      const s = c.sec || section(c.key, v), r = ranges[s];
      let done = false;
      if (r) for (let j = r[0]; j < r[1]; j++) {
        const m = /^set\s+(\S+)\s*=/.exec(lines[j].trim());
        if (m && m[1] === c.key) { lines[j] = `set ${c.key} = ${c.to}`; done = true; break; }
      }
      if (!done) inserts[s].push(`set ${c.key} = ${c.to}`);
    }
    // Insert new lines (from the bottom up so indexes stay valid)
    const order = Object.keys(inserts).filter(s => inserts[s].length).sort((a, b) => (ranges[b] ? ranges[b][1] : 1e9) - (ranges[a] ? ranges[a][1] : 1e9));
    const tail = [];
    for (const s of order) {
      const r = ranges[s];
      if (r) {
        let at = r[1]; while (at > r[0] && lines[at - 1].trim() === '') at--;
        lines.splice(at, 0, ...inserts[s]);
      } else {
        tail.push('', s === 'master' ? '# master' : s === 'profile' ? `profile ${p.activeProfile}` : `rateprofile ${p.activeRate}`, ...inserts[s]);
      }
    }
    let out = lines;
    if (tail.length) {
      out.splice(endOf(out), 0, ...tail);
    }
    // The file must leave the drone on the profile that received the tune ("restore original profile selection" at the end of a diff)
    if (p.seenProfiles.length && parse(out.join('\n')).activeProfile !== p.activeProfile) {
      let at = out.length - 1; while (!/^profile\s+\d+/.test(out[at].trim())) at--;
      let c = at - 1; while (c > 0 && out[c].trim() === '') c--;
      if (/^#\s*restore/.test(out[c].trim())) out[at] = `profile ${p.activeProfile}`;
      else out.splice(endOf(out), 0, '', `profile ${p.activeProfile}`);
    }
    while (out.length && out[out.length - 1].trim() === '') out.pop();
    if (!out.some(l => l.trim() === 'save')) out.push('', 'save');
    return out.join('\n') + '\n';
  }

  // How far the gyro lowpass cutoffs may be raised after one flight: back to Betaflight's own values when they are heavier than stock,
  // otherwise 10 % at most, never above 700 Hz nor above what the log can show (half its rate: the noise let through could not be seen).
  function gyroRoom(s, fsLog) {
    const [now, stock] = +s.gyro_lpf2_static_hz ? [+s.gyro_lpf2_static_hz, 500] : +s.gyro_lpf1_dyn_max_hz && +s.gyro_lpf1_dyn_min_hz ? [+s.gyro_lpf1_dyn_max_hz, 500] : +s.gyro_lpf1_static_hz ? [+s.gyro_lpf1_static_hz, 250] : [0, 0];
    if (!now) return 1;
    if (now < stock) return stock / now;
    return Math.max(1, Math.min(1.1, Math.min(stock * 1.4, (fsLog || 1000) / 2) / now));
  }
  // Tiny whoops spin small props fast: their gyro and D-term read about twice as noisy as a 5″ in perfect health (18 real whoop flights:
  // D-term noise 9.6 in the median against 2.7), without heating the motors. Every noise limit is multiplied by these factors.
  const noiseScale = cls => cls === 'whoop' ? { g: 1.4, d: 2, m: 1.6 } : { g: 1, d: 1, m: 1 };
  return { gyroRoom, noiseScale, VERSIONS, ORDER, ge, isNew, isLegacy, hasSimplified, hasActual, cliName, range, adapt, defaults, dKeys, dmaxSlider, parse, versionId, versionNear, effective, section, retarget, changesText, commands, applyToFile };
})();
if (typeof module !== 'undefined') module.exports = CLI;
