// ESC firmware knowledge: what each firmware can do, its settings and safe values for the measured quad.
// Sources (checked Dec 2026): BLHeli_S manual Rev16.x and BLHeli_32 manual Rev32.x (bitdump/BLHeli),
// Bluejay source (bird-sanctuary/bluejay: Bluejay.asm, BluejaySettings.asm) and wiki (Settings, Setup, FAQ,
// Release binaries), AM32 source (am32-firmware/AM32: eeprom.h, main.c) and release notes,
// esc-configurator settings definitions (stylesuxx/esc-configurator), Betaflight settings.c per version.
const ESC = (() => {
  const FW = {
    blheli_s: {
      label: 'BLHeli_S', versions: ['16.7', '16.6', '16.5', '16.4 ou plus ancienne'], tool: 'ESC Configurator (esc-configurator.com) ou BLHeliSuite',
      dshot: [150, 300, 600], bidir: false,
    },
    bluejay: {
      label: 'Bluejay', versions: ['0.21', '0.20', '0.19', '0.18', '0.17 ou plus ancienne'], tool: 'ESC Configurator (esc-configurator.com)',
      dshot: [300, 600], bidir: true,
    },
    blheli_32: {
      label: 'BLHeli_32', versions: ['32.10', '32.9', '32.8', '32.7', '32.6 ou plus ancienne'], tool: 'BLHeliSuite32 ou BLHeli_32 Configurator',
      dshot: [150, 300, 600, 1200], bidir: true,
    },
    am32: {
      label: 'AM32', versions: ['2.21', '2.20', '2.19', '2.18', '2.17', '2.16', '2.15 ou plus ancienne'], tool: 'AM32 Configurator (am32.ca) ou ESC Configurator',
      dshot: [300, 600], bidir: true,
    },
    other: { label: 'Autre firmware', versions: [], tool: 'le configurateur de votre ESC', dshot: [300, 600], bidir: null },
  };
  const MCU = { L: { label: 'EFM8BB1 (BB1) à 24 MHz', mhz: 24 }, H: { label: 'EFM8BB21 (BB2) à 48 MHz', mhz: 48 }, X: { label: 'EFM8BB51 (BB51) à 48 MHz', mhz: 48 } };
  const vnum = s => { const m = /(\d+)\.(\d+)/.exec(s || ''); return m ? +m[1] + +m[2] / 1000 : null; };
  const vge = (fw, x) => { const a = vnum(fw.version); return a != null && a >= vnum(x); };
  const old = fw => /ancienne/.test(fw.version || '');
  const f1 = x => (Math.round(x * 10) / 10).toLocaleString('fr-FR');

  // BLHeli_S / Bluejay target names: {layout}_{MCU}_{deadtime}, e.g. J-H-40, Q_H_25, O_X_5, "A_L_10_REV16_0"
  function parseTarget(s) {
    const m = /(?:^|[^A-Z0-9])([A-Z]{1,2})\s*[-_ ]\s*([LHX])\s*[-_ ]\s*(\d{1,2})(?!\d)/i.exec(' ' + String(s || '').trim());
    if (!m) return null;
    const mcu = m[2].toUpperCase(), dt = +m[3];
    return { layout: m[1].toUpperCase(), mcu, mcuLabel: MCU[mcu].label, mhz: MCU[mcu].mhz, dt, dtNs: Math.round(dt * 20.4), code: `${m[1].toUpperCase()}-${mcu}-${dt}` };
  }

  // Firmware family from free text (manual field, photo, a spec sheet)
  function family(s) {
    const t = String(s || '').toLowerCase().replace(/[\s-]+/g, '_');
    if (/bluejay/.test(t)) return 'bluejay';
    if (/am_?32/.test(t)) return 'am32';
    if (/blheli_?32|bl_?32\b|^bl32|blheli32/.test(t)) return 'blheli_32';
    if (/blheli_?s|blhelis/.test(t)) return 'blheli_s';
    return t ? 'other' : null;
  }

  // Merge what the user typed with what was read on the ESC screenshot. Typed values win.
  function normalize(cfg, photo) {
    cfg = cfg || {}; photo = photo && !photo.error ? photo : null;
    let id = cfg.fw && cfg.fw !== 'auto' ? cfg.fw : photo ? family(photo.firmware) : null;
    if (!id) return null;
    const fw = { id, ...FW[id], src: cfg.fw && cfg.fw !== 'auto' ? 'saisi' : 'photo' };
    fw.version = cfg.version || (photo && photo.version ? (/(\d+\.\d+)/.exec(photo.version) || [])[1] || null : null);
    if (fw.version && FW[id].versions.length && !FW[id].versions.includes(fw.version)) {
      const n = vnum(fw.version), known = FW[id].versions.filter(x => !/ancienne/.test(x));
      if (n != null && known.length && n < vnum(known[known.length - 1])) fw.version = FW[id].versions[FW[id].versions.length - 1];
    }
    fw.target = (id === 'blheli_s' || id === 'bluejay') ? parseTarget(cfg.target) || parseTarget(photo && photo.target) || parseTarget(photo && photo.esc_name) || parseTarget(photo && JSON.stringify(photo.other_settings || '')) : null;
    fw.pwm = cfg.pwm ? +cfg.pwm || cfg.pwm : photo && photo.pwm_frequency_khz ? +photo.pwm_frequency_khz : null;
    fw.amps = +cfg.amps || null;
    fw.photo = photo;
    return fw;
  }

  // Bluejay "Recommended settings" (wiki Setup page): min/max startup power and motor idle (%)
  const BJ_LOW_V = [
    { st: '0802', kv: 19500, dt: 5, min: 1080, max: 1120, idle: 9 },
    { st: '1102', kv: 22000, dt: 5, min: 1020, max: 1040, idle: 8 },
    { st: '0702', kv: 28500, dt: 5, min: 1040, max: 1060, idle: 8 },
    { st: '0702', kv: 32500, dt: 10, min: 1050, max: 1070, idle: 8 },
    { st: '0603', kv: 17000, dt: 20, min: 1090, max: 1150, idle: 10 },
  ];
  function bluejayStartup(H, t) {
    const cells = H.cells;
    if (cells >= 4) return { min: 1010, max: 1020, idle: 5.5, src: 'tableau Bluejay « 4S and above »' };
    if (cells === 3) return { min: 1020, max: 1040, idle: 5.5, src: 'tableau Bluejay « 3S »' };
    if (!cells) return null;
    if (t && t.dt >= 50) return { min: 1125, max: 1200, idle: 16, src: `tableau Bluejay « deadtime ≥ 50 » (votre ESC : ${t.dt})`, high: true };
    // ≤ 2S, deadtime < 30: closest tested quad (same deadtime band first, then stator and KV)
    const dt = t ? t.dt : 5, sd = H.stator ? +String(H.stator).slice(0, 2) : null;
    let best = null, bs = 1e9;
    for (const r of BJ_LOW_V) {
      const s = Math.abs(r.dt - dt) * 3 + (sd ? Math.abs(+r.st.slice(0, 2) - sd) * 4 : 0) + (H.kv ? Math.abs(r.kv - H.kv) / 2000 : 0);
      if (s < bs) { bs = s; best = r; }
    }
    return { ...best, src: `tableau Bluejay 1S/2S, quad testé le plus proche : ${best.st} ${best.kv} KV, deadtime ${best.dt}` };
  }

  // Motor stall / desync events measured in the log (needs eRPM)
  const desyncText = A => A && A.desync && A.desync.count ? `${A.desync.count} chute${A.desync.count > 1 ? 's' : ''} brutale${A.desync.count > 1 ? 's' : ''} de régime moteur mesurée${A.desync.count > 1 ? 's' : ''} dans le log (moteur ${[...new Set(A.desync.events.map(e => e.m + 1))].join(', ')}, à ${A.desync.events.slice(0, 3).map(e => f1(e.t) + ' s').join(', ')})` : '';

  // PID loop rate from the log header (looptime = gyro period in µs, pid_process_denom)
  const pidHzOf = (hdr, cur) => {
    if (hdr && hdr.looptime) return Math.round(1e6 / (hdr.looptime * (hdr.pidDenom || 1)));
    return null;
  };
  const DSHOT = { DSHOT150: 150, DSHOT300: 300, DSHOT600: 600, DSHOT1200: 1200 };

  // Main advisor. Returns ESC-side settings to set in the ESC configurator, Betaflight changes, warnings.
  function advise({ fw, H, A, cur, v, style, hdr, hasCli }) {
    const rows = [], warn = [], info = [], bf = [];
    if (!fw) return null;
    const id = fw.id, t = fw.target, P = fw.photo || {};
    const big = H.prop >= 6 || H.cls === 's7' || H.cls === 's10', micro = H.cls === 'whoop' || H.cls === 's3';
    const hv = H.cells >= 6;
    const ds = A && A.desync && A.desync.count > 0;
    const bidirLog = !!(A && A.hasRpm), bidirCli = String(cur.dshot_bidir).toUpperCase() === 'ON';
    const pidHz = pidHzOf(hdr, cur);
    const row = (name, to, why, o = {}) => rows.push({ name, to, why, cur: o.cur ?? null, lvl: o.lvl || 'set' });
    const ident = [['Firmware', `${fw.label}${fw.version ? ' ' + fw.version : ''}`], ['Où régler', fw.tool]];
    if (t) ident.push(['Cible', `${t.code} : layout ${t.layout}, ${t.mcuLabel}, temps mort ${t.dt} (${t.dtNs} ns)`]);
    if (fw.amps) ident.push(['Courant max par ESC', `${fw.amps} A (donnée constructeur)`]);

    // ---------- Consistency of the declared firmware with the log
    if (id === 'blheli_s' && bidirLog) warn.push('Le log contient l’eRPM des moteurs : un BLHeli_S d’origine (16.x) ne sait pas l’envoyer. Vos ESC tournent probablement sous Bluejay ou JESC : vérifiez dans ESC Configurator, sinon les réglages proposés ici ne correspondent pas.');
    if (fw.bidir && !bidirLog && bidirCli && A) warn.push('dshot_bidir est à ON mais le log ne contient pas d’eRPM : la télémétrie ne revient pas des ESC (version trop ancienne, ou eRPM non enregistré dans le Blackbox).');
    if (id === 'blheli_32' && (old(fw) || (fw.version && !vge(fw, '32.7')))) warn.push('BLHeli_32 avant 32.7 ne gère pas le DShot bidirectionnel : pas de filtre RPM possible.');
    if (id === 'blheli_32') info.push('BLHeli_32 n’est plus développé depuis 2024 : la dernière version est 32.10, et le flashage en ligne a été coupé. Les réglages restent modifiables avec BLHeliSuite32.');
    if (id === 'bluejay' && t && t.mcu === 'L') warn.push('MCU BB1 (cible en « L ») : Bluejay ne le prend plus en charge après 0.18.1 et ne gère pas le DShot600 sur ce MCU. Restez en DShot300.');

    // ---------- Betaflight side: bidirectional DShot
    const fwBidir = id === 'blheli_32' ? !(old(fw) || (fw.version && !vge(fw, '32.7'))) : fw.bidir;
    if (id === 'blheli_s' && bidirCli && !bidirLog) {
      bf.push({ id: 'bidiroff', group: 'Moteurs et ESC', title: 'Couper le DShot bidirectionnel (BLHeli_S d’origine)', on: true,
        why: 'BLHeli_S 16.x ne renvoie pas l’eRPM : avec dshot_bidir à ON, Betaflight attend une télémétrie qui ne vient jamais et le filtre RPM ne fonctionne pas (les moteurs peuvent refuser de s’armer). Pour avoir le filtre RPM, flashez Bluejay (gratuit, même matériel) puis réactivez-le.',
        changes: [{ key: 'dshot_bidir', from: cur.dshot_bidir, to: 'OFF' }] });
    }
    // ---------- Betaflight side: DShot rate vs ESC and PID loop
    if (hasCli) {
      const proto = String(cur.motor_pwm_protocol || '').toUpperCase(), rate = DSHOT[proto] || 0;
      let max = Math.max(...fw.dshot);
      if ((id === 'blheli_s' || id === 'bluejay') && t && t.mcu === 'L') max = 300;
      const bid = bidirCli || bidirLog;
      const need = pidHz ? (bid ? (pidHz > 4000 ? 600 : 300) : (pidHz > 8000 ? 600 : 300)) : 300;
      let to = null, why = '';
      if (!rate && /SHOT|PWM|BRUSHED/.test(proto) && id !== 'other') { to = Math.min(max, Math.max(need, 300)); why = `${proto} n'est pas du DShot${id === 'bluejay' ? ' : Bluejay ne comprend que le DShot' : ''}. Le DShot est numérique, sans calibration, et nécessaire au filtre RPM.`; }
      else if (rate > max) { to = max; why = `${fw.label}${t ? ' sur ' + t.mcuLabel : ''} accepte au plus le DShot${max}. Au-delà, les trames sont mal reçues ou ignorées.`; }
      else if (rate && rate < need && need <= max) { to = need; why = `Boucle PID à ${(pidHz / 1000).toLocaleString('fr-FR')} kHz${bid ? ' avec DShot bidirectionnel' : ''} : le DShot${rate} est trop lent pour envoyer une commande à chaque cycle, il faut le DShot${need}.`; }
      else if (rate && rate < need && need > max) warn.push(`Boucle PID à ${(pidHz / 1000).toLocaleString('fr-FR')} kHz trop rapide pour le DShot${max} de cet ESC${bid ? ' en bidirectionnel' : ''} : passez pid_process_denom pour une boucle à 4 kHz.`);
      if (to) bf.push({ id: 'proto', group: 'Moteurs et ESC', title: `Protocole moteur DShot${to}`, on: true, why, changes: [{ key: 'motor_pwm_protocol', from: cur.motor_pwm_protocol, to: 'DSHOT' + to }] });
      else if (rate === 600 && id === 'blheli_s' && pidHz && pidHz <= 8000 && !bid) info.push('Le manuel BLHeli_S recommande le DShot300 sur les MCU 48 MHz : plus de marge et de robustesse que le DShot600, pour une boucle PID jusqu’à 8 kHz.');
    }
    // ---------- Betaflight side: motor idle for ESCs without current sensing (Bluejay table)
    let bj = null;
    if (id === 'bluejay' || id === 'blheli_s') {
      bj = bluejayStartup(H, t);
      if (bj && hasCli) {
        const curIdle = +cur.dshot_idle_value || 550, tgt = Math.round(bj.idle * 100);
        if (curIdle < tgt) bf.push({ id: 'idleval', group: 'Moteurs et ESC', title: `Ralenti moteur à ${f1(bj.idle)} %`, on: true,
          why: `Sur ${H.cells} S, l’équipe Bluejay donne ${f1(bj.idle)} % de ralenti (${bj.src}). Trop bas, le moteur décroche après avoir démarré ; l’ESC n’a pas de mesure de courant pour s’en protéger.`,
          changes: [{ key: 'dshot_idle_value', from: curIdle, to: tgt }] });
      }
    }
    // ---------- Betaflight side: extended DShot telemetry (temperature, voltage) where the ESC sends it
    const edtOk = (id === 'bluejay' && (vge(fw, '0.19'))) || (id === 'blheli_32' && vge(fw, '32.10'));
    if (edtOk && (bidirCli || bidirLog || fwBidir) && CLI.ge(v, '4.4') && String(cur.dshot_edt || 'OFF').toUpperCase() === 'OFF' && hasCli) {
      bf.push({ id: 'edt', group: 'Moteurs et ESC', title: 'Télémétrie DShot étendue (EDT)', on: true,
        why: `${fw.label} ${fw.version} envoie la température et la tension de chaque ESC dans la télémétrie DShot. Avec dshot_edt à ON, elles s’affichent dans l’OSD et le Blackbox : c’est la seule façon de voir un ESC qui chauffe${id === 'bluejay' ? ', et c’est indispensable avant d’activer la protection thermique de Bluejay' : ''}.`,
        changes: [{ key: 'dshot_edt', from: cur.dshot_edt || 'OFF', to: 'ON' }] });
    }

    // ---------- ESC side, per firmware
    const dsWhy = ds ? ` ${desyncText(A)} : c’est le signe d’une désynchronisation ou d’un blocage moteur.` : '';
    if (id === 'blheli_s') {
      row('Startup Power', '0.50 (défaut)', 'Puissance maximale autorisée au démarrage et à bas régime. Plus bas protège mieux un moteur bloqué ; plus haut aide un gros moteur à basse tension à démarrer. Ne montez pas au-delà sans raison.', { cur: P.rampup_power });
      row('Motor Timing', ds || hv || big ? 'MediumHigh (22,5°)' : 'Medium (15°, défaut)', ds || hv || big ? `Un timing plus haut laisse plus de temps à la démagnétisation et évite les décrochages${hv ? ' en 6S' : big ? ' avec de grandes hélices' : ''}, au prix d’un peu de rendement.${dsWhy}` : 'Le manuel BLHeli_S : « Medium » convient presque toujours. À monter seulement si le moteur bégaie.', { cur: P.motor_timing });
      row('Demag Compensation', ds || hv || big ? 'High' : 'Low (défaut)', ds || hv || big ? `Coupe la puissance avant la commutation quand une démagnétisation longue est détectée : meilleure protection contre les décrochages${dsWhy}` : 'Suffisant pour un usage normal ; passez à High en cas de bégaiement ou de moteur qui s’arrête sur une remise de gaz brutale.', { cur: P.demag_compensation });
      row('Low RPM Power Protect', 'On', 'Limite la puissance à bas régime pour garder la synchronisation. Le désactiver augmente le risque de perte de synchro et de griller moteur ou ESC.', { cur: P.low_rpm_power_protection, lvl: 'keep' });
      row('Temperature Protection', '140 °C (défaut)', 'Réduit la puissance par paliers (75 %, 50 %, 25 %) au-delà du seuil. Laissez-la active.', { lvl: 'keep' });
      row('Brake On Stop', 'Off', 'Utile pour les ailes à hélice repliable, pas pour un multirotor.', { cur: P.brake_on_stop, lvl: 'keep' });
      row('Motor Direction', 'Normal (inversez dans Betaflight si besoin)', 'Le mode bidirectionnel (3D) n’est pas fait pour le vol normal.', { cur: P.motor_direction, lvl: 'keep' });
      row('Fréquence PWM', '24 kHz (fixe)', 'BLHeli_S fonctionne toujours à 24 kHz. Pour choisir 48 kHz et avoir le filtre RPM, il faut flasher Bluejay.', { lvl: 'info' });
      if (t && t.mcu !== 'L') info.push(`Votre ${t.code} peut recevoir Bluejay : DShot bidirectionnel, filtre RPM dans Betaflight, choix du PWM et réglages de démarrage plus fins. Le flashage se fait avec ESC Configurator.`);
    }
    if (id === 'bluejay') {
      const pw = fw.pwm;
      let pwTo, pwWhy;
      if (t && t.dt >= 30) { pwTo = 24; pwWhy = `Temps mort de ${t.dt} : plus il est long, plus il mange la résolution à haute fréquence. La FAQ Bluejay conseille une fréquence plus basse dès 30 en cas de bégaiement, de démarrages ratés ou de désynchronisations.`; }
      else if (micro) { pwTo = 48; pwWhy = 'Sur les petits quads, 48 kHz donne en général les meilleurs temps de vol (FAQ Bluejay). 96 kHz n’apporte presque rien et perd de la résolution.'; }
      else { pwTo = pw === 24 || pw === 48 ? pw : 48; pwWhy = `Sur un ${H.cls === 's5' ? '5″' : 'grand quad'}, 24 ou 48 kHz sont tous deux valables (question de ressenti). ${pw === 96 ? '96 kHz n’apporte presque rien et perd de la résolution : les notes de Bluejay 0.21 le jugent « pratiquement inutile ».' : ''}`; }
      row('Fréquence PWM', `${pwTo} kHz`, pwWhy + (vge(fw, '0.22') ? '' : ' Sur Bluejay jusqu’à 0.21, la fréquence se choisit au flashage (fichier …_24, _48 ou _96).'), { cur: pw ? pw + ' kHz' : null, lvl: pw && pw !== pwTo ? 'set' : pw ? 'keep' : 'set' });
      if (bj) {
        const st = vge(fw, '0.10') || !fw.version;
        row('Minimum Startup Power', `${bj.min}`, `Point de départ ${bj.src}. Procédure Bluejay : armer sans hélices bloquées, baisser de 10 tant que les moteurs démarrent franchement, puis remonter d’un cran. Plus c’est bas, mieux un moteur bloqué est protégé : l’ESC n’a aucune mesure de courant.${bj.high ? ' Valeurs hautes réservées aux ESC à temps mort ≥ 50 en 1S/2S : sur un autre ESC, elles suppriment la protection.' : ''}`, { cur: P.other_settings && (P.other_settings['Minimum Startup Power'] || P.other_settings['Min Startup Power']) });
        if (st) row('Maximum Startup Power', `${bj.max}`, `Plafond de puissance quand le moteur peine à démarrer : au-delà, Bluejay considère le moteur bloqué. ${vge(fw, '0.21') ? '' : 'Avant 0.21, ce plafond était ignoré à cause d’un bug : mettez Bluejay à jour pour que la protection fonctionne. '}Un écart de plus de 10 avec le tableau sur un quad comparable doit faire vérifier soudures, roulements et vis moteur.`, { cur: P.other_settings && (P.other_settings['Maximum Startup Power'] || P.other_settings['Max Startup Power']) });
      }
      row('Rampup Power (RPM Power Protection)', '9 (défaut)', 'Limite la puissance selon la vitesse du moteur pendant les accélérations. Plus bas évite les pics de courant mais réduit l’accélération et la vitesse max. Le défaut convient à presque tous les quads.', { cur: P.rampup_power, lvl: 'keep' });
      row('Motor Timing', ds ? '30° (High)' : '22,5° (MediumHigh, défaut)', ds ? `Plus de timing rend le moteur moins sujet aux désynchronisations, au prix d’un peu de rendement.${dsWhy}` : 'Le défaut de Bluejay. Trop bas : risque de désynchronisation ; trop haut : moins de rendement et plus de chaleur.', { cur: P.motor_timing, lvl: ds ? 'set' : 'keep' });
      row('Demag Compensation', ds || hv || big ? 'High' : 'Low (défaut)', ds || hv || big ? `Coupe la puissance plus franchement pendant la démagnétisation : moins de décrochages${hv ? ' en 6S' : big ? ' avec de grandes hélices' : ''}, un peu moins de puissance max.${dsWhy}` : 'Suffisant sans symptôme de décrochage.', { cur: P.demag_compensation });
      if (vge(fw, '0.19') || !fw.version) {
        row('Power Rating', H.cells === 1 ? '1S (si l’AIO est donné pour 1S seulement)' : '2S+', 'Calibre la mesure de température. « 1S » seulement pour un AIO prévu uniquement pour le 1S ; tous les autres (y compris 1–2S) en 2S+.', { lvl: H.cells === 1 ? 'check' : 'set' });
        row('Temperature Protection', 'Off, puis 120–140 °C après vérification', 'Désactivée par défaut depuis 0.20 car certains AIO ont un capteur mal calibré. Activez dshot_edt, affichez la température ESC dans l’OSD : si elle est cohérente (ambiante + 10 à 20 °C au repos), activez la protection.', { lvl: 'check' });
      } else warn.push('Avant Bluejay 0.19, la protection thermique ne fonctionnait pas du tout. Mettez Bluejay à jour (dernière version stable : 0.21).');
      if (vge(fw, '0.20')) row('EDT Safety Arm', 'Facultatif', 'N’autorise l’armement qu’après l’échange de télémétrie étendue avec Betaflight : empêche de voler avec une télémétrie absente. Nécessite dshot_edt à ON.', { lvl: 'info' });
      row('Brake On Stop', 'Off', 'Pour un multirotor, le freinage à l’arrêt n’apporte rien.', { cur: P.brake_on_stop, lvl: 'keep' });
      row('Motor Direction', 'Normal ou Reversed', vge(fw, '0.20') ? 'Évitez le mode 3D (Forward/Reverse) : les notes de 0.21 signalent des problèmes de performance depuis 0.20.' : 'Le mode 3D n’est pas destiné au vol normal.', { cur: P.motor_direction, lvl: 'keep' });
      if (fw.version && !vge(fw, '0.21')) info.push('L’équipe Bluejay ne suit que la dernière version : 0.21 abaisse les puissances de démarrage par défaut pour les ESC 4–6S et corrige le plafond de démarrage ignoré.');
    }
    if (id === 'blheli_32') {
      const ramp = micro ? 50 : big ? 25 : 30;
      row('Rampup Power', `${ramp} %`, `Puissance maximale à bas régime et au démarrage (3 à 150 %). ${micro ? 'Sur un petit quad, rester à 50 % ou moins.' : '20 à 30 % est la plage courante pour un 3–5″ ; plus bas sur de grandes hélices.'} Une valeur élevée envoie beaucoup de courant dans un moteur bloqué.`, { cur: P.rampup_power });
      const auto = style !== 'race';
      row('Motor Timing', ds ? 'Auto, ou +8° par rapport à l’actuel' : auto ? 'Auto (ou 16°)' : '24°', ds ? `Le timing auto surveille la démagnétisation et ne monte que si nécessaire.${dsWhy}` : auto ? 'En auto, l’ESC garde le timing aussi bas que possible sans souci de démagnétisation : meilleur rendement, moteurs plus froids.' : 'En course, 24° donne un peu plus de punch, au prix de chaleur. Surveillez la température des moteurs.', { cur: P.motor_timing });
      row('Demag Compensation', ds && vge(fw, '32.9') ? 'Very High' : ds || hv || big ? 'High' : 'Low', ds || hv || big ? `Protège des décrochages après une remise de gaz brutale${hv ? ' (6S)' : big ? ' (grandes hélices)' : ''}. Trop haut, la puissance max baisse un peu.${dsWhy}` : 'Suffisant sans symptôme.', { cur: P.demag_compensation });
      let pwm;
      if (style === 'race') pwm = '24 kHz fixe';
      else if (style === 'lr' || big) pwm = vge(fw, '32.9') ? 'Low 24 kHz, High « By RPM »' : '24 kHz';
      else if (micro) pwm = '48 kHz';
      else pwm = vge(fw, '32.8') ? '24 à 48 kHz (variable)' : '48 kHz';
      row('PWM Frequency', pwm, `Bas : meilleur freinage actif et rendement. Haut : moteur plus doux. La plage disponible est fixée par le fabricant de l’ESC.${vge(fw, '32.9') ? ' « By RPM » (32.9+) suit la vitesse du moteur plutôt que les gaz.' : ''}`, { cur: P.pwm_frequency_khz ? P.pwm_frequency_khz + ' kHz' : null });
      row('Low RPM Power Protect', vge(fw, '32.9') && big ? 'On Adaptive' : 'On', vge(fw, '32.9') && big ? '« On Adaptive » (32.9+) ajuste la protection selon KV × tension : conçu pour les gros moteurs à bas KV.' : 'À laisser actif : sans lui, le risque de perte de synchro et de griller moteur ou ESC augmente.', { cur: P.low_rpm_power_protection, lvl: 'keep' });
      if (vge(fw, '32.7') || !fw.version) row('Stall Protection', 'Normal', '« Relaxed » redémarre plus vite après un choc d’hélice mais augmente le risque d’abîmer ESC ou moteur.', { lvl: 'keep' });
      row('Current Protection', fw.amps ? `Off, ou ${fw.amps} A si les moteurs ont déjà chauffé` : 'Off', 'La limite se règle par ESC (40 A sur 4 ESC = 160 A au total). Elle réagit vite et peut couper du punch : utile seulement si l’ESC est à la limite.', { lvl: 'keep' });
      row('Temperature Protection', 'On (seuil du fabricant)', 'Réduit progressivement la puissance au-delà du seuil, jusqu’à 25 %.', { lvl: 'keep' });
      row('Maximum Acceleration', 'Maximum', 'Ne limitez l’accélération qu’en dernier recours contre les désynchronisations.', { lvl: 'keep' });
      row('Brake On Stop', 'Off', 'Prévu pour les ailes à hélices repliables.', { cur: P.brake_on_stop, lvl: 'keep' });
      row('Sine Modulation Mode', 'Off', 'Gain de rendement très faible, et il désactive le PWM variable.', { lvl: 'keep' });
    }
    if (id === 'am32') {
      const kvSet = H.kv ? Math.max(20, Math.round((H.kv - 20) / 40) * 40 + 20) : null;
      row('Motor KV', kvSet ? `${kvSet}` : 'KV de vos moteurs', kvSet ? `Votre moteur fait ${H.kv} KV ; le configurateur avance par pas de 40 (20, 60, 100…). AM32 s’en sert pour limiter la puissance à bas régime.` : 'Renseignez le KV dans « Votre drone » pour obtenir la valeur exacte.', { cur: P.other_settings && P.other_settings['Motor KV'] });
      row('Motor Poles', `${H.poles}`, 'Comptez les aimants de la cloche. Doit être identique à motor_poles dans Betaflight.', { cur: P.motor_poles });
      const tAuto = vge(fw, '2.16');
      row('Timing Advance', ds && tAuto ? 'Auto' : vge(fw, '2.19') ? '15° (ou Auto)' : tAuto ? '15° (ou Auto)' : '15°', `${tAuto ? 'Le timing auto (2.16+) s’adapte au moteur. ' : ''}Autour de 15° convient à la plupart des quads ; plus bas seulement sur de très grandes hélices (8–10″).${dsWhy}`, { cur: P.motor_timing });
      row('Startup Power', micro ? '100 à 120' : '100 (défaut)', 'Ne joue que sur les toutes premières commutations. À monter par petits pas seulement si un moteur peine à démarrer.', { cur: P.rampup_power });
      row('Complementary PWM', 'On', 'Freinage actif en baisse de gaz : indispensable pour la réponse d’un multirotor.', { lvl: 'keep' });
      row('Variable PWM', 'On', 'La fréquence suit le régime : doux en haut, bon freinage en bas.', { lvl: 'keep' });
      row('PWM Frequency', micro ? '48 kHz' : '24 kHz', `Fréquence de base. Évitez 8–16 kHz. ${vge(fw, '2.19') ? 'Depuis 2.19, AM32 accepte 8 à 144 kHz, mais tous les ESC ne tiennent pas les hautes fréquences.' : ''}`, { cur: P.pwm_frequency_khz ? P.pwm_frequency_khz + ' kHz' : null });
      row('Stuck Rotor Protection', 'On', 'Coupe un moteur bloqué au lieu d’y envoyer du courant.', { lvl: 'keep' });
      row('Stall Protection', 'Off', 'Prévue pour les crawlers : sur un drone, elle peut monter la puissance et faire chauffer les moteurs.', { lvl: 'keep' });
      row('Bi-Directional Mode', 'Off', 'C’est le mode 3D (marche avant/arrière), pas le DShot bidirectionnel : le filtre RPM n’en a pas besoin.', { cur: P.bidirectional_dshot_or_edt, lvl: 'keep' });
      row('Sinusoidal Startup, Brake On Stop, Hall Sensors, Low Voltage Cutoff', 'Off', 'Fonctions pour crawlers ou ailes : inutiles sur un multirotor.', { lvl: 'keep' });
      row('Current Limit', fw.amps ? `Off (ou ${fw.amps} A)` : 'Off', 'Utile seulement si l’ESC est à la limite : elle coupe du punch.', { lvl: 'keep' });
      row('Temperature Limit', 'Off ou valeur du fabricant', 'Au-delà du seuil, AM32 réduit la puissance.', { lvl: 'keep' });
      if (fw.version && !vge(fw, '2.16')) info.push('AM32 2.16 et plus ajoutent le timing automatique, 2.19 le réglage de la rampe et du rapport cyclique minimal, 2.21 trois modes de frein à gaz nul : une mise à jour vaut le coup.');
    }
    if (id === 'other') {
      row('Timing, demag, puissance de démarrage', 'Valeurs du fabricant', 'Firmware inconnu de Tune ta chèvre : gardez les valeurs d’usine et ne montez la puissance de démarrage qu’en cas de besoin.', { lvl: 'check' });
    }

    // ---------- Current measured by the flight controller vs ESC rating
    if (A && A.amps && A.amps.peak > 0 && fw.amps) {
      const per = A.amps.peak / (A.nm || 4);
      const r = per / fw.amps;
      if (r > 1) warn.push(`Pic de courant ≈ ${f1(per)} A par moteur (${f1(A.amps.peak)} A au total mesurés par le contrôleur) : plus que les ${fw.amps} A de l’ESC. Hélices plus douces, ou limite de courant à ${fw.amps} A.`);
      else info.push(`Pic de courant ≈ ${f1(per)} A par moteur, soit ${Math.round(r * 100)} % des ${fw.amps} A de l’ESC.`);
    }
    if (ds) warn.push(`${desyncText(A).charAt(0).toUpperCase() + desyncText(A).slice(1)}. Un moteur qui décroche en vol peut griller : vérifiez hélice, roulements et soudures de ce moteur avant de revoler.`);
    return { ident, rows, warn, info, bf, fwBidir, bj };
  }

  return { FW, MCU, parseTarget, family, normalize, advise, bluejayStartup, pidHzOf };
})();
if (typeof module !== 'undefined') module.exports = ESC;
