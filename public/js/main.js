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
// Tinta se recunoaste si dupa SID: serverul poate alege alt index decat cel cerut
// (indexul din lista salvata nu mai corespunde cu lista firmware-ului).
function shouldIgnoreStaleService(id, sid) {
  const pt = window._pendingSvcTarget
  if (!pt) return false
  if (Date.now() - pt.ts > 8000) { window._pendingSvcTarget = null; return false }
  const sidHit = pt.sid && sid && String(sid).toUpperCase() === String(pt.sid).toUpperCase()
  if (String(id) !== pt.id && !sidHit) return true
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
    html += `<div class="dlp-state">ITEM ${_dlPlusData.running ? 'RUNNING' : 'STOPPED'}</div>`
  }
  const seen = new Set()   // ex. STATIONNAME.SHORT si .LONG cu acelasi text -> un singur rand "Station"
  for (const o of _dlPlusData.objects) {
    const label = DLP_LABELS[o.type] || o.type
    const key = label + '|' + String(o.text).trim()
    if (seen.has(key)) continue
    seen.add(key)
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
  // doar structura inline; aspectul (fundal, chenar, fonturi) vine din skin: #dlpModalOverlay, #dlpModalBox, .dlp-head, #dlpCloseBtn
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;z-index:9999;'
  overlay.onclick = (ev) => { if (ev.target === overlay) overlay.style.display = 'none' }
  const box = document.createElement('div')
  box.id = 'dlpModalBox'
  box.style.cssText = 'max-width:520px;width:92%;max-height:82vh;overflow:auto;'
  box.innerHTML = `<div class="dlp-head" style="display:flex;justify-content:space-between;align-items:center;">
      <div class="panel-title" style="margin:0;">DL+ — Structured Metadata</div>
      <button id="dlpCloseBtn" onclick="document.getElementById('dlpModalOverlay').style.display='none'">✕</button>
    </div>
    <div id="dlpModalBody"></div>`
  overlay.appendChild(box)
  document.body.appendChild(overlay)
  refreshDlPlusModal()
}

// ── Journaline (stiri text din X-PAD, ETSI TS 102 979) ──────────────────────
// Serverul decodeaza obiectele (modules/journaline.js); pagina le ia toate prin /jml/<sid>.json
// si navigheaza intre ele: meniu -> mesaj, cu Inapoi. Chip-ul JML: vizibil daca serviciul
// are Journaline, aprins cand exista deja pagini primite.
let jmlState = null, jmlData = null, jmlStack = [], jmlLoading = false

function renderJmlChip() {
  const chip = document.getElementById('chipJml')
  const mchip = document.getElementById('chipJmlMux'), minfo = document.getElementById('jmlMuxInfo')
  const on = !!(jmlState && jmlState.available), mux = on && !!jmlState.mux
  const n = jmlState ? jmlState.count : 0
  // Journaline in the station's X-PAD: the chip by the station's; a data service of the
  // multiplex (packet mode): the JML row of the Ensemble card, by SPI and WEB
  if (chip) {
    chip.style.display = on && !mux ? '' : 'none'
    chip.classList.toggle('active', n > 0)
    chip.title = 'Journaline: text news from the station\n' + (n ? `${n} pages received` : 'Waiting for pages…')
  }
  if (mchip) {
    mchip.classList.toggle('off', !mux)
    mchip.classList.toggle('active', mux && n > 0)
    mchip.title = mux ? `Journaline: ${jmlState.name || 'text news'}\n` + (n ? `${n} pages received` : 'Waiting for pages…') : 'Journaline'
    if (minfo) minfo.textContent = mux ? `${jmlState.name || 'Journaline'} · ${n ? n + ' pages' : 'waiting…'}` : t('mux_not_on')
  }
}
function resetJml() {
  jmlState = null; jmlData = null; jmlStack = []
  renderJmlChip()
  const ov = document.getElementById('jmlModalOverlay')
  if (ov) ov.style.display = 'none'
}
function jmlOpen() { const ov = document.getElementById('jmlModalOverlay'); return !!(ov && ov.style.display !== 'none') }

function jmlFetch() {
  if (!jmlState || !jmlState.sid || jmlLoading) return
  jmlLoading = true
  fetch('/jml/' + jmlState.sid + '.json').then(r => r.json()).then(d => {
    jmlData = d
    if (!jmlStack.length) jmlStack = [jmlEntry()]
    renderJmlModal()
  }).catch(() => {}).finally(() => { jmlLoading = false })
}
// pagina de start: obiectul 0 (radacina); daca nu a venit inca, primul meniu primit
function jmlEntry() {
  const o = jmlData && jmlData.objects
  if (!o) return 0
  if (o[0]) return 0
  const menus = Object.values(o).filter(x => x.type === 'menu').sort((a, b) => a.id - b.id)
  return menus.length ? menus[0].id : 0
}
function jmlGo(id) { jmlStack.push(id); renderJmlModal(); document.getElementById('jmlModalBody')?.scrollTo(0, 0) }
function jmlBack() { if (jmlStack.length > 1) { jmlStack.pop(); renderJmlModal() } }

