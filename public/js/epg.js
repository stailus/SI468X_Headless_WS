'use strict';

// ── EPG Modal ─────────────────────────────────────────────────────────────────
// Timeline orizontal: servicii pe randuri, ore pe axa X
// Se integreaza in UI-ul existent (dark theme, Orbitron font, --accent cyan)

(function() {

const HOUR_WIDTH = 200;      // px per ora
const ROW_HEIGHT = 52;       // px per serviciu
const LABEL_WIDTH = 120;     // px coloana stanga cu numele serviciului

let epgModal   = null;
let epgOpen    = false;
let epgData    = null;
let currentDate = null;
let availDates = [];
let epgGrabbing = false;

// ── Inject CSS ────────────────────────────────────────────────────────────────
const css = `
#epgBtn {
  font-family:var(--font-display);
  font-size:10px;
  font-weight:700;
  letter-spacing:2px;
  background:transparent;
  border:1px solid var(--accent,#00d2ff);
  color:var(--accent,#00d2ff);
  padding:7px 14px;
  border-radius:3px;
  cursor:pointer;
  transition:background .15s,color .15s;
}
#epgBtn:hover, #epgBtn.active {
  background:var(--accent,#00d2ff);
  color:#000;
}
#epgOverlay {
  display:none;
  position:fixed;
  inset:0;
  background:rgba(0,0,0,.82);
  z-index:9000;
  align-items:flex-start;
  justify-content:center;
  padding:24px 12px;
  box-sizing:border-box;
  overflow:hidden;
}
#epgOverlay.open { display:flex; }
#epgModal {
  background:#0d1117;
  border:1px solid var(--accent,#00d2ff);
  border-radius:6px;
  width:100%;
  max-width:1300px;
  max-height:calc(100vh - 48px);
  display:flex;
  flex-direction:column;
  overflow:hidden;
  box-shadow:0 0 40px rgba(0,210,255,.15);
}
#epgModalHeader {
  display:flex;
  align-items:center;
  gap:12px;
  padding:12px 18px;
  border-bottom:1px solid rgba(0,210,255,.2);
  flex-shrink:0;
}
#epgModalTitle {
  font-family:var(--font-display);
  font-size:11px;
  font-weight:700;
  letter-spacing:3px;
  color:var(--accent,#00d2ff);
  flex:0 1 auto;
}
#epgEnsembleName {
  font-family:var(--font-display);
  font-size:10px;
  color:rgba(255,255,255,.45);
  letter-spacing:1px;
}
#epgDateNav {
  display:flex;
  align-items:stretch;
  gap:6px;
  flex:1 1 0;
  min-width:0;
  min-height:40px;   /* the height of the day buttons, before they are there */
  overflow-x:auto;
  scrollbar-width:thin;
}
#epgDateNav > :first-child { margin-left:auto; }
/* all the day buttons the same: two lines (weekday / day), equal widths; many days share the row, then scroll */
html #epgDateNav .epg-date-btn {
  flex:1 0 68px;
  max-width:96px;
  box-sizing:border-box;
  padding:4px 6px;
  display:flex;
  flex-direction:column;
  align-items:center;
  justify-content:center;
  line-height:1.2;
  white-space:nowrap;
}
.epg-date-btn .epg-date-wd { font-size:.85em; opacity:.75; }
.epg-date-btn {
  font-family:var(--font-display);
  font-size:9px;
  font-weight:700;
  letter-spacing:1px;
  background:transparent;
  border:1px solid rgba(0,210,255,.3);
  color:rgba(0,210,255,.6);
  padding:4px 10px;
  border-radius:3px;
  cursor:pointer;
  transition:all .15s;
}
.epg-date-btn:hover { border-color:var(--accent,#00d2ff); color:var(--accent,#00d2ff); }
.epg-date-btn.active { background:var(--accent,#00d2ff); color:#000; border-color:var(--accent,#00d2ff); }
#epgCloseBtn {
  font-family:var(--font-display);
  font-size:16px;
  background:transparent;
  border:none;
  color:rgba(255,255,255,.4);
  cursor:pointer;
  padding:0 4px;
  line-height:1;
  transition:color .15s;
}
#epgCloseBtn:hover { color:#fff; }
#epgBody {
  flex:1;
  overflow:hidden;
  display:flex;
  flex-direction:column;
  position:relative;
}
#epgNowLine {                /* in the grid: scrolls with the programmes; under the station column */
  position:absolute;
  top:0;
  bottom:0;
  width:2px;
  background:rgba(255,80,80,.8);
  z-index:3;
  pointer-events:none;
}
#epgNowLine::before {        /* the label is in the hours row now (#epgNowTick): not over the programmes */
  display:none;
  content:'NOW';
  position:absolute;
  top:0;
  left:3px;
  font-family:var(--font-display);
  font-size:8px;
  font-weight:700;
  color:rgba(255,80,80,.9);
  letter-spacing:1px;
  white-space:nowrap;
}
#epgTimeAxis {
  display:flex;
  flex-shrink:0;
  overflow:hidden;
  border-bottom:1px solid rgba(255,255,255,.08);
  position:sticky;
  top:0;
  z-index:5;
  background:#0d1117;
}
.epg-time-label-spacer {
  flex-shrink:0;
}
.epg-time-labels {
  flex:none;                 /* as wide as the grid (style.width): shrunk to the window, the hours past */
  position:relative;         /* its width were cut off once scrolled (only the first ones showed)      */
  overflow:hidden;
  height:26px;               /* the ticks are absolute: without a height the hours row had none */
}
#epgNowTick {                /* the time now, in the hours row, above the now line */
  position:absolute;
  top:3px;
  z-index:2;
  font-family:var(--font-display);
  font-size:10px;
  font-weight:700;
  color:#111;
  background:rgba(255,80,80,.9);
  padding:2px 5px;
  border-radius:0 4px 4px 0;
  white-space:nowrap;
  pointer-events:none;
}
.epg-hour-tick {
  position:absolute;
  top:0;
  font-family:var(--font-display);
  font-size:9px;
  font-weight:700;
  letter-spacing:1px;
  color:rgba(255,255,255,.3);
  padding:6px 4px;
  border-left:1px solid rgba(255,255,255,.07);
  white-space:nowrap;
  transform:translateX(-1px);
}
#epgScrollArea {
  flex:1;
  overflow:auto;
  position:relative;
}
#epgGrid {
  position:relative;
  min-width:100%;
}
.epg-row {
  display:flex;
  border-bottom:1px solid rgba(255,255,255,.05);
  position:relative;
}
.epg-row:hover { background:rgba(255,255,255,.02); }
.epg-service-label {
  flex-shrink:0;
  display:flex;
  flex-direction:column;
  justify-content:center;
  padding:0 10px;
  border-right:1px solid rgba(0,210,255,.15);
  position:sticky;
  left:0;
  background:#0d1117;
  z-index:4;
  gap:2px;
  cursor:pointer;
}
.epg-row:hover .epg-service-label { background:#111820; }
.epg-service-label-name {
  font-family:var(--font-display);
  font-size:9px;
  font-weight:700;
  letter-spacing:1px;
  color:rgba(255,255,255,.75);
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.epg-service-label-sid {
  font-family:var(--font-display);
  font-size:7px;
  color:rgba(0,210,255,.4);
  letter-spacing:1px;
}
.epg-programs {
  flex:1;
  position:relative;
  overflow:hidden;
}
.epg-program {
  position:absolute;
  top:3px;
  bottom:3px;
  border-radius:3px;
  background:rgba(0,210,255,.08);
  border:1px solid rgba(0,210,255,.18);
  padding:4px 6px;
  box-sizing:border-box;
  cursor:pointer;
  overflow:hidden;
  transition:background .12s,border-color .12s;
  display:flex;
  flex-direction:column;
  justify-content:center;
  gap:1px;
}
.epg-program:hover {
  background:rgba(0,210,255,.18);
  border-color:rgba(0,210,255,.5);
  z-index:2;
}
.epg-program.current {
  background:rgba(0,210,255,.15);
  border-color:var(--accent,#00d2ff);
}
.epg-program-name {
  font-family:var(--font-display);
  font-size:8px;
  font-weight:700;
  letter-spacing:.5px;
  color:rgba(255,255,255,.85);
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.epg-program-time {
  font-family:var(--font-display);
  font-size:7px;
  color:rgba(0,210,255,.6);
  white-space:nowrap;
}
.epg-program-desc {
  font-size:8px;
  color:rgba(255,255,255,.35);
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
  font-family:monospace;
}
.epg-bg-hour {
  position:absolute;
  top:0;
  bottom:0;
  border-left:1px solid rgba(255,255,255,.04);
}
.epg-bg-hour.half {
  border-left-style:dashed;
  border-left-color:rgba(255,255,255,.025);
}
#epgTooltip {
  position:fixed;
  background:#0d1117;
  border:1px solid var(--accent,#00d2ff);
  border-radius:4px;
  padding:10px 14px;
  z-index:9999;
  pointer-events:none;
  max-width:320px;
  display:none;
  box-shadow:0 4px 20px rgba(0,0,0,.6);
}
#epgTooltip .tt-name {
  font-family:var(--font-display);
  font-size:10px;
  font-weight:700;
  color:var(--accent,#00d2ff);
  margin-bottom:4px;
}
#epgTooltip .tt-time {
  font-family:var(--font-display);
  font-size:9px;
  color:rgba(255,255,255,.5);
  margin-bottom:6px;
}
#epgTooltip .tt-desc {
  font-size:11px;
  color:rgba(255,255,255,.7);
  line-height:1.5;
  white-space:pre-wrap;
}
#epgGrabBtn {
  font-family:var(--font-display);
  font-size:9px;
  font-weight:700;
  letter-spacing:1px;
  background:transparent;
  border:1px solid rgba(255,120,0,.5);
  color:rgba(255,120,0,.8);
  padding:4px 10px;
  border-radius:3px;
  cursor:pointer;
  transition:all .15s;
}
#epgGrabBtn:hover { border-color:#ff7800; color:#ff7800; }
#epgGrabBtn.active { background:#ff7800; color:#000; border-color:#ff7800; }
#epgGrabStatus {
  font-family:var(--font-display);
  font-size:8px;
  letter-spacing:1px;
  color:rgba(255,120,0,.6);
  display:none;
}
#epgGrabStatus.visible { display:block; }
#epgLoading {
  display:flex;
  align-items:center;
  justify-content:center;
  height:min(62vh, 560px);   /* about the size of the grid that follows: the window does not jump when it arrives */
  font-family:var(--font-display);
  font-size:11px;
  letter-spacing:3px;
  color:rgba(0,210,255,.4);
}
#epgEmpty {
  display:none;
  align-items:center;
  justify-content:center;
  height:200px;
  font-family:var(--font-display);
  font-size:10px;
  letter-spacing:2px;
  color:rgba(255,255,255,.2);
}
`;

function injectCss(str) {
    const el = document.createElement('style');
    el.textContent = str;
    document.head.appendChild(el);
}

// ── Format helpers ────────────────────────────────────────────────────────────
function fmtTime(iso) {
    const d = new Date(iso);
    return d.toLocaleTimeString('de-DE', { hour:'2-digit', minute:'2-digit' });
}

function fmtDate(yyyymmdd) {
    if (!yyyymmdd) return '';
    const y = yyyymmdd.slice(0,4), m = yyyymmdd.slice(4,6), d = yyyymmdd.slice(6,8);
    const dt = new Date(`${y}-${m}-${d}`);
    return dt.toLocaleDateString('de-DE', { weekday:'short', day:'numeric', month:'short' });
}

// weekday and day + month apart, for the two lines of a day button
function fmtDateParts(yyyymmdd) {
    if (!yyyymmdd) return { wd: '', dm: '' };
    const dt = new Date(`${yyyymmdd.slice(0,4)}-${yyyymmdd.slice(4,6)}-${yyyymmdd.slice(6,8)}`);
    return { wd: dt.toLocaleDateString('de-DE', { weekday:'short' }), dm: dt.toLocaleDateString('de-DE', { day:'numeric', month:'short' }) };
}

function parseDurSec(iso) {
    const d = new Date(iso);
    return d;
}

// ── Build modal DOM ────────────────────────────────────────────────────────────
function buildModal() {
    const overlay = document.createElement('div');
    overlay.id = 'epgOverlay';
    overlay.innerHTML = `
      <div id="epgModal">
        <div id="epgModalHeader">
          <div id="epgModalTitle">ELECTRONIC PROGRAM GUIDE</div>
          <div id="epgEnsembleName">-</div>
          <div id="epgDateNav"></div>
          <span id="epgGrabStatus"></span>
          <button id="epgCloseBtn" onclick="EPG.close()">&#x2715;</button>
        </div>
        <div id="epgBody">
          <div id="epgLoading">LOADING EPG DATA...</div>
          <div id="epgEmpty">NO EPG DATA AVAILABLE</div>
          <div id="epgTimeAxis" style="display:none">
            <div class="epg-time-label-spacer" style="width:${LABEL_WIDTH}px"></div>
            <div class="epg-time-labels" id="epgTimeLabels"></div>
          </div>
          <div id="epgScrollArea" style="display:none">
            <div id="epgGrid"></div>
          </div>
          <div id="epgNowLine" style="display:none"></div>
        </div>
      </div>
    `;
    overlay.addEventListener('click', e => { if (e.target === overlay) EPG.close(); });
    document.body.appendChild(overlay);

    // Tooltip
    const tt = document.createElement('div');
    tt.id = 'epgTooltip';
    tt.innerHTML = '<div class="tt-name"></div><div class="tt-time"></div><div class="tt-desc"></div>';
    document.body.appendChild(tt);

    epgModal = overlay;
}

// ── Render timeline ───────────────────────────────────────────────────────────
function render(data) {
    const loading  = document.getElementById('epgLoading');
    const empty    = document.getElementById('epgEmpty');
    const timeAxis = document.getElementById('epgTimeAxis');
    const scroll   = document.getElementById('epgScrollArea');
    const grid     = document.getElementById('epgGrid');
    // the now line lives in the grid, which is emptied before each drawing: kept here, put back
    const nowLine  = epgNowEl || (epgNowEl = document.getElementById('epgNowLine')) || (epgNowEl = Object.assign(document.createElement('div'), { id: 'epgNowLine' }));
    const labels   = document.getElementById('epgTimeLabels');

    loading.style.display = 'none';

    if (!data || !data.services || data.services.length === 0) {
        empty.style.display = 'flex';
        return;
    }

    empty.style.display = 'none';
    timeAxis.style.display = 'flex';
    scroll.style.display = 'block';

    // Calculeaza range timp
    let minTime = Infinity, maxTime = -Infinity;
    data.services.forEach(svc => {
        svc.programmes.forEach(p => {
            const s = new Date(p.startTime).getTime();
            const e = new Date(p.endTime).getTime();
            if (s < minTime) minTime = s;
            if (e > maxTime) maxTime = e;
        });
    });

    if (!isFinite(minTime)) { empty.style.display = 'flex'; return; }

    // Snap la ora rotunda
    const startH = new Date(minTime);
    startH.setMinutes(0, 0, 0);
    const startMs = startH.getTime();

    const endH = new Date(maxTime);
    endH.setMinutes(0, 0, 0);
    endH.setHours(endH.getHours() + 1);
    const endMs = endH.getTime();

    const totalMs   = endMs - startMs;
    const totalPx   = (totalMs / 3600000) * HOUR_WIDTH;
    const gridWidth = LABEL_WIDTH + totalPx;

    function toPx(ms) {
        return LABEL_WIDTH + ((ms - startMs) / 3600000) * HOUR_WIDTH;
    }

    // ── Time axis ──
    labels.innerHTML = '';
    labels.style.width = totalPx + 'px';
    for (let t = startMs; t <= endMs; t += 1800000) { // ogni 30 min
        const x = ((t - startMs) / 3600000) * HOUR_WIDTH;
        const tick = document.createElement('div');
        tick.className = 'epg-hour-tick';
        tick.style.left = x + 'px';
        const d = new Date(t);
        tick.textContent = d.toLocaleTimeString('de-DE', { hour:'2-digit', minute:'2-digit' });
        labels.appendChild(tick);
    }

    // ── Grid ──
    grid.innerHTML = '';
    grid.style.width = gridWidth + 'px';

    data.services.forEach((svc, si) => {
        const row = document.createElement('div');
        row.className = 'epg-row';
        row.style.height = ROW_HEIGHT + 'px';

        // Label
        const label = document.createElement('div');
        label.className = 'epg-service-label';
        label.style.width = LABEL_WIDTH + 'px';
        const sidHex = (parseInt(svc.sid, 16) || parseInt(svc.sid)).toString(16).toLowerCase();
        label.innerHTML = `<div class="epg-service-label-sid" data-sid="${sidHex}"></div>`;
        // Incearca sa incarce logo-ul
        fetch(`/epg/logo/${sidHex}`)
          .then(r => r.json())
          .then(({ url }) => {
            const sidEl = label.querySelector('.epg-service-label-sid');
            if (!sidEl) return;
            if (url) {
                const img = document.createElement('img');
                img.src = url;
                img.style.cssText = 'height:28px;width:auto;max-width:60px;object-fit:contain;display:block;margin:auto;';
                img.onerror = () => { sidEl.textContent = svc.sid; };
                sidEl.appendChild(img);
            } else {
                sidEl.textContent = svc.sid;
            }
          })
          .catch(() => { label.querySelector('.epg-service-label-sid').textContent = svc.sid; });
        label.addEventListener('click', () => {
            if (typeof wsSend === 'function') wsSend({ type:'setService', id: svc.sid });
        });
        row.appendChild(label);

        // Programs container
        const progs = document.createElement('div');
        progs.className = 'epg-programs';
        progs.style.width = totalPx + 'px';

        // Background hour lines
        for (let t = startMs; t <= endMs; t += 3600000) {
            const bg = document.createElement('div');
            bg.className = 'epg-bg-hour';
            bg.style.left = ((t - startMs) / 3600000) * HOUR_WIDTH + 'px';
            progs.appendChild(bg);
        }
        for (let t = startMs + 1800000; t < endMs; t += 3600000) {
            const bg = document.createElement('div');
            bg.className = 'epg-bg-hour half';
            bg.style.left = ((t - startMs) / 3600000) * HOUR_WIDTH + 'px';
            progs.appendChild(bg);
        }

        const now = Date.now();
        svc.programmes.forEach(p => {
            const ps = new Date(p.startTime).getTime();
            const pe = new Date(p.endTime).getTime();
            if (pe < startMs || ps > endMs) return;

            const left  = Math.max(0, ((ps - startMs) / 3600000) * HOUR_WIDTH);
            const right = Math.min(totalPx, ((pe - startMs) / 3600000) * HOUR_WIDTH);
            const width = right - left;
            if (width < 2) return;

            const prog = document.createElement('div');
            prog.className = 'epg-program' + (ps <= now && pe > now ? ' current' : '');
            prog.style.cssText = `left:${left}px; width:${width - 2}px;`;

            const dur = Math.round((pe - ps) / 60000);
            prog.innerHTML = `
              <div class="epg-program-name">${_epgEsc(p.name || '')}</div>
              ${width > 80 ? `<div class="epg-program-time">${fmtTime(p.startTime)} · ${dur}min</div>` : ''}
              ${width > 160 && p.shortDesc ? `<div class="epg-program-desc">${_epgEsc(p.shortDesc)}</div>` : ''}
            `;

            // Tooltip
            prog.addEventListener('mouseenter', e => showTooltip(e, p));
            prog.addEventListener('mousemove',  e => moveTooltip(e));
            prog.addEventListener('mouseleave', hideTooltip);

            progs.appendChild(prog);
        });

        row.appendChild(progs);
        grid.appendChild(row);
    });

    // ── Now line: the browser's clock, in the grid (it scrolls with the programmes), moved every 30 s ──
    grid.appendChild(nowLine);
    epgNowPos = { startMs, endMs, toPx };
    placeNowLine();
    const nowMs = Date.now();
    if (nowMs >= startMs && nowMs <= endMs) {
        setTimeout(() => { scroll.scrollLeft = Math.max(0, toPx(nowMs) - LABEL_WIDTH - 300); }, 50);   // to "now"
    }
    // the hours above follow the grid when it scrolls sideways
    labels.style.transform = `translateX(${-scroll.scrollLeft}px)`;
    if (!scroll._epgAxisSync) {
        scroll._epgAxisSync = true;
        scroll.addEventListener('scroll', () => {
            const l = document.getElementById('epgTimeLabels');
            if (l) l.style.transform = `translateX(${-scroll.scrollLeft}px)`;
        });
    }
}

let epgNowPos = null, epgNowEl = null;
function placeNowLine() {
    const line = epgNowEl;
    if (!line || !epgNowPos) return;
    const now = Date.now();
    if (now >= epgNowPos.startMs && now <= epgNowPos.endMs) {
        line.style.display = 'block';
        line.style.left = epgNowPos.toPx(now) + 'px';
        line.title = 'Now: ' + new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } else {
        line.style.display = 'none';
    }
    const labels = document.getElementById('epgTimeLabels');
    if (!labels) return;
    let tick = document.getElementById('epgNowTick');
    if (!tick) { tick = document.createElement('div'); tick.id = 'epgNowTick'; }
    if (tick.parentElement !== labels) labels.appendChild(tick);
    tick.style.display = line.style.display;
    tick.style.left = (epgNowPos.toPx(now) - LABEL_WIDTH) + 'px';
    tick.textContent = new Date(now).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    // an hour label that the time now would cover is hidden (it would peek out from under it)
    const x = epgNowPos.toPx(now) - LABEL_WIDTH;
    labels.querySelectorAll('.epg-hour-tick').forEach(h => {
        const hx = parseFloat(h.style.left);
        h.style.visibility = line.style.display !== 'none' && hx > x - 46 && hx < x + 50 ? 'hidden' : '';
    });
}
setInterval(() => { if (epgOpen) placeNowLine(); }, 30000);

// ── Tooltip ───────────────────────────────────────────────────────────────────
// numele / descrierile din EPG vin din semnal -> escapate (XSS)
function _epgEsc(v) { return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) }

function showTooltip(e, p) {
    const tt = document.getElementById('epgTooltip');
    tt.querySelector('.tt-name').textContent = p.longName || p.name;
    const dur = Math.round((new Date(p.endTime) - new Date(p.startTime)) / 60000);
    tt.querySelector('.tt-time').textContent = `${fmtTime(p.startTime)} – ${fmtTime(p.endTime)}  (${dur} min)`;
    tt.querySelector('.tt-desc').textContent = p.shortDesc || '';
    tt.style.display = 'block';
    moveTooltip(e);
}
function moveTooltip(e) {
    const tt = document.getElementById('epgTooltip');
    const x = e.clientX + 16, y = e.clientY + 16;
    tt.style.left = Math.min(x, window.innerWidth  - 340) + 'px';
    tt.style.top  = Math.min(y, window.innerHeight - 150) + 'px';
}
function hideTooltip() {
    document.getElementById('epgTooltip').style.display = 'none';
}

// ── Load data ─────────────────────────────────────────────────────────────────
async function loadDates() {
    try {
        const r = await fetch('/api/epg/dates');
        availDates = await r.json();
    } catch(e) {
        availDates = [];
    }
}

async function loadEpg(date) {
    const loading = document.getElementById('epgLoading');
    const empty   = document.getElementById('epgEmpty');
    const axis    = document.getElementById('epgTimeAxis');
    const scroll  = document.getElementById('epgScrollArea');
    const nowLine = document.getElementById('epgNowLine');

    // while another day loads the window keeps the height it has
    if (scroll.style.display !== 'none' && scroll.offsetHeight) loading.style.height = (scroll.offsetHeight + axis.offsetHeight) + 'px';
    loading.style.display = 'flex';
    empty.style.display   = 'none';
    axis.style.display    = 'none';
    scroll.style.display  = 'none';
    if (nowLine) nowLine.style.display = 'none';
    document.getElementById('epgGrid').innerHTML = '';

    try {
        const url = '/api/epg' + (date ? `?date=${date}` : '');
        const r = await fetch(url);
        epgData = await r.json();

        // Ensemble name
        document.getElementById('epgEnsembleName').textContent =
            (epgData.ensembleName || '') + (epgData.ensemble ? ` · ${epgData.ensemble}` : '');

        currentDate = epgData.date;
        renderDateNav();
		document.getElementById('epgGrid').innerHTML = '';
		document.getElementById('epgTimeLabels').innerHTML = '';
        render(epgData);
    } catch(e) {
        loading.style.display = 'none';
        empty.style.display   = 'flex';
        console.error('[EPG]', e);
    }
}

function renderDateNav() {
    const nav = document.getElementById('epgDateNav');
    nav.innerHTML = '';
    availDates.forEach(d => {
        const btn = document.createElement('button');
        btn.className = 'epg-date-btn' + (d === currentDate ? ' active' : '');
        const p = fmtDateParts(d);
        btn.innerHTML = '<span class="epg-date-wd"></span><span class="epg-date-dm"></span>';
        btn.firstChild.textContent = p.wd;
        btn.lastChild.textContent = p.dm;
        btn.title = fmtDate(d);
        btn.onclick = () => loadEpg(d);
        nav.appendChild(btn);
    });
    // many days: the chosen one in view
    const act = nav.querySelector('.epg-date-btn.active');
    if (act && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = act.offsetLeft - nav.offsetLeft - (nav.clientWidth - act.offsetWidth) / 2;
}

// ── Public API ────────────────────────────────────────────────────────────────
window.EPG = {
    open() {
        if (!epgModal) buildModal();
        epgModal.classList.add('open');
        document.getElementById('epgBtn')?.classList.add('active');
        epgOpen = true;
        // aplica starea curenta de grab (alt client poate fi in grab)
        if (epgGrabbing) {
            const btn = document.getElementById('epgGrabBtn')
            if (btn) { btn.classList.add('active'); btn.textContent = 'STOP GRAB' }
        }
        loadDates().then(() => loadEpg());
    },
    close() {
        if (!epgModal) return;
        epgModal.classList.remove('open');
        document.getElementById('epgBtn')?.classList.remove('active');
        epgOpen = false;
        hideTooltip();
    },
    toggle() { epgOpen ? EPG.close() : EPG.open(); },
    toggleGrab() {
        if (epgGrabbing) {
            if (typeof wsSend === 'function') wsSend({ type: 'stopEpgGrab' })
        } else {
            if (typeof wsSend === 'function') wsSend({ type: 'startEpgGrab' })
        }
    },
    onGrabStatus(msg) {
        // actualizeaza starea interna indiferent daca modalul e construit
        if (msg.status === 'grabbing') epgGrabbing = true
        else if (msg.status === 'processing' || msg.status === 'idle' || msg.status === 'done' || msg.status === 'error') epgGrabbing = false

        // butonul GRAB EPG a fost scos (descarcarea e automata); statusul ramane pentru feedback
        const btn = document.getElementById('epgGrabBtn')
        const status = document.getElementById('epgGrabStatus')
        if (!status) return
        if (msg.status === 'grabbing') {
            epgGrabbing = true
            if (btn) { btn.classList.add('active'); btn.textContent = 'STOP GRAB' }
            status.textContent = `● REC ${msg.serviceName || ''}`
            status.classList.add('visible')
        } else if (msg.status === 'processing') {
            epgGrabbing = false
            if (btn) { btn.classList.remove('active'); btn.textContent = 'GRAB EPG' }
            status.textContent = '⏳ Processing...'
            status.classList.add('visible')
        } else if (msg.status === 'done') {
            status.textContent = `✓ ${msg.xmlCount || 0} XML, ${msg.logoCount || 0} logos`
            status.classList.add('visible')
            setTimeout(() => status.classList.remove('visible'), 5000)
        } else if (msg.status === 'idle') {
            epgGrabbing = false
            if (btn) { btn.classList.remove('active'); btn.textContent = 'GRAB EPG' }
            status.classList.remove('visible')
        } else if (msg.status === 'error') {
            epgGrabbing = false
            if (btn) btn.classList.remove('active')
            status.textContent = msg.msg || 'ERROR'
            status.classList.add('visible')
            setTimeout(() => status.classList.remove('visible'), 4000)
        }
    },
};

// ESC key
document.addEventListener('keydown', e => { if (e.key === 'Escape' && epgOpen) EPG.close(); });

// Init CSS
injectCss(css);

})();
