{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 1) => x == null || !isFinite(x) ? '–' : Number(x).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: 0 });
// Resolve a CSS custom property to a concrete colour (light-dark() and var() are not understood by canvas)
const css = (el, v) => {
  const p = document.createElement('span'); p.style.cssText = `color:var(${v});display:none`; el.appendChild(p);
  const c = getComputedStyle(p).color; p.remove(); return c || '#888';
};
const store = { get(k, d) { try { return localStorage.getItem('bt_' + k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('bt_' + k, v); } catch { } } };

// ---------- State
const S = { bbl: null, bblName: '', segs: [], cliText: '', cliName: '', escFile: null, escInfo: null, dec: null, A: null, parsed: null, cur: null, v: '4.5', style: 'freestyle', recs: null, demo: false, profile: null, specSrc: 'gyro', specAx: 0 };

// ---------- Controls
const verSel = $('#ver'), styleSel = $('#style');
verSel.innerHTML = '<option value="auto">Automatique</option>' + CLI.VERSIONS.map(v => `<option value="${v.id}">${v.label}</option>`).join('');
styleSel.innerHTML = Object.entries(REC.STYLES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
verSel.value = store.get('ver2', 'auto'); if (!verSel.value) verSel.value = 'auto'; styleSel.value = store.get('style', 'freestyle');
for (const [el, k] of [[verSel, 'ver2'], [styleSel, 'style']]) el.addEventListener('change', () => { store.set(k, el.value); updateVersionHint(); if (S.A || S.parsed) recompute(); });
// Drone hardware fields
const PROPS = [1.2, 1.6, 2, 2.5, 3, 3.5, 4, 5, 5.1, 6, 7, 8, 9, 10];
$('#hwProp').innerHTML = PROPS.map(p => `<option value="${p}">${String(p).replace('.', ',')}″${p <= 1.6 ? ` (${Math.round(p * 25.4 / 5) * 5} mm)` : ''}</option>`).join('');
const HW = { prop: '#hwProp', blades: '#hwBlades', frame: '#hwFrame', weight: '#hwWeight', stator: '#hwStator', kv: '#hwKv', cells: '#hwCells', poles: '#hwPoles' };
const HW_DEF = { prop: '5', blades: '3', frame: 'x', weight: '', stator: '', kv: '', cells: 'auto', poles: 'auto' };
const DEMO_HW = { prop: 5, blades: 3, frame: 'x', weight: 600, stator: '2306', kv: 2450, cells: 'auto', poles: 'auto' };
for (const [k, sel] of Object.entries(HW)) {
  const el = $(sel); el.value = store.get('hw_' + k, HW_DEF[k]);
  if (el.value === '' && el.tagName === 'SELECT') el.value = HW_DEF[k];
  el.addEventListener('change', () => { store.set('hw_' + k, el.value); hwHint(); if (!S.demo && (S.A || S.parsed)) recompute(); });
  el.addEventListener('input', hwHint);
}
function readHw() {
  const o = {}; for (const [k, sel] of Object.entries(HW)) o[k] = $(sel).value.trim();
  if (!/^\d{4}$/.test(o.stator)) o.stator = '';
  return { prop: +o.prop || 5, blades: +o.blades || 3, frame: o.frame || 'x', weight: +o.weight || null, stator: o.stator, kv: +o.kv || null, cells: o.cells || 'auto', poles: o.poles || 'auto' };
}
function hwHint() {
  const h = readHw(), st = $('#hwStator').value.trim(), msg = [];
  if (st && !/^\d{4}$/.test(st)) msg.push('Stator : 4 chiffres, diamètre puis hauteur en mm (ex. 2207, 1404, 0802).');
  if (h.frame === 'whoop' && h.prop > 2.5) msg.push('Un tiny whoop a en général des hélices de 40 à 65 mm.');
  if (h.weight && h.prop >= 5 && h.prop <= 5.1 && (h.weight < 350 || h.weight > 1100)) msg.push(`${h.weight} g semble inhabituel pour un 5″ : le poids doit inclure la batterie.`);
  if (h.kv && h.kv < 300) msg.push('KV très bas : vérifiez la valeur.');
  $('#hwNote').textContent = msg.join(' ');
}
hwHint();
// Blue up/down arrows of the number fields; holding one repeats, "change" fires once on release
for (const inp of document.querySelectorAll('.field input[type=number]')) {
  const box = document.createElement('div'); box.className = 'spin'; box.setAttribute('aria-hidden', 'true');
  for (const up of [true, false]) {
    const b = document.createElement('button'); b.type = 'button'; b.tabIndex = -1;
    b.innerHTML = `<svg viewBox="0 0 12 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${up ? 'M2 6l4-4 4 4' : 'M2 2l4 4 4-4'}"/></svg>`;
    let timer = 0, before = null;
    const step = () => { const v = inp.value; up ? inp.stepUp() : inp.stepDown(); if (inp.value !== v) inp.dispatchEvent(new Event('input', { bubbles: true })); };
    const stop = () => { if (before === null) return; clearTimeout(timer); const changed = inp.value !== before; before = null; if (changed) inp.dispatchEvent(new Event('change', { bubbles: true })); };
    const repeat = () => { step(); timer = setTimeout(repeat, 60); };
    b.addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); stop(); before = inp.value; step(); timer = setTimeout(repeat, 450); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
    b.addEventListener('contextmenu', e => e.preventDefault());
    box.append(b);
  }
  inp.parentElement.append(box);
}
// ESC firmware fields
const ESCF = { fw: '#escFw', version: '#escVer', target: '#escTarget', pwm: '#escPwm', amps: '#escAmps' };
function escVersions() {
  const id = $('#escFw').value, F = ESC.FW[id], sel = $('#escVer');
  const list = F && F.versions.length ? F.versions : [];
  sel.innerHTML = '<option value="">Je ne sais pas</option>' + list.map(x => `<option value="${x}">${x}</option>`).join('');
  sel.disabled = !list.length;
  const s = id === 'blheli_s' || id === 'bluejay';
  $('#escTargetF').classList.toggle('hidden', !s); $('#escPwmF').classList.toggle('hidden', id !== 'bluejay');
}
$('#escFw').value = store.get('esc_fw', 'auto'); if (!$('#escFw').value) $('#escFw').value = 'auto';
escVersions();
for (const [k, sel] of Object.entries(ESCF)) {
  const el = $(sel); if (k !== 'fw') { el.value = store.get('esc_' + k, ''); if (el.tagName === 'SELECT' && el.value === '' && el.options.length) el.selectedIndex = 0; }
  el.addEventListener('change', () => {
    store.set('esc_' + k, el.value);
    if (k === 'fw') { escVersions(); store.set('esc_version', ''); }
    escHint(); if (!S.demo && (S.A || S.parsed)) recompute();
  });
  el.addEventListener('input', escHint);
}
function readEscCfg() {
  const o = {}; for (const [k, sel] of Object.entries(ESCF)) o[k] = $(sel).value.trim();
  return { fw: o.fw || 'auto', version: o.version || null, target: o.target || '', pwm: o.pwm || '', amps: o.amps || '' };
}
function escHint() {
  const c = readEscCfg(), msg = [];
  if (c.fw === 'blheli_s' || c.fw === 'bluejay') {
    const t = ESC.parseTarget(c.target);
    if (t) msg.push(`${t.code} : layout ${t.layout}, MCU ${t.mcuLabel}, temps mort ${t.dt} × 20,4 ns = ${t.dtNs} ns.${t.mcu === 'L' ? ' MCU 24 MHz : DShot300 au plus.' : ''}`);
    else if (c.target) msg.push('Cible non reconnue : le format est lettre-MCU-temps mort, par exemple J-H-40 ou Q_H_25 (affiché par ESC Configurator).');
    else msg.push('La cible (ex. J-H-40) s’affiche dans ESC Configurator : elle donne le MCU et le temps mort, utiles pour le PWM et le démarrage.');
  }
  if (c.amps && (+c.amps < 3 || +c.amps > 200)) msg.push('Courant par ESC inhabituel : c’est la valeur continue d’un seul ESC (ex. 45 A pour un 4-en-1 « 45 A »).');
  $('#escNote').textContent = msg.join(' ');
}
escHint();

const status = (t, err) => { const s = $('#status'); s.textContent = t; s.classList.toggle('err', !!err); };
const prog = f => { const p = $('#prog'); p.style.display = f == null ? 'none' : 'block'; p.firstElementChild.style.width = Math.round((f || 0) * 100) + '%'; };

// ---------- Import: one drop zone, each file recognised by its content
const hasClaude = () => !!window.claude?.use;
const MB = n => (n / 1048576).toFixed(1).replace('.', ',') + ' Mo';
function slot(id, state, text) {
  const el = $('#s' + id); el.classList.toggle('ok', state === 'ok'); el.classList.toggle('bad', state === 'bad');
  $('#f' + id).textContent = text; $('#x' + id).classList.toggle('hidden', state !== 'ok');
}
async function classify(f) {
  if (/^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(f.name)) return 'img';
  const head = new Uint8Array(await f.slice(0, 1 << 16).arrayBuffer());
  const txt = new TextDecoder('latin1').decode(head);
  if (txt.includes('H Product:Blackbox flight data recorder')) return 'bbl';
  if (/\.(bbl|bfl)$/i.test(f.name)) return 'bbl';
  if (/^\s*(set \w+\s*=|feature |# version|batch start|board_name |resource |serial \d|profile \d|rateprofile \d)/m.test(txt)) return 'cli';
  if (/\.csv$/i.test(f.name) || /^"?loopIteration"?\s*,/m.test(txt)) return 'csv';
  return 'unknown';
}
async function addFiles(list, fromUsb) {
  const files = [...list]; if (!files.length) return;
  if (!fromUsb) S.usbNote = '';
  const msgs = []; let changed = false, img = false;
  for (const f of files) {
    const kind = await classify(f).catch(() => 'unknown');
    if (kind === 'bbl') { if (await setBbl(f)) changed = true; else msgs.push(`${f.name} : aucun log Blackbox lisible dedans (fichier vide, abîmé ou d'un autre firmware). Exportez-le à nouveau depuis Betaflight Configurator ou la carte SD.${S.bbl ? ' Le log précédent est conservé.' : ''}`); }
    else if (kind === 'cli') { setCli(await f.text(), f.name); changed = true; }
    else if (kind === 'img') { setEsc(f); img = true; }
    else if (kind === 'csv') msgs.push(`${f.name} est un export CSV : déposez plutôt le fichier .bbl ou .bfl d'origine.`);
    else msgs.push(`${f.name} n'est ni un log Blackbox, ni un CLI Betaflight, ni une image.`);
  }
  if (msgs.length) status(msgs.join(' '), true);
  if (changed || (img && (S.bbl || S.cliText.trim()))) filesReady(msgs.length > 0);
}
// New files never start the analysis: the pilot clicks "Chèvre-moi ce vol !"
function filesReady(keepMsg) {
  injCancel();
  document.querySelectorAll('[data-res]').forEach(e => e.classList.add('hidden'));
  if (!keepMsg) status('Fichiers prêts. Cliquez sur « Chèvre-moi ce vol ! » pour lancer l\'analyse.');
}
const resultsShown = () => !$('#summary').classList.contains('hidden');
async function setBbl(f) {
  const buf = new Uint8Array(await f.arrayBuffer());
  const segs = BBL.split(buf).filter(sg => sg.end - sg.start > 2048);
  if (!segs.length) { if (!S.bbl) slot('Bbl', 'bad', `${f.name} : pas de log lisible`); return false; }
  S.bbl = buf; S.bblName = f.name; S.segs = segs;
  let fw = ''; try { fw = BBL.parseHeader(buf, segs[0].start, segs[0].end).firmware; } catch { }
  S.logFw = fw; const m = /Betaflight\s+(\d+\.\d+(?:\.\d+)?)/i.exec(fw); S.logVer = m ? m[1] : null;
  S.logOtherFw = !/betaflight/i.test(fw) && fw ? fw.split(' ')[0] : null;
  const sel = $('#seg');
  if (segs.length > 1) {
    let best = 0; segs.forEach((sg, i) => { if (sg.end - sg.start > segs[best].end - segs[best].start) best = i; });
    sel.innerHTML = segs.map((sg, i) => `<option value="${i}">Vol ${i + 1} · ${MB(sg.end - sg.start)}${i === best ? ' (le plus long)' : ''}</option>`).join('');
    sel.value = best; sel.classList.remove('hidden');
  } else sel.classList.add('hidden');
  slot('Bbl', 'ok', `${f.name} · ${MB(f.size)}${segs.length > 1 ? ` · ${segs.length} vols` : ''}${S.logVer ? ' · BF ' + S.logVer : ''}`);
  updateVersionHint();
  return true;
}
function setCli(text, name) {
  S.cliText = text; S.cliName = name;
  const p = CLI.parse(text);
  const n = Object.keys(p.master).length + Object.values(p.profiles).reduce((t, o) => t + Object.keys(o).length, 0) + Object.values(p.rates).reduce((t, o) => t + Object.keys(o).length, 0);
  if (!text.trim()) { clearCli(); return; }
  slot('Cli', n ? 'ok' : 'bad', n ? `${name} · ${n} réglages${p.version ? ' · BF ' + p.version : ''}` : `${name} : aucune ligne « set » trouvée. Utilisez « diff all » dans l'onglet CLI.`);
  if (!n) $('#xCli').classList.remove('hidden');
  updateVersionHint();
}
function setEsc(f) {
  S.escFile = f; S.escInfo = null;
  const im = $('#escPrev'); im.src = URL.createObjectURL(f); im.classList.remove('hidden');
  slot('Esc', 'ok', hasClaude() ? `${f.name} · Claude la lira à l'analyse` : `${f.name} · lecture par Claude indisponible dans cette copie hors ligne`);
}
function clearCli() { S.cliText = ''; S.cliName = ''; $('#cliText').value = ''; slot('Cli', '', 'pas encore ajouté'); updateVersionHint(); }
const dz = $('#dAll');
dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('over'); });
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', e => { e.preventDefault(); dz.classList.remove('over'); addFiles(e.dataTransfer.files); });
$('#iAll').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
// Dropping anywhere on the page works too
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { if (!dz.contains(e.target)) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
$('#xBbl').addEventListener('click', () => { S.bbl = null; S.segs = []; S.logVer = S.logFw = S.logOtherFw = null; $('#seg').classList.add('hidden'); slot('Bbl', '', 'pas encore ajouté'); updateVersionHint(); });
$('#xCli').addEventListener('click', clearCli);

// ---------- Direct USB link to the flight controller (Web Serial): reading the config and the log
const usbBtn = $('#usbBtn'), usbHint = $('#usbHint');
let usbBusy = false, usbQuietUntil = 0, usbCtl = null;
const usbSay = (title, text, err) => { usbHint.innerHTML = `<b>${esc(title)}</b>${text ? ' ' + esc(text) : ''}`; usbHint.classList.toggle('err', !!err); };
const usbBar = f => { const b = $('#usbBar'); b.classList.toggle('hidden', f == null); b.firstElementChild.style.width = Math.round((f || 0) * 100) + '%'; };
const USB_IDLE = ['Branchez le drone, sans batterie.', 'La première fois, choisissez son port ; ensuite il est détecté dès que vous le branchez, et sa configuration et son log arrivent tout seuls. Cette lecture ne modifie rien sur le drone.'];
function usbInit() {
  // phones and tablets without Web Serial (iPhone, iPad, most Android browsers): hide the USB option, files only
  const touchOnly = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  if (!USB.present()) {
    if (touchOnly) document.documentElement.classList.add('mobile');
    usbBtn.disabled = true;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (location.protocol === 'http:') usbSay('Connexion USB indisponible sur une adresse non sécurisée.', `Ouvrez la page en https : https://${location.host}${location.pathname}`);
    else if (ios) usbSay('Connexion USB impossible sur iPad et iPhone.', 'Apple ne laisse aucun navigateur accéder à l\'USB. Déposez plutôt le log et le CLI exportés depuis Betaflight, ou utilisez une tablette Android avec Chrome, ou un ordinateur.');
    else if (touchOnly) usbSay('Connexion USB indisponible dans ce navigateur.', 'Sur tablette ou téléphone Android, ouvrez la page dans Chrome (pas Samsung Internet ni Firefox) et branchez le drone avec un câble OTG.');
    else usbSay('Connexion USB indisponible dans ce navigateur.', 'Elle fonctionne dans Chrome ou Edge sur ordinateur (Windows, macOS, Linux, ChromeOS) et dans Chrome sur Android.');
    return;
  }
  if (!USB.allowed()) { usbBtn.disabled = true; usbSay('Connexion USB bloquée dans cette vue.', 'Le navigateur interdit l\'accès USB aux pages intégrées. Ouvrez le fichier TuneTaChevre.html dans Chrome ou Edge pour connecter le drone ; le dépôt de fichiers reste disponible ici.'); return; }
  usbSay(...USB_IDLE);
  USB.api().addEventListener('connect', e => {
    if (usbBusy || Date.now() < usbQuietUntil) return;
    // An automatic import would wipe results that are still waiting to be injected
    if (resultsShown() && !S.injected) { usbSay('Drone détecté.', 'Vos résultats sont conservés, vous pouvez les injecter. Pour lire un nouveau vol, cliquez sur « Connecter le drone en USB ».'); return; }
    usbSay('Drone détecté.', 'Attente de la fin du démarrage…');
    setTimeout(() => usbImport(e.target), 1500);
  });
  USB.api().addEventListener('disconnect', () => { if (!usbBusy && Date.now() >= usbQuietUntil) usbSay(...USB_IDLE); });
  USB.api().getPorts().then(ps => { if (ps.length) usbSay('Drone déjà autorisé.', 'Branchez-le : sa configuration et son log arrivent tout seuls.'); }).catch(() => { });
}
usbBtn.addEventListener('click', async () => {
  if (usbBusy) return;
  let port;
  try { port = await USB.api().requestPort(); }
  catch (e) {
    if (e.name === 'NotFoundError') return; // chooser closed
    if (e.name === 'SecurityError') { usbBtn.disabled = true; usbSay('Connexion USB bloquée dans cette vue.', 'Ouvrez le fichier TuneTaChevre.html dans Chrome ou Edge pour connecter le drone.', true); return; }
    usbSay('Connexion impossible.', e.message, true); return;
  }
  usbImport(port);
});
$('#usbStop').addEventListener('click', () => { if (usbCtl) usbCtl.aborted = true; });
const usbError = e => e.name === 'NetworkError' || e.name === 'InvalidStateError' ? 'Le port est déjà utilisé : fermez Betaflight Configurator (ou tout autre logiciel connecté au drone) puis réessayez.'
  : e.code === 'noreply' ? 'Le contrôleur de vol ne répond pas. Branchez-le directement en USB, attendez la fin du démarrage, et vérifiez qu\'il est bien sous Betaflight.'
  : e.code === 'closed' ? 'Le drone a été débranché.'
  : e.code === 'cli' ? 'Le CLI du drone ne répond pas. Débranchez puis rebranchez-le.'
  : (e.message || String(e));
async function usbImport(port) {
  if (usbBusy) return; usbBusy = true; usbCtl = { aborted: false };
  usbBtn.disabled = true; $('#usbStop').classList.remove('hidden'); usbBar(0.02);
  usbSay('Connexion au drone…', '');
  try {
    const r = await USB.readBoard(port, { signal: usbCtl, progress: (t, f) => { usbSay(t, f != null ? 'Le drone doit rester branché.' : ''); if (f != null) usbBar(f); } });
    usbQuietUntil = Date.now() + 20000; // the board reboots after "exit": do not re-import on that reconnection
    const d = new Date(), p2 = n => String(n).padStart(2, '0'), stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
    const craft = r.cli ? (CLI.parse(r.cli).craft || '').replace(/[^\w-]+/g, '_') : '';
    const base = `${craft || 'drone'}_${stamp}`, files = [];
    if (r.cli) files.push(new File([r.cli], `${base}_diff_all.txt`, { type: 'text/plain' }));
    if (r.log) files.push(new File([r.log.bytes], `${base}_flash.bbl`));
    S.usbNote = r.log ? '' : r.sd ? 'Les logs de ce drone sont sur la carte SD : retirez-la (ou passez le drone en mode stockage de masse dans l\'onglet Blackbox de Betaflight Configurator) et déposez le fichier .bbl ici.' : r.logNote ? `Pas de log Blackbox lu sur le drone : ${r.logNote}.` : '';
    usbSay(`Drone lu${r.log ? ` : configuration et ${r.log.partial ? `début du log (${MB(r.log.bytes.length)} sur ${MB(r.log.used)}, téléchargement arrêté)` : `log (${MB(r.log.bytes.length)})`}` : ' : configuration'}.`, r.log ? 'Le contrôleur de vol redémarre, vous pouvez le débrancher.' : S.usbNote);
    usbBar(null);
    await addFiles(files, true);
  } catch (e) {
    console.error(e); usbBar(null);
    usbSay('Lecture du drone impossible.', usbError(e), true);
  } finally { usbBusy = false; usbBtn.disabled = false; $('#usbStop').classList.add('hidden'); }
}
usbInit();
$('#xEsc').addEventListener('click', () => { S.escFile = null; S.escInfo = null; $('#escPrev').classList.add('hidden'); slot('Esc', '', 'pas encore ajoutée'); });
$('#seg').addEventListener('change', () => resultsShown() && runAnalysis(false));
$('#pasteBtn').addEventListener('click', () => { const t = $('#cliText'); t.classList.toggle('hidden'); if (!t.classList.contains('hidden')) t.focus(); });
let pasteT = null;
$('#cliText').addEventListener('input', e => { setCli(e.target.value, 'texte collé'); clearTimeout(pasteT); pasteT = setTimeout(() => S.cliText.trim() && filesReady(false), 900); });

// Version: automatic from the CLI, then from the log; the user can force one
function resolveVersion() {
  const p = S.cliText.trim() ? CLI.parse(S.cliText) : null;
  const cliStr = p?.version || null, logStr = S.logVer || null;
  const near = CLI.versionNear(cliStr || logStr);
  const warn = [];
  if (p?.otherFw || S.logOtherFw) warn.push(`Ce fichier vient de ${p?.otherFw || S.logOtherFw}, pas de Betaflight : les noms de réglages peuvent différer.`);
  const ci = CLI.versionId(cliStr), li = CLI.versionId(logStr);
  if (cliStr && logStr && (ci || cliStr) !== (li || logStr)) warn.push(`Le log vient de Betaflight ${logStr} et le CLI de ${cliStr} : vérifiez qu'ils viennent du même drone et du même firmware.`);
  if (near && !near.exact) warn.push(`Betaflight ${cliStr || logStr} n'est pas pris en charge : les noms de ${CLI.VERSIONS.find(v => v.id === near.id).label} sont utilisés, vérifiez le fichier avant de le charger.`);
  let v, src;
  if (verSel.value !== 'auto') { v = verSel.value; src = 'choisie à la main'; if (near && near.id !== v) warn.push(`Vos fichiers indiquent ${CLI.VERSIONS.find(x => x.id === near.id).label}.`); }
  else if (near) { v = near.id; src = cliStr ? `détectée dans le CLI (${cliStr})` : `détectée dans le log (${logStr})`; }
  else { v = '4.5'; src = 'par défaut, ajoutez un CLI pour la détecter'; }
  return { v, src, warn };
}
function updateVersionHint() {
  const r = resolveVersion(), h = $('#verHint');
  h.textContent = `${CLI.VERSIONS.find(x => x.id === r.v).label}, ${r.src}.` + (r.warn.length ? ' ' + r.warn.join(' ') : '');
  h.classList.toggle('warn', r.warn.length > 0);
}
updateVersionHint();

// ---------- Pipeline
let running = null, again = null;
async function runAnalysis(demo, scroll) {
  if (running) { again = [demo, scroll]; return running; }
  running = doAnalysis(demo, scroll);
  try { await running; } finally {
    running = null;
    if (again) { const [d, sc] = again; again = null; runAnalysis(d, sc); }
  }
}
async function doAnalysis(demo, scroll) {
  $('#run').disabled = true;
  const warn = [];
  try {
    if (!demo && !S.bbl && !S.cliText.trim()) { status('Ajoutez au moins un log Blackbox ou un CLI.', true); return; }
    S.demo = demo; S.v = demo ? '4.5' : resolveVersion().v; S.style = styleSel.value;
    let u8, seg;
    if (demo) {
      status('Simulation d\'un vol d\'exemple…'); prog(0.05);
      await new Promise(r => setTimeout(r, 30));
      u8 = SIM.generate({ seconds: 24 }); seg = BBL.split(u8)[0];
      S.cliTextUsed = SIM.DEMO_CLI;
    } else {
      u8 = S.bbl; seg = S.bbl ? S.segs[+($('#seg').value || 0)] || S.segs[0] : null;
      S.cliTextUsed = S.cliText;
    }
    S.parsed = S.cliTextUsed.trim() ? CLI.parse(S.cliTextUsed) : null;
    if (S.parsed && !Object.keys(S.parsed.master).length && !Object.keys(S.parsed.profiles).length) { S.parsed = null; warn.push('Le CLI ne contient aucun réglage lisible : il est ignoré.'); }
    S.injected = false;
    S.profile = null; // back to the active profile of the new config
    S.dec = null; S.A = null;
    if (u8) {
      try {
        status('Décodage du Blackbox…');
        S.dec = await BBL.decode(u8, seg, f => prog(0.05 + f * 0.6));
        if (S.dec.frames < 2000) throw new Error(`ce vol est trop court (${fr(S.dec.frames / 1000, 1)} k échantillons) : enregistrez au moins 20 secondes de vol`);
        prog(0.7); status('Analyse du signal…');
        await new Promise(r => setTimeout(r, 20));
        S.A = ANA.analyze(S.dec, { motor_poles: S.parsed ? +CLI.effective(S.parsed, S.v).motor_poles : null }, t => status(t + '…'));
      } catch (e) {
        console.error(e); S.A = null;
        let msg = (e.message || String(e)).replace(/^Error:\s*/, '');
        if (/alloc|memory|buffer|typed array length/i.test(msg)) msg = 'le navigateur manque de mémoire pour ce log (' + msg + '). Fermez d\'autres onglets, ou choisissez un vol plus court dans la liste des vols';
        if (!S.parsed) throw new Error('le log n\'a pas pu être analysé : ' + msg);
        S.dec = null; warn.push('Log Blackbox non analysé (' + msg + '). La proposition repose sur le CLI seul.');
      }
    }
    prog(0.9);
    if (!demo && S.escFile && !S.escInfo) await readEsc();
    if (demo) S.escInfo = null;
    document.querySelectorAll('[data-res]').forEach(e => e.classList.remove('hidden'));
    recompute();
    prog(1);
    const done = demo ? 'Exemple chargé.' : `Analyse terminée${S.dec ? ` : ${fr(S.dec.frames, 0)} échantillons décodés` + (S.dec.corrupt ? `, ${S.dec.corrupt} trame${S.dec.corrupt > 1 ? 's' : ''} abîmée${S.dec.corrupt > 1 ? 's' : ''} ignorée${S.dec.corrupt > 1 ? 's' : ''}` : '') : ''}.`;
    if (S.usbNote) warn.push(S.usbNote);
    status([done, ...warn].join(' '), warn.length > 0);
    if (!demo && scroll) $('#summary').scrollIntoView({ behavior: 'smooth' });
    else if (!demo) showSeeResults();
  } catch (e) {
    console.error(e); status('Erreur : ' + (e.message || e), true);
  } finally { $('#run').disabled = false; setTimeout(() => prog(null), 800); }
}
function showSeeResults() {
  const s = $('#status'); const a = document.createElement('a'); a.href = '#summary'; a.textContent = ' Voir les résultats ↓'; a.className = 'see'; s.appendChild(a);
}
$('#run').addEventListener('click', () => { clearTimeout(pasteT); runAnalysis(false, true); }); // a pending paste check must not hide the new results

function currentConfig() {
  const v = S.v;
  if (S.parsed) return CLI.effective(S.parsed, v);
  // No CLI: build from defaults + Blackbox header (the header lists most tuning settings)
  const cur = CLI.defaults(v), r = S.dec ? S.dec.header.raw : {};
  const list = k => (r[k] ?? '').split(',').map(x => x.trim() === '' ? NaN : Number(x));
  ['roll', 'pitch', 'yaw'].forEach((ax, a) => {
    const p = list(ax + 'PID'); if (p.length >= 3 && !isNaN(p[2])) { cur['p_' + ax] = p[0]; cur['i_' + ax] = p[1]; cur['d_' + ax] = p[2]; }
    const dk = CLI.isNew(v) ? 'd_max' : 'd_min', dm = list(dk); if (r[dk] !== undefined && !isNaN(dm[a])) cur[`${dk}_${ax}`] = dm[a];
    const ff = list(r.ff_weight !== undefined ? 'ff_weight' : 'feedforward_weight'); if (!isNaN(ff[a])) cur['f_' + ax] = ff[a];
    const rr = list('rc_rates'), sr = list('rates'), ex = list('rc_expo');
    if (!isNaN(rr[a])) cur[ax + '_rc_rate'] = rr[a]; if (!isNaN(sr[a])) cur[ax + '_srate'] = sr[a]; if (!isNaN(ex[a])) cur[ax + '_expo'] = ex[a];
  });
  const pair = (k, lo, hi) => { const x = list(k); if (!isNaN(x[0]) && !isNaN(x[1])) { cur[lo] = x[0]; cur[hi] = x[1]; } };
  pair('gyro_lpf1_dyn_hz', 'gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz');
  pair('dterm_lpf1_dyn_hz', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz');
  pair('gyro_lowpass_dyn_hz', 'gyro_lpf1_dyn_min_hz', 'gyro_lpf1_dyn_max_hz'); // 4.0–4.2 headers
  pair('dterm_lowpass_dyn_hz', 'dterm_lpf1_dyn_min_hz', 'dterm_lpf1_dyn_max_hz');
  const HDR = { d_max_gain: CLI.isNew(v) ? 'd_max_gain' : 'd_min_gain', d_max_advance: CLI.isNew(v) ? 'd_max_advance' : 'd_min_advance' };
  const ENUM = {
    simplified_pids_mode: ['OFF', 'RP', 'RPY'], simplified_gyro_filter: ['OFF', 'ON'], simplified_dterm_filter: ['OFF', 'ON'],
    dshot_bidir: ['OFF', 'ON'], rc_smoothing: ['OFF', 'ON'], gyro_hardware_lpf: ['NORMAL', 'OPTION_1', 'OPTION_2', 'EXPERIMENTAL'],
    motor_pwm_protocol: ['PWM', 'ONESHOT125', 'ONESHOT42', 'MULTISHOT', 'BRUSHED', 'DSHOT150', 'DSHOT300', 'DSHOT600', 'PROSHOT1000', 'DISABLED'],
    tpa_mode: ['PD', 'D', 'PDS'], iterm_relax: ['OFF', 'RP', 'RPY', 'RP_INC', 'RPY_INC'], iterm_relax_type: ['GYRO', 'SETPOINT'],
    feedforward_averaging: ['OFF', '2_POINT', '3_POINT', '4_POINT'], rates_type: ['BETAFLIGHT', 'RACEFLIGHT', 'KISS', 'ACTUAL', 'QUICK'], dyn_notch_range: ['HIGH', 'MEDIUM', 'LOW', 'AUTO'],
  };
  for (const k of Object.keys(cur)) {
    const hk = [k, HDR[k], CLI.cliName(k, v)].find(x => x && r[x] !== undefined);
    if (!hk || /^(p|i|d|f|d_min|d_max)_(roll|pitch|yaw)$/.test(k) || /_(rc_rate|srate|expo)$/.test(k)) continue;
    const raw = String(r[hk]).trim();
    if (k === 'rc_smoothing_auto_factor' && CLI.isLegacy(v)) { if (/^\d+$/.test(raw)) cur[k] = +raw * 3; continue; }
    if (ENUM[k]) { const e = ENUM[k][+raw]; if (e !== undefined) cur[k] = e; }
    else if (k === 'rpm_filter_weights') cur[k] = raw;
    else if (/^-?\d+(\.\d+)?$/.test(raw)) cur[k] = +raw;
  }
  cur._fromHeader = true;
  return cur;
}

// Drone model identified from the log (motors from eRPM, authority, delay) and the one-shot tune found on it.
// Identification runs once per log / version / class; the search once per style.
function modelFor() {
  if (!S.A || !S.dec || typeof MODEL === 'undefined') return null;
  try {
    const fl = MODEL.flownFromHeader(S.dec.header.raw, S.v), cls = REC.hardware(S.hw, S.A, S.cur).cls, key = S.v + '|' + cls;
    if (S._idFor !== S.dec || S._idKey !== key) { S.ID = MODEL.identify(S.dec, S.A, fl, S.v, cls); S._idFor = S.dec; S._idKey = key; S._tune = {}; }
    if (!S.ID) return null;
    if (!(S.style in S._tune)) S._tune[S.style] = MODEL.tune(S.ID, fl, S.v, S.A, S.style, REC.filterCaps(S.cur, S.A));
    return { id: S.ID, tune: S._tune[S.style], flown: fl };
  } catch (e) { console.error(e); return null; }
}
function recompute() {
  S.v = S.demo ? '4.5' : resolveVersion().v; S.style = styleSel.value; S.hw = S.demo ? DEMO_HW : readHw();
  if (!S.demo && !S.hw.kv && +S.dec?.header.raw.motor_kv > 0) S.hw = { ...S.hw, kv: +S.dec.header.raw.motor_kv, kvFromLog: true };
  S.cur = currentConfig();
  S.escFw = S.demo ? null : ESC.normalize(readEscCfg(), S.escInfo);
  S.model = modelFor();
  S.recs = REC.build({ A: S.A, cur: S.cur, v: S.v, hw: S.hw, style: S.style, esc: S.escInfo, escFw: S.escFw, hdr: S.dec ? S.dec.header : null, hasCli: !!S.parsed && !S.cur._fromHeader, model: S.model });
  renderSummary(); renderNoise(); renderStep(); renderEsc(); renderRecs(); renderCompare();
}

function renderModel() {
  const M = S.model, card = $('#modelCard'), T = M && M.tune, id = M && M.id;
  const ok = !!(id && id.axes && id.axes[0] && id.axes[0].ok && id.axes[1] && id.axes[1].ok);
  card.classList.toggle('hidden', !ok);
  if (!ok) return;
  const mot = id.mot, ax = id.axes;
  const motTxt = mot.src === 'erpm' ? `mesurée sur l'eRPM : ${fr(mot.fm, 0)} Hz` : `valeur type pour cette taille (pas d'eRPM dans le log) : ${fr(mot.fm, 0)} Hz`;
  $('#modelLead').innerHTML = `Tune ta chèvre a mesuré comment votre drone répond à ses moteurs : réponse des moteurs ${motTxt}, autorité roll ${fr(ax[0].g, 0)} et pitch ${fr(ax[1].g, 0)} °/s² par unité PID, retard total ${fr(ax[0].tau * 1000, 1)} ms. `
    + (T ? `Le modèle reproduit le bruit mesuré (${fr(ax[0].cal ? ax[0].cal.explained * 100 : 0, 0)} % de la forme du spectre roll expliquée) ; les PID proposés y sont calculés directement, sans essais en vol.`
      : `Aucun réglage du modèle ne respecte à la fois la marge de stabilité et le budget de bruit : la proposition repose sur les règles habituelles.`);
  const st = (lbl, now, next, u, d = 0) => `<div><b>${fr(now, d)}${next != null ? ' → ' + fr(next, d) : ''}${u}</b>${lbl}</div>`;
  $('#modelStats').innerHTML = T ? [0, 1].map(a => {
    const x = T.axes[a], n = ['Roll', 'Pitch'][a];
    return st(`${n} : bande passante`, x.now.fc, x.next.fc, ' Hz') + st(`${n} : pic de sensibilité (limite ${fr(T.msT, 1)})`, x.now.ms, x.next.ms, '', 1);
  }).join('') + st('Bruit du terme D', T.noise.ndCur, T.noise.nd, '', 1) + (T.noise.mnCur != null ? st('Bruit sur les moteurs', T.noise.mnCur, T.noise.mn, ' %', 2) : '')
    + st('Roll : 50 % de la réponse', T.axes[0].now.t50, T.axes[0].next.t50, ' ms', 1) + st('Pitch : 50 % de la réponse', T.axes[1].now.t50, T.axes[1].next.t50, ' ms', 1) : '';
  drawModel();
}
function drawModel() {
  const T = S.model && S.model.tune; if (!T || $('#modelCard').classList.contains('hidden')) return;
  const cv = $('#cModel'), sec = $('#step'), { g, w, h } = setup(cv);
  const col = { grid: css(sec, '--line'), mute: css(sec, '--mute') };
  const pad = { l: 40, r: 20, t: 12, b: 30 }, tMax = 120, fs = T.fsPid;
  const { X, Y } = axes(g, w, h, pad, [0, tMax], [0, 1.4], ticks(0, tMax, 6), [0, 0.5, 1], x => x + ' ms', y => fr(y, 1), col);
  g.strokeStyle = col.mute; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(X(0), Y(1)); g.lineTo(X(tMax), Y(1)); g.stroke(); g.setLineDash([]);
  const cols = ['--roll', '--pitch'].map(v => css(sec, v));
  const line = (y, c, dash) => { g.strokeStyle = c; g.lineWidth = 2; g.setLineDash(dash ? [6, 5] : []); g.beginPath(); for (let i = 0; i < y.length; i += 2) { const t = i / fs * 1000; if (t > tMax) break; const v = Math.min(1.4, Math.max(0, y[i])); i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v)); } g.stroke(); g.setLineDash([]); };
  [0, 1].forEach(a => { line(T.axes[a].now.y, cols[a], false); line(T.axes[a].next.y, cols[a], true); });
  cv._redraw = drawModel;
  hover(cv, x => {
    if (x < pad.l || x > w - pad.r) return null;
    const t = (x - pad.l) / (w - pad.l - pad.r) * tMax, i = Math.min(T.axes[0].now.y.length - 1, Math.round(t / 1000 * fs));
    return `<b>${fr(t, 0)} ms</b><br>` + ['Roll', 'Pitch'].map((n, a) => `${n} : ${fr(T.axes[a].now.y[i], 2)} → ${fr(T.axes[a].next.y[i], 2)}`).join('<br>');
  });
}

// ---------- ESC photo via Claude
let samplePromise = null;
const getSample = () => samplePromise || (samplePromise = (window.claude?.use ? window.claude.use('sample') : Promise.resolve(null)).catch(() => null));
async function readEsc() {
  const sample = await getSample();
  if (!sample) { S.escInfo = { error: 'La lecture de la photo ne fonctionne que dans la version Claude de Tune ta chèvre (sur claude.ai), pas sur le site public ni dans une copie du fichier ouverte hors ligne.' }; return; }
  const lim = await sample.limits().catch(() => null);
  if (!lim?.images) { S.escInfo = { error: 'Cette vue ne peut pas envoyer d\'images à Claude.' }; return; }
  status('Claude lit la photo des ESC…');
  try {
    const j = await sample.json(`This image is a screenshot or photo of an FPV drone ESC configuration tool (BLHeli_S, BLHeli_32, AM32, Bluejay or ESC Configurator).
Read it and reply with ONLY one JSON object, using null for anything not visible:
{"firmware": "BLHeli_S|BLHeli_32|AM32|Bluejay|other", "version": string, "esc_name": string, "pwm_frequency_khz": number|null, "motor_timing": string|null, "demag_compensation": string|null, "rampup_power": string|null, "motor_direction": string|null, "bidirectional_dshot_or_edt": "on"|"off"|null, "target": string|null (BLHeli_S/Bluejay target like J_H_40 if visible), "motor_poles": number|null, "low_rpm_power_protection": string|null, "brake_on_stop": string|null, "other_settings": {"name": "value"}, "readable": true|false}`, { images: [S.escFile], modelTier: 'default' });
    S.escInfo = j && typeof j === 'object' ? j : { error: 'Réponse illisible.' };
  } catch (e) {
    S.escInfo = { error: { not_granted: 'Accès à Claude refusé : la photo n\'a pas été lue.', rate_limited: 'Trop de demandes à Claude, réessayez dans un moment.', image_rejected: 'Image refusée : essayez une capture PNG ou JPEG plus petite.' }[e.code] || 'La photo n\'a pas pu être lue (' + (e.code || 'erreur') + ').' };
  }
}

// ---------- Summary
function renderSummary() {
  const A = S.A, T = S.recs.target, H = S.recs.hw, sc = REC.score(A, T);
  renderHw(H);
  $('#srcBadge').textContent = S.demo ? 'Exemple : vol simulé d\'un 5″ 2306 2450 KV en 4S, 600 g. Chargez vos fichiers pour votre propre analyse.' : `Votre vol${S.dec?.header.craft ? ' · ' + S.dec.header.craft : ''} · ${CLI.VERSIONS.find(v => v.id === S.v).label}`;
  const nOn = S.recs.items.filter(i => i.on && i.changes.length).length, nCh = S.recs.items.filter(i => i.on).reduce((s, i) => s + i.changes.length, 0);
  if (sc == null) {
    $('#scoreV').textContent = '–'; $('#ringArc').setAttribute('stroke-dasharray', '0 400');
    $('#sumTitle').textContent = 'Proposition à partir du CLI seul.';
    $('#sumLead').textContent = 'Sans log Blackbox, Tune ta chèvre ajuste les réglages liés à votre drone et à votre style de vol. Ajoutez un log pour mesurer le bruit et la réponse.';
    $('#kpis').innerHTML = kpi(nCh, 'réglages modifiés', `${nOn} recommandations`, true);
    $('#meta').textContent = ''; return;
  }
  $('#scoreV').textContent = sc;
  $('#ringArc').setAttribute('stroke-dasharray', `${(sc / 100) * 326.7} 400`);
  $('#ringArc').setAttribute('stroke', sc >= 85 ? 'var(--good)' : sc >= 65 ? 'var(--acc)' : 'var(--warn)');
  $('#sumTitle').textContent = sc >= 85 ? 'Un drone déjà bien réglé.' : sc >= 65 ? 'Un bon tune, à affiner.' : 'Un tune qui peut beaucoup gagner.';
  const st = A.step, o = [st[0], st[1]].filter(Boolean).map(s => (s.ovs - 1) * 100), om = o.length ? Math.max(...o) : null;
  const lt = [st[0], st[1]].filter(s => s && s.t50).map(s => s.t50), tm = lt.length ? lt.reduce((a, b) => a + b) / lt.length : null;
  $('#sumLead').innerHTML = `${esc(fr(A.duration, 0))} s de vol analysées. ${nCh ? `<b>${nCh} réglages</b> proposés dans ${nOn} domaines.` : 'Aucun changement nécessaire.'}`;
  $('#kpis').innerHTML = [
    kpi(om == null ? '–' : (om > 0 ? '+' : '') + fr(om, 0) + ' %', 'dépassement max roll/pitch', '', om != null && om > 35),
    kpi(tm == null ? '–' : fr(tm, 0) + ' ms', 'pour atteindre 50 % de la consigne'),
    kpi(fr(A.noise.filt, 1) + ' °/s', 'bruit gyro filtré > 80 Hz'),
    kpi(fr(A.sat, 1) + ' %', 'du vol avec un moteur à 100 %', '', A.satLow > 5),
  ].join('');
  const h = S.dec.header;
  $('#meta').textContent = `${h.firmware || 'Firmware inconnu'} · log à ${fr(A.fs, 0)} Hz · ${fr(S.dec.frames, 0)} échantillons${A.hasRpm ? ' · eRPM présent' : ''}${A.vbat ? ` · batterie ${fr(A.vbat.start, 1)} V → ${fr(A.vbat.min, 1)} V` : ''}`;
}
function renderHw(H) {
  const li = (t, f) => `<li${f ? ' class="fact"' : ''}>${esc(t)}</li>`;
  $('#hwChecks').innerHTML = H.checks.map(t => li(t)).join('') + H.facts.map(t => li(t, true)).join('');
}
const hwLabel = H => `${String(H.prop).replace('.', ',')}″ ${H.blades} pales${H.stator ? ', moteurs ' + H.stator : ''}${H.kv ? ' ' + H.kv + ' KV' : ''}${H.cells ? ', ' + H.cells + 'S' : ''}${H.weight ? ', ' + H.weight + ' g' : ''}`;
const kpi = (b, s, sm, hl) => `<div class="kpi${hl ? ' hl' : ''}"><b>${esc(b)}</b><span>${esc(s)}</span>${sm ? `<small>${esc(sm)}</small>` : ''}</div>`;

// ---------- Canvas helpers
function setup(cv) {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, w = Math.max(280, r.width), h = +(cv.dataset.h || (cv.dataset.h = cv.getAttribute('height')));
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.height = h + 'px';
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); return { g, w, h };
}
function axes(g, w, h, pad, xr, yr, xt, yt, xl, yl, col) {
  g.font = '12px -apple-system,BlinkMacSystemFont,Inter,Arial,sans-serif'; g.lineWidth = 1;
  const X = x => pad.l + (x - xr[0]) / (xr[1] - xr[0]) * (w - pad.l - pad.r), Y = y => pad.t + (1 - (y - yr[0]) / (yr[1] - yr[0])) * (h - pad.t - pad.b);
  g.strokeStyle = col.grid; g.fillStyle = col.mute; g.textAlign = 'right'; g.textBaseline = 'middle';
  for (const y of yt) { g.beginPath(); g.moveTo(pad.l, Y(y)); g.lineTo(w - pad.r, Y(y)); g.stroke(); g.fillText(yl(y), pad.l - 8, Y(y)); }
  g.textAlign = 'center'; g.textBaseline = 'top';
  let last = -1e9;
  for (const x of xt) { const px = X(x); if (px - last < 46 || px > w - 26) continue; g.fillText(xl(x), px, h - pad.b + 8); last = px; }
  return { X, Y };
}
const ticks = (a, b, n) => { const st = Math.pow(10, Math.floor(Math.log10((b - a) / n))), m = [1, 2, 5, 10].find(m => (b - a) / (st * m) <= n) * st; const o = []; for (let v = Math.ceil(a / m) * m; v <= b + 1e-9; v += m) o.push(+v.toFixed(6)); return o; };
function hover(cv, fn) {
  const tip = cv.parentElement.querySelector('.tip');
  const move = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; const html = fn(x, y); if (!html) { tip.style.display = 'none'; return; } tip.innerHTML = html; tip.style.display = 'block'; const tw = tip.offsetWidth; tip.style.left = Math.min(cv.offsetLeft + x + 14, cv.offsetLeft + r.width - tw) + 'px'; tip.style.top = (cv.offsetTop + y - 40) + 'px'; };
  const hide = () => { tip.style.display = 'none'; cv._hx = null; cv._redraw && cv._redraw(); };
  // touch: a tap shows the value and it stays until a tap elsewhere (pointerleave fires right after the finger lifts)
  cv.onpointermove = move; cv.onpointerdown = move; cv.onpointerleave = e => { if (e.pointerType !== 'touch') hide(); };
  document.addEventListener('pointerdown', e => { if (e.pointerType === 'touch' && e.target !== cv && tip.style.display === 'block') hide(); });
}