function renderJmlModal() {
  const body = document.getElementById('jmlModalBody')
  const back = document.getElementById('jmlBackBtn')
  if (!body) return
  if (back) back.style.visibility = jmlStack.length > 1 ? 'visible' : 'hidden'
  const objs = (jmlData && jmlData.objects) || {}
  const id = jmlStack[jmlStack.length - 1]
  const o = objs[id]
  if (!o) {
    body.innerHTML = `<div class="jml-empty">${Object.keys(objs).length ? 'This page has not been received yet…' : 'Waiting for pages…'}</div>`
    return
  }
  const txt = t => escapeHtml(t).replace(/\n/g, '<br>')
  let html = o.title ? `<div class="jml-title">${escapeHtml(o.title)}</div>` : ''
  for (const it of o.items) {
    if (it.link !== undefined) {
      const have = !!objs[it.link]
      html += `<div class="jml-item${have ? '' : ' jml-missing'}" ${have ? `onclick="jmlGo(${it.link})"` : 'title="Not received yet"'}>` +
              `<span>${escapeHtml(it.text)}</span><span class="jml-arrow">›</span></div>`
    } else if (it.cells) {
      html += `<div class="jml-row">${it.cells.map(c => `<span>${txt(c)}</span>`).join('')}</div>`
    } else html += `<div class="jml-text">${txt(it.text)}</div>`
  }
  if (o.links && o.links.length) {
    html += '<div class="jml-links">'
    for (const l of o.links) {
      const label = escapeHtml(l.label || l.address || 'More')
      if (l.kind === 'object') { if (objs[l.target]) html += `<a href="#" onclick="jmlGo(${l.target});return false;">${label}</a>` }
      else if (l.kind === 'url') html += `<a href="${escapeHtml(/^https?:\/\//i.test(l.address) ? l.address : 'https://' + l.address)}" target="_blank" rel="noopener">${label}</a>`
      else if (l.kind === 'phone') html += `<a href="tel:${escapeHtml(l.address.replace(/[^\d+]/g, ''))}">${label}${l.label ? ' · ' + escapeHtml(l.address) : ''}</a>`
    }
    html += '</div>'
  }
  body.innerHTML = html || '<div class="jml-empty">Empty page</div>'
}

function openJmlModal() {
  if (!jmlState || !jmlState.count) return   // nimic primit inca
  let overlay = document.getElementById('jmlModalOverlay')
  if (!overlay) {
    overlay = document.createElement('div')
    overlay.id = 'jmlModalOverlay'
    // structura inline (ca la DL+); aspectul vine din skin: #jmlModalOverlay, #jmlModalBox, .jml-*
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;z-index:9999;'
    overlay.onclick = (ev) => { if (ev.target === overlay) overlay.style.display = 'none' }
    const box = document.createElement('div')
    box.id = 'jmlModalBox'
    box.style.cssText = 'max-width:600px;width:92%;max-height:84vh;display:flex;flex-direction:column;'
    box.innerHTML = `<div class="jml-head" style="display:flex;align-items:center;gap:8px;">
        <button id="jmlBackBtn" onclick="jmlBack()" title="Back">‹</button>
        <div class="panel-title" style="margin:0;flex:1;">Journaline</div>
        <button id="jmlCloseBtn" onclick="document.getElementById('jmlModalOverlay').style.display='none'">✕</button>
      </div>
      <div id="jmlModalBody" style="overflow:auto;min-height:0;"></div>`
    overlay.appendChild(box)
    document.body.appendChild(overlay)
  }
  overlay.style.display = 'flex'
  jmlStack = []
  jmlFetch()
}

