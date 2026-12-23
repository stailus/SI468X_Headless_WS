// dab.js — DAB tuning, services, scan control, ensemble, service info, slideshow
// Variabile globale (in main.js): scanResults, scanRunning, currentMode,
// epgGrabbing, activeService, hasDataService
// Functii externe: wsSend, drawScanChart, applyEpgLockUI, getPtyLabel, PROTECTION_MAP, showToast

function populateTuneDropdown(currentTune) {
  const sel = document.getElementById('tuneSelect')
  sel.innerHTML = ''
  DAB_CHANNELS.forEach(c => {
    const opt = document.createElement('option')
    opt.value = String(c.ch)
    opt.text = `${c.name} \u2014 ${c.freq} MHz`
    sel.appendChild(opt)
  })
  if (currentTune !== null && currentTune !== undefined) {
    sel.value = String(currentTune)
  }
}

function tuneStep(dir) {
  if (epgGrabbing) return // blocat in timpul EPG grab
  const sel = document.getElementById('tuneSelect')
  const idx = sel.selectedIndex + dir
  if (idx >= 0 && idx < sel.options.length) {
    sel.selectedIndex = idx
    changeTune()
  }
}

function changeTune() {
  if (epgGrabbing) return // blocat in timpul EPG grab
  const ch = document.getElementById('tuneSelect').value
  if (!ch) return
  wsSend({ type: 'setTune', channel: ch })
}

function setRadioText(text) {
  const el = document.getElementById('pcRtText')
  text = text.replace(/^[\s\-\ufffd]+/, '').trim()

  if (!text) {
    el.innerHTML = ''
    document.getElementById('chipDls')?.classList.remove('active')
    return
  }

  function makeLine(str, color) {
    const span = document.createElement('span')
    span.className = 'rt-line'
    span.style.color = color || ''
    span.textContent = str
    el.appendChild(span)
    if (span.scrollWidth > el.clientWidth) {
      span.className = 'rt-line scrolling'
      span.textContent = str + '\u00a0\u00a0\u00a0\u00a0\u00a0' + str
    }
  }

  el.innerHTML = ''
  // RT afisat brut (fara split pe " - "): artist/titlu vin curat din DL+ cand exista.
  // Split-ul pe " - " era fragil (ex. "Wham! - Last Christmas (12'' - Remix)").
  makeLine(text, '')
}

function getStationName(id) {
  const opt = document.getElementById('services').querySelector(`option[value="${id}"]`)
  let name = opt ? opt.text : id
  // defensiv: daca vine "label|shortname" nedespartit, ia partea lunga
  if (typeof name === 'string' && name.includes('|')) name = name.split('|')[0].trim()
  return name
}

// short name-ul serviciului dupa id (din lista scanata)
function getServiceShortName(id) {
  const sid = String(id).toUpperCase()
  return (window._serviceShortNames && window._serviceShortNames[sid]) || null
}

// Serviciul activ in lista salvata: dupa SID cand il stim (indexul din lista
// salvata poate diferi de cel din lista curenta a firmware-ului), altfel dupa index.
function isActiveSvcEl(el, ch, id, sid) {
  if (el.dataset.ch != ch) return false
  if (sid && el.dataset.sid) return el.dataset.sid === String(sid).toUpperCase()
  return el.dataset.svcId == id
}

// muxurile deschise in lista: doar in sesiunea curenta. La intrarea pe pagina toate sunt inchise,
// mai putin muxul postului activ; dupa aceea lista ramane cum o lasa utilizatorul.
const _svcOpenMux = new Set()
let _svcInitAt = 0   // prima marcare a postului activ dupa intrarea pe pagina

