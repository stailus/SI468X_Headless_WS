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

function markActiveServiceInList() {
  const currentCh = parseInt(document.getElementById('tuneSelect').value)
  document.querySelectorAll('.svc-scan-item').forEach(el => {
    el.classList.toggle('active', el.dataset.ch == currentCh && el.dataset.svcId == activeService)
  })
  if (typeof updatePlayerEnsembleLine === 'function') updatePlayerEnsembleLine()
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
function getEnsembleFlagImg(eid, ecc) {
  const cc = getEnsembleCountry(eid, ecc)
  if (!cc) return ''
  return `<img src="https://flagcdn.com/${cc}.svg" alt="${cc.toUpperCase()}" ` +
         `style="height:0.9em;width:auto;vertical-align:-1px;margin-right:5px;border-radius:2px;">`
}

function updateEnsemble(ensemble, ensembleName, ensembleEcc) {
  const flagImg = getEnsembleFlagImg(ensemble, ensembleEcc)
  const name = ensembleName || '-'
  document.getElementById('ensemble').innerHTML = flagImg + name
  document.getElementById('ensembleId').textContent = ensemble || '-'
  document.getElementById('headerEnsemble').innerHTML = flagImg + name
  // pastram ultimele valori pt refresh cand se schimba serviciul
  window._lastEnsemble = { flagImg, ensemble }
  updatePlayerEnsembleLine()
}

// Linia sub numele statiei in player: afiseaza short name-ul serviciului activ
// (daca exista) in locul ensemble-ului; fallback pe ensemble ID.
function updatePlayerEnsembleLine() {
  const el = document.getElementById('pcEnsembleName')
  if (!el) return
  const info = window._lastEnsemble || {}
  const shortN = getServiceShortName(activeService)
  // fara steag aici (apare deja in panoul Ensemble); doar short name / ensemble ID
  el.textContent = shortN || info.ensemble || '\u2014'
}

function populateServices(list, currentService) {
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
  const container = document.getElementById('serviceInfo')
  container.innerHTML = ''

  Object.entries(info).forEach(([key, value]) => {
    if (key === "ID" || key === "TYPE" || key === "COMPID") return   // COMPID: doar pentru clienti externi

    let displayValue = value
    let extraClass = "svc-info-value"

    if (key === "AUDIO") {
      displayValue = AUDIO_MAP[value] || value
      const badgeClass = AUDIO_CLASS[value]
      if (badgeClass) {
        container.innerHTML += `
          <div class="svc-info-row">
            <div class="svc-info-label">${SERVICE_INFO_LABELS[key] || key}</div>
            <span class="${badgeClass}">${displayValue}</span>
          </div>`
        return
      }
    } else if (key === "PTY") {
      displayValue = getPtyLabel(value)
      const pc = getPtyClass(value)
      container.innerHTML += `
        <div class="svc-info-row">
          <div class="svc-info-label">${SERVICE_INFO_LABELS[key] || key}</div>
          <span class="${pc}">${displayValue}</span>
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
        <div class="svc-info-label">${SERVICE_INFO_LABELS[key] || key}</div>
        <div class="${extraClass}">${displayValue}</div>
      </div>`
  })
}

function toggleScan() {
  if (scanRunning) {
    wsSend({ type: 'stopScan' })
    scanRunning = false
    document.getElementById('scanBtn').textContent = 'Scan'
    document.getElementById('scanStatus').textContent = 'Stopped'
    document.getElementById('scanStatus').className = 'scan-status'
  } else {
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
    <span id="svcFavToggle" class="svc-fav-toggle ${_svcFavOnly ? 'active' : ''}" title="Show favorites only">&#9733;</span>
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
    const isOpen = forceOpen || localStorage.getItem(`scan-ch-${r.ch}`) !== 'closed'
    // Numele muxului: "5D - EuroDAB Italia" (canal + ensemble daca exista)
    const muxLabel = r.ensemble ? `${r.name} - ${r.ensemble}` : r.name
    const header = document.createElement('div')
    header.className = 'svc-scan-channel-header'
    header.innerHTML = `
      <div><div class="svc-scan-channel-name">${muxLabel}</div></div>
      <span class="svc-scan-channel-toggle ${isOpen ? 'open' : ''}">&#9658;</span>
    `
    const servicesList = document.createElement('div')
    servicesList.className = 'svc-scan-services' + (isOpen ? ' open' : '')
    svcs.forEach(svc => {
      const item = document.createElement('div')
      item.className = 'svc-scan-item'
      const fav = isServiceFav(r.ch, svc.id)
      const star = document.createElement('span')
      star.className = 'svc-fav-star' + (fav ? ' active' : '')
      star.innerHTML = fav ? '&#9733;' : '&#9734;'
      star.title = fav ? 'Remove favorite' : 'Add favorite'
      star.onclick = (e) => { e.stopPropagation(); toggleServiceFav(r.ch, svc.id) }
      const label = document.createElement('span')
      label.className = 'svc-scan-item-label'
      label.textContent = svc.name
      // tooltip: numele scurt (abreviat) daca difera de cel lung; altfel cel lung
      label.title = (svc.shortName && svc.shortName !== svc.name) ? svc.shortName : svc.name
      item.appendChild(star)
      item.appendChild(label)
      item.dataset.ch = r.ch
      item.dataset.svcId = svc.id
      item.onclick = () => tuneToService(r.ch, svc.id)
      servicesList.appendChild(item)
    })
    header.onclick = () => {
      const toggle = header.querySelector('.svc-scan-channel-toggle')
      toggle.classList.toggle('open')
      servicesList.classList.toggle('open')
      localStorage.setItem(`scan-ch-${r.ch}`, servicesList.classList.contains('open') ? 'open' : 'closed')
    }
    block.appendChild(header)
    block.appendChild(servicesList)
    body.appendChild(block)
  })

  if (!anyShown) {
    body.innerHTML = `<div style="font-size:10px; color:var(--text-dim); text-align:center; padding:20px 0;">${t('no_matching_services')}</div>`
  }
}

function tuneToService(ch, serviceId) {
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
    wsSend({ type: 'setService', id: serviceId })
  } else {
    // Cross-mux: retinem tinta (ch:serviceId). Cat timp e pending, ignoram
    // mesajele 'service' reziduale de pe muxul VECHI (altfel UI clipeste pe
    // serviciul vechi inainte sa ajunga pe cel cerut).
    window._pendingSvcTarget = { ch, id: String(serviceId), ts: Date.now() }
    activeService = String(serviceId)   // ca toate caile de marcaj sa arate tinta
    wsSend({ type: 'setTune', channel: String(ch) })
    setTimeout(() => wsSend({ type: 'setService', id: serviceId }), 3000)
  }
  // marcaj optimist imediat pe serviciul cerut
  document.querySelectorAll('.svc-scan-item').forEach(el => {
    el.classList.toggle('active', el.dataset.ch == ch && el.dataset.svcId == serviceId)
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
  overlay.appendChild(img)
  overlay.onclick = () => document.body.removeChild(overlay)
  document.body.appendChild(overlay)
}
