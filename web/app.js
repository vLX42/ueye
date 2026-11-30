// uEye web UI. Talks to the FastAPI backend (/api/*) and embeds go2rtc
// live streams via its <video-stream> web component (/go2rtc/).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const api = (p, opt) => fetch(`/api${p}`, opt).then(async r => {
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
});

let CHANNELS = [];
// access log: tell the server which page was opened (live video bypasses the API)
const logView = view => fetch('/api/access-log/view', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ view }) }).catch(() => {});

// --- view switching ---------------------------------------------------------
$$('nav button').forEach(b => b.onclick = () => {
  $$('nav button').forEach(x => x.classList.toggle('active', x === b));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === b.dataset.view));
  // Only run the live streams while the Live tab is showing: leaving it tears the
  // <video-stream> elements down (closing their go2rtc WebSockets) so we stop
  // decoding in the background and free the NVR's limited concurrent sub-streams.
  if (b.dataset.view === 'live') renderGrid(); else stopGrid();
  if (b.dataset.view === 'settings') loadSettingsNav();
  if (b.dataset.view === 'recordings') onRecordingsShown();
  if (b.dataset.view === 'people') onPeopleShown();
  logView(b.dataset.view);
});
// Also drop the streams when the tab/window is hidden, and bring them back on return.
document.addEventListener('visibilitychange', () => {
  const liveActive = document.querySelector('nav button.active')?.dataset.view === 'live';
  if (!liveActive) return;
  if (document.hidden) stopGrid(); else renderGrid();
});

const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const chName = id => (CHANNELS.find(c => c.id === id) || {}).name || `Camera ${id}`;

// ============================================================================
//  FRIENDLY-LABEL LAYER
//  Labels / option names harvested from the XMEye app's own language pack
//  (assets/language/en.txt). Keyed by the config leaf field name. Anything not
//  listed falls back to prettify() which spaces out CamelCase. This is what
//  turns raw Xiongmai JSON ("OverWrite", "PacketLength") into readable forms.
// ============================================================================
const LABELS = {
  Enable: 'Enabled', Level: 'Sensitivity', Region: 'Detection area',
  DeviceName: 'Device name', OverWrite: 'Overwrite oldest when disk full',
  MachineName: 'Device name', PreRecord: 'Pre-record (seconds)',
  PacketLength: 'Clip length (minutes)', RecordLen: 'Clip length (minutes)',
  Resolution: 'Resolution', FPS: 'Frame rate', Quality: 'Quality',
  BitRate: 'Bit rate (kbps)', BitRateControl: 'Rate mode', GOP: 'I-frame interval',
  Compression: 'Codec', AudioEnable: 'Record audio', VideoEnable: 'Enabled',
  Brightness: 'Brightness', Contrast: 'Contrast', Saturation: 'Saturation',
  Hue: 'Hue', Sharpness: 'Sharpness', Gain: 'Gain', Exposure: 'Exposure',
  DayNightColor: 'Day / night mode', BLCMode: 'Backlight compensation',
  Mirror: 'Mirror', Flip: 'Flip', WhiteBalance: 'White balance',
  HostName: 'Host name', HostIP: 'IP address', GateWay: 'Gateway',
  Submask: 'Subnet mask', HttpPort: 'HTTP port', TCPPort: 'TCP port',
  DNSServer1: 'Primary DNS', DNSServer2: 'Secondary DNS', MAC: 'MAC address',
  EnableDHCP: 'Automatic IP (DHCP)', TimeZone: 'Time zone', DST: 'Daylight saving',
  EventHandler: 'When triggered', RecordEnable: 'Record this camera',
  AlarmEnable: 'Trigger alarm', SnapEnable: 'Take snapshot',
  MailEnable: 'Send e-mail', FTPEnable: 'Upload to FTP', Dimension: 'Resolution',
};
// Coded enum values -> option names (app's own wording where it has one).
const ENUMS = {
  Level: { 1: '1 - Lowest', 2: '2 - Lower', 3: '3 - Middle', 4: '4 - Higher', 5: '5 - High', 6: '6 - Highest' },
  BitRateControl: { CBR: 'Constant (CBR)', VBR: 'Variable (VBR)' },
  Compression: { 'H.264': 'H.264', 'H.265': 'H.265 (HEVC)', H264: 'H.264', H265: 'H.265 (HEVC)' },
  DayNightColor: { 0: 'Auto', 1: 'Color (day)', 2: 'Black & white (night)' },
};
// Numeric validation bounds, keyed by leaf name.
const BOUNDS = {
  Level: { min: 1, max: 6 }, FPS: { min: 1, max: 30 }, PreRecord: { min: 0, max: 30 },
  Brightness: { min: 0, max: 100 }, Contrast: { min: 0, max: 100 },
  Saturation: { min: 0, max: 100 }, Hue: { min: 0, max: 100 }, Sharpness: { min: 0, max: 100 },
  HttpPort: { min: 1, max: 65535 }, TCPPort: { min: 1, max: 65535 },
};
const prettify = k => String(k)
  .replace(/_/g, ' ')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/\b([A-Z]{2,})\b/g, m => m) // keep acronyms
  .replace(/^./, c => c.toUpperCase());
const labelFor = k => LABELS[k] || prettify(k);

// ============================================================================
//  SETTINGS  (single consolidated menu: Cameras + System + Advanced)
// ============================================================================
let SECTIONS = null;          // {groups:[{group,sections:[]}]} from /config-sections
let settingsNavLoaded = false;

async function loadSettingsNav() {
  if (settingsNavLoaded) return;
  const nav = $('#set-nav');
  nav.innerHTML = '<p class="empty">Probing device…</p>';
  try {
    if (!SECTIONS) SECTIONS = await api('/config-sections');
    nav.innerHTML = '';

    // --- Status: health overview (opened by default) ---
    nav.appendChild(el('h4', 'cfg-group', 'Status'));
    const hb = el('button', 'cfg-sec', 'Health');
    hb.onclick = () => selectNav(hb, renderHealth);
    nav.appendChild(hb);
    const lb = el('button', 'cfg-sec', 'Access log');
    lb.onclick = () => selectNav(lb, () => renderAccessLog());
    nav.appendChild(lb);

    // --- Cameras: one friendly page per camera ---
    nav.appendChild(el('h4', 'cfg-group', 'Cameras'));
    CHANNELS.forEach(c => {
      const b = el('button', 'cfg-sec', c.name);
      b.onclick = () => selectNav(b, () => renderCameraPage(c.id));
      nav.appendChild(b);
    });

    // --- System: hand-picked friendly sections ---
    const have = name => SECTIONS.groups.some(g => g.sections.includes(name));
    const sys = [
      ['General.General', 'General'],
      ['Record', 'Recording'],
      ['NetWork.NetCommon', 'Network'],
      ['System.TimeZone', 'Time & date'],
    ].filter(([n]) => have(n));
    if (sys.length) {
      nav.appendChild(el('h4', 'cfg-group', 'System'));
      sys.forEach(([name, label]) => {
        const b = el('button', 'cfg-sec', label); b.title = name;
        b.onclick = () => selectNav(b, () => renderSection(name));
        nav.appendChild(b);
      });
    }

    // --- Advanced: every probed section, raw but friendly-rendered ---
    nav.appendChild(el('h4', 'cfg-group', 'Advanced (all sections)'));
    for (const g of SECTIONS.groups) {
      for (const name of g.sections) {
        const b = el('button', 'cfg-sec cfg-adv', name.replace(/^[A-Za-z]+\./, ''));
        b.title = name;
        b.onclick = () => selectNav(b, () => renderSection(name, true));
        nav.appendChild(b);
      }
    }
    settingsNavLoaded = true;
    if (!$('.cfg-sec.active')) hb.click();
  } catch (e) { nav.innerHTML = `<p class="empty">Error: ${e.message}</p>`; }
}