// ---------- Noise
function smooth(a, k) { const o = new Float64Array(a.length); for (let i = 0; i < a.length; i++) { let s = 0, n = 0; for (let j = Math.max(0, i - k); j <= Math.min(a.length - 1, i + k); j++) { s += a[j]; n++; } o[i] = s / n; } return o; }
function renderNoise() {
  const A = S.A, has = !!A;
  for (const id of ['#noise .chartcard', '#noiseFind']) document.querySelectorAll(id).forEach(e => e.classList.toggle('hidden', !has));
  if (!has) { $('#noiseTitle').textContent = 'Le bruit, fréquence par fréquence.'; $('#noiseLead').textContent = 'Ajoutez un log Blackbox pour voir le spectre du bruit.'; return; }
  const nf = A.noise.filt, nz = S.recs && S.recs.target.nz ? S.recs.target.nz.g : 1, cls = nf < 0.7 * nz ? 'très propre' : nf < 1.6 * nz ? 'propre' : nf < 3 * nz ? 'moyen' : 'bruyant';
  $('#noiseTitle').textContent = `Un gyro ${cls}${A.resonance ? `, une résonance à ${A.resonance.hz} Hz` : ''}.`;
  $('#noiseLead').innerHTML = A.noise.unf != null
    ? `Les filtres ramènent le bruit au-dessus de 80 Hz de <b>${esc(fr(A.noise.unf, 0))} °/s</b> à <b>${esc(fr(nf, 1))} °/s</b>. ${A.hasRpm ? 'La ligne pointillée suit la fréquence des moteurs mesurée par l\'eRPM.' : 'Pas d\'eRPM dans le log : le filtre RPM n\'est pas actif.'}`
    : `Bruit gyro filtré au-dessus de 80 Hz : <b>${esc(fr(nf, 1))} °/s</b>. Le gyro brut n'est pas dans le log.`;
  drawSpec(); drawHeat();
  const res = A.resonance, idle = A.idleHz;
  $('#noiseFind').innerHTML = [
    [res ? res.hz + ' Hz' : 'Aucune', 'résonance du châssis, présente à tous les gaz'],
    [idle ? fr(idle, 0) + ' Hz' : '–', 'fréquence moteur au ralenti (eRPM)'],
    [A.noise.dterm != null ? fr(A.noise.dterm, 1) : '–', 'bruit du terme D > 80 Hz, en unités PID'],
  ].map(([b, s]) => `<div><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join('');
}
function segBind(id, key, fn) {
  $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $(id).querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); S[key] = key === 'specAx' ? +b.dataset.v : b.dataset.v; fn(); });
}
segBind('#specSrc', 'specSrc', () => drawSpec()); segBind('#specAx', 'specAx', () => drawSpec());
function drawSpec() {
  const A = S.A; if (!A) return;
  const cv = $('#cSpec'), { g, w, h } = setup(cv), sec = $('#noise');
  const col = { grid: 'rgba(255,255,255,.08)', mute: '#a1a1a6' };
  const ax = A.axes[S.specAx], axc = css(sec, ['--roll', '--pitch', '--yaw'][S.specAx]);
  let series = [];
  const toDb = sp => smooth(Array.from(sp.P, p => ANA.db(p)), 2);
  if (S.specSrc === 'gyro') {
    if (ax.su) series.push({ name: 'Gyro brut', y: toDb(ax.su), df: ax.su.df, c: axc, a: 0.35, lw: 1.5 });
    series.push({ name: 'Gyro filtré', y: toDb(ax.sf), df: ax.sf.df, c: axc, a: 1, lw: 2 });
  } else if (ax.sd) series.push({ name: 'Terme D', y: toDb(ax.sd), df: ax.sd.df, c: axc, a: 1, lw: 2 });
  const nyq = A.fs / 2;
  if (!series.length) { g.fillStyle = col.mute; g.font = '15px -apple-system,Inter,sans-serif'; g.fillText('Pas de terme D sur cet axe (D = 0).', 20, 40); $('#specLeg').innerHTML = ''; hover(cv, () => null); return; }
  let lo = 1e9, hi = -1e9; for (const s of series) for (let k = 1; k < s.y.length; k++) { lo = Math.min(lo, s.y[k]); hi = Math.max(hi, s.y[k]); }
  lo = Math.floor(Math.max(lo, hi - 70) / 10) * 10; hi = Math.ceil(hi / 10) * 10;
  const pad = { l: 46, r: 12, t: 12, b: 30 };
  const { X, Y } = axes(g, w, h, pad, [0, nyq], [lo, hi], ticks(0, nyq, 8), ticks(lo, hi, 5), x => x + ' Hz', y => y + ' dB', col);
  // marked bands
  g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(X(20), pad.t, X(100) - X(20), h - pad.t - pad.b);
  g.fillStyle = col.mute; g.textAlign = 'left'; g.fillText('propwash', X(22), pad.t + 2);
  if (A.resonance && S.specSrc === 'gyro') { g.strokeStyle = '#2997ff'; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(X(A.resonance.hz), pad.t); g.lineTo(X(A.resonance.hz), h - pad.b); g.stroke(); g.setLineDash([]); g.fillStyle = '#f5f5f7'; g.fillText('résonance ' + A.resonance.hz + ' Hz', Math.min(X(A.resonance.hz) + 6, w - 130), pad.t + 2); }
  for (const s of series) {
    g.globalAlpha = s.a; g.strokeStyle = s.c; g.lineWidth = s.lw; g.lineJoin = 'round'; g.beginPath();
    for (let k = 1; k < s.y.length; k++) { const x = X(k * s.df); k === 1 ? g.moveTo(x, Y(Math.max(lo, s.y[k]))) : g.lineTo(x, Y(Math.max(lo, s.y[k]))); }
    g.stroke(); g.globalAlpha = 1;
  }
  if (cv._hx != null) { g.strokeStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.moveTo(cv._hx, pad.t); g.lineTo(cv._hx, h - pad.b); g.stroke(); }
  $('#specLeg').innerHTML = series.map(s => `<span><i style="background:${s.c};opacity:${s.a < 1 ? .45 : 1}"></i>${esc(s.name)}</span>`).join('') + `<span>${['Roll', 'Pitch', 'Yaw'][S.specAx]} · résolution ${fr(series[0].df, 1)} Hz</span>`;
  cv._redraw = drawSpec;
  hover(cv, (x) => {
    if (x < pad.l || x > w - pad.r) return null;
    const f = (x - pad.l) / (w - pad.l - pad.r) * nyq, k = Math.round(f / series[0].df);
    cv._hx = x; requestAnimationFrame(drawSpec);
    return `<b>${fr(k * series[0].df, 0)} Hz</b><br>` + series.map(s => `${esc(s.name)} : ${fr(s.y[k], 1)} dB`).join('<br>');
  });
}
function drawHeat() {
  const A = S.A; if (!A) return;
  const cv = $('#cHeat'), { g, w, h } = setup(cv), H = A.heat, nb = H.nb, nk = H.m[0].length, nyq = A.fs / 2;
  const col = { grid: 'rgba(255,255,255,.08)', mute: '#a1a1a6' };
  const pad = { l: 46, r: 12, t: 10, b: 30 };
  const vals = []; for (let b = 0; b < nb; b++) if (H.c[b]) for (let k = 2; k < nk; k++) vals.push(Math.log10(H.m[b][k] + 1e-9));
  vals.sort((a, b) => a - b);
  const vlo = vals[Math.floor(vals.length * 0.05)] || 0, vhi = vals[Math.floor(vals.length * 0.995)] || 1;
  const pw = Math.round(w - pad.l - pad.r), ph = Math.round(h - pad.t - pad.b);
  const img = g.createImageData(pw, ph), dpr = 1;
  const stops = [[11, 26, 51], [41, 151, 255], [232, 242, 255]];
  const cmap = t => { t = Math.max(0, Math.min(1, t)); const s = t < .6 ? 0 : 1, u = t < .6 ? t / .6 : (t - .6) / .4; return stops[s].map((c, i) => c + (stops[s + 1][i] - c) * u); };
  for (let py = 0; py < ph; py++) {
    const b = Math.min(nb - 1, Math.floor((1 - py / ph) * nb));
    for (let px = 0; px < pw; px++) {
      const k = Math.min(nk - 1, Math.round(px / pw * (nk - 1))), i = (py * pw + px) * 4;
      if (!H.c[b]) { img.data[i] = 20; img.data[i + 1] = 20; img.data[i + 2] = 22; img.data[i + 3] = 255; continue; }
      const c = cmap((Math.log10(H.m[b][k] + 1e-9) - vlo) / (vhi - vlo));
      img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = 255;
    }
  }
  const tmp = document.createElement('canvas'); tmp.width = pw; tmp.height = ph; tmp.getContext('2d').putImageData(img, 0, 0);
  g.drawImage(tmp, pad.l, pad.t, pw, ph);
  const { X, Y } = axes(g, w, h, pad, [0, nyq], [0, 100], ticks(0, nyq, 8), [0, 25, 50, 75, 100], x => x + ' Hz', y => y + ' %', { grid: 'rgba(0,0,0,0)', mute: col.mute });
  if (A.motorHz) {
    g.strokeStyle = '#fff'; g.lineWidth = 2; g.setLineDash([6, 5]); g.beginPath(); let st = false;
    A.motorHz.forEach((hz, b) => { if (!hz || !H.c[b]) return; const x = X(Math.min(nyq, hz)), y = Y((b + 0.5) / nb * 100); st ? g.lineTo(x, y) : g.moveTo(x, y); st = true; });
    g.stroke(); g.setLineDash([]);
  }
  $('#heatLeg2').classList.toggle('hidden', !A.motorHz);
  $('#heatNote').textContent = 'Gyro brut roll + pitch · axe vertical : gaz';
  hover(cv, (x, y) => {
    if (x < pad.l || x > w - pad.r || y < pad.t || y > h - pad.b) return null;
    const f = (x - pad.l) / pw * nyq, t = 100 - (y - pad.t) / ph * 100, b = Math.min(nb - 1, Math.floor(t / 100 * nb)), k = Math.round(f / H.df);
    if (!H.c[b]) return `${fr(t, 0)} % de gaz : pas de données`;
    return `<b>${fr(f, 0)} Hz · ${fr(t, 0)} % de gaz</b><br>${fr(10 * Math.log10(H.m[b][k] + 1e-9), 0)} dB${A.motorHz && A.motorHz[b] ? `<br>moteurs ≈ ${fr(A.motorHz[b], 0)} Hz` : ''}`;
  });
}

// ---------- Step response
function renderStep() {
  const A = S.A, card = $('#step .chartcard');
  card.classList.toggle('hidden', !A);
  if (!A) { $('#stepLead').textContent = 'Ajoutez un log Blackbox pour mesurer la réponse.'; $('#axes3').innerHTML = ''; return; }
  const st = A.step, names = ['Roll', 'Pitch', 'Yaw'], vars = ['--roll', '--pitch', '--yaw'];
  const o = [0, 1].filter(a => st[a]).map(a => st[a].ovs);
  const worst = o.length ? Math.max(...o) : null;
  $('#stepTitle').textContent = worst == null ? 'Pas assez de mouvements de sticks.' : worst > 1.35 ? 'Un peu trop de rebond.' : worst < 1.0 && [0, 1].some(a => st[a] && st[a].t50 > S.recs.target.t50 * 1.15) ? 'Une réponse un peu molle.' : 'Une réponse nette et bien amortie.';
  $('#stepLead').innerHTML = worst == null ? 'La réponse indicielle demande des mouvements francs (flips, rolls) sur roll et pitch.' : '';
  $('#stepLead').hidden = worst != null;
  const St = REC.STYLES[S.style] || REC.STYLES.freestyle, tg = S.recs.target, ovMax = 35;
  const lagMax = tg.lag != null ? tg.lag + St.lagT : null;
  const pill = (ok, txtOk, txtBad) => `<em class="vd ${ok ? 'ok' : 'bad'}">${ok ? txtOk : txtBad}</em>`;
  const row = (lbl, val, v) => `<div class="mr"><span>${lbl}</span><b>${val}</b>${v || ''}</div>`;
  $('#axes3').innerHTML = st.map((s, a) => {
    const head = `<h4><i style="background:var(${vars[a]})"></i>${names[a]}</h4>`;
    if (!s) return `<div class="ax">${head}<p>Pas assez de mouvements francs sur cet axe pour mesurer.</p></div>`;
    const ov = (s.ovs - 1) * 100, oMax = ovMax, tMax = tg.t50 * (a === 2 ? 1.6 : 1.15), lg = A.lag[a], lMax = lagMax != null ? lagMax * (a === 2 ? 1.5 : 1) + 3 : null;
    return `<div class="ax">${head}`
      + row('Dépassement', `${ov >= 0 ? '+' : ''}${fr(ov, 0)} %`, pill(ov <= oMax, 'Bon', 'Trop haut'))
      + row('Temps de réponse', `${fr(s.t50, 0)} ms`, pill(s.t50 <= tMax, 'Bon', 'Lent'))
      + (lg != null ? row('Retard sur le stick', `${fr(lg, 1)} ms`, lMax != null ? pill(lg <= lMax, 'Bon', 'Élevé') : '') : '')
      + `<p class="axn">Cible : dépassement ≤ ${oMax} %, réponse ≤ ${fr(tMax, 0)} ms${lMax != null && lg != null ? `, retard ≤ ${fr(lMax, 0)} ms` : ''}. Mesuré sur ${s.n} mouvements.</p></div>`;
  }).join('');
  drawStep(); renderModel();
}
function drawStep() {
  const A = S.A; if (!A) return;
  const cv = $('#cStep'), sec = $('#step'), { g, w, h } = setup(cv);
  const col = { grid: css(sec, '--line'), mute: css(sec, '--mute') };
  const pad = { l: 40, r: 64, t: 12, b: 30 }, tMax = 300;
  const { X, Y } = axes(g, w, h, pad, [0, tMax], [0, 1.5], ticks(0, tMax, 6), [0, 0.5, 1, 1.5], x => x + ' ms', y => fr(y, 1), col);
  g.strokeStyle = col.mute; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(X(0), Y(1)); g.lineTo(X(tMax), Y(1)); g.stroke(); g.setLineDash([]);
  const cols = ['--roll', '--pitch', '--yaw'].map(v => css(sec, v)), names = ['Roll', 'Pitch', 'Yaw'];
  const ends = [];
  A.step.forEach((s, a) => {
    if (!s) return;
    g.strokeStyle = cols[a]; g.lineWidth = 2; g.beginPath();
    s.t.forEach((t, i) => { if (t > tMax) return; const y = s.y[i] / s.final; i ? g.lineTo(X(t), Y(Math.min(1.5, Math.max(0, y)))) : g.moveTo(X(t), Y(y)); });
    g.stroke();
    const li = s.t.findIndex(t => t >= tMax) - 1; ends.push({ a, y: Y(s.y[Math.max(0, li)] / s.final) });
  });
  ends.sort((p, q) => p.y - q.y); for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 15) ends[i].y = ends[i - 1].y + 15;
  g.font = '600 12px -apple-system,Inter,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
  ends.forEach(e => { g.fillStyle = css(sec, '--ink'); g.fillText(names[e.a], X(tMax) + 8, e.y); });
  if (cv._hx != null) { g.strokeStyle = col.mute; g.beginPath(); g.moveTo(cv._hx, pad.t); g.lineTo(cv._hx, h - pad.b); g.stroke(); }
  cv._redraw = drawStep;
  hover(cv, x => {
    if (x < pad.l || x > w - pad.r) return null;
    const t = (x - pad.l) / (w - pad.l - pad.r) * tMax; cv._hx = x; requestAnimationFrame(drawStep);
    return `<b>${fr(t, 0)} ms</b><br>` + A.step.map((s, a) => s ? `${names[a]} : ${fr(s.y[Math.min(s.y.length - 1, Math.round(t / 1000 * A.fs))] / s.final, 2)}` : '').filter(Boolean).join('<br>');
  });
}

// ---------- ESC
const LVL = { set: ['À régler', 'acc'], keep: ['À garder', 'ok'], check: ['À vérifier', 'warn'], info: ['Info', 'mute'] };
function renderEsc() {
  const b = $('#escBody'), P = S.escInfo, E = S.recs && S.recs.esc, fw = S.escFw;
  const photoErr = P && P.error ? `<p class="meta">${esc(P.error)}</p>` : '';
  if (!E) {
    $('#escDl').classList.add('hidden');
    $('#escTitle').textContent = 'Vos ESC.';
    b.innerHTML = `<div class="empty">${photoErr ? esc(P.error) + ' ' : ''}Indiquez le firmware de vos ESC dans « Vos ESC » (BLHeli_S, Bluejay, BLHeli_32 ou AM32), ou ajoutez une capture de leur configurateur : Tune ta chèvre vérifie la compatibilité avec Betaflight (DShot, filtre RPM, ralenti) et propose les réglages ESC adaptés à votre drone.</div>`;
    return;
  }
  $('#escTitle').textContent = `${fw.label}${fw.version ? ' ' + fw.version : ''} : les réglages de vos ESC.`;
  const ident = E.ident.slice(); if (fw.src === 'photo') ident.push(['Source', 'lu sur la photo par Claude']);
  const img = S.escFile && P && !P.error ? `<img alt="Configuration ESC envoyée" src="${URL.createObjectURL(S.escFile)}" style="margin-top:18px">` : '';
  const warn = E.warn.map(t => `<p>${esc(t)}</p>`).join(''), info = E.info.map(t => `<p class="inf">${esc(t)}</p>`).join('');
  const hasCur = E.rows.some(r => r.cur != null && r.cur !== '');
  const rows = E.rows.map(r => { const [l, c] = LVL[r.lvl] || LVL.set; return `<tr><td data-l="Réglage" class="k">${esc(r.name)}</td>${hasCur ? `<td data-l="Actuel" class="n">${esc(r.cur ?? '')}</td>` : ''}<td data-l="Conseillé" class="new">${esc(r.to)}</td><td data-l="Statut"><span class="lvl ${c}">${l}</span></td><td data-l="Pourquoi" class="why">${esc(r.why)}</td></tr>`; }).join('');
  b.innerHTML = `<div class="esc"><div><dl class="kv">${ident.map(r => `<dt>${esc(r[0])}</dt><dd>${esc(r[1])}</dd>`).join('')}</dl>${img}${photoErr}</div><div class="notes" style="margin-top:0">${warn}${info}${!warn && !info ? '<p class="inf">Aucune incompatibilité détectée entre ces ESC, ce drone et Betaflight ' + esc(S.v) + '.</p>' : ''}</div></div>
    <div class="cmp esctab"><table class="stack"><thead><tr><th>Réglage (nom dans le configurateur)</th>${hasCur ? '<th>Actuel</th>' : ''}<th>Conseillé</th><th>Statut</th><th>Pourquoi</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="meta" style="margin-top:14px">À appliquer vous-même dans ${esc(fw.tool)}, hélices retirées. Les changements côté Betaflight (DShot, ralenti, télémétrie) sont dans la proposition plus bas.</p></div>`;
  $('#escDl').classList.remove('hidden');
}
$('#dlEsc').addEventListener('click', () => { const E = S.recs && S.recs.esc; if (E && S.escFw) save(fname('esc'), escSheet(E, S.escFw), $('#dlEscSt')); });
function escSheet(E, fw) {
  const L = [`# Tune ta chèvre — réglages ESC conseillés`, `# ${new Date().toLocaleString('fr-FR')}`, ''];
  E.ident.forEach(r => L.push(`${r[0]} : ${r[1]}`)); L.push('');
  if (E.warn.length) { L.push('ATTENTION'); E.warn.forEach(w => L.push('- ' + w)); L.push(''); }
  E.rows.forEach(r => { L.push(`${r.name} : ${r.to}${r.cur ? `   (actuel : ${r.cur})` : ''}   [${(LVL[r.lvl] || LVL.set)[0]}]`); L.push(`   ${r.why}`); });
  if (E.info.length) { L.push(''); E.info.forEach(w => L.push('- ' + w)); }
  L.push('', 'Réglages à faire dans ' + fw.tool + ', hélices retirées. Tune ta chèvre n’écrit rien dans les ESC.');
  return L.join('\n') + '\n';
}

// ---------- Recommendations
function renderRecs() {
  const R = S.recs;
  $('#notes').innerHTML = R.notes.map(n => `<p>${esc(n)}</p>`).join('');
  $('#recs').innerHTML = R.items.map((it, i) => `<div class="rec${it.on ? '' : ' off'}">
    <div><div class="grp">${esc(it.group)}</div><h3>${esc(it.title)}</h3></div>
    ${it.changes.length ? `<input type="checkbox" class="tog" data-i="${i}" ${it.on ? 'checked' : ''} aria-label="Appliquer : ${esc(it.title)}">` : '<span class="chip">Aucun changement</span>'}
    <p>${esc(it.why)}</p>
    ${it.changes.length ? `<div class="chips">${it.changes.map(c => `<span class="chip">${esc(c.key)} <s>${esc(c.from)}</s> → <b>${esc(c.to)}</b></span>`).join('')}</div>` : ''}
  </div>`).join('');
  const n = R.items.filter(i => i.on).reduce((s, i) => s + i.changes.length, 0);
  $('#tuneTitle').textContent = n ? `${n} réglages pour aller plus loin.` : 'Rien à changer.';
}
$('#recs').addEventListener('change', e => {
  const t = e.target.closest('.tog'); if (!t) return;
  S.recs.items[+t.dataset.i].on = t.checked; t.closest('.rec').classList.toggle('off', !t.checked);
  const n = S.recs.items.filter(i => i.on).reduce((s, i) => s + i.changes.length, 0);
  $('#tuneTitle').textContent = n ? `${n} réglages pour aller plus loin.` : 'Rien à changer.';
  renderCompare(); renderSummary();
});

// ---------- Compare & CLI
const activeChanges = () => { const m = new Map(); for (const it of S.recs.items) if (it.on) for (const c of it.changes) m.set(c.key, c); return [...m.values()]; };
function meta() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return { versionLabel: CLI.VERSIONS.find(v => v.id === S.v).label, date: `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`, summary: `${hwLabel(S.recs.hw)}, ${REC.STYLES[S.style].label.toLowerCase()}` };
}
function buildFiles() {
  const ch = activeChanges();
  const from = activeProfile(), to = targetProfile();
  const t = CLI.retarget(ch, S.parsed, S.v, S.cur, to);
  const profileNote = to === from ? `Profil PID ${to + 1} (« profile ${to} » dans le CLI)` : `Profil PID ${to + 1} (« profile ${to} » dans le CLI) : copie du profil ${from + 1} avec les réglages proposés`;
  const changes = CLI.changesText(t.changes, t.p, S.v, { ...meta(), profileNote });
  const full = S.parsed ? CLI.applyToFile(t.p, t.changes, S.v) : null;
  return { ch, changes, full, unknown: t.unknown };
}
// PID profile that receives the tune (0-based like the CLI; shown 1-based like Betaflight Configurator)
const activeProfile = () => S.parsed ? S.parsed.activeProfile : 0;
const targetProfile = () => S.profile ?? activeProfile();
function renderProfile(unknown) {
  const from = activeProfile(), to = targetProfile();
  const list = from > 2 ? [0, 1, 2, from] : [0, 1, 2]; // 2025.12+ has a 4th profile: offered only when it is the one in use
  $('#profSeg').innerHTML = list.map(n => `<button type="button" data-p="${n}" aria-pressed="${n === to}">Profil ${n + 1}</button>`).join('');
  $('#profWarn').textContent = `Attention : le profil ${to + 1} sera écrasé par les réglages proposés.`;
  // only shown when the target holds settings the tool cannot reset
  const h = $('#profHint'); h.hidden = !unknown.length;
  h.textContent = unknown.length ? `À vérifier à la main dans le profil ${to + 1} : ${unknown.join(', ')}.` : '';
}
// Bring the chosen profile to the top of both CLI panes
function showProfile() {
  const pre = $('#preNew'), row = [...pre.children].find(d => d.textContent.trim() === `profile ${targetProfile()}`) || pre.querySelector('.add');
  if (row) pre.scrollTop = $('#preCur').scrollTop = Math.max(0, row.offsetTop - pre.offsetTop - 12);
}
$('#profSeg').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  S.profile = +b.dataset.p; renderCompare();
  $(`#profSeg [data-p="${S.profile}"]`).focus({ preventScroll: true });
});
const CATS = [['PID', /^(p_|i_|d_|f_|d_min|d_max|simplified_(master|pi|i_|d_|feedforward|pitch|dmax))/], ['Filtres', /^(gyro_|dterm_|dyn_notch|dyn_lpf|rpm_|simplified_(gyro|dterm))/], ['Moteurs et ESC', /^(dshot|motor_|dyn_idle|idle_min_rpm|thrust|vbat_sag)/], ['Rates', /^(rates_type|roll_|pitch_|yaw_)/], ['Comportement', /./]];
function renderCompare() {
  injCancel(); // a pending confirmation no longer matches what is shown
  const { ch, changes, full, unknown } = buildFiles();
  renderProfile(unknown);
  const groups = CATS.map(([n]) => ({ n, rows: [] }));
  for (const c of ch) { const gi = CATS.findIndex(([, re]) => re.test(c.key)); groups[gi].rows.push(c); }
  const body = groups.filter(g => g.rows.length).map(g => `<tr class="cat"><td colspan="4">${esc(g.n)}</td></tr>` + g.rows.map(c => {
    const a = +c.from, b = +c.to, num = isFinite(a) && isFinite(b) && c.from !== '' && c.from != null;
    let bar = '';
    if (num) { const mx = Math.max(Math.abs(a), Math.abs(b), 1), pa = Math.abs(a) / mx * 100, pb = Math.abs(b) / mx * 100; bar = `<div class="bar" title="${esc(c.from)} → ${esc(c.to)}"><i style="left:0;width:${Math.min(pa, pb)}%;background:var(--mute);opacity:.5"></i><i style="left:${Math.min(pa, pb)}%;width:${Math.abs(pb - pa)}%;background:${b > a ? 'var(--acc)' : 'var(--warn)'}"></i></div>`; }
    const pct = num && a ? `${b > a ? '+' : ''}${fr((b - a) / Math.abs(a) * 100, 0)} %` : '';
    return `<tr><td class="k">${esc(c.key)}</td><td class="n">${esc(c.from ?? '–')}</td><td class="n new">${esc(c.to)}</td><td>${bar}<small style="color:var(--mute)">${esc(pct)}</small></td></tr>`;
  }).join('')).join('');
  $('#cmpT tbody').innerHTML = body || '<tr><td colspan="4">Aucun changement sélectionné.</td></tr>';
  // Side by side
  const curText = S.parsed ? S.cliTextUsed : '# Aucun CLI fourni : seuls les changements sont disponibles.\n';
  const newText = full || changes;
  // The CLI counts profiles from 0: the text stays as Betaflight needs it, with the 1-based name shown next to it (CSS, never copied).
  // Profiles that do not receive the tune are dimmed.
  const target = targetProfile();
  const marks = (lines, side) => { let sec = null; return lines.map(l => {
    const t = (l || '').trim(), m = /^(rate)?profile\s+(\d+)$/.exec(t);
    if (/^#\s*(restore|save|master)/.test(t)) sec = null;
    if (!m) return { dim: sec !== null && sec !== target };
    const n = +m[2]; sec = m[1] ? null : n;
    if (m[1]) return { label: `Rates ${n + 1}` };
    return { dim: n !== target, label: `Profil ${n + 1}` + (side === 'new' ? n === target ? ' : reçoit les réglages' : ' : inchangé' : '') };
  }); };
  const lineHtml = (l, side, other, mark) => {
    const hit = /^\s*(set|profile)\s/.test(l) && (other == null || other.trim() !== l.trim());
    const cls = hit ? (side === 'cur' ? 'del' : 'add') : /^\s*#/.test(l) ? 'cm' : '';
    const all = [cls, mark.dim && 'dim'].filter(Boolean).join(' ');
    return `<div${all ? ` class="${all}"` : ''}${mark.label ? ` data-label="${mark.label}"` : ''}>${esc(l) || ' '}</div>`;
  };
  // Align both files line by line (LCS on lines, with changed 'set' lines paired)
  const A1 = curText.replace(/\r/g, '').split('\n'), B1 = newText.split('\n'), rowsA = [], rowsB = [];
  // 'set' lines are paired by section + name, since every profile repeats the same names
  const tags = lines => { let sec = ''; return lines.map(l => { const t = l.trim(), m = /^set\s+(\S+)\s*=/.exec(t); if (/^(rate)?profile\s+\d+/.test(t)) sec = t; else if (/^#\s*master/.test(t)) sec = ''; return m ? `set ${sec} ${m[1]}` : t; }); };
  const TA = tags(A1), TB = tags(B1);
  const n1 = A1.length, m1 = B1.length;
  if (n1 * m1 < 6e6) {
    const L = Array.from({ length: n1 + 1 }, () => new Uint16Array(m1 + 1));
    for (let i = n1 - 1; i >= 0; i--) for (let j = m1 - 1; j >= 0; j--) L[i][j] = TA[i] === TB[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n1 || j < m1) {
      if (i < n1 && j < m1 && TA[i] === TB[j]) { rowsA.push(A1[i++]); rowsB.push(B1[j++]); }
      else if (j < m1 && (i === n1 || L[i][j + 1] >= L[i + 1][j])) { rowsA.push(null); rowsB.push(B1[j++]); }
      else { rowsA.push(A1[i++]); rowsB.push(null); }
    }
  } else { // too long for a full alignment: the proposed file only adds or edits lines, so walk both together
    let i = 0, j = 0; const left = new Map(); TA.forEach(t => left.set(t, (left.get(t) || 0) + 1));
    while (i < n1 || j < m1) {
      if (i < n1 && j < m1 && TA[i] === TB[j]) { left.set(TA[i], left.get(TA[i]) - 1); rowsA.push(A1[i++]); rowsB.push(B1[j++]); }
      else if (j < m1 && !(left.get(TB[j]) > 0)) { rowsA.push(null); rowsB.push(B1[j++]); }
      else { if (i < n1) { left.set(TA[i], left.get(TA[i]) - 1); rowsA.push(A1[i++]); rowsB.push(null); } else { rowsA.push(null); rowsB.push(B1[j++]); } }
    }
  }
  const blank = '<div class="gap"> </div>';
  const mA = marks(rowsA, 'cur'), mB = marks(rowsB, 'new');
  $('#preCur').innerHTML = rowsA.map((l, i) => l == null ? blank : lineHtml(l, 'cur', rowsB[i], mA[i])).join('');
  $('#preNew').innerHTML = rowsB.map((l, i) => l == null ? blank : lineHtml(l, 'new', rowsA[i], mB[i])).join('');
  showProfile();
  $('#dlFull').disabled = !full; $('#dlFull').title = full ? '' : 'Ajoutez votre CLI pour obtenir le fichier complet';
  S.files = { changes, full };
}

// ---------- Direct injection into the drone (USB, through its CLI)
const injBtn = $('#inject');
let injPending = null; // { session, commands, target }: drone read, waiting for the pilot's confirmation
let injBackup = null;  // { name, data }: the drone's configuration before the injection
const injSay = (title, text, err) => { const h = $('#injHint'); h.innerHTML = `<b>${esc(title)}</b>${text ? ' ' + esc(text) : ''}`; h.classList.toggle('err', !!err); $('#injBox').classList.remove('hidden'); };
const injBar = f => { const b = $('#injBar'); b.classList.toggle('hidden', f == null); b.firstElementChild.style.width = Math.round((f || 0) * 100) + '%'; };
const injAsk = on => { $('#injGo').classList.toggle('hidden', !on); $('#injNo').classList.toggle('hidden', !on); };
const injEnd = () => { injPending = null; usbBusy = false; injBtn.disabled = usbBtn.disabled = false; usbQuietUntil = Date.now() + 20000; injAsk(false); injBar(null); };
const injProgress = (t, f) => { injSay(t, 'Le drone doit rester branché.'); injBar(f); };
async function injCancel(say) {
  const p = injPending; if (!p) return;
  injPending = null; injAsk(false);
  injSay('Injection annulée.', 'Rien n\'a été modifié sur le drone.' + (say || ''));
  await p.session.cancel(); injEnd();
}
function injInit() {
  if (USB.present() && USB.allowed()) return;
  injBtn.disabled = true; injBtn.classList.add('off');
  injSay('Injection directe indisponible ici.', USB.present() ? 'Cette vue interdit l\'accès USB. Ouvrez tunetachevre.fr dans Chrome ou Edge.' : 'Elle fonctionne dans Chrome ou Edge sur ordinateur, et dans Chrome sur Android. Vous pouvez toujours télécharger le CLI.', true);
}
// What to write, computed on the configuration just read from the drone. Throws when it is not the drone (or firmware) of the analysis.
function injPlan(text) {
  const live = CLI.parse(text), known = S.parsed, stop = m => Object.assign(new Error(m), { code: 'plan' });
  const id = p => (/^mcu_id\s+(\S+)/m.exec(p.lines.join('\n')) || [])[1];
  if (!live.version) throw stop('Sa version de Betaflight est illisible.');
  if (CLI.versionNear(live.version).id !== S.v) throw stop(`Il est sous Betaflight ${live.version}, mais les réglages ont été calculés pour ${CLI.VERSIONS.find(v => v.id === S.v).label}. Relisez ce drone puis relancez l'analyse.`);
  if (known && id(known) && id(live) && id(known) !== id(live)) throw stop('Ce n\'est pas le drone de l\'analyse. Branchez le bon drone, ou relisez celui-ci puis relancez l\'analyse.');
  // The profile and rates that were analysed, even if the pilot has switched profile since
  const p = { ...live, activeProfile: known ? known.activeProfile : live.activeProfile, activeRate: known ? known.activeRate : live.activeRate };
  const t = CLI.retarget(activeChanges(), p, S.v, CLI.effective(p, S.v), targetProfile());
  return { craft: live.craft, commands: CLI.commands(t.changes, t.p, S.v) };
}
injBtn.addEventListener('click', async () => {
  if (usbBusy) { injSay('Le drone est déjà en cours de lecture.', 'Attendez la fin puis réessayez.', true); return; }
  if (!S.files) return;
  usbBusy = true; injBtn.disabled = usbBtn.disabled = true; // the profile buttons stay usable: they cancel the confirmation
  let session = null, port;
  try {
    const known = (await USB.api().getPorts()).filter(p => p.connected !== false);
    port = known.length === 1 ? known[0] : await USB.api().requestPort();
  } catch (e) {
    injEnd(); usbQuietUntil = 0;
    if (e.name !== 'NotFoundError') injSay('Connexion impossible.', e.message, true); // NotFoundError: chooser closed
    return;
  }
  try {
    injSay('Connexion au drone…', '');
    const files = S.files;
    session = await USB.openInjection(port, { progress: injProgress });
    if (S.files !== files || !resultsShown()) throw Object.assign(new Error('Les réglages affichés ont changé pendant la lecture. Recommencez.'), { code: 'plan' });
    const plan = injPlan(session.cli), n = plan.commands.filter(c => c.startsWith('set ')).length, target = targetProfile() + 1;
    if (!n) throw Object.assign(new Error('Aucun réglage à changer.'), { code: 'plan' });
    const d = new Date(), p2 = x => String(x).padStart(2, '0');
    injBackup = { name: `sauvegarde_${(plan.craft || 'drone').replace(/[^\w-]+/g, '_')}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.txt`, data: session.cli };
    save(injBackup.name, injBackup.data, $('#injBakSt')); $('#injBak').classList.remove('hidden');
    injPending = { session, commands: plan.commands, target }; const mine = injPending;
    session.closed.then(() => { if (injPending === mine) { injEnd(); injSay('Le drone a été débranché.', 'Rien n\'a été modifié.', true); } });
    injBar(null); injAsk(true);
    injSay(`Drone${plan.craft ? ` « ${plan.craft} »` : ''} prêt.`, `${n} réglage${n > 1 ? 's' : ''} à écrire, le profil ${target} sera écrasé. Vérifiez que la sauvegarde ci-dessous est bien dans vos téléchargements, et retirez les hélices.`);
    $('#injGo').focus({ preventScroll: true });
  } catch (e) {
    console.error(e); if (session) await session.cancel();
    injEnd(); injSay('Injection impossible.', `${usbError(e)} Rien n'a été modifié.`, true);
  }
});
$('#injNo').addEventListener('click', () => injCancel());
$('#injGo').addEventListener('click', async () => {
  const p = injPending; if (!p) return;
  injPending = null; injAsk(false);
  try {
    await p.session.write(p.commands);
    S.injected = true; injEnd();
    injSay('Chèvre injectée !', `Le drone a accepté et enregistré tous les réglages dans le profil ${p.target}. Il redémarre. Faites un vol court, puis vérifiez la température des moteurs.`);
  } catch (e) {
    console.error(e); injEnd();
    if (e.code === 'unsure') injSay('Enregistrement non confirmé.', 'Le drone n\'a pas répondu après l\'ordre d\'enregistrer. Rebranchez-le et relisez sa configuration avant de voler.', true);
    else if (e.code === 'refused') injSay('Le drone a refusé un réglage.', `Commande refusée : ${e.command}. Rien n'a été enregistré, le drone garde sa configuration d'avant. Vous pouvez décocher la recommandation concernée puis réessayer.`, true);
    else injSay('Injection interrompue.', `${usbError(e)} Rien n'a été enregistré, le drone garde sa configuration d'avant.`, true);
  }
});
$('#injBakBtn').addEventListener('click', () => injBackup && save(injBackup.name, injBackup.data, $('#injBakSt')));
injInit();
let dlPromise = null;
const getDl = () => dlPromise || (dlPromise = (window.claude?.use ? window.claude.use('downloads') : Promise.resolve(null)).catch(() => null));
async function save(name, data, stEl) {
  const st = stEl || $('#dlStatus'); st.classList.remove('err');
  const dl = await getDl();
  if (!dl) { // standalone copy: plain browser download
    try {
      const url = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }));
      const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      st.textContent = 'Fichier téléchargé : ' + name;
    } catch { st.textContent = 'Le téléchargement a échoué : utilisez « Copier » au-dessus du CLI proposé.'; st.classList.add('err'); }
    return;
  }
  try { await dl.save({ filename: name, data }); st.textContent = 'Fichier enregistré : ' + name; }
  catch (e) { st.textContent = e.code === 'declined' ? 'Téléchargement annulé.' : 'Le téléchargement a échoué (' + (e.code || 'erreur') + '). Utilisez « Copier ».'; }
}
const fname = s => { const c = (S.parsed?.craft || S.dec?.header.craft || 'drone').replace(/[^\w-]+/g, '_'); return `tunetachevre_${c}_${S.v}_${s}.txt`; };
$('#dlFull').addEventListener('click', () => S.files?.full && save(fname(`profil${targetProfile() + 1}_complet`), S.files.full));
$('#dlChg').addEventListener('click', () => S.files && save(fname(`profil${targetProfile() + 1}_changements`), S.files.changes));
function copyFallback(text) {
  const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { } t.remove(); return ok;
}
async function copy(btn, text) {
  if (!text) return;
  let ok = false; try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = copyFallback(text); }
  btn.textContent = ok ? 'Copié' : 'Copie impossible'; setTimeout(() => btn.textContent = 'Copier', 1600);
}
$('#cpCur').addEventListener('click', e => copy(e.currentTarget, S.parsed ? S.cliTextUsed : ''));
$('#cpNew').addEventListener('click', e => copy(e.currentTarget, S.files && (S.files.full || S.files.changes)));

// Scroll both CLI panes together
{ let lock = false; const a = $('#preCur'), b = $('#preNew');
  const sync = (src, dst) => () => { if (lock) return; lock = true; dst.scrollTop = src.scrollTop; dst.scrollLeft = src.scrollLeft; requestAnimationFrame(() => lock = false); };
  a.addEventListener('scroll', sync(a, b)); b.addEventListener('scroll', sync(b, a)); }

// ---------- Resize
const ro = new ResizeObserver(() => { if (!S.A) return; drawSpec(); drawHeat(); drawStep(); drawModel(); });
ro.observe($('#cSpec')); ro.observe($('#cStep'));
const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener?.('change', () => S.A && drawStep());
// Theme: dark by default, light on request, remembered
const themeBtn = $('#theme');
const setTheme = th => {
  document.documentElement.dataset.theme = th; store.set('theme', th);
  themeBtn.setAttribute('aria-label', th === 'dark' ? 'Passer en mode clair' : 'Passer en mode sombre');
};
setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
themeBtn.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
new MutationObserver(() => { if (S.A) { drawStep(); drawModel(); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

}

// "i" next to Châssis: tap or click to show/hide the frame types (works on touch screens, no hover needed)
const pops = [];
function wirePop(b, p) { if (!b || !p) return;
  const set = o => { p.hidden = !o; b.setAttribute('aria-expanded', String(o)); };
  const place = () => { const fr = p.parentElement.getBoundingClientRect(), br = b.getBoundingClientRect(); p.style.top = (br.bottom - fr.top + 10) + 'px';
    const base = br.left - fr.left - 52; p.style.left = Math.max(10, base) + 'px'; const pr = p.getBoundingClientRect(); const over = pr.right - (document.documentElement.clientWidth - 12); if (over > 0) p.style.left = (parseFloat(p.style.left) - over) + 'px';
    p.style.setProperty('--ax', Math.max(12, br.left + br.width / 2 - p.getBoundingClientRect().left - 6) + 'px'); };
  b.addEventListener('click', e => { e.stopPropagation(); const o = p.hidden; pops.forEach(x => x.set(false)); set(o); if (o) place(); });
  p.querySelector('.fx').addEventListener('click', e => { e.stopPropagation(); set(false); b.focus(); });
  addEventListener('resize', () => { if (!p.hidden) place(); });
  pops.push({ p, b, set }); }
wirePop(document.getElementById('frameInfoBtn'), document.getElementById('frameInfo'));
wirePop(document.getElementById('axInfoBtn'), document.getElementById('axInfo'));
document.addEventListener('click', e => pops.forEach(x => { if (!x.p.hidden && !x.p.contains(e.target) && e.target !== x.b) x.set(false); }));
document.addEventListener('keydown', e => { if (e.key === 'Escape') pops.forEach(x => x.set(false)); });