function markActiveServiceInList() {
  const currentCh = parseInt(document.getElementById('tuneSelect').value)
  // SID-ul postului activ: din ultimul mesaj de schimbare sau (la intrarea pe pagina) din lista live
  const sid = window._activeSid ||
    (window._liveServices || []).find(s => String(s.id) === String(activeService))?.sid || null
  let act = null
  document.querySelectorAll('.svc-scan-item').forEach(el => {
    const on = isActiveSvcEl(el, currentCh, activeService, sid)
    el.classList.toggle('active', on)
    if (on && !act) act = el
  })
  // Doar in primele secunde dupa intrarea pe pagina (lista se redeseneaza de cateva ori pana vin
  // toate datele): deschide muxul postului activ si aduce randul la mijlocul listei.
  if (act) {
    if (!_svcInitAt) _svcInitAt = Date.now()
    if (Date.now() - _svcInitAt < 5000) {
      const list = act.closest('.svc-scan-services')
      if (list && !list.classList.contains('open')) {
        list.classList.add('open')
        list.parentElement?.querySelector('.svc-scan-channel-toggle')?.classList.add('open')
        _svcOpenMux.add(String(currentCh))
      }
      const box = document.getElementById('servicesScanList')
      if (box) {
        const r = act.getBoundingClientRect(), b = box.getBoundingClientRect()
        box.scrollTop += (r.top - b.top) - (b.height - r.height) / 2
      }
    }
  }
  if (typeof updatePlayerEnsembleLine === 'function') updatePlayerEnsembleLine()
  if (typeof capRefresh === 'function') capRefresh()   // harta capacitatii deschisa: serviciul activ
}

function updateTuneDisplay(tune) {
  const ch = getChannelByIndex(tune)
  document.getElementById('tuneChannel').textContent = ch ? ch.name : `CH ${tune}`
  document.getElementById('tuneFreq').innerHTML = ch ? `${ch.freq}<span>MHz</span>` : `\u2014<span>MHz</span>`
  document.getElementById('headerTune').textContent = ch ? `${ch.name} \u00b7 ${ch.freq} MHz` : `CH ${tune}`
}

// Tabel EID[0] + ECC -> cod ISO tara, conform ETSI TS 101 756 Table 1
// Identic cu logica Sjef ShowECC() (outer = primul nibble EID, inner = ECC)
const ECC_FLAG_TABLE = {
  '1': { 0xe0:'de', 0xe1:'gr', 0xe2:'ma', 0xe3:'me', 0xe4:'md' },
  '2': { 0xe0:'dz', 0xe1:'cy', 0xe2:'cz', 0xe3:'ie', 0xe4:'ee' },
  '3': { 0xe0:'ad', 0xe1:'sm', 0xe2:'pl', 0xe3:'tr', 0xe4:'mk' },
  '4': { 0xe0:'il', 0xe1:'ch', 0xe2:'va' },
  '5': { 0xe0:'it', 0xe1:'jo', 0xe2:'sk', 0xe3:'tj' },
  '6': { 0xe0:'be', 0xe1:'fi', 0xe2:'sy', 0xe4:'ua' },
  '7': { 0xe0:'ru', 0xe1:'lu', 0xe2:'tn', 0xe4:'kz' },
  '8': { 0xe0:'pt', 0xe1:'bg', 0xe3:'nl', 0xe4:'pt' },
  '9': { 0xe0:'al', 0xe1:'dk', 0xe2:'li', 0xe3:'lv', 0xe4:'si' },
  'A': { 0xe0:'at', 0xe1:'gi', 0xe2:'is', 0xe3:'lb', 0xe4:'am' },
  'B': { 0xe0:'hu', 0xe1:'iq', 0xe2:'mc', 0xe3:'az', 0xe4:'uz' },
  'C': { 0xe0:'mt', 0xe1:'gb', 0xe2:'lt', 0xe3:'hr', 0xe4:'ge' },
  'D': { 0xe0:'de', 0xe1:'ly', 0xe2:'rs', 0xe3:'kz' },
  'E': { 0xe0:'cn', 0xe1:'ro', 0xe2:'es', 0xe3:'se', 0xe4:'tm' },
  'F': { 0xe0:'eg', 0xe1:'fr', 0xe2:'no', 0xe3:'by', 0xe4:'ba' },
}

// Returneaza codul ISO de tara (ex 'de', 'rs') sau '' daca necunoscut
function getEnsembleCountry(eid, ecc) {
  if (!eid || !ecc) return ''
  const row = ECC_FLAG_TABLE[eid[0].toUpperCase()]
  if (!row) return ''
  return row[parseInt(ecc, 16)] || ''
}

// Construieste <img> steag de la flagcdn (SVG colorat), sau '' daca necunoscut
// text venit din semnal (nume ensemble / servicii) -> escapat inainte de innerHTML (XSS)
function _dabEsc(v) { return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) }