// --- health page ---------------------------------------------------------------
let healthTimer = null;
const fmtBytes = b => b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
const fmtWhen = ts => { const d = new Date(ts.replace(' ', 'T')); return d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
async function renderHealth() {
  clearTimeout(healthTimer);
  const box = $('#set-body');
  if (!box.querySelector('.health')) box.innerHTML = '<p class="empty">Checking the NVR…</p>';
  let h;
  try { h = await api('/health/status'); } catch (e) { box.innerHTML = `<p class="empty">Error: ${e.message}</p>`; return; }
  if (!$('.cfg-sec.active') || $('.cfg-sec.active').textContent !== 'Health') return;   // user moved on
  const row = (state, title, detail) => `<div class="h-row"><span class="h-dot ${state}"></span><div><b>${title}</b><div class="h-detail">${detail}</div></div></div>`;
  const n = h.nvr;
  let html = '<div class="health">';
  if (!n) html += `<section><h3>NVR</h3>${row('bad', 'NVR unreachable', h.nvr_error || '')}</section>`;
  else {
    html += '<section><h3>Cameras</h3>' + n.cameras.map(c => row(
      !c.online ? 'bad' : (c.covered || !c.recording) ? 'warn' : 'ok', c.name,
      !c.online ? 'Offline: no video from this camera'
        : [c.recording ? 'Recording' : 'NOT recording', `${(c.bitrate_kbps / 1000).toFixed(1)} Mbit/s now`, c.covered ? 'lens covered?' : ''].filter(Boolean).join(' · '))).join('') + '</section>';
    html += '<section><h3>Storage</h3>' + n.disks.map(d => row(d.ok ? 'ok' : 'bad',
      `${fmtBytes(d.total_mb * 1048576)} disk ${d.ok ? 'OK' : 'ERROR'}`,
      d.free_mb ? `${fmtBytes(d.free_mb * 1048576)} free` : 'Full, overwriting the oldest footage (normal)')).join('');
    if (n.oldest_footage) html += row('ok', `Footage back to ${fmtWhen(n.oldest_footage)}`,
      `About ${Math.floor(n.retention_days)} days kept. Export anything you want to keep before it gets older than that.`);
    html += '</section>';
    const days = Math.floor(n.uptime_min / 1440);
    html += `<section><h3>NVR</h3>${row('ok', n.model || 'NVR', `Firmware ${n.firmware} · up ${days} days`)}`;
  }
  const c = h.clock;
  html += row(c.error ? 'bad' : c.drift_s == null ? 'warn' : 'ok', 'Clock',
    c.error ? `Sync failed: ${c.error}` : c.drift_s == null ? 'Not checked yet'
      : `In sync (${c.drift_s >= 0 ? '+' : ''}${c.drift_s} s), checked ${fmtWhen(c.last_check)}${c.last_set ? `, last corrected ${fmtWhen(c.last_set)}` : ''}`);
  if (h.pause?.paused) html += row('warn', 'Cameras paused', `Not recording, no motion alerts. Back on ${fmtUntil(h.pause.until)}${h.pause.error ? ` (last resume attempt failed: ${h.pause.error})` : ''}`);
  html += (n ? '</section>' : '');
  html += `<section><h3>uEye on the NAS</h3>${row('ok', 'Disk use', `Alert thumbnails ${fmtBytes(h.nas.thumbs_bytes || 0)} (kept as long as the NVR keeps the video) · playback cache ${fmtBytes(h.nas.cache_bytes)} · exports ${fmtBytes(h.nas.exports_bytes)}`)}</section>`;
  html += `<section><h3>Maintenance</h3><div class="h-row"><div class="h-reboot">
    <div><b>Reboot NVR</b><div class="h-detail">Use it when recordings won't play or thumbnails stay black. Recording pauses for about a minute.</div></div>
    <button class="pb-btn h-reboot-btn">Reboot NVR</button></div></div></section>`;
  html += `<p class="h-checked">Checked ${fmtWhen(h.checked)} · refreshes every minute</p></div>`;
  box.innerHTML = html;
  const rb = box.querySelector('.h-reboot-btn');
  rb.onclick = async () => {
    if (!rb.classList.contains('armed')) {          // two-step confirm, no browser dialog
      rb.classList.add('armed'); rb.textContent = 'Yes, reboot now';
      setTimeout(() => { if (rb.isConnected && rb.classList.contains('armed') && !rb.disabled) { rb.classList.remove('armed'); rb.textContent = 'Reboot NVR'; } }, 5000);
      return;
    }
    rb.disabled = true; rb.textContent = 'Rebooting…';
    clearTimeout(healthTimer);
    try { await api('/nvr/reboot', { method: 'POST' }); }
    catch (e) { rb.disabled = false; rb.classList.remove('armed'); rb.textContent = 'Reboot NVR'; alertBox(rb, e.message); return; }
    rb.textContent = 'Rebooting… back in about a minute';
    healthTimer = setTimeout(() => { if ($('#settings').classList.contains('active')) renderHealth(); }, 75000);
  };
  healthTimer = setTimeout(() => { if ($('#settings').classList.contains('active')) renderHealth(); }, 60000);
}
// --- access log ---------------------------------------------------------------
const ACCESS = { scope: 'all', rows: [], more: false };
const fmtStamp = ts => new Date(ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
async function renderAccessLog(append = false) {
  const box = $('#set-body');
  if (!append) { ACCESS.rows = []; box.innerHTML = '<p class="empty">Loading…</p>'; }
  const before = append && ACCESS.rows.length ? `&before=${ACCESS.rows[ACCESS.rows.length - 1].ts}` : '';
  let r;
  try { r = await api(`/access-log?scope=${ACCESS.scope}&limit=200${before}`); }
  catch (e) { box.innerHTML = `<p class="empty">Error: ${e.message}</p>`; return; }
  if ($('.cfg-sec.active')?.textContent !== 'Access log') return;   // user moved on
  ACCESS.rows = ACCESS.rows.concat(r.rows);
  ACCESS.more = r.rows.length === 200;
  const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const tabs = [['all', 'All'], ['outside', 'Outside'], ['home', 'Home']]
    .map(([k, l]) => `<button class="pb-q${ACCESS.scope === k ? ' on' : ''}" data-scope="${k}">${l}</button>`).join('');
  const rows = ACCESS.rows.map(x => `<tr class="${x.ok ? '' : 'al-bad'}">
      <td class="al-when">${fmtStamp(x.ts)}</td>
      <td><span class="al-where ${x.home ? 'home' : 'out'}">${x.home ? 'Home' : 'Outside'}</span></td>
      <td class="al-ip">${esc(x.ip)}</td>
      <td><b>${esc(x.action)}</b>${x.detail ? `<div class="al-detail">${esc(x.detail)}</div>` : ''}</td>
      <td class="al-dev">${esc(x.device)}${x.session ? ` <span class="al-sess" title="Login session">#${esc(x.session)}</span>` : ''}</td>
    </tr>`).join('');
  box.innerHTML = `<div class="access">
    <div class="al-head"><span class="pb-qual">${tabs}</span>
      <span class="al-note">Kept ${r.keep_days} days · repeated actions within a few minutes are shown once</span></div>
    ${ACCESS.rows.length ? `<div class="al-wrap"><table class="al-table">
      <thead><tr><th>When</th><th>Where</th><th>IP</th><th>Action</th><th>Device</th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : '<p class="empty">Nothing logged yet.</p>'}
    ${ACCESS.more ? '<button class="pb-btn al-more">Load older</button>' : ''}</div>`;
  box.querySelectorAll('[data-scope]').forEach(b => b.onclick = () => { ACCESS.scope = b.dataset.scope; renderAccessLog(); });
  const more = box.querySelector('.al-more');
  if (more) more.onclick = () => renderAccessLog(true);
}
function alertBox(anchor, msg) {
  const p = el('div', 'h-detail h-err', msg); anchor.closest('.h-row').appendChild(p);
}
function selectNav(btn, fn) {
  $$('.cfg-sec').forEach(x => x.classList.remove('active'));
  btn.classList.add('active');
  fn();
}

// --- per-camera friendly page ----------------------------------------------
// Motion detection (enable + sensitivity + visual zone painter) and, when the
// NVR supports it, face detection. This replaces the old separate "Motion
// zones" tab and the redundant standalone motion on/off list.
// The grid size comes from the NVR (ABILITY MotionArea: 16 x 12 here); the old
// fixed 32 x 18 grid never matched the cameras. Region = one hex mask per row.
// Which bit is the leftmost column is not documented anywhere and not yet
// confirmed on the device, so (for grids up to 16 wide) a column is written as
// BOTH bit c and bit 31-c, and read as on if either is set. That is right for
// either order; only a camera numbering columns from the right would mirror it.
let ZCOLS = 16, ZROWS = 12;
const ZTOTAL = 18;
let zoneGrid = [], zonePainting = false, zonePaintVal = true;

const zoneBits = c => ZCOLS <= 16 ? [c, 31 - c] : [c];
function regionToGrid(region) {
  const g = [];
  for (let r = 0; r < ZROWS; r++) {
    const mask = (parseInt(region[r] || '0x0', 16) >>> 0);
    g.push(Array.from({ length: ZCOLS }, (_, c) => zoneBits(c).some(b => ((mask >>> b) & 1) === 1)));
  }
  return g;
}
function gridToRegion(g, old = []) {
  const region = [];
  for (let r = 0; r < Math.max(ZTOTAL, old.length); r++) {
    if (r < ZROWS) {
      let mask = 0;
      for (let c = 0; c < ZCOLS; c++) if (g[r][c]) for (const b of zoneBits(c)) mask = (mask | (1 << b)) >>> 0;
      region.push('0x' + mask.toString(16).toUpperCase().padStart(8, '0'));
    } else region.push(old[r] || '0x00000000');
  }
  return region;
}
function paintCells() {
  const cells = $('#zone-grid')?.children; if (!cells) return;
  for (let r = 0; r < ZROWS; r++)
    for (let c = 0; c < ZCOLS; c++)
      cells[r * ZCOLS + c].classList.toggle('on', zoneGrid[r][c]);
}
function buildGrid() {
  const grid = $('#zone-grid');
  grid.style.gridTemplateColumns = `repeat(${ZCOLS}, 1fr)`;
  grid.style.gridTemplateRows = `repeat(${ZROWS}, 1fr)`;
  grid.innerHTML = '';
  for (let r = 0; r < ZROWS; r++) for (let c = 0; c < ZCOLS; c++) {
    const cell = el('div', 'zcell');
    const set = () => { zoneGrid[r][c] = zonePaintVal; cell.classList.toggle('on', zonePaintVal); };
    cell.addEventListener('mousedown', e => { e.preventDefault(); zonePainting = true; zonePaintVal = !zoneGrid[r][c]; set(); });
    cell.addEventListener('mouseenter', () => { if (zonePainting) set(); });
    grid.appendChild(cell);
  }
}
document.addEventListener('mouseup', () => { zonePainting = false; });

async function renderCameraPage(ch) {
  const box = $('#set-body');
  box.innerHTML = '<p class="empty">Loading…</p>';
  try {
    const md = (await api('/config/Detect.MotionDetect')).value;
    let fd = null;
    if (SECTIONS.groups.some(g => g.sections.includes('Detect.FaceDetection'))) {
      try { fd = (await api('/config/Detect.FaceDetection')).value; } catch (_) { fd = null; }
    }
    const m = md[ch] || {};
    try { const a = await api('/motion-area'); ZCOLS = a.cols; ZROWS = a.rows; } catch (_) { /* keep 16 x 12 */ }
    zoneGrid = regionToGrid(m.Region || []);

    box.innerHTML = '';
    const head = el('div', 'cfg-head');
    head.appendChild(el('h3', null, `${chName(ch)} — detection`));
    const save = el('button', 'cfg-save', 'Save to device');
    head.appendChild(save);
    box.appendChild(head);
    const status = el('div', 'status'); status.id = 'set-status'; box.appendChild(status);

    // Motion detection card
    const card = el('div', 'set-card');
    card.appendChild(el('h4', 'set-card-title', 'Motion detection'));
    const rowEn = el('div', 'cfg-field');
    rowEn.appendChild(el('label', 'cfg-label', LABELS.Enable));
    const enWrap = el('label', 'switch'); const enIn = el('input'); enIn.type = 'checkbox'; enIn.checked = !!m.Enable;
    enWrap.appendChild(enIn); enWrap.appendChild(el('span', 'slider')); rowEn.appendChild(enWrap);
    card.appendChild(rowEn);

    // everything below the toggle lives in a block we show/hide with it
    const detail = el('div', 'set-detail');
    const rowLv = el('div', 'cfg-field');
    rowLv.appendChild(el('label', 'cfg-label', LABELS.Level));
    const lvSel = el('select', 'cfg-input');
    Object.entries(ENUMS.Level).forEach(([v, t]) => { const o = el('option', null, t); o.value = v; lvSel.appendChild(o); });
    lvSel.value = String(m.Level || 3);
    rowLv.appendChild(lvSel); detail.appendChild(rowLv);

    detail.appendChild(el('p', 'hint', 'Drag across the image to paint the motion-detection area. Highlighted cells are watched; leave out trees, hedges and anything that moves in the wind.'));
    const tools = el('div', 'toolbar');
    const bAll = el('button', 'ghost', 'Select all'), bClr = el('button', 'ghost', 'Clear'), bInv = el('button', 'ghost', 'Invert');
    bAll.onclick = () => { zoneGrid.forEach(r => r.fill(true)); paintCells(); };
    bClr.onclick = () => { zoneGrid.forEach(r => r.fill(false)); paintCells(); };
    bInv.onclick = () => { zoneGrid.forEach(r => r.forEach((v, i) => r[i] = !v)); paintCells(); };
    tools.append(bAll, bClr, bInv); detail.appendChild(tools);

    const stage = el('div', 'zone-stage');
    const img = el('img'); img.id = 'zone-img'; img.alt = 'camera snapshot';
    img.src = `/go2rtc/api/frame.jpeg?src=cam${ch}&t=${Date.now()}`;
    const grid = el('div', 'zone-grid'); grid.id = 'zone-grid';
    stage.append(img, grid); detail.appendChild(stage);
    card.appendChild(detail);
    box.appendChild(card);
    buildGrid(); paintCells();

    const syncMotion = () => { detail.style.display = enIn.checked ? '' : 'none'; };
    enIn.onchange = syncMotion; syncMotion();

    // Face detection card (only if supported)
    let faceIn = null;
    if (fd) {
      const f = fd[ch] || {};
      const fcard = el('div', 'set-card');
      fcard.appendChild(el('h4', 'set-card-title', 'Face detection'));
      fcard.appendChild(el('p', 'hint', 'The NVR flags frames that contain a face. Used later for browsing recordings by person.'));
      const frow = el('div', 'cfg-field');
      frow.appendChild(el('label', 'cfg-label', LABELS.Enable));
      const fw = el('label', 'switch'); faceIn = el('input'); faceIn.type = 'checkbox'; faceIn.checked = !!f.Enable;
      fw.appendChild(faceIn); fw.appendChild(el('span', 'slider')); frow.appendChild(fw);
      fcard.appendChild(frow); box.appendChild(fcard);
    }

    save.onclick = async () => {
      if (!confirm(`Save detection settings for ${chName(ch)} to the NVR?`)) return;
      status.textContent = 'Saving…';
      try {
        md[ch].Enable = enIn.checked;
        md[ch].Level = Number(lvSel.value);
        md[ch].Region = gridToRegion(zoneGrid, md[ch].Region || []);
        await api('/config/Detect.MotionDetect', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ value: md }),
        });
        if (fd && faceIn) {
          fd[ch].Enable = faceIn.checked;
          await api('/config/Detect.FaceDetection', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ value: fd }),
          });
        }
        status.textContent = '✓ Saved to device';
      } catch (e) { status.textContent = 'Error: ' + e.message; }
    };
  } catch (e) { box.innerHTML = `<p class="empty">Error: ${e.message}</p>`; }
}

