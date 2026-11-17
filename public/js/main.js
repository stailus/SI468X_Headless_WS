// ================= WEBSOCKET =================
let socket = null
let wsReconnectTimer = null
let hdAudAcq = false
let hdDigital = false
let hdSigList = {}
let hdCurrentTitle = ''
let hdCurrentArtist = ''
let hdLastStatus = null

// Garda cross-mux: returneaza true daca mesajul 'service'/'activeService' cu id-ul
// dat trebuie IGNORAT (e rezidual de pe muxul vechi, cat timp asteptam tinta).
// Cand ajunge tinta sau expira (8s), ridica garda si lasa mesajul sa treaca.
function shouldIgnoreStaleService(id) {
  const pt = window._pendingSvcTarget
  if (!pt) return false
  if (Date.now() - pt.ts > 8000) { window._pendingSvcTarget = null; return false }
  if (String(id) !== pt.id) return true
  window._pendingSvcTarget = null
  return false
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => (
    { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]
  ))
}

// DL+ (metadate structurate). Nume prietenoase pt tipurile uzuale.
const DLP_LABELS = {
  'TITLE': 'Title', 'ARTIST': 'Artist', 'ALBUM': 'Album',
  'BAND': 'Band', 'GENRE': 'Genre', 'COMPOSER': 'Composer', 'CONDUCTOR': 'Conductor',
  'TRACKNUMBER': 'Track', 'COMMENT': 'Comment',
  'PROGRAMME.NOW': 'Now', 'PROGRAMME.NEXT': 'Next', 'PROGRAMME.HOST': 'Host',
  'PROGRAMME.HOMEPAGE': 'Homepage', 'PROGRAMME.FREQUENCY': 'Frequency',
  'STATIONNAME.SHORT': 'Station', 'STATIONNAME.LONG': 'Station',
  'URL': 'URL', 'WEATHER': 'Weather', 'TRAFFIC': 'Traffic', 'NEWS': 'News',
  'SPORT': 'Sport', 'PHONE.HOTLINE': 'Phone', 'PHONE.STUDIO': 'Studio', 'SMS.STUDIO': 'SMS', 'EMAIL.STUDIO': 'Email'
}

let _dlPlusData = null

function renderDlPlus(dlp) {
  _dlPlusData = (dlp && dlp.objects && dlp.objects.length > 0) ? dlp : null
  const chip = document.getElementById('chipDlp')
  if (chip) chip.classList.toggle('active', !!_dlPlusData)
  // daca modalul e deschis, actualizeaza-l live
  const overlay = document.getElementById('dlpModalOverlay')
  if (overlay && overlay.style.display !== 'none') refreshDlPlusModal()
}

function buildDlPlusHtml() {
  if (!_dlPlusData) return '<div style="color:var(--text-dim);font-size:13px;">No DL+ data</div>'
  // transforma valoarea intr-un link daca e URL / email / telefon
  const linkify = (text, type) => {
    const t = text.trim()
    const esc = escapeHtml(t)
    const A = (href, label) => `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" style="color:var(--accent2);">${escapeHtml(label)}</a>`
    // URL cu schema
    if (/^https?:\/\//i.test(t)) return A(t, t)
    // email (verificat INAINTE de URL fara schema — contine si el un domeniu cu .tld)
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return A('mailto:' + t, t)
    // URL fara schema (www... sau domeniu.tld) — fara spatii, fara @
    if (!t.includes('@') && (/^www\./i.test(t) ||
        (/\b[a-z0-9-]+\.(com|net|org|de|ro|eu|io|fm|tv|info|radio)\b/i.test(t) && !t.includes(' ')))) {
      return A('https://' + t.replace(/^\/+/, ''), t)
    }
    // telefon (tipuri PHONE.*) — cifre, spatii, +, -, ()
    if (/PHONE/i.test(type) && /[\d]{3,}/.test(t)) {
      const tel = t.replace(/[^\d+]/g, '')
      return A('tel:' + tel, t)
    }
    return esc
  }
  let html = ''
  if (_dlPlusData.running !== undefined || _dlPlusData.toggle !== undefined) {
    html += `<div style="font-size:10px;color:var(--text-dim);margin-bottom:10px;letter-spacing:1px;">` +
            `ITEM ${_dlPlusData.running ? 'RUNNING' : 'STOPPED'}</div>`
  }
  for (const o of _dlPlusData.objects) {
    const label = DLP_LABELS[o.type] || o.type
    const val = linkify(o.text, o.type)
    html += `<div class="dlp-row"><span class="dlp-key">${escapeHtml(label)}</span><span class="dlp-val">${val}</span></div>`
  }
  return html
}

function refreshDlPlusModal() {
  const body = document.getElementById('dlpModalBody')
  if (body) body.innerHTML = buildDlPlusHtml()
}

function openDlPlusModal() {
  if (!_dlPlusData) return   // chip inactiv -> nu deschide
  let overlay = document.getElementById('dlpModalOverlay')
  if (overlay) { overlay.style.display = 'flex'; refreshDlPlusModal(); return }
  overlay = document.createElement('div')
  overlay.id = 'dlpModalOverlay'
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;z-index:9999;'
  overlay.onclick = (ev) => { if (ev.target === overlay) overlay.style.display = 'none' }
  const box = document.createElement('div')
  box.style.cssText = 'background:var(--panel,#0d1722);border:1px solid var(--accent);border-radius:8px;max-width:520px;width:92%;max-height:82vh;overflow:auto;padding:22px 24px;box-shadow:0 0 40px rgba(var(--accent-rgb),0.15);'
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
      <div class="panel-title" style="margin:0;">DL+ — Structured Metadata</div>
      <button onclick="document.getElementById('dlpModalOverlay').style.display='none'"
        style="background:transparent;border:1px solid var(--border);color:var(--muted);border-radius:4px;cursor:pointer;padding:4px 10px;font-size:14px;">✕</button>
    </div>
    <div id="dlpModalBody"></div>`
  overlay.appendChild(box)
  document.body.appendChild(overlay)
  refreshDlPlusModal()
}

function wsConnect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsUrl = `${proto}//${location.host}/data-ws`
  socket = new WebSocket(wsUrl)
  socket.onopen = () => {
    console.log('WS connected')
    if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null }
  }
  socket.onmessage = (event) => {
    let msg
    try { msg = JSON.parse(event.data) } catch(e) { return }
    try { handleMessage(msg) } catch(e) { console.error("handleMessage error:", e) }
  }
  socket.onclose = () => {
    console.warn('WS closed, reconnecting in 2s...')
    wsReconnectTimer = setTimeout(wsConnect, 2000)
  }
  socket.onerror = () => {
    socket.close()
  }
}

