// fmtx.js — pop-up cu harta emitatoarelor (baza fmdx) la hover pe PI in modul FM
// Server: GET /fmtx?freq=<kHz>&pi=<PI> -> { rx:{lat,lon}, list:[{name,ps,loc,itu,erp,lat,lon,km,best}] }
// Fara PI (post neidentificat): GET /fmtx?freq=<kHz> -> emitatoarele de pe frecventa aceea din jurul
// receptorului ({ near:<km>, list:[... + pi, az] }), cel mai probabil primul.
// Leaflet se incarca la prima folosire (unpkg), harta OSM (fallback Esri).

let fmtxLeaflet = null      // Promise
let fmtxMap = null, fmtxLayer = null
let fmtxShowTimer = null, fmtxHideTimer = null
let fmtxKey = ''

function fmtxLoadLeaflet() {
  if (fmtxLeaflet) return fmtxLeaflet
  fmtxLeaflet = new Promise((resolve, reject) => {
    const css = document.createElement('link')
    css.rel = 'stylesheet'; css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
    document.head.appendChild(css)
    const js = document.createElement('script')
    js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
    js.onload = () => resolve(window.L)
    js.onerror = () => { fmtxLeaflet = null; reject(new Error('leaflet')) }
    document.head.appendChild(js)
  })
  return fmtxLeaflet
}

function fmtxPopup() {
  let el = document.getElementById('fmtxPop')
  if (el) return el
  el = document.createElement('div')
  el.id = 'fmtxPop'
  el.innerHTML = '<div id="fmtxMap"></div><div id="fmtxInfo"></div>'
  el.addEventListener('mouseenter', () => clearTimeout(fmtxHideTimer))
  el.addEventListener('mouseleave', fmtxScheduleHide)
  document.body.appendChild(el)
  return el
}

function fmtxCurrentPi() {
  const t = String(document.getElementById('fmPIGrid')?.textContent || '').trim().toUpperCase()
  return /^[0-9A-F]{4}$/.test(t) && t !== '0000' ? t : ''
}

function fmtxPlace(pop, anchor) {
  const r = anchor.getBoundingClientRect()
  const w = pop.offsetWidth, h = pop.offsetHeight
  let x = r.left + r.width / 2 - w / 2
  x = Math.max(8, Math.min(window.innerWidth - w - 8, x))
  let y = r.bottom + 8
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8)
  pop.style.left = x + 'px'; pop.style.top = y + 'px'
}

function fmtxEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function fmtxErp(e) {
  if (!(e > 0)) return ''
  return e >= 1 ? `${+e.toFixed(1)} kW` : `${Math.round(e * 1000)} W`
}

function fmtxT(key, def, vars) {
  let s = (typeof t === 'function' && t(key) !== key) ? t(key) : def
  for (const k in vars || {}) s = s.replace('{' + k + '}', vars[k])
  return s
}