function getEnsembleFlagImg(eid, ecc) {
  const cc = getEnsembleCountry(eid, ecc)
  if (!cc) return ''
  return `<img src="https://flagcdn.com/${cc}.svg" alt="${cc.toUpperCase()}" ` +
         `style="height:0.9em;width:auto;vertical-align:-1px;margin-right:5px;border-radius:2px;">`
}

function updateEnsemble(ensemble, ensembleName, ensembleEcc) {
  const flagImg = getEnsembleFlagImg(ensemble, ensembleEcc)
  const name = _dabEsc(ensembleName || '-')
  document.getElementById('ensemble').innerHTML = flagImg + name
  document.getElementById('ensembleId').textContent = ensemble || '-'
  document.getElementById('headerEnsemble').innerHTML = flagImg + name
  // pastram ultimele valori pt refresh cand se schimba serviciul
  window._lastEnsemble = { flagImg, ensemble, ecc: ensembleEcc || null }
  updatePlayerEnsembleLine()
  if (typeof capUpdateMeta === 'function') capUpdateMeta()
}

// Linia sub numele statiei in player: afiseaza short name-ul serviciului activ
// (daca exista) in locul ensemble-ului; fallback pe ensemble ID.
function updatePlayerEnsembleLine() {
  const el = document.getElementById('pcEnsembleName')
  if (!el) return
  const info = window._lastEnsemble || {}
  const shortN = getServiceShortName(activeService)
  // fara steag aici (apare deja in panoul Ensemble); short name sau ensemble ID
  el.textContent = shortN || info.ensemble || '\u2014'
  // Modern ascunde randul (SID-ul e in grila de jos); short name-ul ramane in tooltip-ul numelui
  const title = document.getElementById('pcStationTitle')
  if (title) title.title = shortN ? `Short name: ${shortN}` : ''
}

function populateServices(list, currentService) {
  window._liveServices = list
  // Codec: ASCTy-ul (din $SUB) poate sosi dupa $I -> redesenam grila, doar daca e acelasi post (acelasi mux)
  const li = window._lastSvcInfo
  if (li && li.SID && (list || []).some(x => String(x.id) === String(li.ID) && String(x.sid || '').toUpperCase() === String(li.SID).toUpperCase()))
    try { renderServiceInfo(li) } catch {}
  if (typeof capOnList === 'function') capOnList()   // harta capacitatii (capacity.js)
  window._serviceNames = window._serviceNames || {};
  window._serviceShortNames = window._serviceShortNames || {};
  list.forEach(s => {
    window._serviceNames[String(s.id).toUpperCase()] = s.name;
    if (s.shortName) window._serviceShortNames[String(s.id).toUpperCase()] = s.shortName;
  });
  const audioOnly = list.filter(s => AUDIO_MODES.includes(s.type))
  const newIds = audioOnly.map(s => String(s.id)).join(',')
  const oldIds = Array.from(servicesDropdown.options).map(o => o.value).join(',')

  if (newIds !== oldIds) {
    servicesDropdown.innerHTML = ''
    audioOnly.forEach(s => {
      const opt = document.createElement('option')
      opt.value = String(s.id)
      opt.text = s.name
      servicesDropdown.appendChild(opt)
    })
  }

  const toSelect = (currentService !== null && currentService !== undefined)
    ? String(currentService)
    : String(activeService)
  servicesDropdown.value = toSelect
  activeService = toSelect
}

function changeService() {
  if (typeof scanRunning !== 'undefined' && scanRunning) return // blocat in timpul scanarii
  if (epgGrabbing) return
  activeService = servicesDropdown.value
  wsSend({ type: 'setService', id: servicesDropdown.value })
}