function wsSend(msg) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(msg))
  }
}

// initializeaza i18n (limba din localStorage; serverLang vine apoi din fullState)
if (typeof I18N !== 'undefined') I18N.init().catch(() => {})

wsConnect()

let activeService = 0
let currentMode = 'dab'
let fmFreqKHz = 100700
// ===== EPG GRAB — sursa unica de adevar pentru blocarea UI =====
let epgGrabbing = false
// Aplica starea de blocare pe TOATE butoanele afectate de EPG grab.
// Se apeleaza oriunde un buton ar putea fi reactivat (mode switch, tune, scan done).
// ===== TOAST notificari =====
let _toastContainer = null
function showToast(message, type = 'info', duration = 6000) {
  if (!_toastContainer) {
    _toastContainer = document.createElement('div')
    _toastContainer.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:10000;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;'
    document.body.appendChild(_toastContainer)
  }
  const colors = {
    info:  'var(--accent)',
    warn:  '#ffab40',
    error: '#e53935',
    ok:    'var(--sig-strong, #2ecc71)'
  }
  const toast = document.createElement('div')
  const c = colors[type] || colors.info
  toast.style.cssText = `background:var(--bg2,#0d1620);border:1px solid ${c};border-left:4px solid ${c};color:var(--text,#c9d1d9);padding:12px 18px;border-radius:6px;font-size:13px;max-width:480px;box-shadow:0 6px 24px rgba(0,0,0,0.5);opacity:0;transform:translateY(10px);transition:opacity .25s,transform .25s;pointer-events:auto;`
  toast.textContent = message
  _toastContainer.appendChild(toast)
  requestAnimationFrame(() => { toast.style.opacity = '1'; toast.style.transform = 'translateY(0)' })
  setTimeout(() => {
    toast.style.opacity = '0'; toast.style.transform = 'translateY(10px)'
    setTimeout(() => toast.remove(), 300)
  }, duration)
}

function themeColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}
const rdsExtra = { pi:null, ps:null, lps:null, rt:null, ert:null, af:null, tp:null, ta:null, ms:null, pty:null, ptyn:null, ecc:null, di:null, ct:null, rtplus:null, ertplus:null }
const FM_MIN_KHZ = 87500
const FM_MAX_KHZ = 108000
let fmStationsDb = []
let fmStationsByKHz = new Map()
let fmSeekDirection = 0
let lastFmSignal = null
let lastFmSignalAt = 0
let lastFmIdentityAt = 0
let lastFmIdentityValue = ''
let fmdxLat = 0
let fmdxLon = 0

const PTY_NAMES = {
  0:'None', 1:'News', 2:'Current Affairs', 3:'Information', 4:'Sport',
  5:'Education', 6:'Drama', 7:'Culture', 8:'Science', 9:'Varied',
  10:'Pop Music', 11:'Rock Music', 12:'Easy Listening', 13:'Light Classical',
  14:'Serious Classical', 15:'Other Music', 16:'Weather', 17:'Finance',
  18:'Children', 19:'Social Affairs', 20:'Religion', 21:'Phone In',
  22:'Travel', 23:'Leisure', 24:'Jazz Music', 25:'Country Music',
  26:'National Music', 27:'Oldies Music', 28:'Folk Music', 29:'Documentary',
  30:'Alarm Test', 31:'Alarm'
}

// ===== AUDIO =====
const audio = new Audio()
document.body.appendChild(audio)
let audioWs = null
let liveAudioPlayer = null
let audioCodec = 'mp3'

// connectAudioWs / connect3lasAudioStream / connectMseAudioStream -> mutate in audio.js

// ===== SIGNAL GRAPH =====
let antennaEnabled = false
let motDebugEnabled = false
let fmEnabled = true
let hasDataService = false


let dabEnabled = true

function setFmEnabled(enabled) {
  fmEnabled = enabled
  updateModeButtonsVisibility()
  if (!enabled && currentMode === 'fm') setMode('dab')
}

function setDabEnabled(enabled) {
  dabEnabled = enabled
  updateModeButtonsVisibility()
  if (!enabled && currentMode === 'dab') setMode('fm')
}

// Decide ce arata bara MODE in functie de ce receivere sunt active
function updateModeButtonsVisibility() {
  const modeWrap = document.getElementById('modeWrap')
  const btnDab = document.getElementById('btnModeDab')
  const btnFm  = document.getElementById('btnModeFm')
  const bothOn = dabEnabled && fmEnabled
  // butoanele MODE apar doar daca ambele moduri sunt disponibile
  if (modeWrap) modeWrap.style.display = bothOn ? 'flex' : 'none'
  if (btnDab) btnDab.style.display = dabEnabled ? '' : 'none'
  if (btnFm)  btnFm.style.display  = fmEnabled ? '' : 'none'
}
let debugLog = []

function appendDebugLog(line) {
  const ts = new Date().toISOString().substr(11, 12)
  const entry = `[${ts}] ${line}`
  debugLog.push(entry)
  const el = document.getElementById('motDebugLog')
  if (el) {
    el.textContent += entry + '\n'
    el.scrollTop = el.scrollHeight
  }
}

