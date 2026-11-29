// hdmap-ui.js — harta de trafic + radar (HD Radio, TTN / HERE) in More Info → HD RADIO
// Serverul face totul (modules/hdmaps.js): cadre trafic+radar combinate, ultimele 12
// pe frecventa. Aici doar le afisam: ultimul cadru static + animatie play/pauza/slider.
// GET /hdmap/info -> { freq, frames:[{file,traffic,radar,source}], radar:{legend}, ... }
// WS 'hdMap' (main.js) -> hdMapOnUpdate(msg)
// Variabile externe: fmFreqKHz (fm.js), infoModalTab (rds-ui.js)

let hdMapData   = null      // raspunsul /hdmap/info
let hdMapFreq   = 0         // frecventa pentru care e incarcat
let hdMapIdx    = -1        // cadrul afisat
let hdMapTimer  = null
let hdMapEl     = null      // elementul DOM, pastrat intre re-randari ale modalului
const HD_MAP_STEP_MS = 700
const HD_MAP_HOLD_MS = 2000 // pauza pe ultimul cadru inainte de reluare

// Ora in fusul orar al receptorului (tz de la server), cu prescurtarea lui (EST, EET...)
function _hdMapTime(iso) {
  if (!iso) return '-'
  const d = new Date(iso)
  const tz = (hdMapData && hdMapData.tz) || undefined
  try {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: tz, timeZoneName: 'short' })
  } catch (e) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
}