// --- generic friendly section editor (System + Advanced) -------------------
let cfgData = null, cfgName = null;

async function renderSection(name, advanced = false) {
  const box = $('#set-body');
  box.innerHTML = '<p class="empty">Loading…</p>';
  try {
    cfgData = (await api(`/config/${encodeURIComponent(name)}`)).value;
    cfgName = name;
    box.innerHTML = '';
    const head = el('div', 'cfg-head');
    head.appendChild(el('h3', null, labelFor(name.replace(/^[A-Za-z]+\./, ''))));
    const save = el('button', 'cfg-save', 'Save to device');
    save.onclick = saveSection;
    head.appendChild(save);
    box.appendChild(head);
    if (advanced) box.appendChild(el('p', 'hint', `Raw section: ${name}. Edit with care.`));
    const status = el('div', 'status'); status.id = 'set-status'; box.appendChild(status);
    const form = el('div', 'cfg-form');
    form.appendChild(renderValue({ root: cfgData }, 'root', null));
    box.appendChild(form);
  } catch (e) { box.innerHTML = `<p class="empty">Error: ${e.message}</p>`; }
}

// render parent[key]; mutates parent[key] in place on edit
function renderValue(parent, key, label) {
  const v = parent[key];
  if (typeof v === 'boolean') return field(label, boolInput(parent, key));
  if (typeof v === 'number') return field(label, selectOrNum(parent, key));
  if (typeof v === 'string') return field(label, selectOrText(parent, key));
  if (Array.isArray(v)) return arrayNode(parent, key, label);
  if (v && typeof v === 'object') return objectNode(parent, key, label);
  return field(label, el('span', 'cfg-ro', String(v)));
}
function field(label, control) {
  const row = el('div', 'cfg-field');
  if (label != null) row.appendChild(el('label', 'cfg-label', label));
  row.appendChild(control);
  return row;
}
function boolInput(p, k) {
  const l = el('label', 'switch'); const i = el('input'); i.type = 'checkbox'; i.checked = !!p[k];
  i.onchange = () => { p[k] = i.checked; }; l.appendChild(i); l.appendChild(el('span', 'slider')); return l;
}
// number: dropdown if we have a named enum for it, else validated number input
function selectOrNum(p, k) {
  if (ENUMS[k]) return enumSelect(p, k, true);
  const i = el('input', 'cfg-input'); i.type = 'number';
  const b = BOUNDS[k]; if (b) { i.min = b.min; i.max = b.max; }
  i.value = p[k];
  i.onchange = () => {
    let n = i.value === '' ? 0 : Number(i.value);
    if (b) { if (n < b.min) n = b.min; if (n > b.max) n = b.max; i.value = n; }
    i.classList.toggle('bad', Number.isNaN(n));
    p[k] = n;
  };
  return i;
}
function selectOrText(p, k) {
  if (ENUMS[k]) return enumSelect(p, k, false);
  const i = el('input', 'cfg-input'); i.type = 'text'; i.value = p[k];
  i.onchange = () => {
    if (k === 'DeviceName' || k === 'MachineName') i.classList.toggle('bad', !i.value.trim());
    p[k] = i.value;
  };
  return i;
}
function enumSelect(p, k, numeric) {
  const sel = el('select', 'cfg-input');
  const opts = ENUMS[k];
  let present = false;
  for (const [val, text] of Object.entries(opts)) {
    const o = el('option', null, text); o.value = val;
    if (String(p[k]) === String(val)) { o.selected = true; present = true; }
    sel.appendChild(o);
  }
  if (!present) { const o = el('option', null, `(current: ${p[k]})`); o.value = String(p[k]); o.selected = true; sel.appendChild(o); }
  sel.onchange = () => { p[k] = numeric ? Number(sel.value) : sel.value; };
  return sel;
}
// objects with an Enable flag collapse their other fields when disabled
function objectNode(parent, key, label) {
  const obj = parent[key];
  const fs = el('fieldset', 'cfg-obj');
  if (label != null) fs.appendChild(el('legend', null, label));
  const keys = Object.keys(obj);
  const gate = keys.includes('Enable') ? 'Enable' : null;
  if (gate) fs.appendChild(renderValue(obj, gate, labelFor(gate)));
  const rest = el('div', 'set-detail');
  for (const k of keys) { if (k === gate) continue; rest.appendChild(renderValue(obj, k, labelFor(k))); }
  fs.appendChild(rest);
  if (gate) {
    const sync = () => { rest.style.display = obj[gate] ? '' : 'none'; };
    const chk = fs.querySelector('input[type=checkbox]');
    if (chk) chk.addEventListener('change', sync);
    sync();
  }
  return fs;
}
function arrayNode(parent, key, label) {
  const arr = parent[key];
  const fs = el('fieldset', 'cfg-arr');
  const perChannel = arr.length === CHANNELS.length || arr.length === 8;
  if (label != null) fs.appendChild(el('legend', null, `${label} [${arr.length}]`));
  arr.forEach((item, i) => {
    const d = el('details', 'cfg-item'); if (i === 0) d.open = true;
    const sum = perChannel ? (chName(i) || `Channel ${i}`) : `#${i}`;
    d.appendChild(el('summary', null, sum));
    d.appendChild(renderValue(arr, i, null));
    fs.appendChild(d);
  });
  return fs;
}
async function saveSection() {
  if (!confirm(`Write ${cfgName} back to the NVR?`)) return;
  const st = $('#set-status'); if (st) st.textContent = 'Saving…';
  try {
    await api(`/config/${encodeURIComponent(cfgName)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: cfgData }),
    });
    if (st) st.textContent = '✓ Saved to device';
  } catch (e) { if (st) st.textContent = 'Error: ' + e.message; }
}

// ============================================================================
//  PEOPLE — face sorting (CPU, hybrid: motion events -> faces -> clusters)
// ============================================================================
let peopleInit = false, peopleTab = 'visitors';
function onPeopleShown() {
  if (!peopleInit) {
    peopleInit = true;
    $('#fx-date').value = REC.date || todayISO();
    $('#fx-index').onclick = indexFaces;
    $('#fx-date').onchange = () => loadVisitors();
    const shift = d => { const t = new Date($('#fx-date').value + 'T12:00'); t.setDate(t.getDate() + d);
      $('#fx-date').value = t.toISOString().slice(0, 10); loadVisitors(); };
    $('#fx-prev').onclick = () => shift(-1);
    $('#fx-next').onclick = () => shift(1);
    $$('[data-ptab]').forEach(b => b.onclick = () => showPeopleTab(b.dataset.ptab));
  }
  showPeopleTab(peopleTab);
}
function showPeopleTab(tab) {
  peopleTab = tab;
  $$('[data-ptab]').forEach(b => b.classList.toggle('on', b.dataset.ptab === tab));
  $('#px-visitors').classList.toggle('hidden', tab !== 'visitors');
  $('#px-faces').classList.toggle('hidden', tab !== 'faces');
  if (tab === 'visitors') loadVisitors(); else loadPeople();
}

// --- visitors: who came by (person detection), grouped into visits --------------
const VISIT_GAP = 180;   // s: alerts closer than this are one visit
async function loadVisitors() {
  const box = $('#vx-list'), date = $('#fx-date').value, st = $('#fx-status');
  let r;
  try { r = await api(`/visitors?date=${date}`); }
  catch (e) { box.innerHTML = `<p class="empty">Error: ${e.message}</p>`; return; }
  if ($('#fx-date').value !== date) return;
  const age = (new Date(todayISO()) - new Date(date)) / 86400000;
  st.textContent = r.events ? (r.scanned >= r.events ? `${r.events} alerts scanned`
    : age < r.backfill_days ? `Scanned ${r.scanned} of ${r.events} alerts · the rest is scanning in the background`
    : `Scanned ${r.scanned} of ${r.events} alerts · press Scan this day for the rest`) : 'No alerts on this day';
  // group into visits
  const visits = [];
  for (const v of r.visits) {
    const t = secOfDay(v.ts), last = visits[visits.length - 1];
    if (last && t - last.end <= VISIT_GAP) { last.items.push(v); last.end = t; }
    else visits.push({ start: t, end: t, items: [v] });
  }
  if (!visits.length) { box.innerHTML = `<p class="empty">${r.scanned ? 'Nobody seen on this day.' : 'Not scanned yet.'}</p>`; return; }
  box.innerHTML = '';
  for (const vis of visits.reverse()) {           // newest first
    const best = vis.items.reduce((a, b) => (b.score > a.score ? b : a));
    const cams = [...new Set(vis.items.map(v => chName(v.channel)))].join(', ');
    const n = Math.max(...vis.items.map(v => v.persons));
    const card = el('div', 'vx-card');
    const img = el('img', 'vx-img'); img.src = `/api/visitors/img/${best.id}`; img.alt = ''; img.loading = 'lazy';
    const a5 = fmtClock(vis.start).slice(0, 5), b5 = fmtClock(vis.end).slice(0, 5);
    const when = a5 === b5 ? fmtClock(vis.start) : `${a5}–${b5}`;
    const meta = el('div', 'vx-meta');
    meta.innerHTML = `<strong>${when}</strong><span class="ev-sub">${cams}${n > 1 ? ` · ${n} people` : ''}${vis.items.length > 1 ? ` · ${vis.items.length} alerts` : ''}</span>`;
    card.append(img, meta);
    if (vis.items.length > 1) {                   // the other shots of this visit
      const strip = el('div', 'vx-strip');
      for (const v of vis.items) {
        const t = el('img'); t.src = `/api/visitors/img/${v.id}`; t.alt = ''; t.loading = 'lazy';
        t.title = `${fmtClock(secOfDay(v.ts))} · ${chName(v.channel)}`;
        t.onclick = e => { e.stopPropagation(); playAt(v.channel, v.ts); };
        strip.appendChild(t);
      }
      card.appendChild(strip);
    }
    card.onclick = () => playAt(vis.items[0].channel, vis.items[0].ts);
    box.appendChild(card);
  }
}
async function loadPeople() {
  const box = $('#fx-people');
  try {
    const { people } = await api('/faces/people');
    if (!people.length) { box.innerHTML = '<p class="empty">No people yet. Scan a day to start.</p>'; return; }
    box.innerHTML = '';
    for (const p of people) {
      const card = el('div', 'fx-person');
      const img = el('img', 'fx-avatar'); img.src = `/api/faces/crop/${p.rep_face_id}`; img.alt = '';
      const name = el('div', 'fx-name', p.label || `Person ${p.id}`);
      const sub = el('div', 'fx-sub', `${p.count} sighting${p.count === 1 ? '' : 's'}`);
      card.append(img, name, sub);
      card.onclick = () => openPerson(p.id, p.label);
      box.appendChild(card);
    }
  } catch (e) {
    box.innerHTML = `<p class="empty">${e.message.includes('503') ? 'Face sorting needs the updated container (CV libraries). Rebuild to enable.' : 'Error: ' + e.message}</p>`;
  }
}
async function openPerson(pid, label) {
  if (label === undefined) {
    try { label = ((await api('/faces/people')).people.find(p => p.id === pid) || {}).label; } catch { label = ''; }
  }
  const box = $('#fx-detail');
  box.classList.remove('hidden');
  box.innerHTML = '<p class="empty">Loading…</p>';
  const { faces } = await api(`/faces/person/${pid}`);
  box.innerHTML = '';
  const head = el('div', 'cfg-head');
  const nameIn = el('input', 'cfg-input'); nameIn.value = label || ''; nameIn.placeholder = `Person ${pid}`;
  const saveName = el('button', 'pb-btn', 'Save name');
  saveName.onclick = async () => { await api(`/faces/person/${pid}/label`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: nameIn.value }) }); setStatus('Name saved'); loadPeople(); };
  const close = el('button', 'pb-btn', '✕'); close.onclick = () => box.classList.add('hidden');
  head.append(el('h3', null, `${faces.length} sightings`), nameIn, saveName, close);
  box.appendChild(head);
  // merge: the clustering sometimes splits one person into two groups
  const mergeRow = el('div', 'fx-merge');
  const sel = el('select', 'cfg-input');
  sel.innerHTML = '<option value="">Merge into…</option>';
  const mergeBtn = el('button', 'pb-btn', 'Merge');
  mergeBtn.disabled = true;
  sel.onchange = () => { mergeBtn.disabled = !sel.value; };
  mergeBtn.onclick = async () => {
    mergeBtn.disabled = true;
    try {
      await api(`/faces/person/${pid}/merge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ into: Number(sel.value) }) });
      setStatus('Merged'); box.classList.add('hidden'); await loadPeople(); openPerson(Number(sel.value));
    } catch (e) { setStatus('Merge failed: ' + e.message); mergeBtn.disabled = false; }
  };
  mergeRow.append(sel, mergeBtn, el('span', 'fx-sub', 'most alike first'));
  box.appendChild(mergeRow);
  api(`/faces/person/${pid}/similar`).then(({ people }) => {
    for (const p of people) {
      const o = el('option'); o.value = p.id;
      o.textContent = `${p.label || 'Person ' + p.id} (${p.count}) · ${Math.round(Math.max(0, p.similarity) * 100)}% alike`;
      sel.appendChild(o);
    }
  }).catch(() => {});
  const grid = el('div', 'fx-grid');
  for (const f of faces) {
    const card = el('div', 'fx-person');
    const img = el('img', 'fx-avatar'); img.src = `/api/faces/crop/${f.id}`; img.alt = '';
    const t = f.ts.slice(11, 19);
    card.append(img, el('div', 'fx-name', t), el('div', 'fx-sub', chName(f.channel)));
    card.onclick = () => playAt(f.channel, f.ts);
    grid.appendChild(card);
  }
  box.appendChild(grid);
}
// jump from a face sighting to that moment in the Recordings timeline
async function playAt(channel, ts) {
  $$('nav button').forEach(x => x.classList.toggle('active', x.dataset.view === 'recordings'));
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'recordings'));
  const day = ts.slice(0, 10);
  if (REC.date !== day || !REC.loaded) await loadDay(day); else renderTimeline();
  seekTo(channel, secOfDay(ts));
}
async function indexFaces() {
  const date = $('#fx-date').value;
  const st = $('#fx-status');
  try {
    const r = await api(`/faces/index?date=${date}`, { method: 'POST' });
    if (r.started === false && r.running) st.textContent = 'Already scanning…';
  } catch (e) {
    st.textContent = e.message.includes('503') ? 'Face sorting unavailable (rebuild container).' : 'Error: ' + e.message;
    return;
  }
  const poll = setInterval(async () => {
    try {
      const s = await api('/faces/status');
      st.textContent = `Scanning ${s.done}/${s.total} events · ${s.faces} faces found`;
      if (!s.running) {
        clearInterval(poll);
        st.textContent = s.error ? `Error: ${s.error}` : `Done · ${s.faces} faces · ${s.people} people total`;
        if (peopleTab === 'visitors') loadVisitors(); else loadPeople();
      }
    } catch (e) { clearInterval(poll); st.textContent = 'Error: ' + e.message; }
  }, 1500);
}