function clearDebugLog() {
  debugLog = []
  const el = document.getElementById('motDebugLog')
  if (el) el.textContent = ''
}

function saveDebugLog() {
  const blob = new Blob([debugLog.join('\n')], { type: 'text/plain' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `mot-debug-${new Date().toISOString().slice(0,19).replace(/:/g,'-')}.txt`
  a.click()
}

function setMotDebugEnabled(enabled) {
  motDebugEnabled = enabled
  const panel = document.getElementById('motDebugPanel')
  if (panel) panel.style.display = enabled ? 'block' : 'none'
}
let currentAntenna = 0

function setAntenna(idx) {
  if (epgGrabbing) return // blocat in timpul EPG grab
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'setAntenna', antenna: idx }))
  }
}

function updateAntennaNames(names) {
  if (!names) return
  const sel = document.getElementById('antennaSelect')
  if (sel) {
    sel.options[0].text = names[0] || 'ANT 1'
    sel.options[1].text = names[1] || 'ANT 2'
  }
}

function updateAntennaButtons(idx) {
  currentAntenna = idx
  const sel = document.getElementById('antennaSelect')
  if (sel) sel.value = String(idx)
}

function setAntennaEnabled(enabled) {
  antennaEnabled = enabled
  const sel = document.getElementById('antennaSelect')
  if (sel) sel.style.display = enabled ? 'inline-block' : 'none'
  const label = document.getElementById('antennaLabel')
if (label) label.style.display = enabled ? '' : 'none'
}

// === signal graph -> mutat in signal.js ===

setInterval(drawGraph, 200)

// ===== PLAYER UI =====
let isPlaying = false
const pcControls = document.getElementById('pcControls')
// togglePlay -> mutat in audio.js

// updateVolume -> mutat in audio.js

updateVolume(parseInt(localStorage.getItem('dabVolume') ?? 50))

let isMuted = false
// toggleMute -> mutat in audio.js

// ===== TUNE =====


// ===== RADIO TEXT =====

function setAudioType(type) {
  const el = document.getElementById('pcAudioType')
  if (el) el.textContent = SERVICE_MODES[type] || 'DAB+'
}


// ===== HELPER: marcare item activ in lista =====

// ===== MESSAGE HANDLER =====
const servicesDropdown = document.getElementById('services')
const img = document.getElementById('slideshow')


loadFmStationsDb()