function _hdMapBuild() {
  const el = document.createElement('div')
  el.id = 'hdMapBox'
  el.style.cssText = 'padding:12px 0 4px;display:none;'
  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
      <span style="color:var(--accent);font-family:var(--font-display);font-size:10px;letter-spacing:1px;">TRAFFIC &amp; WEATHER</span>
      <span id="hdMapSrc" style="color:var(--muted);font-size:10px;opacity:.7;"></span>
    </div>
    <div style="position:relative;width:100%;aspect-ratio:1/1;background:rgba(0,0,0,.25);border:1px solid var(--border);border-radius:4px;overflow:hidden;">
      <img id="hdMapImg" alt="" style="width:100%;height:100%;object-fit:contain;display:block;cursor:zoom-in;"
           onclick="hdMapOpenFull()">
      <div id="hdMapStamp" style="position:absolute;left:6px;top:6px;padding:2px 7px;border-radius:3px;
           background:rgba(0,0,0,.65);color:#fff;font-family:var(--font-display);font-size:10px;letter-spacing:1px;"></div>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-top:8px;">
      <button id="hdMapPlay" onclick="hdMapToggle()" title="Play / pause"
        style="background:transparent;border:1px solid var(--border);color:var(--accent);border-radius:4px;cursor:pointer;padding:3px 10px;font-size:13px;">▶</button>
      <input id="hdMapSlider" type="range" min="0" max="0" value="0" style="flex:1;accent-color:var(--accent);"
        oninput="hdMapPause(); hdMapShow(+this.value)">
      <span id="hdMapCount" style="color:var(--muted);font-size:10px;min-width:38px;text-align:right;"></span>
    </div>
    <div id="hdMapLegend" style="display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:10px;color:var(--muted);"></div>`
  return el
}

function _hdMapLegend() {
  const box = document.getElementById('hdMapLegend')
  if (!box) return
  const lg = hdMapData && hdMapData.radar && hdMapData.radar.legend
  if (!lg) { box.innerHTML = ''; return }
  // culorile vin din fisierul DWRI transmis de statie -> acceptam doar #rrggbb / rgb(a)(...)
  const okCol = c => typeof c === 'string' && /^(#[0-9A-Fa-f]{3,8}|rgba?\([0-9.,\s%]+\))$/.test(c)
  const chips = (label, cols) => (cols = (Array.isArray(cols) ? cols : []).filter(okCol)).length
    ? `<span style="display:inline-flex;align-items:center;gap:3px;">${label}
        ${cols.map(c => `<span style="width:10px;height:10px;border-radius:2px;background:${c};display:inline-block;"></span>`).join('')}</span>`
    : ''
  box.innerHTML = chips('Rain', lg.Rain) + chips('Mix/Ice', lg.MixIce) + chips('Snow', lg.Snow)
}

function hdMapShow(i) {
  const fr = hdMapData && hdMapData.frames
  if (!fr || !fr.length) return
  hdMapIdx = Math.max(0, Math.min(i, fr.length - 1))
  const f = fr[hdMapIdx]
  const img = document.getElementById('hdMapImg')
  if (img) img.src = `/hdmap/frame/${f.file}?freq=${hdMapFreq}`
  const st = document.getElementById('hdMapStamp')
  if (st) {
    // harta veche (ex. revenit pe frecventa dupa ore): aratam cat de veche e ultima
    const ageMin = Math.round((Date.now() - Date.parse(fr[fr.length - 1].traffic)) / 60000)
    const old = ageMin > 30
      ? `  ·  ${ageMin >= 120 ? Math.round(ageMin / 60) + ' h' : ageMin + ' min'} old` : ''
    // HERE: bucati lipsa completate din ciclurile anterioare (max 15 min)
    const reused = f.oldTiles ? `  ·  ${f.oldTiles}/9 tiles ≤${f.oldMaxMin} min old` : ''
    st.textContent = `TRAFFIC ${_hdMapTime(f.traffic)}` + (f.radar ? ` · RADAR ${_hdMapTime(f.radar)}` : '') + reused + old
    st.style.background = old ? 'rgba(160,60,0,.8)' : 'rgba(0,0,0,.65)'
  }
  const sl = document.getElementById('hdMapSlider')
  if (sl) { sl.max = fr.length - 1; sl.value = hdMapIdx }
  const ct = document.getElementById('hdMapCount')
  if (ct) ct.textContent = `${hdMapIdx + 1}/${fr.length}`
  const src = document.getElementById('hdMapSrc')
  if (src) src.textContent = f.source || ''
}

function hdMapPause() {
  if (hdMapTimer) { clearTimeout(hdMapTimer); hdMapTimer = null }
  const b = document.getElementById('hdMapPlay'); if (b) b.textContent = '▶'
}

function hdMapToggle() {
  if (hdMapTimer) { hdMapPause(); return }
  const fr = hdMapData && hdMapData.frames
  if (!fr || fr.length < 2) return
  const b = document.getElementById('hdMapPlay'); if (b) b.textContent = '⏸'
  if (hdMapIdx >= fr.length - 1) hdMapShow(0)
  const step = () => {
    const n = hdMapData.frames.length
    const next = hdMapIdx >= n - 1 ? 0 : hdMapIdx + 1
    hdMapShow(next)
    hdMapTimer = setTimeout(step, next === n - 1 ? HD_MAP_HOLD_MS : HD_MAP_STEP_MS)
  }
  hdMapTimer = setTimeout(step, HD_MAP_STEP_MS)
}

function hdMapOpenFull() {
  const f = hdMapData && hdMapData.frames && hdMapData.frames[hdMapIdx]
  if (f) window.open(`/hdmap/frame/${f.file}?freq=${hdMapFreq}`, '_blank')
}

async function hdMapLoad() {
  const freq = (typeof fmFreqKHz !== 'undefined') ? fmFreqKHz : 0
  if (!freq) return
  try {
    const r = await fetch(`/hdmap/info?freq=${freq}`, { cache: 'no-store' })
    if (!r.ok) return
    const d = await r.json()
    const wasLast = !hdMapData || hdMapIdx >= (hdMapData.frames || []).length - 1
    hdMapData = d
    hdMapFreq = freq
    const has = d.frames && d.frames.length
    if (hdMapEl) hdMapEl.style.display = (has && hdMapDigital) ? 'block' : 'none'
    if (!has) { hdMapPause(); return }
    // preincarcare, ca animatia sa nu clipeasca
    for (const f of d.frames) { const im = new Image(); im.src = `/hdmap/frame/${f.file}?freq=${freq}` }
    _hdMapLegend()
    if (!hdMapTimer) hdMapShow(wasLast ? d.frames.length - 1 : hdMapIdx)
  } catch (e) { /* server vechi / fara harti */ }
}

// Apelat dupa fiecare re-randare a modalului (rds-ui.js): mutam elementul in slot
function hdMapAttach() {
  const slot = document.getElementById('hdMapSlot')
  if (!slot) { hdMapPause(); return }
  if (!hdMapEl) hdMapEl = _hdMapBuild()
  if (hdMapEl.parentNode !== slot) slot.appendChild(hdMapEl)
  const freq = (typeof fmFreqKHz !== 'undefined') ? fmFreqKHz : 0
  if (freq !== hdMapFreq) {
    hdMapPause(); hdMapData = null; hdMapIdx = -1
    hdMapEl.style.display = 'none'
    hdMapLoad()
  } else if (hdMapData && hdMapData.frames && hdMapData.frames.length) {
    hdMapEl.style.display = hdMapDigital ? 'block' : 'none'
  }
}

// ── Indicatorul MAP (langa butoanele HD) ─────────────────────────────────────
// ascuns: statia nu are harti; gri: are serviciu de harti, inca nicio harta completa;
// aprins: exista harta pentru frecventa curenta (click -> More Info / HD Radio)
let hdMapIndSvc = null      // 'HERE' / 'TTN' / null, de la server
let hdMapDigital = false    // HD prins acum (din $H); fara HD nu aratam nimic
let hdMapDigOffTimer = null
const HD_MAP_DIG_HOLD_MS = 5000   // pe semnal slab HD cade cate o secunda: nu clipim

// apelat din hd.js la fiecare stare HD
function hdMapSetDigital(on) {
  if (on) {
    if (hdMapDigOffTimer) { clearTimeout(hdMapDigOffTimer); hdMapDigOffTimer = null }
    if (!hdMapDigital) { hdMapDigital = true; _hdMapDigApply() }
  } else if (hdMapDigital && !hdMapDigOffTimer) {
    hdMapDigOffTimer = setTimeout(() => { hdMapDigOffTimer = null; hdMapDigital = false; _hdMapDigApply() }, HD_MAP_DIG_HOLD_MS)
  }
}
function _hdMapDigApply() {
  hdMapIndRender()
  if (hdMapEl) {
    const has = hdMapDigital && hdMapData && hdMapData.frames && hdMapData.frames.length
    hdMapEl.style.display = has ? 'block' : 'none'
    if (!has) hdMapPause()
  }
}
let hdMapIndFrames = 0
let hdMapIndFreq = 0

function hdMapIndRender(flash) {
  const el = document.getElementById('hdMapInd')
  if (!el) return
  const freq = (typeof fmFreqKHz !== 'undefined') ? fmFreqKHz : 0
  const show = hdMapDigital && freq && hdMapIndFreq === freq && (hdMapIndSvc || hdMapIndFrames)
  el.style.display = show ? '' : 'none'
  if (!show) return
  el.classList.toggle('on', hdMapIndFrames > 0)
  el.title = hdMapIndFrames > 0
    ? `HD Radio traffic / weather map (${hdMapIndFrames} frame${hdMapIndFrames > 1 ? 's' : ''}) — click to view`
    : `${hdMapIndSvc || 'HD'} map service found, waiting for a complete map`
  if (flash) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash') }
}

// frecventa noua: intrebam serverul ce are (cadre salvate + serviciu)
async function hdMapIndRefresh() {
  const freq = (typeof fmFreqKHz !== 'undefined') ? fmFreqKHz : 0
  hdMapIndFreq = freq; hdMapIndSvc = null; hdMapIndFrames = 0
  // frecventa noua = HD trebuie prins din nou (fara intarzierea de 5 s, care e
  // doar pentru caderi scurte pe aceeasi statie)
  if (hdMapDigOffTimer) { clearTimeout(hdMapDigOffTimer); hdMapDigOffTimer = null }
  hdMapDigital = false
  _hdMapDigApply()
  if (!freq) return
  try {
    const r = await fetch(`/hdmap/info?freq=${freq}`, { cache: 'no-store' })
    if (!r.ok) return
    const d = await r.json()
    if (freq !== fmFreqKHz) return
    hdMapIndFrames = (d.frames || []).length
    if (d.svc) hdMapIndSvc = d.svc
    hdMapIndRender()
  } catch (e) { /* server vechi */ }
}

// WS 'hdMapStatus': serviciu de harti gasit / pierdut pe statia curenta
function hdMapIndOnStatus(msg) {
  if (!msg || msg.freq !== fmFreqKHz) return
  hdMapIndSvc = msg.svc || null
  hdMapIndRender()
}

function hdMapIndClick() {
  if (typeof openRdsModal !== 'function') return
  openRdsModal()
  if (typeof setInfoModalTab === 'function') setInfoModalTab('hd')
  setTimeout(() => { const b = document.getElementById('hdMapBox'); if (b) b.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, 150)
}

// WS 'hdMap': cadru nou pe server
function hdMapOnUpdate(msg) {
  const freq = (typeof fmFreqKHz !== 'undefined') ? fmFreqKHz : 0
  if (!msg || msg.freq !== freq) return
  hdMapIndFreq = freq
  hdMapIndFrames = msg.frames || 1
  hdMapIndRender(true)
  if (document.getElementById('hdMapSlot')) hdMapLoad()
  else hdMapFreq = 0                      // la urmatoarea deschidere reincarcam
}