// --- live grid --------------------------------------------------------------
let gridGen = 0;
async function renderGrid() {
  const grid = $('#grid');
  grid.innerHTML = '';
  const gen = ++gridGen;
  // video-stream.js is a module (deferred), so on first load app.js can get here
  // before the element is defined. Setting .src on a not-yet-upgraded element
  // creates an own property that shadows the component's setter: no WebSocket
  // ever opens and the tile stays black. Wait for the definition first.
  await customElements.whenDefined('video-stream');
  if (gen !== gridGen) return;  // stopGrid/renderGrid ran while we waited
  if (PAUSE.paused) {           // privacy pause: no live video either
    for (const ch of CHANNELS) {
      const tile = el('div', 'tile tile-paused');
      tile.append(el('span', 'label', ch.name), el('span', 'tile-paused-txt', '⏸ Paused'));
      grid.appendChild(tile);
    }
    return;
  }
  for (const ch of CHANNELS) {
    const tile = document.createElement('div');
    tile.className = 'tile';
    // video-stream picks MSE or WebRTC automatically; src is the go2rtc stream name
    const vs = document.createElement('video-stream');
    // MSE first: streams reliably over the single proxied TCP port. WebRTC as fallback.
    vs.setAttribute('mode', 'mse,webrtc,mp4');
    // the component expects a WebSocket URL to go2rtc's api
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    // Grid uses the sub (low-res) stream: the NVR allows many more concurrent
    // sub connections than main. Main stream is for single/fullscreen view.
    vs.src = new URL(`/go2rtc/api/ws?src=cam${ch.id}_sub`, `${proto}://${location.host}`);
    tile.appendChild(vs);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = ch.name;
    tile.appendChild(label);
    tile.appendChild(buildTalkBar(ch.id));
    grid.appendChild(tile);
  }
}

// --- talk controls: seasonal sound + hold-to-talk ---------------------------
// One talk session at a time (the NVR routes talk through a single intercom
// path), so a global flag greys out every other talk control while one runs.
let TALK_BUSY = false;
function setTalkBusy(on) {
  TALK_BUSY = on;
  $$('.talk-bar button').forEach(b => {
    if (!b.classList.contains('talk-active')) b.disabled = on;
  });
}

// The sound button follows the calendar (Christmas until 25 Dec, then New
// Year, ...): the server says which season it is and picks a random sound.
let SEASON = { emoji: '🔔', label: 'Fun' };
const seasonReady = api('/talk/sounds').then(r => {
  SEASON = r.season;
  $$('.talk-season').forEach(b => { b.textContent = SEASON.emoji; b.title = `Play a ${SEASON.label} sound on this camera`; });
}).catch(() => {});

function buildTalkBar(channel) {
  const bar = el('div', 'talk-bar');

  const fun = el('button', 'talk-btn talk-season', SEASON.emoji);
  fun.title = `Play a ${SEASON.label} sound on this camera`;
  fun.onclick = async () => {
    if (TALK_BUSY) return;
    setTalkBusy(true);
    closeTalkLine();
    fun.classList.add('talk-active');
    fun.textContent = '🔊';
    try {
      const r = await api('/talk/sound', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, sound: 'season' }),
      });
      setStatus(`Played ${r.label} on ${chName(channel)}`);
    } catch (e) {
      setStatus(`Sound failed: ${e.message}`, true);
    } finally {
      fun.classList.remove('talk-active');
      fun.textContent = SEASON.emoji;
      setTalkBusy(false);
    }
  };

  const ptt = el('button', 'talk-btn talk-ptt', '🎤');
  ptt.title = 'Hold to talk to this camera';
  wirePushToTalk(ptt, channel);

  bar.append(fun, ptt);
  return bar;
}

// Push-to-talk: hold the mic button, capture the browser mic, downsample to
// 8 kHz 16-bit PCM and stream it over a WebSocket; the backend a-law encodes
// and pushes it to the camera. Needs a secure context (https or localhost) for
// getUserMedia — over plain http on a LAN IP the browser blocks the mic.
//
// Opening the camera's talk line takes ~0.3 s, and audio captured meanwhile is
// played late, so you stay that much behind for the whole press (the NVR plays
// a backlog in real time, it never skips). So the line (WebSocket + NVR talk
// session) is kept open for a while after you let go, and opened early on mouse
// hover: the next press starts sending at once. The mic itself is only on while
// the button is held.
const TALK_IDLE_MS = 20000;     // keep the line this long after release / hover
const TALK_UNMUTE_MS = 2500;    // live video lags: unmute after the echo of your voice
let stopActiveTalk = null;      // set while the mic is on
let LINE = null;                // { channel, ws, ready, queue, idle, onReady }