async function fmtxShow(anchor) {
  const pi = fmtxCurrentPi()
  if (typeof currentMode !== 'undefined' && currentMode !== 'fm') return
  if (!pi && !(typeof fmFreqKHz !== 'undefined' && fmFreqKHz)) return
  const pop = fmtxPopup()
  const info = document.getElementById('fmtxInfo')
  const key = `${fmFreqKHz}|${pi}`
  pop.style.display = 'block'
  fmtxPlace(pop, anchor)
  if (key === fmtxKey && fmtxMap) { fmtxMap.invalidateSize(); return }
  fmtxKey = key
  info.textContent = 'Loading…'

  let data, L
  try {
    [data, L] = await Promise.all([
      fetch(`/fmtx?freq=${fmFreqKHz}${pi ? '&pi=' + pi : ''}`).then(r => r.json()),
      fmtxLoadLeaflet()
    ])
  } catch (e) { info.textContent = 'Map unavailable'; fmtxKey = ''; return }
  if (key !== fmtxKey) return   // s-a schimbat frecventa/PI intre timp

  if (!fmtxMap) {
    fmtxMap = L.map('fmtxMap', { zoomControl: false, attributionControl: true })
    // OSM standard (ca in setup); daca OSM refuza (403), trece pe Esri World Street Map (fara cheie)
    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, attribution: '&copy; OpenStreetMap'
    }).addTo(fmtxMap)
    let osmErr = 0
    osm.on('tileerror', () => {
      if (++osmErr !== 3) return
      fmtxMap.removeLayer(osm)
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 18, attribution: 'Tiles &copy; Esri'
      }).addTo(fmtxMap)
    })
    fmtxLayer = L.layerGroup().addTo(fmtxMap)
  }
  fmtxMap.invalidateSize()
  fmtxLayer.clearLayers()

  // stil ca pe maps.fmdx.org: receptor = antena neagra, emitator = turn rosu, linie rosie continua
  // receptor: pin albastru cu casuta (ca un marker de locatie)
  const RX_SVG = '<svg viewBox="0 0 24 32" width="24" height="32">' +
    '<path d="M12 1C6 1 1.5 5.5 1.5 11.3 1.5 19 12 31 12 31s10.5-12 10.5-19.7C22.5 5.5 18 1 12 1z" fill="#1e6fd9" stroke="#fff" stroke-width="1.5"/>' +
    '<path d="M6.5 11.5 12 6.8l5.5 4.7M8.3 10v5.7h7.4V10" fill="none" stroke="#fff" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<rect x="10.8" y="12.3" width="2.4" height="3.4" fill="#fff"/></svg>'
  const TX_SVG = c => '<svg viewBox="0 0 24 24" width="26" height="26"><g fill="none" stroke="' + c + '" stroke-width="2" stroke-linecap="round">' +
    '<circle cx="12" cy="9" r="2" fill="' + c + '"/><path d="M8.5 5.5a5 5 0 0 0 0 7M15.5 5.5a5 5 0 0 1 0 7M5.6 2.6a9 9 0 0 0 0 12.8M18.4 2.6a9 9 0 0 1 0 12.8"/>' +
    '<path d="M12 11l-4 11M12 11l4 11M9.5 18h5"/></g></svg>'
  const icon = (html, cls) => cls === 'fmtx-rx'
    ? L.divIcon({ html, className: 'fmtx-ico ' + cls, iconSize: [24, 32], iconAnchor: [12, 31] })   // varful pinului pe locatie
    : L.divIcon({ html, className: 'fmtx-ico ' + cls, iconSize: [26, 26], iconAnchor: [13, 13] })
  const pts = []
  const list = data.list || []
  // ceilalti emitatori cu acelasi PI (mai mici, rosu deschis)
  for (const t of list) {
    if (t.best) continue
    L.marker([t.lat, t.lon], { icon: icon(TX_SVG(pi ? '#e88' : '#e53935'), 'fmtx-other'), opacity: pi ? 0.8 : 0.95 })
      .bindTooltip(pi ? `${fmtxEsc(t.loc || t.name)} · ${fmtxErp(t.erp)} · ${t.km} km`
                      : `${fmtxEsc(t.name)} · ${fmtxEsc(t.loc)} · ${fmtxErp(t.erp)} · ${t.km} km`).addTo(fmtxLayer)
    pts.push([t.lat, t.lon])
  }
  const best = list.find(t => t.best)
  if (best && data.rx) {
    L.polyline([[data.rx.lat, data.rx.lon], [best.lat, best.lon]], { color: '#ffffff', weight: 6, opacity: 0.7 }).addTo(fmtxLayer)
    L.polyline([[data.rx.lat, data.rx.lon], [best.lat, best.lon]], { color: '#e53935', weight: 3, opacity: 0.95 }).addTo(fmtxLayer)
  }
  if (best) {
    L.marker([best.lat, best.lon], { icon: icon(TX_SVG('#e53935'), 'fmtx-best'), zIndexOffset: 1000 })
      .bindTooltip(`${fmtxEsc(best.loc || best.name)} · ${fmtxErp(best.erp)} · ${best.km} km`).addTo(fmtxLayer)
    pts.push([best.lat, best.lon])
  }
  if (data.rx) {
    L.marker([data.rx.lat, data.rx.lon], { icon: icon(RX_SVG, 'fmtx-rx'), zIndexOffset: 900 })
      .bindTooltip('Receiver').addTo(fmtxLayer)
    pts.push([data.rx.lat, data.rx.lon])
  }
  // incadrare: cel probabil + receptor; daca nu exista, toate punctele
  const fitPts = best && data.rx ? [[data.rx.lat, data.rx.lon], [best.lat, best.lon]] : pts
  if (fitPts.length > 1) fmtxMap.fitBounds(fitPts, { paddingTopLeft: [24, 40], paddingBottomRight: [24, 20], maxZoom: 11 })
  else if (fitPts.length === 1) fmtxMap.setView(fitPts[0], 8)

  if (!data.rx) { info.textContent = 'Receiver location not set (Setup)'; return }
  if (!pi) {
    // no PI: what is on this frequency around the receiver
    const mhz = typeof fmMhzText === 'function' ? fmMhzText(fmFreqKHz) : (fmFreqKHz / 1000).toFixed(1)
    const km = data.near || 200
    if (data.error === 'db unavailable') { info.textContent = 'fmdx database unavailable'; return }
    if (!list.length) { info.textContent = fmtxT('fmtx_none', 'No transmitters on {f} MHz within {km} km', { f: mhz, km }); return }
    info.innerHTML = `<div class="fmtx-site">${fmtxEsc(fmtxT('fmtx_near', 'On {f} MHz within {km} km', { f: mhz, km }))}</div>` +
      '<div class="fmtx-tbl-wrap"><table class="fmtx-tbl fmtx-near"><tr><th>Station</th><th>' + fmtxEsc(fmtxT('fmtx_loc', 'Location')) + '</th><th>PI</th><th>ERP</th><th>km</th></tr>' +
      list.map(x => `<tr title="${fmtxEsc(x.name)} · ${fmtxEsc(x.loc)} ${fmtxEsc(x.itu)} · ${x.az}°"><td>${fmtxEsc(x.name)}</td><td>${fmtxEsc(x.loc)} ${fmtxEsc(x.itu)}</td>` +
        `<td>${fmtxEsc(x.pi)}</td><td>${fmtxErp(x.erp)}</td><td>${x.km}</td></tr>`).join('') + '</table></div>'
    fmtxPlace(pop, anchor)
    return
  }
  if (!list.length) { info.textContent = data.error === 'db unavailable' ? 'fmdx database unavailable' : `PI ${pi} not in fmdx database`; return }
  const b = best || list[0]
  const others = list.length - 1
  const site = data.site
  let html = site
    ? `<div class="fmtx-site">${fmtxEsc(site.name || b.loc || '?')} <span>[${site.km} km, ${site.az}°]</span> ${fmtxEsc(site.itu)}</div>`
    : `<div class="fmtx-site">${fmtxEsc(b.loc || b.name)} <span>[${b.km} km]</span> ${fmtxEsc(b.itu)}</div>`
  if (site && site.stations && site.stations.length) {
    html += '<div class="fmtx-tbl-wrap"><table class="fmtx-tbl"><tr><th>Freq</th><th>Station</th><th>PI</th><th>ERP</th></tr>' +
      site.stations.map(x =>
        `<tr class="${x.cur ? 'cur' : (Math.round(x.f * 1000) === fmFreqKHz ? 'same' : '')}">` +
        `<td>${x.f.toFixed(1)}</td><td>${fmtxEsc(x.name)}</td><td>${fmtxEsc(x.pi)}</td><td>${x.erp > 0 ? (+x.erp).toFixed(3) : ''}</td></tr>`
      ).join('') + '</table></div>'
  }
  if (others > 0) html += `<div class="fmtx-more">+${others} other transmitter${others > 1 ? 's' : ''} with this PI</div>`
  info.innerHTML = html
  fmtxPlace(pop, anchor)
}