function renderServiceInfo(info) {
  window._lastSvcInfo = info
  if (typeof updateAnnouncements === 'function' && typeof _annoActive !== 'undefined') updateAnnouncements(_annoActive)   // tooltip ANNO: alt post
  const container = document.getElementById('serviceInfo')
  container.innerHTML = ''

  Object.entries(info).forEach(([key, value]) => {
    if (key === "ID" || key === "TYPE" || key === "COMPID") return   // COMPID: doar pentru clienti externi
    if (key === "SBRPS") return   // afisat in randul SAMPLERATE (Codec)
    // Randul "Sample Rate" devine "Codec" cand stim codecul:
    //  - SBR (FW: 0xBD RESP8 -> SBRPS bit0; PS = bit1): "HE-AAC · 48 kHz (AAC 24 kHz + SBR)"
    //  - fara SBR, dupa ASCTy-ul componentei ($SUB): 0x3F DAB+ -> "AAC-LC · 48 kHz", 0x00 DAB -> "MP2 · 48 kHz"
    // Altfel (ASCTy necunoscut inca, rata 0 imediat dupa acord) ramane "Sample Rate".
    const sbrps = parseInt(info.SBRPS) || 0
    const sr = key === "SAMPLERATE" ? (parseInt(value) || 0) : 0
    let codec = ''
    if (sr) {
      const khz = v => (v / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 })
      const svc = (window._liveServices || []).find(x => String(x.id) === String(info.ID))
      const comp = svc && svc.sub ? parseInt(svc.sub.comp || '', 16) : NaN
      const audio = !isNaN(comp) && ((comp >> 14) & 3) === 0              // TMID 0 = audio stream
      const ascty = audio ? ((comp >>> 16) & 0xFF) >> 2 : -1
      if (sbrps & 1) codec = (sbrps & 2 ? 'HE-AAC v2' : 'HE-AAC') + ` · ${khz(sr)} kHz (AAC ${khz(sr / 2)} kHz + SBR${sbrps & 2 ? ' + PS' : ''})`
      else if (ascty === 0x3F) codec = `AAC-LC · ${khz(sr)} kHz`
      else if (ascty === 0) codec = `MP2 · ${khz(sr)} kHz`
    }
    if (codec) {
      const txt = codec
      const lbl = (typeof t === 'function' && t('svc_codec') !== 'svc_codec') ? t('svc_codec') : 'Codec'
      container.innerHTML += `
  <div class="svc-info-row">
        <div class="svc-info-label">${_dabEsc(lbl)}</div>
        <div class="svc-info-value">${_dabEsc(txt)}</div>
      </div>`
      return
    }

    let displayValue = value
    let extraClass = "svc-info-value"

    if (key === "AUDIO") {
      displayValue = audioModeLabel(value)
      const badgeClass = AUDIO_CLASS[value]
      if (badgeClass) {
        container.innerHTML += `
          <div class="svc-info-row">
            <div class="svc-info-label">${_dabEsc(svcInfoLabel(key))}</div>
            <span class="${badgeClass}">${_dabEsc(displayValue)}</span>
          </div>`
        return
      }
    } else if (key === "PTY") {
      displayValue = getPtyLabel(value)
      const pc = getPtyClass(value)
      container.innerHTML += `
        <div class="svc-info-row">
          <div class="svc-info-label">${_dabEsc(svcInfoLabel(key))}</div>
          <span class="${pc}">${_dabEsc(displayValue)}</span>
        </div>`
      return
    } else if (key === "PROTECTION") {
      displayValue = PROTECTION_MAP[value] || value
    } else if (key === "BITRATE") {
      displayValue = value + " kbps"
    } else if (key === "SAMPLERATE") {
      displayValue = value + " Hz"
    }

    container.innerHTML += `
  <div class="svc-info-row">
        <div class="svc-info-label">${_dabEsc(svcInfoLabel(key))}</div>
        <div class="${extraClass}">${_dabEsc(displayValue)}</div>
      </div>`
  })
}

function toggleScan() {
  if (scanRunning) {
    wsSend({ type: 'stopScan' })
    scanRunning = false
    document.getElementById('scanBtn').textContent = t('scan')
    delete document.getElementById('scanStatus').dataset.raw
    document.getElementById('scanStatus').textContent = t('stopped')
    document.getElementById('scanStatus').className = 'scan-status'
  } else {
    if (typeof lockBlocks === 'function' && lockBlocks()) return
    scanResults = []
    const sc = document.getElementById('scanChannels')
    if (sc) sc.innerHTML = ''
    drawScanChart([])
    wsSend({ type: 'startScan' })
  }
}