function openTalkLine(channel) {
  if (LINE && LINE.channel === channel && LINE.ws.readyState <= 1) return LINE;
  closeTalkLine();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const line = { channel, ready: false, queue: [], idle: null, onReady: null, onClose: null };
  line.ws = new WebSocket(`${proto}://${location.host}/api/talk/ws/${channel}`);
  line.ws.binaryType = 'arraybuffer';
  line.ws.onopen = () => { for (const b of line.queue) line.ws.send(b); line.queue = []; };
  line.ws.onmessage = e => {
    try { if (JSON.parse(e.data).ok) { line.ready = true; line.onReady?.(); } } catch {}
  };
  line.ws.onclose = e => {
    if (LINE === line) LINE = null;
    clearTimeout(line.idle);
    line.onClose?.(e);
  };
  LINE = line;
  return line;
}
function closeTalkLine() {
  const line = LINE;
  LINE = null;
  if (!line) return;
  clearTimeout(line.idle);
  try { line.ws.readyState <= 1 && line.ws.close(); } catch {}
}
function idleTalkLine(line) {
  clearTimeout(line.idle);
  line.idle = setTimeout(() => { if (LINE === line) closeTalkLine(); }, TALK_IDLE_MS);
}
function sendTalk(line, buf) {
  if (line.ws.readyState === 1) line.ws.send(buf);
  else if (line.ws.readyState === 0) line.queue.push(buf);
}

// One AudioContext for every press, created inside the first press (iOS
// leaves a context created outside a gesture suspended) and suspended between
// presses. The capture worklet module is loaded once per context.
let TALK_CTX = null, TALK_WORKLET = null;
function talkContext() {
  if (!TALK_CTX || TALK_CTX.state === 'closed') {
    TALK_CTX = new (window.AudioContext || window.webkitAudioContext)();
    TALK_WORKLET = TALK_CTX.audioWorklet
      ? TALK_CTX.audioWorklet.addModule('talk-worklet.js?v=1').then(() => true, () => false)
      : Promise.resolve(false);
  }
  TALK_CTX.resume?.();
  return TALK_CTX;
}
// iOS 16.4+: say we record while talking, plain playback otherwise, so the
// camera's reply comes out of the loudspeaker and not the quiet earpiece.
function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
}

// Mute every live tile while talking, else the camera mic picks up its own
// speaker and it loops back through ours (echo). After release the camera we
// talked to is unmuted (to hear the reply) once the echo of our own voice has
// played out of the lagging live video; the others get their state back.
// Safari may pause a video that is unmuted outside a tap: then it stays muted,
// keeps playing, and the tile offers a tap-to-hear button instead.
let talkMuted = null, unmuteTimer = null;
function muteLive() {
  clearTimeout(unmuteTimer); unmuteTimer = null;
  if (talkMuted) return;
  talkMuted = $$('#grid video').map(v => [v, v.muted]);
  talkMuted.forEach(([v]) => { v.muted = true; });
}
function unmuteLive(replyVideo) {
  if (!talkMuted) return;
  const saved = talkMuted;
  saved.forEach(([v, was]) => { if (v.isConnected && v !== replyVideo) v.muted = was; });
  clearTimeout(unmuteTimer);
  unmuteTimer = setTimeout(() => {
    unmuteTimer = null;
    if (talkMuted !== saved) return;   // talking again: stays muted
    talkMuted = null;
    if (!replyVideo?.isConnected) return;
    replyVideo.muted = false;
    setTimeout(() => {
      if (!replyVideo.paused || !replyVideo.isConnected) return;
      replyVideo.muted = true;          // blocked: keep the picture going
      replyVideo.play?.().catch(() => {});
      if (!talkMuted) offerSound(replyVideo);   // not while talking again
    }, 400);
  }, TALK_UNMUTE_MS);
}
function offerSound(video) {
  const tile = video.closest('.tile');
  if (!tile || tile.querySelector('.tile-sound')) return;
  const b = el('button', 'tile-sound', '🔈 Tap to hear');
  b.onclick = () => { video.muted = false; video.play?.().catch(() => {}); b.remove(); };
  tile.appendChild(b);
  setTimeout(() => b.remove(), 15000);
}

// Talk state shown on the tile itself: on a phone the status line is at the
// top of the page and the thumb covers the button.
function talkPill(tile, state, text) {
  if (!tile) return null;
  let pill = tile.querySelector('.talk-pill');
  if (!state) { pill?.remove(); tile.classList.remove('tile-talking'); return null; }
  if (!pill) {
    pill = el('div', 'talk-pill');
    pill.append(el('span', 'talk-pill-txt'), el('span', 'talk-meter'));
    pill.querySelector('.talk-meter').appendChild(el('i'));
    tile.appendChild(pill);
  }
  clearTimeout(pill._hide);
  pill.dataset.state = state;
  pill.querySelector('.talk-pill-txt').textContent = text;
  tile.classList.toggle('tile-talking', state === 'live' || state === 'connecting');
  if (state === 'hint' || state === 'error') pill._hide = setTimeout(() => talkPill(tile, null), state === 'error' ? 5000 : 1800);
  return pill;
}

function micError(e) {
  const n = e && e.name;
  if (n === 'NotAllowedError' || n === 'SecurityError')
    return 'Microphone blocked. Allow it for this site in the browser settings.';
  if (n === 'NotFoundError') return 'No microphone found.';
  return `Talk failed: ${e?.message || e}`;
}

function wirePushToTalk(btn, channel) {
  // One object per press. Every await re-checks `s.live`, so letting go while
  // the mic prompt is still starting tears down whatever came up afterwards
  // instead of leaving the mic streaming.
  let s = null;
  const tile = () => btn.closest('.tile');

  function start(ev) {
    ev.preventDefault();
    if (s || TALK_BUSY) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus('Mic needs https (or localhost). Open the UI over https to talk.', true);
      return;
    }
    // keep receiving pointerup even if the finger/cursor drifts off the button
    try { btn.setPointerCapture(ev.pointerId); } catch {}
    s = { live: true, t0: performance.now(), sent: 0, stream: null, node: null, src: null };
    stopActiveTalk = stop;
    muteLive();
    setTalkBusy(true);
    setAudioSession('play-and-record');
    $$('.tile-sound').forEach(b => b.remove());
    const line = openTalkLine(channel);
    clearTimeout(line.idle);
    s.line = line;
    const cur = s;
    const showLive = () => {
      if (s !== cur) return;
      btn.classList.remove('talk-connecting'); btn.classList.add('talk-active');
      talkPill(tile(), 'live', `Talking to ${chName(channel)}`);
      navigator.vibrate?.(15);
    };
    btn.classList.add('talk-connecting');
    talkPill(tile(), 'connecting', 'Connecting…');
    if (line.ready) showLive(); else line.onReady = showLive;
    line.onClose = e => {
      if (s !== cur) return;
      talkPill(tile(), 'error', e.code === 1013 ? 'Talk is busy on another camera' : `Talk failed${e.reason ? ': ' + e.reason : ''}`);
      stop(true);
    };
    // must be created/resumed synchronously inside the gesture (iOS)
    s.ctx = talkContext();
    run(cur).catch(e => {
      if (s === cur) { talkPill(tile(), 'error', micError(e)); stop(true); }
    });
  }

  async function run(cur) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (!cur.live) { stream.getTracks().forEach(t => t.stop()); return; }
    cur.stream = stream;
    const ctx = cur.ctx;
    const useWorklet = await TALK_WORKLET;
    if (!cur.live) return;
    cur.src = ctx.createMediaStreamSource(stream);
    const meter = tile()?.querySelector('.talk-meter i');
    const onPcm = buf => {
      if (!cur.live) return;
      sendTalk(cur.line, buf);
      cur.sent++;
      // mic level on the tile, so you can see it hears you
      if (meter && (cur.sent & 1)) {
        const a = new Int16Array(buf); let peak = 0;
        for (let i = 0; i < a.length; i += 4) { const v = Math.abs(a[i]); if (v > peak) peak = v; }
        meter.style.transform = `scaleX(${Math.min(1, Math.sqrt(peak / 20000)).toFixed(2)})`;
      }
    };
    if (useWorklet) {
      cur.node = new AudioWorkletNode(ctx, 'talk-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      cur.node.port.onmessage = e => onPcm(e.data);
    } else {
      // older browsers: ScriptProcessor (main thread), same 8 kHz downsampling
      cur.node = ctx.createScriptProcessor(1024, 1, 1);
      const ratio = ctx.sampleRate / 8000;
      cur.node.onaudioprocess = (e) => {
        const inp = e.inputBuffer.getChannelData(0);
        const outLen = Math.floor(inp.length / ratio);
        const pcm = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const from = Math.floor(i * ratio), to = Math.floor((i + 1) * ratio);
          let acc = 0, n = 0;
          for (let j = from; j < to && j < inp.length; j++) { acc += inp[j]; n++; }
          let v = n ? acc / n : 0;
          v = Math.max(-1, Math.min(1, v));
          pcm[i] = v < 0 ? v * 32768 : v * 32767;
        }
        onPcm(pcm.buffer);
      };
    }
    cur.src.connect(cur.node);
    cur.node.connect(ctx.destination);   // outputs silence; keeps the node pulled
  }

  function stop(keepPill) {
    const cur = s;
    if (!cur) return;
    s = null;
    cur.live = false;
    if (stopActiveTalk === stop) stopActiveTalk = null;
    try { cur.node && cur.node.disconnect(); } catch {}
    try { cur.src && cur.src.disconnect(); } catch {}
    try { cur.stream && cur.stream.getTracks().forEach(t => t.stop()); } catch {}
    try { cur.ctx && cur.ctx.suspend(); } catch {}
    setAudioSession('playback');
    // mic off now; the line stays open a little while for the next press
    if (LINE === cur.line) { cur.line.onReady = cur.line.onClose = null; idleTalkLine(cur.line); }
    unmuteLive(tile()?.querySelector('video'));
    btn.classList.remove('talk-active', 'talk-connecting');
    setTalkBusy(false);
    if (keepPill !== true) {
      // a quick tap does nothing useful: say how it works
      if (performance.now() - cur.t0 < 350) talkPill(tile(), 'hint', 'Hold to talk');
      else talkPill(tile(), null);
    }
    if ($('#status').textContent.startsWith('Talking to')) setStatus('');  // keep error messages
  }

  // Hold to talk: talks only while pressed (mouse or finger). With pointer
  // capture, release anywhere ends it; cancel covers the OS stealing the touch.
  btn.addEventListener('pointerdown', start);
  btn.addEventListener('pointerup', () => stop());
  btn.addEventListener('pointercancel', () => stop());
  btn.addEventListener('lostpointercapture', () => stop());
  btn.addEventListener('contextmenu', e => e.preventDefault());  // long-press menu
  // With a mouse, open the line when the pointer reaches the button.
  btn.addEventListener('pointerenter', e => {
    if (e.pointerType !== 'mouse' || s || TALK_BUSY) return;
    idleTalkLine(openTalkLine(channel));
  });
}
// Never keep the mic or the line open when the page is hidden or loses focus.
function stopTalkAll() { stopActiveTalk?.(); closeTalkLine(); }
window.addEventListener('blur', () => stopActiveTalk?.());
window.addEventListener('pagehide', stopTalkAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopTalkAll(); });