// ── BWS (Broadcast Website): mini-site-ul muxului, descarcat automat de server ─
// Chip-ul WEB: vizibil daca muxul are un serviciu BWS; bara = progresul descarcarii;
// aprins cand site-ul e salvat. Click -> fereastra cu site-ul (fara scripturi).
let bwsState = null
function renderBwsChip() {
  const chip = document.getElementById('chipBws')
  if (!chip) return
  const s = bwsState
  // randul WEB din cardul Ensemble (BWS tine de mux, nu de serviciu)
  const info = document.getElementById('bwsInfo')
  // randul WEB ramane mereu in card; fara BWS pe mux: gri, "Not on this ensemble"
  chip.classList.toggle('off', !(s && s.available))
  if (!s || !s.available) {
    chip.classList.remove('active', 'loading'); chip.style.removeProperty('--sls-pct')
    chip.title = 'Broadcast Website'
    if (info) info.textContent = t('mux_not_on')
    return
  }
  if (info) info.textContent = s.loading ? `${s.total ? Math.round(s.done / s.total * 100) + '% · ' : ''}${s.done || 0}${s.total ? '/' + s.total : ''} files`
    : s.have ? (s.name || 'Website') + (s.complete === false ? ' (partial)' : '') : (s.name || 'Not downloaded yet')
  chip.classList.toggle('loading', !!s.loading)
  chip.classList.toggle('active', !!(s.have || s.loading))
  if (s.loading) chip.style.setProperty('--sls-pct', Math.max(4, s.total ? Math.round(s.done / s.total * 100) : 0) + '%')
  else chip.style.removeProperty('--sls-pct')
  const base = `Broadcast Website: ${s.name || 'website'}`
  chip.title = base + '\n' + (s.loading ? `Downloading${s.total ? `: ${s.done} of ${s.total} files` : '…'}` :
    s.have ? `Downloaded ${s.ts ? new Date(s.ts).toLocaleString() : ''}${s.complete ? '' : ' (partial)'}` : 'Not downloaded yet')
}
// randurile SPI / WEB din cardul Ensemble: starea initiala (gri) si textele in limba aleasa
document.addEventListener('i18n:applied', () => { renderBwsChip(); renderSpiChip() })

function resetBws() {
  bwsState = null; renderBwsChip()
  const ov = document.getElementById('bwsModalOverlay'); if (ov) ov.style.display = 'none'
}
function openBwsModal() {
  if (!bwsState || !bwsState.url) return
  let overlay = document.getElementById('bwsModalOverlay')
  if (!overlay) {
    overlay = document.createElement('div')
    overlay.id = 'bwsModalOverlay'
    // structura inline (ca la DL+ / Journaline); aspectul din skin: #bwsModalOverlay, #bwsModalBox, .bws-head
    overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;z-index:9999;'
    overlay.onclick = (ev) => { if (ev.target === overlay) overlay.style.display = 'none' }
    const box = document.createElement('div')
    box.id = 'bwsModalBox'
    box.style.cssText = 'max-width:900px;width:94%;height:86vh;display:flex;flex-direction:column;'
    box.innerHTML = `<div class="bws-head" style="display:flex;align-items:center;gap:8px;">
        <div class="panel-title" id="bwsTitle" style="margin:0;flex:1;"></div>
        <a id="bwsNewTab" target="_blank" rel="noopener" title="Open in a new tab">↗</a>
        <button id="bwsCloseBtn" onclick="document.getElementById('bwsModalOverlay').style.display='none'">✕</button>
      </div>
      <iframe id="bwsFrame" sandbox="allow-same-origin allow-popups" referrerpolicy="no-referrer" style="flex:1;width:100%;border:0;min-height:0;"></iframe>`
    overlay.appendChild(box)
    document.body.appendChild(overlay)
  }
  document.getElementById('bwsTitle').textContent = bwsState.name || 'Website'
  document.getElementById('bwsNewTab').href = bwsState.url
  document.getElementById('bwsFrame').src = bwsState.url
  overlay.style.display = 'flex'
}

// Ceas in header: ora locala a receptorului (fusul orar al serverului, din fullState.serverTz)
let serverTz = null
function updateHeaderClock() {
  const el = document.getElementById('headerClock')
  if (!el) return
  try {
    // prescurtarea fusului: en-US stie EST/PST, en-GB stie EET/CET; altfel ramane GMT+x
    const o = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: serverTz || undefined, timeZoneName: 'short' }
    let t = new Date().toLocaleTimeString('en-US', o)
    if (/GMT/.test(t)) t = new Date().toLocaleTimeString('en-GB', o)
    el.textContent = t
  } catch (e) {
    el.textContent = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  }
}
setInterval(updateHeaderClock, 10000)