function handleMessage(msg) {
  switch(msg.type) {

    case 'fullState':
      if (typeof setHdRadioOn === 'function') setHdRadioOn(msg.hdRadioEnabled === true)
      if (msg.uiLang && typeof I18N !== 'undefined' && !localStorage.getItem('ui_lang')) {
        I18N.set(msg.uiLang, false)
      }
      if (msg.serverName) {
        const logo = document.querySelector('.header-logo')
        if (logo) {
          // pastreaza stilul cu 2 culori: primul cuvant accent, restul dim (span)
          const parts = msg.serverName.trim().split(/\s+/)
          const first = parts.shift() || ''
          const rest = parts.join(' ')
          logo.innerHTML = rest
            ? `${escapeHtml(first)} <span>${escapeHtml(rest)}</span>`
            : escapeHtml(first)
        }
        document.title = msg.serverName
      }
      if (msg.build) {
        const badge = document.getElementById('buildBadge')
        if (badge) { badge.textContent = 'v' + msg.build; badge.style.display = 'block' }
      }
      if (msg.uiTheme) { window._serverDefaultTheme = msg.uiTheme; if (typeof applyTheme === 'function' && !localStorage.getItem('ui_theme')) applyTheme(msg.uiTheme) }
      if (msg.rdsRegion && typeof setRdsRegion === 'function') setRdsRegion(msg.rdsRegion)
      if (msg.deemph !== undefined) { const ds = document.getElementById('deemphSelect'); if (ds) ds.value = String(msg.deemph) }
      populateTuneDropdown(msg.tune !== null && msg.tune !== undefined ? String(msg.tune) : null)
      if (msg.tune) updateTuneDisplay(msg.tune)
      if (msg.servicesList?.length) populateServices(msg.servicesList, msg.service)
      if (msg.service) {
        servicesDropdown.value = String(msg.service)
        document.getElementById('pcStationTitle').textContent = getStationName(msg.service)
      }
      if (msg.serviceType) setAudioType(msg.serviceType)
      if (msg.ensemble || msg.ensembleName) updateEnsemble(msg.ensemble, msg.ensembleName, msg.ensembleEcc)
      if (msg.dynamicLabel) {
        setRadioText(msg.dynamicLabel)
        document.getElementById('chipDls')?.classList.add('active')
      }
      if (msg.dlPlus) renderDlPlus(msg.dlPlus)
      if (msg.signal) updateSignal(msg.signal)
      if (msg.serviceInfo) renderServiceInfo(msg.serviceInfo)
      if (msg.scanResults?.length) {
        scanResults = msg.scanResults
        drawScanChart(scanResults)
        updateScanChannels(scanResults)
        renderServicesScanList(scanResults)
        markActiveServiceInList()
      }
      if (msg.motDebugEnabled !== undefined) setMotDebugEnabled(msg.motDebugEnabled)
      if (msg.antennaEnabled !== undefined) setAntennaEnabled(msg.antennaEnabled)
      if (msg.fmEnabled !== undefined) setFmEnabled(msg.fmEnabled)
      if (msg.dabEnabled !== undefined) setDabEnabled(msg.dabEnabled)
      if (msg.servicesList?.length) {
        hasDataService = msg.servicesList.some(s => s.type === '3')
        updateEpgBtn()
      }
      if (msg.location) { fmdxLat = msg.location.lat; fmdxLon = msg.location.lon }
      if (msg.audioCodec) audioCodec = msg.audioCodec === 'aac' ? 'aac' : 'mp3'
      if (msg.antenna !== undefined) updateAntennaButtons(msg.antenna)
      if (msg.antennaNames) updateAntennaNames(msg.antennaNames)
      if (msg.scanning) {
        document.getElementById('scanOverlay').classList.add('active')
      }
      if (msg.scanStatus) {
        document.getElementById('scanStatus').textContent = msg.scanStatus
      }
      if (msg.slideshow) {
        img.src = `data:${msg.slideshowMime || 'image/jpeg'};base64,` + msg.slideshow
        // activeaza chip SLS doar daca e imagine reala (nu default)
        if (msg.hasSlideshow) document.getElementById('chipSls')?.classList.add('active')
      }
      // FM fullState
      if (msg.mode) setMode(msg.mode)
      if (msg.fmFreq) { fmFreqKHz = parseInt(msg.fmFreq); updateFmFreqDisplay(fmFreqKHz); applyFmStationPreset(fmFreqKHz); drawFmSpectrum() }
      if (msg.fmPI)   { const el = document.getElementById('fmPI'); if (el) { el.dataset.pi = msg.fmPI; updateFmdxLink() } const piGrid = document.getElementById('fmPIGrid'); if (piGrid) piGrid.textContent = msg.fmPI; setFmFallbackArtwork(); if (typeof fmFavNoteName === 'function') fmFavNoteName() }
      if (msg.fmPI) { lastFmIdentityAt = Date.now(); lastFmIdentityValue = currentFmIdentity() }
      if (msg.fmPS)   { const el = document.getElementById('fmPS'); if (el) el.textContent = msg.fmPS; const t = document.getElementById('fmStationTitle'); if (t && !hdDigital) t.textContent = msg.fmPS; setFmFallbackArtwork() }
      if (msg.fmPS) { lastFmIdentityAt = Date.now(); lastFmIdentityValue = currentFmIdentity() }
      if (msg.fmRT && !msg.hdAudAcq)   setFmRtText(msg.fmRT)
	  handleMessage({ type: 'fmTP',  data: msg.fmTP  ?? null })
	  handleMessage({ type: 'fmTA',  data: msg.fmTA  ?? null })
	  handleMessage({ type: 'fmMS',  data: msg.fmMS  ?? null })
	  handleMessage({ type: 'fmPTY', data: msg.fmPTY ?? null })
	  // datele pentru modalul RDS (persistente la refresh / client nou)
	  rdsExtra.pi = msg.fmPI ?? null
	  rdsExtra.ps = msg.fmPS ?? null
	  fmFavNoteName()
	  rdsExtra.rt = msg.fmRT ?? null
	  rdsExtra.af = msg.fmAF ?? null
	  rdsExtra.ptyn = msg.fmPTYN ?? null
	  rdsExtra.lps = msg.fmLPS ?? null
	  rdsExtra.ert = msg.fmERT ?? null
	  rdsExtra.ertplus = msg.fmERTPlus ?? null
	  rdsExtra.ecc = msg.fmECC ?? null
	  rdsExtra.di = msg.fmDI ?? null
	  rdsExtra.rtplus = msg.fmRTPlus ?? null
	  refreshRdsModal()
	  // activeaza butonul More RDS Info daca avem PI valid
	  const moreRdsBtn = document.getElementById('moreRdsBtn')
	  if (moreRdsBtn) moreRdsBtn.disabled = !msg.fmPI
      if (msg.fmSignal !== undefined) updateFmSignal({ SIGNAL: msg.fmSignal, SNR: msg.fmSNR })
      if (msg.fmBandscan) { fmBandscanData = msg.fmBandscan; drawFmSpectrum() }
      if (msg.fmAF)   updateFmAF(msg.fmAF)
      if (msg.mode === 'fm') {
        if (msg.fmPS)   document.getElementById('headerEnsemble').textContent = msg.fmPS
        if (msg.fmFreq) document.getElementById('headerTune').textContent = (msg.fmFreq / 1000).toFixed(1) + ' MHz'
      }
	  if (msg.hdSigList && Object.keys(msg.hdSigList).length) hdSigList = msg.hdSigList
	  setHdStationInfo(msg.hdStation || null)
	  showHdAlert(msg.hdAlert || null)
	  setHdPty(msg.hdPty || null)
	  if (msg.hdCurrentProgram !== undefined) hdActiveProgram = msg.hdCurrentProgram
	  if (msg.hdAudAcq !== undefined) hdAudAcq = msg.hdAudAcq
	  if (msg.hdDigital !== undefined) hdDigital = msg.hdDigital
	  if (msg.hdSubs !== undefined) {
	    hdLastStatus = {
	      logo: msg.hdLogo, acq: msg.hdAcq, digital: msg.hdDigital,
	      audAcq: msg.hdAudAcq, cdnr: msg.hdCdnr, subs: msg.hdSubs
	    }
	    updateHDStatus(hdLastStatus)
	  }
	  if (msg.hdTitle !== undefined || msg.hdArtist !== undefined) {
	    hdCurrentTitle  = msg.hdTitle  || ''
	    hdCurrentArtist = msg.hdArtist || ''
	  }
	  setHDTextBox(hdDigital)
	  updateSubchannel()
	  if (msg.hdArt) {
	    const artImg = document.getElementById('hdArtImg')
	    const placeholder = document.getElementById('hdArtPlaceholder')
	    if (artImg) { artImg.dataset.liveArt = 'true'; artImg.src = 'data:image/jpeg;base64,' + msg.hdArt; artImg.style.display = 'block' }
	    if (placeholder) placeholder.style.display = 'none'
	  }
	  if (msg.hdLogo64) {
	    const artImg = document.getElementById('hdArtImg')
	    const placeholder = document.getElementById('hdArtPlaceholder')
	    if (artImg) { artImg.dataset.liveArt = 'true'; artImg.src = 'data:image/jpeg;base64,' + msg.hdLogo64; artImg.style.display = 'block' }
	    if (placeholder) placeholder.style.display = 'none'
	  }
      break

    case 'hdRadioEnabled':
      if (typeof setHdRadioOn === 'function') setHdRadioOn(msg.data === true)
      break
    case 'motDebug':
      appendDebugLog(msg.data)
      break

    case 'motDebugEnabled':
      setMotDebugEnabled(msg.data)
      break

    case 'antenna':
      updateAntennaButtons(msg.data)
      break

    case 'antennaEnabled':
      setAntennaEnabled(msg.data)
      break

    case 'fmEnabled':
      setFmEnabled(msg.data)
      break

    case 'dabEnabled':
      setDabEnabled(msg.data)
      break

    case 'servicesList':
      populateServices(msg.data, null)
      break

    case 'hasDataService':
      hasDataService = msg.data
      updateEpgBtn()
      break

    case 'epgGrabStatus':
      if (typeof EPG !== 'undefined' && EPG.onGrabStatus) EPG.onGrabStatus(msg)
      // feedback la locked (non-owner a incercat sa opreasca)
      if (msg.status === 'locked') {
        if (typeof showToast === 'function') showToast(`EPG grab started by ${msg.ownerIp || 'another user'} — only they can stop it`, 'warn')
      }
      // feedback la cooldown (grab facut deja in ultimele 24h pe acest mux)
      if (msg.status === 'cooldown') {
        let when = ''
        if (msg.lastGrabTs) {
          const d = new Date(msg.lastGrabTs)
          when = d.toLocaleString('ro-RO', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' })
        }
        const msgTxt = `EPG already grabbed for ${msg.ensembleName || 'this mux'}${when ? ' at ' + when : ''}. Available again in ~${msg.hoursLeft}h.`
        if (typeof showToast === 'function') showToast(msgTxt, 'warn', 8000)
        if (typeof EPG !== 'undefined' && EPG.onGrabStatus) EPG.onGrabStatus({ status: 'idle' })
        break
      }
      // sursa unica de adevar + aplicare pe toate butoanele
      if (msg.status === 'grabbing') epgGrabbing = true
      else if (msg.status === 'processing' || msg.status === 'done' || msg.status === 'idle' || msg.status === 'error') {
        epgGrabbing = false
        if (typeof setFmBandscanBusy === 'function') setFmBandscanBusy(false)
      }
      applyEpgLockUI()
      break

    case 'service':
      if (shouldIgnoreStaleService(msg.id)) break
      activeService = String(msg.id)
      servicesDropdown.value = String(msg.id)
      setTimeout(() => {
        document.getElementById('pcStationTitle').textContent = getStationName(msg.id)
      }, 500)
      if (msg.serviceType) setAudioType(msg.serviceType)
      markActiveServiceInList()
      break

    case 'tune':
      const sel = document.getElementById('tuneSelect')
      if (sel) sel.value = String(msg.data)
      updateTuneDisplay(msg.data)
      hasDataService = false
      updateEpgBtn()
      document.getElementById('chipSls')?.classList.remove('active')
      document.getElementById('chipDls')?.classList.remove('active')
      break

    case 'tuneError':
      alert(msg.data)
      break

    case 'ensembleInfo':
      updateEnsemble(msg.ensemble, msg.ensembleName, msg.ensembleEcc)
      break

    case 'dynamicLabel':
      setRadioText(msg.data)
      document.getElementById('chipDls')?.classList.add('active')
      break

    case 'dlPlus':
      renderDlPlus(msg.data)
      break

    case 'clearDynamicLabel':
      setRadioText('')
      renderDlPlus(null)
      break

    case 'signal':
      updateSignal(msg.data)
      if (!epgGrabbing) { // in timpul EPG grab semnalul e de pe canalul EPG — nu strica graficul
        const tuneEl = document.getElementById('tuneSelect')
        if (tuneEl && scanResults.length > 0) {
          const ch = parseInt(tuneEl.value)
          if (!isNaN(ch) && scanResults[ch]) {
            scanResults[ch].signal = parseFloat(msg.data.SIGNAL) || 0
            drawScanChart(scanResults)
          }
        }
      }
      break

    case 'scanUpdate':
      if (scanResults[msg.ch]) {
        scanResults[msg.ch].signal = msg.signal
        scanResults[msg.ch].lock   = msg.lock
        drawScanChart(scanResults)
      }
      break

    case 'scanResultsUpdated':
      if (scanRunning) return
      const prevJson = JSON.stringify(scanResults.filter(r => r && r.services?.length > 0).map(r => r.services.map(s => s.id).join(',')))
      scanResults = msg.data
      const newJson = JSON.stringify(scanResults.filter(r => r && r.services?.length > 0).map(r => r.services.map(s => s.id).join(',')))
      drawScanChart(scanResults)
      if (prevJson !== newJson) {
        renderServicesScanList(scanResults)
        markActiveServiceInList()
      } else {
        markActiveServiceInList()
      }
      break

    case 'imageDefault':
      img.src = `data:image/jpeg;base64,` + msg.data
      break

    case 'image':
      img.src = `data:${msg.mime || 'image/jpeg'};base64,` + msg.data
      if (!msg.isDefault) document.getElementById('chipSls')?.classList.add('active')
      break

    case 'serviceInfo':
      renderServiceInfo(msg.data)
      if (msg.data.TYPE) setAudioType(msg.data.TYPE)
      break

    case 'muxReset':
      document.getElementById('pcStationTitle').textContent = '-'
      document.getElementById('pcEnsembleName').textContent = '-'
      document.getElementById('pcRtText').textContent = 'No data'
      document.getElementById('pcAudioType').textContent = 'DAB+'
      document.getElementById('chipSls')?.classList.remove('active')
      document.getElementById('chipDls')?.classList.remove('active')
      document.getElementById('ensemble').textContent = '-'
      document.getElementById('ensembleId').textContent = '-'
      document.getElementById('headerEnsemble').textContent = '-'
      servicesDropdown.innerHTML = ''
      document.getElementById('serviceInfo').innerHTML = ''
      break

    case 'scanStart':
      scanRunning = true
      scanResults = []
      drawScanChart([])
      document.getElementById('scanBtn').textContent = 'Stop'
      document.getElementById('scanOverlay').classList.add('active')
      applyScanLockUI(true)
      const status = document.getElementById('scanStatus')
      status.textContent = 'Scanning...'
      status.className = 'scan-status scanning'
      break

    case 'scanProgress':
      if (!scanResults[msg.ch]) scanResults[msg.ch] = msg.result
      else scanResults[msg.ch] = msg.result
      const compact = []
      for (let i = 0; i < 38; i++) {
        compact[i] = scanResults[i] || { ch: i, name: '', signal: 0, lock: false, services: [] }
      }
      drawScanChart(compact)
      document.getElementById('scanStatus').textContent = `${msg.result.name} \u00b7 ${msg.ch + 1}/38`
      document.getElementById('scanOverlaySub').textContent = `${msg.result.name} \u00b7 ${msg.ch + 1}/38`
      updateScanChannels(compact)
      break

    case 'scanComplete':
      scanRunning = false
      scanResults = msg.data
      drawScanChart(scanResults)
      updateScanChannels(scanResults)
      renderServicesScanList(scanResults)
      markActiveServiceInList()
      document.getElementById('scanBtn').textContent = 'Scan'
      document.getElementById('scanOverlay').classList.remove('active')
      const found = scanResults.filter(r => r && r.services && r.services.length > 0).length
      const st = document.getElementById('scanStatus')
      st.textContent = `Done \u00b7 ${found} found`
      st.className = 'scan-status'
      applyScanLockUI(false)
      applyEpgLockUI()
      break

    case 'scanError':
      document.getElementById('scanStatus').textContent = msg.data
      scanRunning = false
      applyScanLockUI(false)
      break

    case 'scanBusy':
      if (typeof showToast === 'function') showToast(msg.msg || 'Scan in progress — please wait', 'warn')
      break

    case 'activeService':
      if (shouldIgnoreStaleService(msg.id)) break
      activeService = String(msg.id)
      document.querySelectorAll('.svc-scan-item').forEach(el => {
        el.classList.toggle('active', el.dataset.ch == msg.ch && el.dataset.svcId == msg.id)
      })
      document.getElementById('chipSls')?.classList.remove('active')
      document.getElementById('chipDls')?.classList.remove('active')
      break

    case 'mode':
      setMode(msg.data)
      updateEpgBtn()
      break

    case 'fmFreq':
      fmFreqKHz = parseInt(msg.data)
      updateFmFreqDisplay(fmFreqKHz)
      drawFmSpectrum()
      applyFmStationPreset(fmFreqKHz)
      document.getElementById('headerTune').textContent = (msg.data / 1000).toFixed(1) + ' MHz'
      hdSigList = {}
      hdActiveProgram = 0
      resetFmRdsUI()
      break

    case 'fmSignal':
      updateFmSignal(msg.data)
      break

    case 'fmSeekStatus':
      setFmSeekStatus(msg)
      break

    case 'deemph': {
      const ds = document.getElementById('deemphSelect')
      if (ds) ds.value = String(msg.data)
      break
    }

    case 'uiSettings':
      // schimbare live de tema/regiune din setup — tema se aplica DOAR clientilor
      // care nu si-au ales una proprie (localStorage). Cine si-a ales tema lui o pastreaza.
      if (msg.uiTheme && typeof applyThemeVarsOnly === 'function' && !localStorage.getItem('ui_theme')) {
        applyThemeVarsOnly(msg.uiTheme)
      }
      if (msg.rdsRegion && typeof setRdsRegion === 'function') {
        setRdsRegion(msg.rdsRegion)
        // re-randeaza PTY cu noua tabela
        if (rdsExtra.pty != null) handleMessage({ type: 'fmPTY', data: rdsExtra.pty })
      }
      break

    case 'fmBandscanStart':
      fmBandscanning = true
      setFmBandscanBusy(true)
      if (typeof applyFmScanLockUI === 'function') applyFmScanLockUI(true)
      break

    case 'fmBandscan':
      fmBandscanning = false
      fmBandscanData = msg.data
      setFmBandscanBusy(false)
      if (typeof applyFmScanLockUI === 'function') applyFmScanLockUI(false)
      drawFmSpectrum()
      break

    case 'fmBandscanPoint':
      if (fmBandscanData && Array.isArray(fmBandscanData.rssi) && msg.idx >= 0 && msg.idx < fmBandscanData.rssi.length) {
        fmBandscanData.rssi[msg.idx] = msg.rssi
        drawFmSpectrum()
      }
      break

    case 'fmPI':
      const piEl = document.getElementById('fmPI')
      if (piEl) {
        piEl.dataset.pi = msg.data || ''
        updateFmdxLink()
      }
      const piGrid = document.getElementById('fmPIGrid')
      if (piGrid) piGrid.textContent = msg.data || '-'
      rdsExtra.pi = msg.data; 
	  const moreBtn = document.getElementById('moreRdsBtn')
      if (moreBtn && msg.data) moreBtn.disabled = false
	  refreshRdsModal()
      if (msg.data) { lastFmIdentityAt = Date.now(); lastFmIdentityValue = currentFmIdentity() }
      setFmFallbackArtwork()
      break

    case 'fmPS':
      const psEl = document.getElementById('fmPS')
      if (psEl) psEl.textContent = msg.data || '-'
      const fmTitle = document.getElementById('fmStationTitle')
      if (fmTitle && !hdDigital) fmTitle.textContent = msg.data || '-'
	  document.getElementById('headerEnsemble').textContent = msg.data || '-'
      if (msg.data) { lastFmIdentityAt = Date.now(); lastFmIdentityValue = currentFmIdentity() }
      rdsExtra.ps = msg.data; refreshRdsModal(); fmFavNoteName()
      setFmFallbackArtwork()
      break
/*
    case 'fmRT':
      const rtEl = document.getElementById('fmRT')
      if (rtEl) rtEl.textContent = msg.data || '-'
      break
*/

	case 'fmRT':
	  if (!hdDigital) {
		setFmRtText(msg.data || '-')
	  }
	  rdsExtra.rt = msg.data; refreshRdsModal()
	  break

    case 'fmAF':
      rdsExtra.af = msg.data; refreshRdsModal()
      if (msg.data) updateFmAF(msg.data)
      else { const afEl = document.getElementById('fmAFList'); if (afEl) afEl.innerHTML = '' }
      break

	case 'fmTP': {
	  const el = document.getElementById('fmTPVal')
	  if (el) el.textContent = msg.data === null ? '-' : (msg.data === 1 ? 'Yes' : 'No')
	  rdsExtra.tp = msg.data; refreshRdsModal()
	  break
	}

	case 'fmTA': {
	  const el = document.getElementById('fmTAVal')
	  if (el) {
		el.textContent = msg.data === null ? '-' : (msg.data ? 'ACTIVE' : 'No')
		el.style.color = msg.data ? '#ffaa00' : ''
	  }
	  rdsExtra.ta = msg.data; refreshRdsModal()
	  break
	}

	case 'fmMS': {
	  const el = document.getElementById('fmMSVal')
	  if (el) el.textContent = msg.data === null ? '-' : (msg.data === 1 ? 'Music' : 'Speech')
	  rdsExtra.ms = msg.data; refreshRdsModal()
	  break
	}
	

	case 'fmPTY': {
	  const badge = document.getElementById('fmPTYBadge')
	  if (badge) {
		if (msg.data !== null && msg.data > 0) {
		  badge.textContent = getPtyLabel(msg.data)
		  badge.className = getPtyClass(msg.data)
		} else {
		  badge.textContent = '-'
		  badge.className = 'badge badge-talk'
		}
	  }
	  rdsExtra.pty = msg.data
	  refreshRdsModal()
	  break
	}

	case 'fmPTYN':
	  rdsExtra.ptyn = msg.data
	  refreshRdsModal()
	  break

	case 'fmLPS':
	  rdsExtra.lps = msg.data
	  refreshRdsModal()
	  break

	case 'fmERT':
	  rdsExtra.ert = msg.data
	  refreshRdsModal()
	  break

	case 'fmERTPlus':
	  rdsExtra.ertplus = msg.data
	  refreshRdsModal()
	  break

	case 'fmECC':
	  rdsExtra.ecc = msg.data
	  refreshRdsModal()
	  break

	case 'fmDI':
	  rdsExtra.di = msg.data
	  refreshRdsModal()
	  break

	case 'fmCT':
	  rdsExtra.ct = msg.data
	  refreshRdsModal()
	  break

	case 'fmRTPlus':
	  rdsExtra.rtplus = msg.data
	  refreshRdsModal()
	  break

    case 'connectionCount':
      const el = document.getElementById('connectionCount')
      if (el) el.textContent = msg.count + (msg.count === 1 ? ' User Online' : ' Users Online')
      break

	case 'hdStatus': {
	  const wasDigital = hdDigital
	  hdAudAcq  = msg.data.audAcq
	  hdDigital = msg.data.digital
	  hdLastStatus = msg.data
	  updateHDStatus(msg.data)
	  if (!wasDigital && hdDigital) {
	    setHDTextBox(true)
	    // re-achizitie: FW nu retrimite $SIG=, deci titlul mare "HDn – nume"
	    // trebuie refacut aici din lista pastrata (altfel ramane PS-ul RDS)
	    updateSubchannel()
	  } else if (wasDigital && !hdDigital) {
	    setHDTextBox(false)
	  }
	  break
	}

	case 'hdSig':
	  // acumuleaza (SIG vine fragmentat), nu inlocui complet
	  hdSigList = Object.assign({}, hdSigList, msg.data)
	  updateSubchannel()
	  if (hdDigital) setHDTextBox(true)
	  break
  
    case 'hdStation':
      setHdStationInfo(msg.data)
      break

    case 'hdAlert':
      showHdAlert(msg.data)
      break

    case 'hdPty':
      setHdPty(msg.data)
      break

    case 'hdPSD':
      hdCurrentTitle  = msg.data.title  || ''
      hdCurrentArtist = msg.data.artist || ''
      if (hdDigital) updateHDPSD(hdCurrentTitle, hdCurrentArtist)
      break

    case 'hdProgram':
      updateHDActiveProgram(msg.data)
      break

    case 'hdArt': {
      const artImg = document.getElementById('hdArtImg')
      const placeholder = document.getElementById('hdArtPlaceholder')
      if (artImg && msg.data) {
        artImg.dataset.liveArt = 'true'
        artImg.src = `data:${msg.mime};base64,` + msg.data
        artImg.style.display = 'block'
        if (placeholder) placeholder.style.display = 'none'
      }
      break
    }

	case 'hdArtClear':
	  const artImg = document.getElementById('hdArtImg')
	  const placeholder = document.getElementById('hdArtPlaceholder')
	  if (artImg) { artImg.dataset.liveArt = 'false'; artImg.style.display = 'none' }
	  if (placeholder) placeholder.style.display = 'block'
	  setFmFallbackArtwork()
	  break
  
	case 'hdLogo': {
		const artImg = document.getElementById('hdArtImg')
		const placeholder = document.getElementById('hdArtPlaceholder')
		if (artImg && msg.data) {
			artImg.dataset.liveArt = 'true'
			artImg.src = `data:${msg.mime};base64,` + msg.data
			artImg.style.display = 'block'
			if (placeholder) placeholder.style.display = 'none'
		}
		break
	}
  }
}

// ===== HELPERS =====


// === updateSignal/setBar/normalize -> signal.js ===


// ===== SCANNER =====
let scanResults = []
let scanRunning = false
let fmBandscanning = false
const scanCanvas = document.getElementById('scanCanvas')
const scanCtx = scanCanvas.getContext('2d')

function resizeScanCanvas() {
  scanCanvas.width = scanCanvas.offsetWidth
  scanCanvas.height = 80
  if (scanResults.length > 0) drawScanChart(scanResults)
}

resizeScanCanvas()
window.addEventListener('resize', resizeScanCanvas)


function updateScanChannels(results) {
}

scanCanvas.addEventListener('click', e => {
  if (scanRunning) return // nu tuna in timpul scanarii (produce fantome)
  if (epgGrabbing) return
  if (scanResults.length === 0) return
  const rect = scanCanvas.getBoundingClientRect()
  const xCSS = e.clientX - rect.left
  const W = scanCanvas.width
  const barW = Math.floor(W / 38) - 1.40
  const ch = Math.floor(xCSS * (W / rect.width) / (barW + 2))
  if (ch >= 0 && ch < 38) wsSend({ type: 'setTune', channel: String(ch) })
})

// ===== SERVICES SCAN LIST =====


// ===== FM =====
function setMode(mode) {
  currentMode = mode
  document.querySelectorAll('.dab-only').forEach(el => {
    el.style.display = mode === 'dab' ? '' : 'none'
  })
  document.querySelectorAll('.fm-only').forEach(el => {
    if (mode === 'fm') {
      el.style.display = el.classList.contains('col-left') || el.classList.contains('col-center') ? 'flex' : ''
	  document.getElementById('headerEnsemble').textContent = '-'
      document.getElementById('headerTune').textContent = '-'
    } else {
      el.style.display = 'none'
    }
  })
  const btnDab = document.getElementById('btnModeDab')
  const btnFm  = document.getElementById('btnModeFm')
  if (btnDab) btnDab.classList.toggle('active', mode === 'dab')
  if (btnFm)  btnFm.classList.toggle('active',  mode === 'fm')
  document.querySelector('.layout').classList.toggle('fm-mode', mode === 'fm')
  if (mode === 'fm') setTimeout(drawFmSpectrum, 50)
  updateEpgBtn() // ascunde butonul EPG in modul FM
  applyEpgLockUI() 
}

function switchMode(mode) {
  if (epgGrabbing) return
  wsSend({ type: 'setMode', mode })
}

function resetFmRdsUI() {
  const moreBtn = document.getElementById('moreRdsBtn')
  if (moreBtn) moreBtn.disabled = true

  if (typeof rdsExtra === 'object') {
    Object.keys(rdsExtra).forEach(k => { rdsExtra[k] = (k === 'af') ? null : null })
    refreshRdsModal()
  }
  setFmRtText('-')
  const ids = ['fmPS', 'fmStationTitle']
  ids.forEach(id => { const el = document.getElementById(id); if (el) el.textContent = '-' })
  const piEl = document.getElementById('fmPI'); if (piEl) { piEl.dataset.pi = ''; updateFmdxLink() }
  const piGrid = document.getElementById('fmPIGrid'); if (piGrid) piGrid.textContent = '-'
  document.getElementById('headerEnsemble').textContent = '-'
  const tpEl = document.getElementById('fmTPVal'); if (tpEl) tpEl.textContent = '-'
  const taEl = document.getElementById('fmTAVal'); if (taEl) { taEl.textContent = '-'; taEl.style.color = '' }
  const msEl = document.getElementById('fmMSVal'); if (msEl) msEl.textContent = '-'
  const ptyBadge = document.getElementById('fmPTYBadge'); if (ptyBadge) { ptyBadge.textContent = '-'; ptyBadge.className = 'badge badge-talk' }
  const sterBadge = document.getElementById('fmStereoBadge'); if (sterBadge) sterBadge.style.display = 'none'
  const monTxt = document.getElementById('fmMonoText'); if (monTxt) monTxt.style.display = 'inline-block'
  const afEl = document.getElementById('fmAFList'); if (afEl) afEl.innerHTML = ''
  const subEl = document.getElementById('hdSubchannelName')
  if (subEl) { subEl.textContent = '-'; subEl.style.display = 'none' }
  const labelEl = document.getElementById('rtBoxLabel')
  if (labelEl) labelEl.textContent = 'Radio Text'
  hdSigList = {}
  hdActiveProgram = 0
  const artImg = document.getElementById('hdArtImg')
  const placeholder = document.getElementById('hdArtPlaceholder')
  if (artImg) { artImg.dataset.liveArt = 'false'; artImg.style.display = 'none' }
  if (placeholder) placeholder.style.display = 'block'
  setFmFallbackArtwork()
  updateSubchannel()
  // refresh butoane HD
  document.querySelectorAll('#hdPrograms .btn').forEach((btn, i) => {
    btn.classList.toggle('active', i === 0)
  })
}


// ===== MORE RDS INFO (modal) =====

// ===== FM BANDSCAN (spectru) =====
let fmBandscanData = null

// expus pentru themes.js — canvas-urile nu mostenesc CSS vars, le redesenam la schimbarea temei
window.redrawThemedCanvases = function () {
  try { if (scanResults && scanResults.length) drawScanChart(scanResults) } catch (e) {}
  try { if (fmBandscanData) drawFmSpectrum() } catch (e) {}
}


window.addEventListener('pagehide', () => {
  if (audioWs) audioWs.Socket.close()
  if (socket) socket.close()
})

document.getElementById('deemphSelect')?.addEventListener('change', function() {
  wsSend({ type: 'setDeemph', value: parseInt(this.value) })
})

document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
  if (currentMode === 'fm') {
    if (e.key === 'ArrowLeft')  fmStep(-1)
    if (e.key === 'ArrowRight') fmStep(1)
  } else {
    if (e.key === 'ArrowLeft')  tuneStep(-1)
    if (e.key === 'ArrowRight') tuneStep(1)
  }
})

// init
populateTuneDropdown(null)

// ===== HD RADIO =====
let hdActiveProgram = 0