// ── Favorite servicii (localStorage, cheie ch:svcId) ──────────────────────────
function getServiceFavs() {
  try { return JSON.parse(localStorage.getItem('svcFavs') || '[]') } catch { return [] }
}
function isServiceFav(ch, id) {
  return getServiceFavs().includes(`${ch}:${id}`)
}
function toggleServiceFav(ch, id) {
  const favs = getServiceFavs()
  const key = `${ch}:${id}`
  const idx = favs.indexOf(key)
  if (idx >= 0) favs.splice(idx, 1); else favs.push(key)
  localStorage.setItem('svcFavs', JSON.stringify(favs))
  renderServicesScanList(window._lastScanResults || [])
}

let _svcSearch = ''
let _svcFavOnly = false

// Pictograma unui post fara logo: 2 caractere + o culoare fixa pe post.
// Litere: primele litere ale primelor doua cuvinte (fara semnele #, !, *, ' din nume);
// un singur cuvant -> primele doua caractere. Culoarea: dintr-o paleta proprie de 12 nuante
// potolite, aleasa dupa un hash FNV-1a al SID-ului (sau al numelui, daca SID-ul lipseste).
const SVC_MONO_COLORS = ['#3d7ea6', '#5a8f5a', '#a6633d', '#8a5aa6', '#a63d5f', '#3da69a',
                         '#a68f3d', '#5f6fb0', '#b05f8a', '#4f9e70', '#9e6b4f', '#6b7f99']
function svcMonoText(name) {
  const words = String(name || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean)
  if (!words.length) return '·'
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase()
}
function svcMonoColor(key) {
  let h = 0x811c9dc5
  for (const c of String(key || '')) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0 }
  return SVC_MONO_COLORS[h % SVC_MONO_COLORS.length]
}
function svcMonoEl(svc) {
  const m = document.createElement('span')
  m.className = 'svc-mono'
  m.textContent = svcMonoText(svc.name)
  m.style.background = svcMonoColor(svc.sid || svc.name)
  return m
}

function renderServicesScanList(results) {
  window._lastScanResults = results
  const container = document.getElementById('servicesScanList')
  if (!container) return
  container.innerHTML = ''

  // ── Bara de search + toggle favorite ──
  const bar = document.createElement('div')
  bar.className = 'svc-search-bar'
  bar.innerHTML = `
    <input type="text" id="svcSearchInput" class="svc-search-input"
           placeholder="${(typeof t==='function'?t('search_services'):'Search services…')}" value="${_svcSearch.replace(/"/g,'&quot;')}">
    <span id="svcFavToggle" class="svc-fav-toggle ${_svcFavOnly ? 'active' : ''}" title="${t('show_favorites_only')}">&#9733;</span>
  `
  container.appendChild(bar)
  const input = bar.querySelector('#svcSearchInput')
  input.oninput = () => { _svcSearch = input.value; renderServicesList(container, results); input.focus() }
  bar.querySelector('#svcFavToggle').onclick = () => {
    _svcFavOnly = !_svcFavOnly
    renderServicesScanList(results)
  }

  renderServicesList(container, results)
}