// Remove the live tiles -> each <video-stream>'s disconnectedCallback closes its
// go2rtc WebSocket, stopping the decode and releasing the NVR stream slot.
function stopGrid() {
  stopTalkAll();
  gridGen++;
  const grid = $('#grid');
  if (grid) grid.innerHTML = '';
}

// ============================================================================
//  RECORDINGS — visual timeline (UniFi / NX-Witness style)
//  A 24h track per camera with colored activity, a draggable playhead, hover
//  thumbnails, an event rail, and a chunked player that streams hour-long
//  recordings by seeking the NVR with ByTime (/api/clip) so any moment plays
//  without downloading a whole 4K hour.
// ============================================================================
const dur = s => s >= 3600 ? `${(s/3600).toFixed(1)}h` : s >= 60 ? `${Math.round(s/60)}m` : `${s}s`;
const size = kb => kb >= 1048576 ? `${(kb/1048576).toFixed(1)} GB` : kb >= 1024 ? `${(kb/1024).toFixed(0)} MB` : `${kb} KB`;
const TYPE_COLOR = { continuous: '#2a3a4a', motion: '#d29922', alarm: '#f87171', manual: '#2dd4bf' };
const DAY = 86400, CHUNK = 20, PREFETCH = 10;

const pad = n => String(n).padStart(2, '0');
const secOfDay = ts => { const t = (ts || '').slice(11, 19).split(':').map(Number); return (t[0] || 0) * 3600 + (t[1] || 0) * 60 + (t[2] || 0); };
const fmtClock = s => { s = Math.max(0, Math.round(s)); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s % 3600 / 60))}:${pad(s % 60)}`; };
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const CAN_HEVC = (() => {
  try { return !!document.createElement('video').canPlayType('video/mp4; codecs="hvc1.1.6.L153.B0"'); }
  catch { return false; }
})();
const REC = {
  date: null, loaded: false, loadedAt: 0, loadSeq: 0, sig: null, followToday: true,
  seg: {},                 // channel -> [{beginSec,endSec,...}]
  events: [],              // motion/alarm segments, time-sorted
  filter: new Set(['continuous', 'motion', 'alarm', 'manual']),
  zoom: 1, fitWidth: 900,
  // 'orig' = the camera's own 4K HEVC, no server transcode (the NAS CPU can't
  // transcode 4K HEVC in real time). Default wherever the browser can play HEVC.
  quality: (() => {
    const def = CAN_HEVC ? 'orig' : 'sd';
    try {
      const q = localStorage.getItem('rec-quality2') || def;
      return q === 'orig' && !CAN_HEVC ? 'sd' : q;
    } catch { return def; }
  })(),
  play: { ch: null, chunkStart: 0, prefetched: null },
};

const pps = () => (REC.fitWidth * REC.zoom) / DAY;      // pixels per second
const xOf = sec => sec * pps();
const secAt = x => x / pps();

// --- data load --------------------------------------------------------------
// silent=true is a background refresh: no "Loading…", and nothing is redrawn
// unless the NVR's file list actually changed (keeps scroll + thumbs steady).
async function loadDay(date, silent = false) {
  const seq = ++REC.loadSeq;
  REC.date = date; REC.loaded = true; REC.loadedAt = Date.now();
  REC.followToday = date === todayISO();   // a "today" view rolls over at midnight
  $('#rec-date').value = date;
  if (!silent) $('#rec-summary').textContent = 'Loading…';
  $('#rec-reload').classList.add('spin');
  try {
    const r = await api(`/recordings?channel=all&date=${date}&event=all`);
    if (seq !== REC.loadSeq) return;       // a newer load (other day) won
    const sig = JSON.stringify(r.days.map(d => (d.files || []).map(f => [f.channel, f.begin, f.end, f.type])));
    if (silent && sig === REC.sig) return;
    REC.sig = sig;
    REC.seg = {}; REC.events = [];
    // The NVR also lists a file that started the evening before and runs past
    // midnight, grouped under ITS day, which can come first in `days`. Take
    // every file that overlaps `date` and clamp it to the day.
    const files = r.days.flatMap(d => d.files || [])
      .filter(f => f.begin.slice(0, 10) <= date && f.end > date + ' 00:00:00');
    for (const f of files) {
      const b = f.begin.slice(0, 10) < date ? 0 : secOfDay(f.begin);
      const e = f.end.slice(0, 10) > date ? DAY : (secOfDay(f.end) || DAY);
      const s = { ...f, beginSec: b, endSec: Math.max(b + 1, e) };
      (REC.seg[f.channel] = REC.seg[f.channel] || []).push(s);
      if (f.type === 'motion' || f.type === 'alarm') REC.events.push(s);
    }
    REC.events.sort((a, b) => a.beginSec - b.beginSec || a.channel - b.channel);
    $('#rec-summary').textContent = `${r.count} clips · ${size(r.total_size_kb)} · ${REC.events.length} events`;
  } catch (e) {
    if (seq !== REC.loadSeq) return;
    if (silent) return;                    // keep what we have; next tick retries
    $('#rec-summary').textContent = 'Error: ' + e.message;
    REC.seg = {}; REC.events = []; REC.sig = null;
  } finally {
    if (seq === REC.loadSeq) $('#rec-reload').classList.remove('spin');
  }
  const evScroll = $('#rec-events').scrollLeft;
  renderFilters(); renderTimeline(); renderEvents();
  if (silent) $('#rec-events').scrollLeft = evScroll;
}
// Bring the list up to date: rolls a "today" view over to the new day, else
// reloads the same day quietly.
function refreshRecordings() {
  if (REC.followToday && REC.date !== todayISO()) loadDay(todayISO());
  else loadDay(REC.date, true);
}
const recVisible = () => !document.hidden && $('#recordings').classList.contains('active');
const REC_STALE = 20000;    // ms: older than this gets refreshed when you come back
function onRecordingsShown() {
  if (!REC.loaded) { loadDay(REC.date || todayISO()); return; }
  renderTimeline();   // widths are only correct once the view is visible
  if (Date.now() - REC.loadedAt > REC_STALE) refreshRecordings();
}

// --- filters ----------------------------------------------------------------
function renderFilters() {
  const box = $('#rec-filters'); box.innerHTML = '';
  [['continuous', 'Continuous'], ['motion', 'Motion'], ['alarm', 'Alarm']].forEach(([k, lbl]) => {
    const chip = el('button', 'rec-chip' + (REC.filter.has(k) ? ' on' : ''));
    chip.innerHTML = `<i style="background:${TYPE_COLOR[k]}"></i>${lbl}`;
    chip.onclick = () => { REC.filter.has(k) ? REC.filter.delete(k) : REC.filter.add(k); renderFilters(); renderTimeline(); renderEvents(); };
    box.appendChild(chip);
  });
}

// --- timeline render --------------------------------------------------------
function renderTimeline() {
  const scroll = $('#tl-scroll');
  REC.fitWidth = Math.max(200, scroll.clientWidth - 2);   // "whole day" really fits, phones too
  const width = REC.fitWidth * REC.zoom;
  $('#tl-inner').style.width = width + 'px';

  // hour gridlines on the tracks container
  const hourW = 3600 * pps();
  const tracks = $('#tl-tracks');
  tracks.style.backgroundImage =
    `repeating-linear-gradient(to right, var(--line) 0 1px, transparent 1px ${hourW}px)`;

  // ruler
  const ruler = $('#tl-ruler'); ruler.innerHTML = '';
  const step = hourW < 34 ? 6 : hourW < 60 ? 3 : hourW < 90 ? 2 : 1;
  for (let h = 0; h <= 24; h += step) {
    const t = el('span', 'tl-tick', pad(h) + ':00');
    t.style.left = xOf(h * 3600) + 'px';
    ruler.appendChild(t);
  }

  // one track per camera
  tracks.innerHTML = '';
  const labels = $('#tl-labels'); labels.innerHTML = '<div class="tl-lab-spacer"></div>';
  for (const ch of CHANNELS) {
    labels.appendChild(el('div', 'tl-lab', ch.name));
    const row = el('div', 'tl-row'); row.dataset.ch = ch.id;
    for (const s of (REC.seg[ch.id] || [])) {
      if (!REC.filter.has(s.type)) continue;
      const bar = el('div', 'tl-seg tl-' + s.type);
      bar.style.left = xOf(s.beginSec) + 'px';
      bar.style.width = Math.max(s.type === 'continuous' ? 1 : 3, xOf(s.endSec - s.beginSec)) + 'px';
      bar.style.background = TYPE_COLOR[s.type] || '#555';
      bar.title = `${chName(ch.id)} · ${fmtClock(s.beginSec)}–${fmtClock(s.endSec)} · ${s.type} · ${dur(s.duration_s)}`;
      row.appendChild(bar);
    }
    row.onclick = e => { const r = row.getBoundingClientRect(); seekTo(ch.id, secAt(e.clientX - r.left)); };
    row.onmousemove = e => { const r = row.getBoundingClientRect(); showHover(e.clientX - r.left, ch.id); };
    row.onmouseleave = hideHover;
    tracks.appendChild(row);
  }
  positionPlayhead();
  renderZoomUi();
}

// --- hover thumbnail --------------------------------------------------------
let hoverTimer = null;
function showHover(x, ch) {
  const line = $('#tl-hover'); line.classList.remove('hidden'); line.style.left = x + 'px';
  const sec = secAt(x);
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    const thumb = $('#tl-thumb'), img = $('#tl-thumb-img');
    $('#tl-thumb-time').textContent = `${chName(ch)} · ${fmtClock(sec)}`;
    thumb.classList.remove('hidden');
    const scroll = $('#tl-scroll');
    const vx = x - scroll.scrollLeft;
    thumb.style.left = Math.max(4, Math.min(scroll.clientWidth - 180, vx - 85)) + 'px';
    if (hasFootage(ch, sec)) {
      img.style.display = ''; img.src = `/api/thumb?channel=${ch}&time=${encodeURIComponent(REC.date + ' ' + fmtClock(sec))}`;
    } else { img.style.display = 'none'; }
  }, 180);
}
function hideHover() { clearTimeout(hoverTimer); $('#tl-hover').classList.add('hidden'); $('#tl-thumb').classList.add('hidden'); }

// --- events rail (lazy thumbnails) ------------------------------------------
// Thumbnails load through a small queue: at most 2 at a time, and none while a
// clip is starting. Unthrottled, a screenful of cards took every browser
// connection (6 per host) and the clicked clip queued behind them.
const THUMBQ = { q: [], active: 0, paused: false, resumeTimer: null, loaded: new Set() };
// Newest-visible first: the queue only holds cards on (or near) screen, and the
// most recently scrolled-to card goes next. Before, it was first-come: scrolling
// to the end of the rail meant waiting for every card scrolled past.
function pumpThumbs() {
  while (!THUMBQ.paused && THUMBQ.active < 2 && THUMBQ.q.length) {
    const img = THUMBQ.q.pop();
    if (!img.isConnected || img.dataset.state) continue;
    THUMBQ.active++;
    img.dataset.state = 'loading';
    thumbObserver?.unobserve(img);
    img.onerror = () => { img.dataset.state = 'failed'; img.removeAttribute('src'); THUMBQ.active--; pumpThumbs(); };
    img.onload = () => { img.dataset.state = 'done'; THUMBQ.loaded.add(img.src); THUMBQ.active--; pumpThumbs(); };
    img.src = img.dataset.src;
  }
}
function pauseThumbs() {            // a clip is starting: give it the connections
  THUMBQ.paused = true;
  clearTimeout(THUMBQ.resumeTimer);
  THUMBQ.resumeTimer = setTimeout(resumeThumbs, 8000);   // never stay paused forever
}
function resumeThumbs() { clearTimeout(THUMBQ.resumeTimer); THUMBQ.paused = false; pumpThumbs(); }
let thumbObserver = null;
function renderEvents() {
  const box = $('#rec-events'); box.innerHTML = '';
  const evs = REC.events.filter(e => REC.filter.has(e.type));
  if (!evs.length) { box.innerHTML = '<p class="empty">No motion or alarm events on this day.</p>'; return; }
  if (thumbObserver) thumbObserver.disconnect();
  THUMBQ.q = [];
  thumbObserver = new IntersectionObserver(ents => {
    // reversed: the queue pops from the end, so a screenful loads left to right
    for (const en of [...ents].reverse()) {
      const img = en.target, i = THUMBQ.q.indexOf(img);
      if (i >= 0) THUMBQ.q.splice(i, 1);            // scrolled away: forget it
      if (en.isIntersecting) THUMBQ.q.push(img);    // (re)entered: goes next
    }
    pumpThumbs();
  }, { root: box, rootMargin: '200px' });
  for (const ev of evs) {
    const card = el('div', 'ev-card');
    const img = el('img', 'ev-thumb');
    img.dataset.src = `/api/thumb?channel=${ev.channel}&time=${encodeURIComponent(ev.begin)}`;
    img.alt = '';
    const meta = el('div', 'ev-meta');
    meta.innerHTML = `<span class="ev-badge" style="background:${TYPE_COLOR[ev.type]}">${ev.type}</span>`
      + `<strong>${fmtClock(ev.beginSec)}</strong><span class="ev-sub">${chName(ev.channel)} · ${dur(ev.duration_s)}</span>`;
    card.append(img, meta);
    card.onclick = () => seekTo(ev.channel, ev.beginSec);
    box.appendChild(card);
    thumbObserver.observe(img);
  }
}

// --- playback (chunked, seekable) -------------------------------------------
const hasFootage = (ch, sec) => (REC.seg[ch] || []).some(s => sec >= s.beginSec && sec < s.endSec);
const segAt = (ch, sec) => (REC.seg[ch] || []).find(s => sec >= s.beginSec && sec < s.endSec);
const clipUrl = (ch, sec) => `/api/clip?channel=${ch}&start=${encodeURIComponent(REC.date + ' ' + fmtClock(Math.max(0, Math.min(DAY - 1, Math.floor(sec)))))}&duration=${CHUNK}&q=${REC.quality}`;

function seekTo(ch, sec) {
  sec = Math.max(0, Math.min(DAY - 1, Math.floor(sec)));
  if (!hasFootage(ch, sec)) { const n = nextFootage(ch, sec); if (n == null) { setStatus('No footage there'); return; } sec = n; }
  REC.play.ch = ch; REC.play.chunkStart = sec; REC.play.prefetched = null;
  pauseThumbs();
  $('#rec-player').classList.remove('hidden');
  spinner(true);
  const v = pv();
  resetVideo(standby());
  // Poster only when that thumbnail is already in the browser cache: fetching a
  // fresh one costs an NVR pull that competes with the clip itself.
  const poster = new URL(`/api/thumb?channel=${ch}&time=${encodeURIComponent(REC.date + ' ' + fmtClock(sec))}`, location.href).href;
  if (THUMBQ.loaded.has(poster)) v.poster = poster; else v.removeAttribute('poster');
  v.src = clipUrl(ch, sec);
  v.playbackRate = Number($('#pb-rate').value);
  v.play().catch(() => {});
  $('#pb-play').textContent = '❚❚';
  positionPlayhead();
}
// Gapless playback: two <video>s. The visible one plays the current chunk while
// the hidden one already loads the next; on 'ended' they swap at once. Swapping
// src on one element left a 1-3 s black gap every 20 s, and on iPhone it could
// stop playback altogether.
const pv = () => REC.play.v || $('#rec-video');
const standby = () => pv() === $('#rec-video') ? $('#rec-video2') : $('#rec-video');
function showVideo(v) {
  for (const x of [$('#rec-video'), $('#rec-video2')]) x.classList.toggle('rv-active', x === v);
  REC.play.v = v;
}
function resetVideo(x) {
  if (!x.getAttribute('src')) return;
  x.pause(); x.removeAttribute('src'); x.load(); delete x.dataset.url; delete x.dataset.start;
}
function preloadNext() {
  if (REC.play.ch == null) return;
  const next = REC.play.chunkStart + CHUNK, sb = standby(), url = clipUrl(REC.play.ch, next);
  if (!hasFootage(REC.play.ch, next + 0.5) || sb.dataset.url === url) return;
  sb.dataset.url = url; sb.dataset.start = next;
  sb.preload = 'auto'; sb.src = url; sb.load();
}
function nextFootage(ch, sec) {
  const segs = (REC.seg[ch] || []).filter(s => s.beginSec >= sec).sort((a, b) => a.beginSec - b.beginSec);
  return segs.length ? segs[0].beginSec : null;
}
// --- export a range as MP4 (original 4K, no re-encode; runs as a server job) ---
const EXPORT_MAX = 30 * 60;
const secOfClock = v => { const [h, m, s2] = v.split(':').map(Number); return h * 3600 + m * 60 + (s2 || 0); };
function exportRangeAt(ch, cur) {
  const ev = REC.events.find(e => e.channel === ch && e.beginSec <= cur && cur < e.endSec);
  const [a, b] = ev ? [ev.beginSec - 5, ev.endSec + 5] : [cur - 30, cur + 30];
  return [Math.max(0, a), Math.min(DAY - 1, b), !!ev];
}
function openExport() {
  const box = $('#rec-export');
  if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
  const cur = REC.play.chunkStart + (pv().currentTime || 0);
  const [a, b] = exportRangeAt(REC.play.ch, cur);
  $('#ex-from').value = fmtClock(a); $('#ex-to').value = fmtClock(b);
  $('#ex-status').textContent = '';
  box.classList.remove('hidden');
}
async function runExport() {
  const ch = REC.play.ch, st = $('#ex-status'), go = $('#ex-go');
  const a = secOfClock($('#ex-from').value), b = secOfClock($('#ex-to').value);
  if (!(b > a)) { st.textContent = 'End must be after start'; return; }
  if (b - a > EXPORT_MAX) { st.textContent = 'Max 30 minutes per export'; return; }
  go.disabled = true; st.textContent = 'Starting…';
  try {
    let job = await api('/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: ch, start: `${REC.date} ${fmtClock(a)}`, end: `${REC.date} ${fmtClock(b)}` }) });
    while (job.state === 'queued' || job.state === 'running') {
      st.textContent = job.state === 'queued' ? 'Waiting for another export…' : `Exporting… ${Math.round(job.progress * 100)}%`;
      await new Promise(r => setTimeout(r, 2000));
      job = await api(`/export/${job.id}`);
    }
    if (job.state !== 'done') throw new Error(job.error || 'export failed');
    const url = `/api/export/${job.id}/file`;
    st.innerHTML = '';
    const link = Object.assign(document.createElement('a'), { href: url, download: job.filename,
      textContent: `Download ${job.filename} (${size(job.size / 1024)})` });
    st.append(link);
    link.click();
  } catch (e) { st.textContent = 'Export failed: ' + e.message; }
  go.disabled = false;
}
function spinner(on) { $('#rec-spinner').classList.toggle('hidden', !on); }
function positionPlayhead(curSec) {
  const ph = $('#tl-playhead');
  if (REC.play.ch == null) { ph.classList.add('hidden'); return; }
  const sec = curSec == null ? REC.play.chunkStart : curSec;
  ph.classList.remove('hidden'); ph.style.left = xOf(sec) + 'px';
}

function bindPlayer() {
  const vids = [$('#rec-video'), $('#rec-video2')];
  showVideo(vids[0]);
  // events from the hidden (preloading) video are ignored
  const on = (type, fn) => vids.forEach(x => x.addEventListener(type, e => { if (e.target === pv()) fn(e.target); }));
  on('timeupdate', v => {
    const cur = REC.play.chunkStart + v.currentTime;
    positionPlayhead(cur);
    $('#pb-time').textContent = `${chName(REC.play.ch)} · ${fmtClock(cur)}`;
    // At 2x/4x a 20 s chunk lasts 10/5 s, less than an NVR pull takes, so also
    // warm the chunk after next. Chunks tile as [start, start+CHUNK) on the server.
    // Drain the body: the server only caches a chunk once the response is fully read.
    if (v.playbackRate >= 2 && v.currentTime > 1) {
      const next2 = REC.play.chunkStart + 2 * CHUNK;
      if (REC.play.prefetched !== next2 && hasFootage(REC.play.ch, next2)) {
        REC.play.prefetched = next2;
        fetch(clipUrl(REC.play.ch, next2)).then(r => r.arrayBuffer()).catch(() => {});
      }
    }
    // keep playhead in view
    const sc = $('#tl-scroll'), x = xOf(cur);
    if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth) sc.scrollLeft = x - sc.clientWidth / 2;
  });
  on('ended', v => {
    const played = v.duration || 0;
    const next = REC.play.chunkStart + CHUNK, sb = standby();
    // Stop at the live edge / a gap instead of rapidly re-requesting: if this
    // chunk was tiny (ran out of footage) or the next moment has no recording,
    // halt rather than loop.
    if (!(played >= 2 && hasFootage(REC.play.ch, next + 0.5))) { $('#pb-play').textContent = '▶'; setStatus('End of footage'); return; }
    if (+sb.dataset.start !== next || sb.dataset.url !== clipUrl(REC.play.ch, next)) { seekTo(REC.play.ch, next); return; }
    REC.play.chunkStart = next;
    sb.playbackRate = Number($('#pb-rate').value);
    showVideo(sb);
    if (sb.readyState < 3) spinner(true);
    sb.play().catch(() => {});
    resetVideo(v);
    positionPlayhead(next);
  });
  on('play', () => $('#pb-play').textContent = '❚❚');
  on('pause', v => { if (!v.ended) $('#pb-play').textContent = '▶'; });
  on('playing', () => { spinner(false); resumeThumbs(); preloadNext(); });
  on('error', () => resumeThumbs());
  on('loadeddata', () => spinner(false));
  on('waiting', () => spinner(true));
  const v = { get paused() { return pv().paused; }, play: () => pv().play(), pause: () => pv().pause(),
    get currentTime() { return pv().currentTime; }, set playbackRate(r) { vids.forEach(x => x.playbackRate = r); } };

  $('#pb-play').onclick = () => { v.paused ? v.play() : v.pause(); };
  $('#pb-rate').onchange = () => v.playbackRate = Number($('#pb-rate').value);
  $('#pb-back').onclick = () => jump(-10);
  $('#pb-fwd').onclick = () => jump(10);
  $('#pb-prevev').onclick = () => jumpEvent(-1);
  $('#pb-nextev').onclick = () => jumpEvent(1);
  const setQuality = qv => {
    REC.quality = qv;
    try { localStorage.setItem('rec-quality2', qv); } catch {}
    for (const q of ['sd', 'hd', 'orig']) $('#pb-' + q).classList.toggle('on', qv === q);
    if (REC.play.ch != null) {   // reload current moment at the new quality
      const at = REC.play.chunkStart + v.currentTime;
      seekTo(REC.play.ch, at);
    }
  };
  $('#pb-orig').hidden = !CAN_HEVC;
  for (const q of ['sd', 'hd', 'orig']) {
    $('#pb-' + q).classList.toggle('on', REC.quality === q);
    $('#pb-' + q).onclick = () => setQuality(q);
  }
  $('#pb-export').onclick = openExport;
  $('#ex-go').onclick = runExport;
  $('#ex-event').onclick = () => {
    const [a, b, ev] = exportRangeAt(REC.play.ch, REC.play.chunkStart + (pv().currentTime || 0));
    $('#ex-from').value = fmtClock(a); $('#ex-to').value = fmtClock(b);
    $('#ex-status').textContent = ev ? '' : 'No motion event at the playhead, using ±30 s';
  };
  $('#pb-full').onclick = () => {
    const b = $('.rec-video-box');
    if ($('#rec-player').classList.contains('pfull')) { $('#rec-player').classList.remove('pfull'); return; }
    if (document.fullscreenElement || document.webkitFullscreenElement)
      return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    const req = b.requestFullscreen || b.webkitRequestFullscreen;
    if (req) req.call(b);
    else $('#rec-player').classList.toggle('pfull');   // iPhone: fill the page instead (video-only fullscreen would end at every chunk swap)
  };
  $('#pb-close').onclick = () => {
    vids.forEach(resetVideo);
    $('#rec-player').classList.add('hidden'); $('#rec-player').classList.remove('pfull'); $('#rec-export').classList.add('hidden'); REC.play.ch = null; positionPlayhead();
  };
}
function jump(delta) {
  const v = pv(), cur = REC.play.chunkStart + v.currentTime, target = cur + delta;
  if (target >= REC.play.chunkStart && v.duration && target < REC.play.chunkStart + v.duration) v.currentTime += delta;
  else seekTo(REC.play.ch, target);
}
function jumpEvent(dir) {
  if (REC.play.ch == null) return;
  const cur = REC.play.chunkStart + (pv().currentTime || 0);
  const evs = REC.events.filter(e => e.channel === REC.play.ch);
  const next = dir > 0
    ? evs.find(e => e.beginSec > cur + 1)
    : [...evs].reverse().find(e => e.beginSec < cur - 1);
  if (next) seekTo(next.channel, next.beginSec); else setStatus('No more events');
}

// --- day nav + zoom ---------------------------------------------------------
function shiftDay(n) { const d = new Date(REC.date + 'T00:00:00'); d.setDate(d.getDate() + n); loadDay(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`); }
const ZOOM_MAX = 48;
// Zoom keeps the playhead in place when a clip is open, else the middle of the view.
function setZoom(z) {
  const sc = $('#tl-scroll'), oldW = REC.fitWidth * REC.zoom;
  const ph = $('#tl-playhead');
  const phX = REC.play.ch != null && !ph.classList.contains('hidden') ? parseFloat(ph.style.left) : NaN;
  const anchorX = phX >= sc.scrollLeft && phX <= sc.scrollLeft + sc.clientWidth ? phX - sc.scrollLeft : sc.clientWidth / 2;
  const frac = (sc.scrollLeft + anchorX) / oldW;
  REC.zoom = Math.max(1, Math.min(ZOOM_MAX, z));
  renderTimeline();
  sc.scrollLeft = frac * REC.fitWidth * REC.zoom - anchorX;
}
// The middle button shows how much of the day is on screen; tap = whole day.
function renderZoomUi() {
  const sc = $('#tl-scroll');
  const span = DAY * Math.min(1, sc.clientWidth / (REC.fitWidth * REC.zoom));
  const lbl = REC.zoom <= 1 ? 'Whole day' : span >= 3600 ? `${Math.round(span / 3600)} h` : `${Math.max(1, Math.round(span / 60))} min`;
  $('#rec-fit').textContent = lbl;
  $('#rec-fit').disabled = REC.zoom <= 1;
  $('#rec-zoomout').disabled = REC.zoom <= 1;
  $('#rec-zoomin').disabled = REC.zoom >= ZOOM_MAX;
}
function bindRecordingControls() {
  $('#rec-prev').onclick = () => shiftDay(-1);
  $('#rec-next').onclick = () => shiftDay(1);
  $('#rec-today').onclick = () => loadDay(todayISO());
  $('#rec-reload').onclick = () => loadDay(REC.date || todayISO(), true);
  // Coming back to the app (phone unlock, PWA reopen, tab switch): catch up.
  document.addEventListener('visibilitychange', () => {
    if (recVisible() && REC.loaded && Date.now() - REC.loadedAt > REC_STALE) refreshRecordings();
  });
  window.addEventListener('pageshow', e => { if (e.persisted && recVisible()) refreshRecordings(); });
  // While watching today: new clips/events show up by themselves (one cheap list call a minute).
  setInterval(() => { if (recVisible() && REC.followToday) refreshRecordings(); }, 60000);
  $('#rec-date').onchange = e => loadDay(e.target.value);
  $('#rec-zoomin').onclick = () => setZoom(REC.zoom * 1.8);
  $('#rec-zoomout').onclick = () => setZoom(REC.zoom / 1.8);
  $('#rec-fit').onclick = () => setZoom(1);
  $('#tl-scroll').addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.shiftKey) return;        // ctrl/shift+wheel = zoom
    e.preventDefault(); setZoom(REC.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2));
  }, { passive: false });
  window.addEventListener('resize', () => { if ($('#recordings').classList.contains('active')) renderTimeline(); });
}