// Chip-ul SPI (Service and Programme Information = EPG + logo-uri, din serviciul de date al muxului).
// Vizibil doar daca muxul are serviciu EPG. Aprins = descarcat (ultimele 24h); in timpul descarcarii
// are bara de progres dedesubt (ca SLS). Tooltip: ce contine caruselul, pe tipuri.
let spiState = null, spiProg = null
function spiKindsText(k) {
  if (!k) return ''
  const part = (lbl, c) => c && c.total ? `${lbl} ${c.done}/${c.total}` : ''
  return [part('Programme', k.pi), part('Service info', k.si), part('Groups', k.gi), part('Logos', k.img), part('Other', k.other)].filter(Boolean).join(' · ')
}
// pe scurt, pentru randul SPI din cardul Ensemble: "41 logos · EPG 3"
function spiShortText(k) {
  if (!k) return ''
  const n = c => c && c.total ? c.done : 0
  return [n(k.img) ? `${n(k.img)} logos` : '', n(k.pi) ? `EPG ${n(k.pi)}` : '', n(k.si) ? 'service info' : ''].filter(Boolean).join(' · ')
}
function renderSpiChip() {
  const chip = document.getElementById('chipSpi')
  if (!chip) return
  // randul SPI din cardul Ensemble (SPI tine de mux, nu de serviciu)
  const info = document.getElementById('spiInfo')
  // randul SPI ramane mereu in card; fara SPI pe mux: gri, "Not on this ensemble"
  const avail = !!(spiState && spiState.available && hasDataService)
  chip.classList.toggle('off', !avail)
  if (!avail) {
    chip.classList.remove('active', 'loading'); chip.style.removeProperty('--sls-pct')
    chip.title = 'SPI: Service and Programme Information (EPG, station logos)'
    if (info) info.textContent = t('mux_not_on')
    return
  }
  const base = 'SPI: Service and Programme Information (EPG, station logos)'
  // grab pornit, dar directorul MOT inca nu a venit (primele ~15 s): bara la minim
  const prog = spiProg || (spiState && spiState.loading ? { done: 0, total: 0 } : null)
  if (prog) {
    const pct = prog.total ? Math.round(prog.done / prog.total * 100) : 0
    chip.classList.add('active', 'loading')
    chip.style.setProperty('--sls-pct', Math.max(4, pct) + '%')
    chip.title = `${base}\nDownloading${prog.total ? `: ${prog.done} of ${prog.total} files` : '…'}` +
      (prog.kinds ? `\n${spiKindsText(prog.kinds)}` : '')
    if (info) info.textContent = prog.total ? `${pct}% · ${prog.done}/${prog.total} files` : 'Downloading…'
    return
  }
  chip.classList.remove('loading')
  chip.style.removeProperty('--sls-pct')
  const have = !!(spiState && spiState.have)
  chip.classList.toggle('active', have)
  chip.title = `${base}\n${have ? 'Downloaded' : 'Not downloaded yet'}` + (have && spiState.kinds ? `\n${spiKindsText(spiState.kinds)}` : '')
  if (info) info.textContent = have ? (spiShortText(spiState.kinds) || 'Downloaded') : 'Not downloaded yet'
}
// Logo-urile SPI (32x32) pentru lista de servicii: harta SID -> URL, de la server.
// Se reincarca dupa fiecare descarcare SPI terminata (pot aparea logo-uri noi).
window.spiLogos = {}   // pe window: dab.js il citeste (scripturile se incarca in alta ordine)
function loadSpiLogos() {
  fetch('/spi/logos.json').then(r => r.json()).then(m => {
    window.spiLogos = m || {}
    if (window._lastScanResults && typeof renderServicesScanList === 'function') renderServicesScanList(window._lastScanResults)
  }).catch(() => {})
}
loadSpiLogos()

function resetSpiChip() { spiState = null; spiProg = null; epgDataAvailable = false; updateEpgBtn(); renderSpiChip(); if (typeof epgNowUpdate === 'function') epgNowUpdate(false) }

// Bara de progres sub chip-ul SLS: pct 0..90 = descarcare in curs, 100 = gata (se umple
// si dispare), -1 = ascunde. Daca nu mai vine nimic 60 s (imagine pierduta), dispare.
let slsProgTimer = null
function slsProgress(pct) {
  const chip = document.getElementById('chipSls')
  if (!chip) return
  clearTimeout(slsProgTimer)
  if (pct < 0) { chip.classList.remove('loading'); chip.style.removeProperty('--sls-pct'); return }
  if (pct >= 100) {
    if (!chip.classList.contains('loading')) return
    chip.style.setProperty('--sls-pct', '100%')
    slsProgTimer = setTimeout(() => chip.classList.remove('loading'), 600)
    return
  }
  if (!chip.classList.contains('loading')) {
    // imagine noua: bara porneste de la 0, fara animatie de la 100% (ramas de la imaginea anterioara)
    chip.classList.add('sls-noanim')
    chip.style.setProperty('--sls-pct', '0%')
    void chip.offsetWidth
    chip.classList.remove('sls-noanim')
    // clipeste de 2 ori la inceputul unei imagini noi
    chip.classList.remove('sls-blink')
    void chip.offsetWidth
    chip.classList.add('sls-blink')
    chip.addEventListener('animationend', () => chip.classList.remove('sls-blink'), { once: true })
  }
  chip.classList.add('active', 'loading')
  chip.style.setProperty('--sls-pct', Math.max(4, pct) + '%')
  slsProgTimer = setTimeout(() => chip.classList.remove('loading'), 60000)
}