function renderServicesList(container, results) {
  // sterge doar lista (pastreaza bara de search)
  const old = container.querySelector('.svc-scan-body')
  if (old) old.remove()
  const body = document.createElement('div')
  body.className = 'svc-scan-body'
  container.appendChild(body)

  const q = _svcSearch.trim().toLowerCase()
  const withServices = (results || []).filter(r => r && r.services && r.services.length > 0)

  if (withServices.length === 0) {
    body.innerHTML = `<div style="font-size:10px; color:var(--text-dim); text-align:center; padding:20px 0;">${t('no_services_found')}</div>`
    return
  }

  let anyShown = false
  withServices.forEach(r => {
    // filtreaza serviciile din mux dupa search + favorite
    const svcs = r.services.filter(svc => {
      if (_svcFavOnly && !isServiceFav(r.ch, svc.id)) return false
      if (q && !svc.name.toLowerCase().includes(q)) return false
      return true
    })
    if (svcs.length === 0) return
    anyShown = true

    const block = document.createElement('div')
    block.className = 'svc-scan-channel'
    // deschis automat daca e search/filtru activ, altfel dupa localStorage
    const forceOpen = !!q || _svcFavOnly
    const isOpen = forceOpen || _svcOpenMux.has(String(r.ch))
    // Numele muxului: "5D - EuroDAB Italia" (canal + ensemble daca exista)
    const muxLabel = r.ensemble ? `${r.name} - ${r.ensemble}` : r.name
    const header = document.createElement('div')
    header.className = 'svc-scan-channel-header'
    header.innerHTML = `
      <div><div class="svc-scan-channel-name">${_dabEsc(muxLabel)}</div></div>
      <span class="svc-scan-channel-toggle ${isOpen ? 'open' : ''}">&#9658;</span>
    `
    const servicesList = document.createElement('div')
    servicesList.className = 'svc-scan-services' + (isOpen ? ' open' : '')
    // logo SPI / RadioDNS (32x32, dupa SID); fara logo -> pictograma cu initiale (svcMonoEl)
    const logos = window.spiLogos || {}
    // componentele secundare (svc.parent = id-ul serviciului parinte) imediat sub parinte
    const byId = new Map((r.services || []).map(x => [String(x.id), x]))
    const ordered = []
    for (const x of svcs) if (x.parent == null || !svcs.some(y => String(y.id) === String(x.parent))) ordered.push(x)
    for (const x of svcs) if (x.parent != null && svcs.some(y => String(y.id) === String(x.parent))) {
      const at = ordered.findIndex(y => String(y.id) === String(x.parent))
      let k = at + 1
      while (k < ordered.length && ordered[k].parent != null && String(ordered[k].parent) === String(x.parent)) k++
      ordered.splice(k, 0, x)
    }
    ordered.forEach(svc => {
      const item = document.createElement('div')
      const parentSvc = svc.parent != null ? byId.get(String(svc.parent)) : null
      item.className = 'svc-scan-item' + (parentSvc ? ' svc-secondary' : '')
      const fav = isServiceFav(r.ch, svc.id)
      const star = document.createElement('span')
      star.className = 'svc-fav-star' + (fav ? ' active' : '')
      star.innerHTML = fav ? '&#9733;' : '&#9734;'
      star.title = fav ? t('remove_favorite') : t('add_favorite')
      star.onclick = (e) => { e.stopPropagation(); toggleServiceFav(r.ch, svc.id) }
      const label = document.createElement('span')
      label.className = 'svc-scan-item-label'
      label.textContent = svc.name
      // tooltip: numele scurt (abreviat) daca difera de cel lung; altfel cel lung
      label.title = (svc.shortName && svc.shortName !== svc.name) ? svc.shortName : svc.name
      if (parentSvc) label.title = `${svc.name}\nSecondary in ${parentSvc.name}`
      item.appendChild(star)
      // componenta secundara: logo-ul (dupa SID) e al parintelui -> doar initialele
      const url = !parentSvc && svc.sid && logos[String(svc.sid).toUpperCase()]
      if (url) {
        const lg = document.createElement('img')
        lg.className = 'svc-logo'
        lg.src = url; lg.alt = ''; lg.loading = 'lazy'
        lg.onerror = () => lg.replaceWith(svcMonoEl(svc))   // fisier lipsa -> initiale
        item.appendChild(lg)
      } else {
        item.appendChild(svcMonoEl(svc))
      }
      item.appendChild(label)
      item.dataset.ch = r.ch
      item.dataset.svcId = svc.id
      if (svc.sid) item.dataset.sid = String(svc.sid).toUpperCase()
      item.onclick = () => tuneToService(r.ch, svc.id, svc)
      servicesList.appendChild(item)
    })
    header.onclick = () => {
      const toggle = header.querySelector('.svc-scan-channel-toggle')
      toggle.classList.toggle('open')
      servicesList.classList.toggle('open')
      if (servicesList.classList.contains('open')) _svcOpenMux.add(String(r.ch)); else _svcOpenMux.delete(String(r.ch))
    }
    block.appendChild(header)
    block.appendChild(servicesList)
    body.appendChild(block)
  })

  if (!anyShown) {
    body.innerHTML = `<div style="font-size:10px; color:var(--text-dim); text-align:center; padding:20px 0;">${t('no_matching_services')}</div>`
  }
  markActiveServiceInList()   // serviciul activ marcat (dupa SID); la intrare si muxul lui deschis
}