// --- boot -------------------------------------------------------------------
// --- pause all cameras for a while ---------------------------------------------
// Recording + motion alerts off on the NVR, live hidden here; the server turns
// everything back on when the time is up (even if nobody has uEye open).
let PAUSE = { paused: false };
const PAUSE_CHOICES = [['1 hour', 60], ['2 hours', 120], ['4 hours', 240], ['8 hours', 480],
  ['Until 07:00', () => { const d = new Date(); d.setHours(7, 0, 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1); return Math.round((d - new Date()) / 60000); }],
  ['1 day', 1440], ['2 days', 2880]];
const fmtUntil = ts => {
  const d = new Date(ts * 1000), now = new Date();
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return t;
  const tom = new Date(now); tom.setDate(now.getDate() + 1);
  return d.toDateString() === tom.toDateString() ? `tomorrow ${t}` : `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${t}`;
};
async function refreshPause() {
  try { PAUSE = await api('/pause'); } catch { return; }
  renderPause();
}
function renderPause() {
  const was = $('#pause-banner').dataset.paused === '1';
  $('#pause-banner').dataset.paused = PAUSE.paused ? '1' : '0';
  $('#pause-banner').classList.toggle('hidden', !PAUSE.paused);
  $('#pause-btn').classList.toggle('hidden', PAUSE.paused);
  if (PAUSE.paused) $('#pause-until').textContent = fmtUntil(PAUSE.until);
  if (was !== PAUSE.paused && $('#live').classList.contains('active') && !document.hidden) renderGrid();
}
async function setPause(minutes, btn) {
  if (btn) btn.disabled = true;
  try { PAUSE = await api('/pause', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minutes }) }); }
  catch (e) { alertBox(btn || $('#pause-btn'), e.message); }
  finally { if (btn) btn.disabled = false; }
  $('#pause-btn').value = '';
  renderPause();
}
function bindPause() {
  const sel = $('#pause-btn');
  PAUSE_CHOICES.forEach(([label], i) => { const o = el('option', null, label); o.value = i; sel.appendChild(o); });
  sel.onchange = () => {
    if (sel.value === '') return;
    const m = PAUSE_CHOICES[+sel.value][1];
    setPause(typeof m === 'function' ? m() : m, sel);
  };
  $('#pause-more').onclick = () => setPause(Math.max(1, Math.round((PAUSE.until * 1000 - Date.now()) / 60000)) + 60, $('#pause-more'));
  $('#pause-resume').onclick = async () => {
    const b = $('#pause-resume'), html = b.innerHTML; b.disabled = true; b.textContent = 'Resuming…';
    try { PAUSE = await api('/pause/resume', { method: 'POST' }); }
    catch (e) { alertBox(b, e.message); }
    finally { b.disabled = false; b.innerHTML = html; }
    renderPause();
  };
  setInterval(() => { if (!document.hidden) refreshPause(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPause(); });
}

let statusTimer;
function setStatus(msg) {
  const e = $('#status'); e.textContent = msg;
  clearTimeout(statusTimer); statusTimer = setTimeout(() => (e.textContent = ''), 4000);
}

async function boot() {
  try {
    const h = await api('/health');
    CHANNELS = h.channels;
    setStatus(`NVR ${h.nvr}`);
  } catch (e) {
    setStatus('Cannot reach backend: ' + e.message);
    return;
  }
  bindPause();
  await refreshPause();
  renderGrid();
  logView('live');
  // recordings timeline: wire controls and default to today (rendered on show)
  REC.date = todayISO();
  $('#rec-date').value = REC.date;
  bindRecordingControls();
  bindPlayer();
}
boot();

// Installable app (PWA): register the no-op service worker.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