function fmtxScheduleHide() {
  clearTimeout(fmtxShowTimer)
  clearTimeout(fmtxHideTimer)
  fmtxHideTimer = setTimeout(() => {
    const pop = document.getElementById('fmtxPop')
    if (pop) pop.style.display = 'none'
  }, 250)
}

function fmtxAttach(id) {
  const el = document.getElementById(id)
  if (!el) return
  el.addEventListener('mouseenter', () => {
    clearTimeout(fmtxHideTimer)
    clearTimeout(fmtxShowTimer)
    fmtxShowTimer = setTimeout(() => fmtxShow(el), 400)
  })
  el.addEventListener('mouseleave', fmtxScheduleHide)
}

// pe touch: tap pe PI din grid deschide/inchide pop-up-ul
document.addEventListener('click', ev => {
  const pop = document.getElementById('fmtxPop')
  const grid = document.getElementById('fmPIGrid')
  if (grid && grid.contains(ev.target) && matchMedia('(hover: none)').matches) {
    if (pop && pop.style.display === 'block') pop.style.display = 'none'
    else fmtxShow(grid)
    return
  }
  if (pop && pop.style.display === 'block' && !pop.contains(ev.target)) pop.style.display = 'none'
})

fmtxAttach('fmPI')
fmtxAttach('fmPIGrid')