// svc (optional): serviciul din lista salvata. Indexul (id) se poate schimba intre timp in lista
// firmware-ului (lista sortata, servicii aparute mai tarziu) -> trimitem si SID-ul + numele, iar
// serverul alege serviciul dupa ele.
function tuneToService(ch, serviceId, svc = null) {
  const extra = svc ? { ...(svc.sid ? { sid: svc.sid } : {}), ...(svc.name ? { name: svc.name } : {}) } : {}
  // in timpul scanarii nu se poate tuna (produce muxuri-fantoma)
  if (typeof scanRunning !== 'undefined' && scanRunning) {
    if (typeof showToast === 'function') showToast(t('scan_wait'), 'warn')
    return
  }
  const currentCh = parseInt(document.getElementById('tuneSelect').value)
  // in timpul EPG grab se poate schimba doar serviciul pe muxul curent
  if (epgGrabbing && currentCh !== ch) {
    if (typeof showToast === 'function') showToast(t('epg_wait'), 'warn')
    return
  }
  if (currentCh === ch) {
    wsSend({ type: 'setService', id: serviceId, ...extra })
  } else {
    // Cross-mux: retinem tinta (ch:serviceId). Cat timp e pending, ignoram
    // mesajele 'service' reziduale de pe muxul VECHI (altfel UI clipeste pe
    // serviciul vechi inainte sa ajunga pe cel cerut).
    window._pendingSvcTarget = { ch, id: String(serviceId), sid: svc?.sid || null, ts: Date.now() }
    activeService = String(serviceId)   // ca toate caile de marcaj sa arate tinta
    wsSend({ type: 'setTune', channel: String(ch) })
    setTimeout(() => wsSend({ type: 'setService', id: serviceId, ...extra }), 3000)
  }
  // marcaj optimist imediat pe serviciul cerut
  document.querySelectorAll('.svc-scan-item').forEach(el => {
    el.classList.toggle('active', isActiveSvcEl(el, ch, serviceId, svc?.sid))
  })
}

function expandSlideshow(elementID) {
  const src = document.getElementById(elementID).src
  if (!src || src.endsWith('default.jpg')) return
  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;z-index:9999;cursor:pointer;'
  const img = document.createElement('img')
  img.src = src
  img.style.cssText = 'height: 240px;border-radius:8px;box-shadow:0 0 40px rgba(0,210,255,0.3);'
  img.style.transition = 'opacity .25s'
  overlay.appendChild(img)
  // imaginea mare urmeaza slideshow-ul: cand vine un SLS nou, se schimba si aici
  // (logo-ul implicit / golirea la schimbarea postului nu o inlocuiesc)
  const srcEl = document.getElementById(elementID)
  const follow = new MutationObserver(() => {
    const n = srcEl.src
    if (!n || n === img.src || n.endsWith('default.jpg')) return
    const pre = new Image()
    pre.onload = () => { img.style.opacity = '0'; setTimeout(() => { img.src = n; img.style.opacity = '1' }, 250) }
    pre.src = n
  })
  follow.observe(srcEl, { attributes: true, attributeFilter: ['src'] })
  const close = () => {
    follow.disconnect()
    document.removeEventListener('keydown', onKey)
    overlay.remove()
  }
  const onKey = e => { if (e.key === 'Escape') close() }
  document.addEventListener('keydown', onKey)
  overlay.onclick = close
  document.body.appendChild(overlay)
}

// Etichetele grilei DAB si modul audio, traduse (constants.js ramane in engleza ca rezerva)
function svcInfoLabel(key) {
  const k = 'svc_' + String(key).toLowerCase()
  const v = (typeof t === 'function') ? t(k) : k
  return v !== k ? v : (SERVICE_INFO_LABELS[key] || key)
}
function audioModeLabel(value) {
  const k = { '0': 'audio_mono', '1': 'audio_mono', '2': 'audio_stereo', '3': 'audio_joint_stereo' }[String(value)]
  const v = (k && typeof t === 'function') ? t(k) : null
  return v && v !== k ? v : (AUDIO_MAP[value] || value)
}

// schimbare de limba: redesenam grila DAB cu etichetele noi
document.addEventListener('i18n:applied', () => {
  if (window._lastSvcInfo) try { renderServiceInfo(window._lastSvcInfo) } catch {}
})