// Boot overlay: pagina apare doar dupa prima stare de la server (fara flash la butoane/mod)
let bootDone = false
function bootReady() {
  wsBannerShow(false)
  if (bootDone) return
  bootDone = true
  // asteptam si fonturile skin-ului (max 1,5 s): altfel textele se redeseneaza cu fontul
  // real dupa ce apare pagina si cardurile isi schimba putin inaltimea (layout shift)
  let shown = false
  const show = () => {
    if (shown) return
    shown = true
    const o = document.getElementById('bootOverlay')
    if (o) { o.classList.add('hide'); setTimeout(() => o.remove(), 400) }
  }
  // incarcam explicit TOATE fonturile declarate de skin: unele grosimi (ex. 600/700 la insigne)
  // apar abia dupa primele date, deci document.fonts.ready singur se rezolva prea devreme
  try {
    const faces = document.fonts ? Array.from(document.fonts).filter(f => f.status !== 'loaded') : []
    Promise.all(faces.map(f => f.load().catch(() => null))).then(show, show)
  } catch (e) { show() }
  setTimeout(show, 2000)
}
function wsBannerShow(on) {
  const b = document.getElementById('wsBanner')
  if (!b) return
  b.classList.toggle('show', !!on)
  if (!on) b.textContent = t('reconnecting') // dupa fallback, textul revine la cel normal
}
// fallback: daca serverul nu raspunde in 5 s, arata pagina oricum
setTimeout(() => {
  if (bootDone) return
  bootReady()
  const b = document.getElementById('wsBanner')
  if (b) b.textContent = t('receiver_unreachable')
  wsBannerShow(true)
}, 5000)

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
    // mesajele asteapta (in ordine) incarcarea limbii, ca textele din JS sa iasa deja traduse
    msgQueue = msgQueue.then(async () => {
      if (msg && msg.type === 'fullState' && msg.uiLang) window._serverLang = msg.uiLang   // pentru "limba serverului" din meniu
      if (msg && msg.type === 'fullState' && msg.uiLang && typeof I18N !== 'undefined' &&
          !localStorage.getItem('ui_lang') && I18N.lang !== msg.uiLang) {
        try { await I18N.set(msg.uiLang, false) } catch {}
      }
      try { handleMessage(msg) } catch(e) { console.error("handleMessage error:", e) }
      if (msg && msg.type === 'fullState') { if (msg.serverTz) serverTz = msg.serverTz; updateHeaderClock(); bootReady() }
    })
  }
  socket.onclose = () => {
    console.warn('WS closed, reconnecting in 2s...')
    if (bootDone) wsBannerShow(true)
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
let msgQueue = (typeof I18N !== 'undefined') ? I18N.init().catch(() => {}) : Promise.resolve()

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
let epgDataAvailable = false   // exista program EPG (XML) pentru muxul curent -> butonul EPG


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




// Marcaj pe imagine cand e ultimul SLS salvat (nu live): "Saved · 30/11 14:22"
function setSlsCachedBadge(ts) {
  const b = document.getElementById('slsCachedBadge')
  if (!b) return
  if (!ts) { b.style.display = 'none'; delete b.dataset.ts; return }
  const d = new Date(ts), p = n => String(n).padStart(2, '0')
  b.dataset.ts = ts
  b.textContent = t('sls_saved') + ' \u00b7 ' + p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  b.title = t('sls_saved_title')
  b.style.display = ''
}
document.addEventListener('i18n:applied', () => {
  const b = document.getElementById('slsCachedBadge')
  if (b && b.dataset.ts) setSlsCachedBadge(Number(b.dataset.ts))
})

function handleMessage(msg) {
  if (typeof recOnRadioEvent === 'function') recOnRadioEvent(msg)   // record.js: despartire la schimbarea postului
  switch(msg.type) {

    case 'fullState':
      showDabWatch(msg.dabWatch)
      if (typeof setHdRadioOn === 'function') setHdRadioOn(msg.hdRadioEnabled === true)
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
      if (msg.uiSkin) { window._serverDefaultSkin = msg.uiSkin; if (typeof applySkin === 'function' && !localStorage.getItem('ui_skin')) applySkin(msg.uiSkin, false) }
      if (msg.uiTheme) { window._serverDefaultTheme = msg.uiTheme; if (typeof applyThemeVarsOnly === 'function' && !localStorage.getItem('ui_theme')) applyThemeVarsOnly(msg.uiTheme) }   // fara salvare locala: urmeaza serverul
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
      // In starea trimisa la conectare vin ambele niveluri: cel DAB si ultimul de pe FM (ramas de cand s-a
      // ascultat FM). In graficul de semnal intra doar cel al modului curent; celalalt ar fi un punct strain
      // (ex. 11 dBuV de pe FM in mijlocul unei linii DAB de 34), vizibil acum ca scala e stransa.
      if (msg.signal) { const n = signalHistory.length; updateSignal(msg.signal); if (msg.mode === 'fm') signalHistory.length = n }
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
      if (typeof recSetServerAudio === 'function') recSetServerAudio(msg.audioCodec, msg.audioDual === true, msg.audioBitrates)
      if (msg.antenna !== undefined) updateAntennaButtons(msg.antenna)
      if (msg.antennaNames) updateAntennaNames(msg.antennaNames)
      if (msg.scanning) {
        document.getElementById('scanOverlay').classList.add('active')
      }
      if (msg.scanStatus) {
        setScanStatus(msg.scanStatus)
      }
      if (msg.slideshow) {
        img.src = `data:${msg.slideshowMime || 'image/jpeg'};base64,` + msg.slideshow
        // activeaza chip SLS doar daca e imagine reala (nu default)
        if (msg.hasSlideshow) document.getElementById('chipSls')?.classList.add('active')
        setSlsCachedBadge(msg.slideshowSource === 'cached' ? msg.slideshowReceived : null)
      }
      if (typeof updateAnnouncements === 'function') updateAnnouncements(msg.announcements || [])
      if (typeof capSetFreqInfo === 'function') capSetFreqInfo(msg.freqInfo || [])
      if (typeof capSetFreqInfoCache === 'function') capSetFreqInfoCache(msg.freqInfoCache || null)
      // FM fullState
      if (msg.mode) setMode(msg.mode)
      if (typeof setControlLock === 'function') setControlLock(!!msg.controlLock)
      if (msg.fmFreq) { fmFreqKHz = parseInt(msg.fmFreq); updateFmFreqDisplay(fmFreqKHz); drawFmSpectrum(); if (typeof hdMapIndRefresh === 'function') hdMapIndRefresh() }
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
      if (msg.fmSignal !== undefined) { const n = signalHistory.length; updateFmSignal({ SIGNAL: msg.fmSignal, SNR: msg.fmSNR }); if (msg.mode !== 'fm') signalHistory.length = n }
      if (msg.hdStations) fmHdStations = msg.hdStations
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
	      audAcq: msg.hdAudAcq, cdnr: msg.hdCdnr, subs: msg.hdSubs, daai: msg.hdDaai,
	      psMode: msg.hdPsMode, codec: msg.hdCodec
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
      if (typeof updateAnnouncements === 'function') updateAnnouncements(_annoActive)   // numele serviciului din tooltip
      break

    case 'announcements':
      if (typeof updateAnnouncements === 'function') updateAnnouncements(msg.data)
      break

    case 'freqInfo':
      if (typeof capSetFreqInfo === 'function') capSetFreqInfo(msg.data)
      break

    case 'freqInfoCache':
      if (typeof capSetFreqInfoCache === 'function') capSetFreqInfoCache(msg.data)
      break

    case 'hasDataService':
      hasDataService = msg.data
      updateEpgBtn()
      renderSpiChip()
      break

    // chip-ul WEB (BWS) al muxului
    case 'bwsStatus':
      bwsState = msg
      renderBwsChip()
      break

    // chip-ul JML (Journaline) al serviciului curent; "changed" = pagini noi/schimbate
    case 'jmlStatus': {
      const sidChanged = !jmlState || jmlState.sid !== msg.sid
      jmlState = msg
      if (sidChanged) { jmlData = null; jmlStack = [] }
      renderJmlChip()
      if (jmlOpen()) { if (!msg.count) document.getElementById('jmlModalOverlay').style.display = 'none'; else jmlFetch() }
      break
    }

    // chip-ul SPI (EPG / logo-uri): starea muxului + progresul descarcarii in fundal
    case 'spiStatus':
      spiState = msg
      epgDataAvailable = !!msg.epg
      updateEpgBtn()
      renderSpiChip()
      if (typeof epgNowUpdate === 'function') epgNowUpdate(false)
      break
    case 'epgProgress':
      spiProg = msg.active ? msg : null
      renderSpiChip()
      break
    case 'spiLogos':          // logo-uri noi (RadioDNS) -> lista de servicii
      loadSpiLogos()
      break
    case 'epgGrabStatus':
      if (msg.status === 'done' && msg.logoCount) loadSpiLogos()   // logo-uri SPI noi -> lista de servicii
      if (msg.status === 'done' && typeof epgNowUpdate === 'function') epgNowUpdate(true)   // EPG nou -> acum / urmeaza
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
      if (shouldIgnoreStaleService(msg.id, msg.sid)) break
      activeService = String(msg.id)
      window._activeSid = msg.sid || null
      if (typeof epgNowUpdate === 'function') epgNowUpdate(false)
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
      document.getElementById('chipSls')?.classList.remove('active'); slsProgress(-1)
      document.getElementById('chipDls')?.classList.remove('active')
      resetSpiChip()
      resetJml()
      resetBws()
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
      // logo-ul SPI (source:'logo') si SLS-ul salvat (source:'cached') tin locul SLS-ului, dar nu sunt live -> chip-ul ramane stins
      if (!msg.isDefault && msg.source !== 'logo' && msg.source !== 'cached') { document.getElementById('chipSls')?.classList.add('active'); slsProgress(100) }
      setSlsCachedBadge(msg.source === 'cached' ? msg.received : null)
      break

    case 'slsRx':
      slsProgress(msg.pct)
      break

    case 'serviceInfo':
      renderServiceInfo(msg.data)
      if (msg.data.TYPE) setAudioType(msg.data.TYPE)
      break

    case 'muxReset':
      document.getElementById('pcStationTitle').textContent = '-'
      document.getElementById('pcEnsembleName').textContent = '-'
      document.getElementById('pcRtText').textContent = t('no_data')
      document.getElementById('pcAudioType').textContent = 'DAB+'
      document.getElementById('chipSls')?.classList.remove('active'); slsProgress(-1)
      document.getElementById('chipDls')?.classList.remove('active')
      setSlsCachedBadge(null)
      resetSpiChip()
      resetJml()
      resetBws()
      document.getElementById('ensemble').textContent = '-'
      document.getElementById('ensembleId').textContent = '-'
      document.getElementById('ensembleMeta').textContent = ''
      if (typeof capUpdateMeta === 'function') capUpdateMeta()
      document.getElementById('headerEnsemble').textContent = '-'
      servicesDropdown.innerHTML = ''
      document.getElementById('serviceInfo').innerHTML = ''
      break

    case 'scanStart':
      scanRunning = true
      scanResults = []
      drawScanChart([])
      document.getElementById('scanBtn').textContent = t('stop')
      document.getElementById('scanOverlay').classList.add('active')
      applyScanLockUI(true)
      const status = document.getElementById('scanStatus')
      delete status.dataset.raw
      status.textContent = t('scanning')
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
      delete document.getElementById('scanStatus').dataset.raw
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
      document.getElementById('scanBtn').textContent = t('scan')
      document.getElementById('scanOverlay').classList.remove('active')
      const found = scanResults.filter(r => r && r.services && r.services.length > 0).length
      const st = document.getElementById('scanStatus')
      setScanStatus(`Done \u00b7 ${found} found`)
      st.className = 'scan-status'
      applyScanLockUI(false)
      applyEpgLockUI()
      break

    case 'scanError':
      delete document.getElementById('scanStatus').dataset.raw
      document.getElementById('scanStatus').textContent = msg.data
      scanRunning = false
      applyScanLockUI(false)
      break

    case 'dabWatch':
      showDabWatch(msg.data)
      break

    case 'controlLock':
      if (typeof setControlLock === 'function') setControlLock(!!msg.data, msg.refused)
      // a refused command: what the page showed before the answer is taken back (the full state follows)
      if (msg.refused === 'startFmBandscan' && !fmBandscanning) {
        setFmBandscanBusy(false)
        if (typeof applyFmScanLockUI === 'function') applyFmScanLockUI(false)
        const st = document.getElementById('fmBandscanStatus'); if (st) st.textContent = ''   // "Scanning band…" goes; the graph, if any, puts its count back
        drawFmSpectrum()
      }
      if (msg.refused === 'startFmSeek' && typeof stopFmSeek === 'function') stopFmSeek({ remote: false })
      break

    case 'scanBusy':
      if (typeof showToast === 'function') showToast(msg.msg || 'Scan in progress — please wait', 'warn')
      break

    case 'activeService':
      if (shouldIgnoreStaleService(msg.id, msg.sid)) break
      activeService = String(msg.id)
      window._activeSid = msg.sid || null
      if (typeof epgNowUpdate === 'function') epgNowUpdate(false)
      markActiveServiceInList()
      document.getElementById('chipSls')?.classList.remove('active'); slsProgress(-1)
      document.getElementById('chipDls')?.classList.remove('active')
      break

    case 'mode':
      // DAB -> FM: not the PS / radiotext of the station heard last time on FM (they stayed in the page until the tune)
      if (msg.data === 'fm' && currentMode !== 'fm') resetFmRdsUI()
      setMode(msg.data)
      updateEpgBtn()
      break

    case 'fmFreq':
      fmFreqKHz = parseInt(msg.data)
      updateFmFreqDisplay(fmFreqKHz)
      drawFmSpectrum()
      if (typeof hdMapIndRefresh === 'function') hdMapIndRefresh()
      document.getElementById('headerTune').textContent = (msg.data / 1000).toFixed(1) + ' MHz'
      hdSigList = {}
      hdActiveProgram = 0
      resetFmRdsUI()
      break

    case 'fmRdsClear':      // RDS starts again on the same frequency (the antenna was changed)
      resetFmRdsUI()
      break

    case 'fmSignal':
      updateFmSignal(msg.data)
      if (typeof hdQualityOnSignal === 'function') hdQualityOnSignal(msg.data)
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
      if (msg.uiSkin) {
        window._serverDefaultSkin = msg.uiSkin
        if (typeof applySkin === 'function' && !localStorage.getItem('ui_skin')) applySkin(msg.uiSkin, false)
      }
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

    case 'fmBandscanFail':      // the scan ended without a result: the page is released, the old graph stays
      fmBandscanning = false
      setFmBandscanBusy(false)
      if (typeof applyFmScanLockUI === 'function') applyFmScanLockUI(false)
      drawFmSpectrum()
      break

    case 'hdStations':
      fmHdStations = msg.data || {}
      drawFmSpectrum()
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
      rdsExtra.pi = msg.data; if (hdDigital && typeof updateHDStationTitle === 'function') updateHDStationTitle()
      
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
	  if (el) el.textContent = msg.data === null ? '-' : (msg.data === 1 ? t('yes') : t('no'))
	  rdsExtra.tp = msg.data; refreshRdsModal()
	  break
	}

	case 'fmTA': {
	  const el = document.getElementById('fmTAVal')
	  if (el) {
		el.textContent = msg.data === null ? '-' : (msg.data ? t('active') : t('no'))
		el.style.color = msg.data ? '#ffaa00' : ''
	  }
	  rdsExtra.ta = msg.data; refreshRdsModal()
	  break
	}

	case 'fmMS': {
	  const el = document.getElementById('fmMSVal')
	  if (el) el.textContent = msg.data === null ? '-' : (msg.data === 1 ? t('ms_music') : t('ms_speech'))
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

    case 'hdMap':
      if (typeof hdMapOnUpdate === 'function') hdMapOnUpdate(msg)
      break

    case 'hdMapStatus':
      if (typeof hdMapIndOnStatus === 'function') hdMapIndOnStatus(msg)
      break

    case 'hdPty':
      setHdPty(msg.data)
      break

    case 'hdPSD':
      hdCurrentTitle  = msg.data.title  || ''
      hdCurrentArtist = msg.data.artist || ''
      if (hdDigital) updateHDPSD(hdCurrentTitle, hdCurrentArtist)
      break

    case 'loudness':
      if (typeof updateLoudness === 'function') updateLoudness(msg)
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
  const monTxt = document.getElementById('fmMonoText'); if (monTxt) monTxt.style.display = 'flex'
  const afEl = document.getElementById('fmAFList'); if (afEl) afEl.innerHTML = ''
  const subEl = document.getElementById('hdSubchannelName')
  if (subEl) { subEl.textContent = '-'; subEl.style.display = 'none' }
  const labelEl = document.getElementById('rtBoxLabel')
  if (labelEl) labelEl.textContent = t('radio_text')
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
let fmHdStations = {}    // { "<freqKHz>": { progs, name } } — frecvente cu HD Radio prins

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

// ===== Scanare continua DAB (pornita din setup) =====
// Cat ruleaza, tunerul e ocupat: perdea peste pagina cu canalul curent si numarul trecerii.
function showDabWatch(d) {
  const ov = document.getElementById('dabWatchOverlay')
  if (!ov) return
  const on = !!(d && d.running)
  ov.hidden = !on
  document.body.classList.toggle('dw-active', on)
  if (!on) return
  const sub = document.getElementById('dwSub')
  if (sub) sub.textContent = (d.from && d.to ? d.from + ' – ' + d.to : '') +
    (d.cur ? ' · ' + t('dw_now_on') + ' ' + d.cur : ' · ' + t('dw_pause')) +
    (d.sweepNo ? ' · ' + t('dw_sweep') + ' ' + d.sweepNo : '')
}

// Textul vine in engleza; il tinem si brut ca sa-l retraducem cand se incarca/schimba limba
function setScanStatus(raw) {
  const el = document.getElementById('scanStatus')
  if (!el) return
  el.dataset.raw = raw
  el.textContent = trScanStatus(raw)
}
document.addEventListener('i18n:applied', () => {
  const el = document.getElementById('scanStatus')
  if (el && el.dataset.raw) el.textContent = trScanStatus(el.dataset.raw)
})

// Starea scanarii DAB vine de la server in engleza ("Restored · 3 found", "Done · 5 found")
function trScanStatus(s) {
  if (typeof s !== 'string') return s
  let m = s.match(/^Restored \u00b7 (\d+) found$/)
  if (m) return t('scan_restored').replace('{n}', m[1])
  m = s.match(/^Done \u00b7 (\d+) found$/)
  if (m) return t('scan_done').replace('{n}', m[1])
  return s
}
