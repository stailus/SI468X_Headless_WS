// fm.js — FM tuning, seek, signal, AF, presets statii, fallback artwork
// Variabile globale (in main.js): fmFreqKHz, fmStationsDb, fmSeekDirection,
// lastFmSignal, lastFmSignalAt, lastFmIdentityAt, lastFmIdentityValue, currentMode
// Functii externe: wsSend, themeColor, resetFmRdsUI, drawFmSpectrum,
// updateFmFreqDisplay, applyFmStationPreset, setFmFallbackArtwork, markActiveServiceInList

function usefulArtworkText(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  return text && text !== '-' ? text : ''
}

function slugForArtwork(value) {
  return usefulArtworkText(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function freqToKhz(value) {
  const num = Number(value)
  return Number.isFinite(num) ? Math.round(num * 10) * 100 : null
}

function clampFmKhz(khz) {
  return Math.max(FM_MIN_KHZ, Math.min(FM_MAX_KHZ, khz))
}

async function loadFmStationsDb() {
  try {
    const response = await fetch('/data/fm-stations.json', { cache: 'no-cache' })
    if (!response.ok) throw new Error(`fm station db ${response.status}`)
    const stations = await response.json()
    fmStationsDb = Array.isArray(stations) ? stations : []
    fmStationsByKHz = new Map()
    fmStationsDb.forEach(station => {
      const khz = freqToKhz(station.frequency)
      if (khz) fmStationsByKHz.set(khz, station)
    })
    applyFmStationPreset(fmFreqKHz)
  } catch (err) {
    console.warn('FM station DB failed:', err)
  }
}

function getFmStationPreset(khz) {
  return fmStationsByKHz.get(clampFmKhz(khz)) || null
}

function currentFmIdentity() {
  const pi = usefulArtworkText(document.getElementById('fmPIGrid')?.textContent)
    || usefulArtworkText(document.getElementById('fmPI')?.dataset?.pi)
  const ps = usefulArtworkText(document.getElementById('fmStationTitle')?.textContent)
    || usefulArtworkText(document.getElementById('fmPS')?.textContent)
  return `${pi}|${ps}`.toUpperCase()
}

function applyFmStationPreset(khz) {
  const station = getFmStationPreset(khz)
  if (!station) return false

  const name = usefulArtworkText(station.name)
  const pi = usefulArtworkText(station.pi)
  const titleEl = document.getElementById('fmStationTitle')
  const psEl = document.getElementById('fmPS')
  const piEl = document.getElementById('fmPI')
  const piGrid = document.getElementById('fmPIGrid')

  if (name) {
    if (titleEl) titleEl.textContent = name
    if (psEl) psEl.textContent = name
    document.getElementById('headerEnsemble').textContent = name
  }
  if (pi) {
    if (piEl) {
      piEl.dataset.pi = pi
      updateFmdxLink()
    }
    if (piGrid) piGrid.textContent = pi
  }

  setFmFallbackArtwork()
  window.Si468xMediaSession?.update?.()
  return true
}

const ARTWORK_FONT = 'Arial, Helvetica, sans-serif'
let _artworkCtx = null
function measureArtworkText(text, size) {
  try {
    if (!_artworkCtx) _artworkCtx = document.createElement('canvas').getContext('2d')
    _artworkCtx.font = `800 ${size}px ${ARTWORK_FONT}`
    return _artworkCtx.measureText(text).width
  } catch (e) {
    return text.length * size * 0.6
  }
}

// Greedy word-wrap: cel mai mare font (75 -> 40) la care textul incape in maxLines
function layoutArtworkTitle(text, maxW, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean)
  const wrap = size => {
    const lines = []
    let cur = ''
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w
      if (cur && measureArtworkText(test, size) > maxW) { lines.push(cur); cur = w }
      else cur = test
    }
    if (cur) lines.push(cur)
    return lines
  }
  for (let size = 75; size >= 40; size -= 5) {
    const lines = wrap(size)
    if (lines.length <= maxLines && lines.every(l => measureArtworkText(l, size) <= maxW)) return { size, lines }
  }
  const lines = wrap(40)
  if (lines.length > maxLines) lines.splice(maxLines - 1, lines.length, lines.slice(maxLines - 1).join(' '))
  return { size: 40, lines }
}

function buildFmTextArtwork(label, sublabel) {
  const title = usefulArtworkText(label) || 'FM'
  const detail = usefulArtworkText(sublabel)
  const escape = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const safeTitle = escape(title)
  const safeDetail = escape(detail)
  // Titlul se imparte pe max 3 randuri si fontul scade pana incape in 400px.
  // Un cuvant care tot nu incape la fontul minim e comprimat cu textLength.
  const MAX_W = 400
  const { size, lines } = layoutArtworkTitle(title, MAX_W, 3)
  const lh = Math.round(size * 1.12)
  const top = 272 - (lines.length * lh) / 2
  const main = lines.map((ln, i) => {
    const w = measureArtworkText(ln, size)
    const fit = w > MAX_W ? ` textLength="${MAX_W}" lengthAdjust="spacingAndGlyphs"` : ''
    return `<text x="256" y="${Math.round(top + lh * i + size * 0.8)}" text-anchor="middle" font-size="${size}" font-weight="800" fill="#fff"${fit}>${escape(ln)}</text>`
  }).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" font-family="${ARTWORK_FONT}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#07111b"/><stop offset="1" stop-color="#102133"/></linearGradient></defs><rect width="512" height="512" fill="url(#g)"/><rect x="28" y="28" width="456" height="456" rx="36" fill="none" stroke="${themeColor('--accent','#00d2ff')}" stroke-opacity=".45" stroke-width="4"/><text x="256" y="96" text-anchor="middle" font-size="42" font-weight="800" letter-spacing="9" fill="${themeColor('--accent','#00d2ff')}">FM</text>${main}${safeDetail ? `<text x="256" y="438" text-anchor="middle" font-size="34" font-weight="700" fill="#8aa1b5">${safeDetail}</text>` : ''}</svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

const fmLogoMissing = {}   // /fmlogo?... fara logo (404) -> nu mai cere 10 min
let fmLogoProbing = ''

function setFmFallbackArtwork() {
  const FM_LOGO_LOOKUP = false // pune true cand ai logo-uri in /images/fm-logos/
  const artImg = document.getElementById('hdArtImg')
  const placeholder = document.getElementById('hdArtPlaceholder')
  if (!artImg) return
  if (artImg.dataset.liveArt === 'true' && artImg.style.display !== 'none') return

  const pi = usefulArtworkText(document.getElementById('fmPIGrid')?.textContent)
    || usefulArtworkText(document.getElementById('fmPI')?.dataset?.pi)
  const station = usefulArtworkText(document.getElementById('fmStationTitle')?.textContent)
  const freq = usefulArtworkText(document.getElementById('fmFreqDisplay')?.textContent)
  const hasStationIdentity = !!(pi || station)
  if (!hasStationIdentity && artImg.dataset.fallbackType === 'logo' && artImg.style.display !== 'none') return

  const freqDash = freq.replace(/\s*FM\s*$/i, '').replace('.', '-')
  const freqCompact = freq.replace(/\s*FM\s*$/i, '').replace('.', '')
  const candidates = []
  // 1) logo online (identificare emitator dupa frecventa + PI, ca in aplicatia Android)
  const piUp = pi.toUpperCase()
  const onlineLogo = /^[0-9A-F]{4}$/.test(piUp) && piUp !== '0000' ? `/fmlogo?freq=${fmFreqKHz}&pi=${piUp}` : ''
  if (onlineLogo && !(Date.now() - (fmLogoMissing[onlineLogo] || 0) < 600000)) candidates.push(onlineLogo)
  // 2) logo-uri locale din /images/fm-logos/ (optional)
  if (FM_LOGO_LOOKUP) {
    const names = [piUp, freqDash, freqCompact, slugForArtwork(station)].filter(Boolean)
    names.forEach(name => ['png', 'jpg', 'jpeg', 'webp'].forEach(ext => candidates.push(`/images/fm-logos/${name}.${ext}`)))
  }

  // logo-ul e deja afisat sau se incarca -> nu mai incerca la fiecare update PS/RT
  if (candidates.length && artImg.dataset.fallbackKey === `logo|${candidates[0]}` && artImg.style.display !== 'none') return
  if (candidates.length && fmLogoProbing === candidates[0]) return

  let index = 0
  const useText = () => {
    const key = `text|${station || freq || pi || 'FM'}|${pi || freq || ''}`
    if (artImg.dataset.fallbackKey === key && artImg.style.display !== 'none') return
    artImg.dataset.fallbackType = 'text'
    artImg.dataset.fallbackKey = key
    artImg.dataset.liveArt = 'false'
    artImg.src = buildFmTextArtwork(station || freq || pi || 'FM', pi || freq)
    artImg.style.display = 'block'
    if (placeholder) placeholder.style.display = 'none'
    window.Si468xMediaSession?.update?.()
  }
  // pana vine logo-ul (sau daca nu exista) se vede artwork-ul text
  if (candidates.length && artImg.dataset.fallbackKey !== `logo|${candidates[0]}`) useText()
  const first = candidates[0]
  const tryNext = () => {
    if (index >= candidates.length) { fmLogoProbing = ''; return useText() }
    const src = candidates[index++]
    fmLogoProbing = first
    const probe = new Image()
    probe.onload = () => {
      fmLogoProbing = ''
      // intre timp s-a schimbat postul sau a venit imagine HD -> ignora
      if (src === onlineLogo && !String(document.getElementById('fmPIGrid')?.textContent || '').toUpperCase().includes(piUp)) return
      if (artImg.dataset.liveArt === 'true' && artImg.style.display !== 'none') return
      artImg.dataset.fallbackType = 'logo'
      artImg.dataset.fallbackKey = `logo|${first}`
      artImg.dataset.liveArt = 'false'
      artImg.src = src
      artImg.style.display = 'block'
      if (placeholder) placeholder.style.display = 'none'
      window.Si468xMediaSession?.update?.()
    }
    probe.onerror = () => {
      if (src === onlineLogo) fmLogoMissing[onlineLogo] = Date.now()
      tryNext()
    }
    probe.src = src
  }
  tryNext()
}

function updateFmdxLink() {
  const el = document.getElementById('fmPI')
  if (!el) return
  const freq = (fmFreqKHz / 1000).toFixed(1)
  const pi = el.dataset.pi || ''
  const url = `https://maps.fmdx.org/#qth=${fmdxLat},${fmdxLon}&freq=${freq}${pi ? '&findPi=' + pi : ''}`
  const a = el.querySelector('a')
  if (a) { a.href = url; a.textContent = pi || '-' }
  else el.innerHTML = `<a href="${url}" target="_blank" style="color:var(--text-bright); text-decoration:none;">${pi || '-'}</a>`
}

function updateFmFreqDisplay(khz) {
  const mhz = (khz / 1000).toFixed(1)
  const el = document.getElementById('fmFreqDisplay')
  if (el) el.textContent = mhz
  const headerTune = document.getElementById('headerTune')
  if (headerTune && currentMode === 'fm') headerTune.textContent = `${mhz} MHz`
  updateFmdxLink()
  setFmFallbackArtwork()
  updateFmFavUI()
}

function setFmSeekStatus(status) {
  if (!status || !status.active) {
    fmSeekDirection = 0
    document.querySelectorAll('.tune-seek').forEach(btn => btn.classList.remove('scanning'))
    return
  }
  fmSeekDirection = status.direction < 0 ? -1 : 1
  markFmSeek(fmSeekDirection)
}

function stopFmSeek(options = {}) {
  fmSeekDirection = 0
  document.querySelectorAll('.tune-seek').forEach(btn => btn.classList.remove('scanning'))
  if (options.remote !== false) wsSend({ type: 'stopFmSeek' })
}

function markFmSeek(direction) {
  document.querySelectorAll('.tune-seek').forEach(btn => btn.classList.remove('scanning'))
  const btn = document.querySelector(direction < 0 ? '.tune-seek-prev' : '.tune-seek-next')
  if (btn) btn.classList.add('scanning')
}

function tuneFmTo(khz, options = {}) {
  if (epgGrabbing) return // blocat in timpul EPG grab
  if (typeof fmBandscanning !== 'undefined' && fmBandscanning) return // blocat in timpul FM bandscan
  stopFmSeek()
  fmFreqKHz = clampFmKhz(khz)
  lastFmSignal = null
  lastFmSignalAt = 0
  lastFmIdentityAt = 0
  updateFmFreqDisplay(fmFreqKHz)
  drawFmSpectrum()
  resetFmRdsUI()
  applyFmStationPreset(fmFreqKHz)
  wsSend({ type: 'setFmFreq', freq: fmFreqKHz })
  if (options.focusInput) {
    const inp = document.getElementById('fmFreqInput')
    if (inp) {
      inp.value = ''
      inp.focus()
    }
  }
}

function fmTune() {
  const inp = document.getElementById('fmFreqInput')
  if (!inp) return
  const raw = inp.value.replace(',', '').replace('.', '').replace(/\D/g, '')
  if (!raw) return
  let mhz
  if (raw.startsWith('1')) {
    mhz = parseInt(raw.slice(0, 3)) + (parseInt(raw[3] || '0') / 10)
  } else {
    mhz = parseInt(raw.slice(0, 2)) + (parseInt(raw[2] || '0') / 10)
  }
  let khz = Math.round(mhz * 10) * 100
  tuneFmTo(khz, { focusInput: true })
}

function fmStep(delta) {
  // RBDS (America de Nord): grila de 200 kHz, doar zecimale impare (87.5, 87.7 ... 107.9)
  if (typeof RDS_REGION !== 'undefined' && RDS_REGION === 'rbds') {
    let khz = fmFreqKHz + delta * 100
    if ((khz / 100) % 2 === 0) khz += delta * 100 // a picat pe zecimala para -> inca un pas
    khz = Math.max(87500, Math.min(107900, khz))
    if (khz !== fmFreqKHz) tuneFmTo(khz)
    return
  }
  tuneFmTo(fmFreqKHz + delta * 100)
}

function fmSeek(direction) {
  if (epgGrabbing) return // blocat in timpul EPG grab
  if (typeof fmBandscanning !== 'undefined' && fmBandscanning) return // blocat in timpul FM bandscan
  direction = direction < 0 ? -1 : 1
  if (fmSeekDirection === direction) {
    stopFmSeek()
    return
  }

  stopFmSeek({ remote: false })
  fmSeekDirection = direction
  markFmSeek(direction)
  wsSend({ type: 'startFmSeek', direction })
}

function updateFmSignal(data) {
  if (!data) return
  const sig = parseFloat(data.SIGNAL)
  const snr = parseFloat(data.SNR)
  if (!isNaN(sig)) {
    const absSig = Math.abs(sig)
    const now = Date.now()
    lastFmSignal = absSig
    lastFmSignalAt = now
    signalHistory.push(Math.abs(sig))
    if (signalHistory.length > MAX_POINTS * 2) signalHistory.splice(0, MAX_POINTS)
    document.getElementById('signalBig').innerHTML = sig.toFixed(1) + '<span>dBuV</span>'
    const el = document.getElementById('fmSignalVal')
    if (el) el.textContent = sig.toFixed(1) + ' dBuV'
  }
  if (!isNaN(snr)) {
    const el = document.getElementById('fmSNRVal')
    if (el) el.textContent = snr.toFixed(0) + ' dB'
  }
  // Stereo/Mono indicator
  if (data.PILOT !== undefined) {
    const isStereo = data.PILOT === '1'
    const badge = document.getElementById('fmStereoBadge')
    const mono  = document.getElementById('fmMonoText')
    if (badge) badge.style.display = isStereo ? 'inline-block' : 'none'
    if (mono)  mono.style.display  = isStereo ? 'none' : 'inline-block'
  }
  if (data.MULT !== undefined) {
	const el = document.getElementById('fmMultVal')
	if (el) el.textContent = data.MULT + ' %'
  }
}

function updateFmAF(afList) {
  const el = document.getElementById('fmAFList')
  if (!el || !afList) return
  el.innerHTML = afList.map(f => `
    <div class="svc-scan-item" style="cursor:pointer; padding:6px 8px;" onclick="fmTuneAF('${f}')">${f} MHz</div>
  `).join('')
}

function fmTuneAF(mhz) {
  const khz = Math.round(parseFloat(mhz) * 10) * 100
  tuneFmTo(khz)
}


// ── Favorite FM (localStorage, per browser — ca la DAB) ──────────────────────
// Se salveaza doar frecventa (+ numele vazut): HD2/HD3 nu au fallback analog,
// iar HD1 cade singur pe analog cand semnalul e slab.
function getFmFavs() {
  try {
    const v = JSON.parse(localStorage.getItem('fmFavs') || '[]')
    return Array.isArray(v) ? v.filter(f => f && Number.isFinite(f.khz)) : []
  } catch { return [] }
}

function saveFmFavs(favs) {
  try { localStorage.setItem('fmFavs', JSON.stringify(favs)) } catch {}
}

// ── RBDS (America de Nord): indicativul postului (ex. WCBS) calculat din PI — NRSC-4, anexa D ──
const RBDS_3LETTER = {'99A5':'KBW','99A6':'KCY','9990':'KDB','99A7':'KDF','9950':'KEX','9951':'KFH','9952':'KFI','9953':'KGA','9991':'KGB','9954':'KGO','9955':'KGU','9956':'KGW','9957':'KGY','99AA':'KHQ','9958':'KID','9959':'KIT','995A':'KJR','995B':'KLO','995C':'KLZ','995D':'KMA','995E':'KMJ','995F':'KNX','9960':'KOA','99AB':'KOB','9992':'KOY','9993':'KPQ','9964':'KQV','9994':'KSD','9965':'KSL','9966':'KUJ','9995':'KUT','9967':'KVI','9968':'KWG','9996':'KXL','9997':'KXO','996B':'KYW','9999':'WBT','996D':'WBZ','996E':'WDZ','996F':'WEW','999A':'WGH','9971':'WGL','9972':'WGN','9973':'WGR','999B':'WGY','9975':'WHA','9976':'WHB','9977':'WHK','9978':'WHO','999C':'WHP','999D':'WIL','997A':'WIP','99B3':'WIS','997B':'WJR','99B4':'WJW','99B5':'WJZ','997C':'WKY','997D':'WLS','997E':'WLW','999E':'WMC','999F':'WMT','9981':'WOC','99A0':'WOI','9983':'WOL','9984':'WOR','99A1':'WOW','99B9':'WRC','99A2':'WRR','99A3':'WSB','99A4':'WSM','9988':'WWJ','9989':'WWL'}
function rbdsCallsign(piText) {
  let pi = parseInt(String(piText || '').trim(), 16)
  if (!/^[0-9A-Fa-f]{4}$/.test(String(piText || '').trim()) || isNaN(pi)) return ''
  // coduri transmise modificat: AFxy -> xy00, A[1-9]yz -> [1-9]0yz
  if ((pi & 0xFF00) === 0xAF00) pi = (pi & 0x00FF) << 8
  if ((pi & 0xF000) === 0xA000 && ((pi >> 8) & 0xF) >= 1 && ((pi >> 8) & 0xF) <= 9) pi = (((pi >> 8) & 0xF) << 12) | (pi & 0x00FF)
  const hex = pi.toString(16).toUpperCase().padStart(4, '0')
  if (RBDS_3LETTER[hex]) return RBDS_3LETTER[hex]
  let first, v
  if (pi >= 0x1000 && pi <= 0x54A7) { first = 'K'; v = pi - 0x1000 }
  else if (pi >= 0x54A8 && pi <= 0x994F) { first = 'W'; v = pi - 0x54A8 }
  else return ''          // coduri de retea (B/D/E...), Canada etc. -> fara indicativ
  const A = 65
  return first + String.fromCharCode(A + Math.floor(v / 676), A + Math.floor((v % 676) / 26), A + (v % 26))
}

function currentFmFavName() {
  // Pe RBDS numele favoritei e indicativul calculat din PI (WCBS, KQED...). Pana vine PI-ul
  // nu punem nimic (se completeaza singur); daca PI-ul nu are indicativ, ramane numele obisnuit.
  if (typeof RDS_REGION !== 'undefined' && RDS_REGION === 'rbds') {
    const piTxt = String(document.getElementById('fmPIGrid')?.textContent || '').trim()
    if (!/^[0-9A-Fa-f]{4}$/.test(piTxt) || piTxt === '0000') return ''
    const call = rbdsCallsign(piTxt)
    if (call) return call
  }
  if (typeof hdDigital !== 'undefined' && hdDigital && typeof hdSigList !== 'undefined' && hdSigList[1]) return hdSigList[1]
  const ps = String((typeof rdsExtra !== 'undefined' && rdsExtra && rdsExtra.ps) || '').trim()
  return ps && ps !== '-' ? ps : ''
}

function toggleFmFav() {
  if (!fmFreqKHz) return
  const favs = getFmFavs()
  const idx = favs.findIndex(f => f.khz === fmFreqKHz)
  if (idx >= 0) favs.splice(idx, 1)
  else favs.push({ khz: fmFreqKHz, name: currentFmFavName(), pi: currentFmFavPi() })
  favs.sort((a, b) => a.khz - b.khz)
  saveFmFavs(favs)
  updateFmFavUI()
}

function removeFmFav(khz) {
  saveFmFavs(getFmFavs().filter(f => f.khz !== khz))
  updateFmFavUI()
}

// PI-ul postului curent (pentru logo-ul favoritei), '' daca inca nu a venit
function currentFmFavPi() {
  const pi = String(document.getElementById('fmPIGrid')?.textContent || '').trim().toUpperCase()
  return /^[0-9A-F]{4}$/.test(pi) && pi !== '0000' ? pi : ''
}

// Completeaza numele / PI-ul unei favorite salvate inainte sa vina PS-ul, numele HD sau PI-ul
function fmFavNoteName() {
  if (!fmFreqKHz) return
  const favs = getFmFavs()
  const f = favs.find(x => x.khz === fmFreqKHz)
  if (!f) return
  const name = currentFmFavName()
  const pi = currentFmFavPi()
  let changed = false
  // Pe RBDS: daca numele era indicativul calculat dintr-un PI care s-a dovedit gresit
  // (prins de la postul anterior, imediat dupa tune), il recalculam din PI-ul corect.
  const nameFromOldPi = !!(pi && f.pi && f.pi !== pi && f.name && f.name === rbdsCallsign(f.pi))
  if ((!f.name || nameFromOldPi) && name) { f.name = name; changed = true }
  if (pi && f.pi !== pi) { f.pi = pi; changed = true }
  if (changed) { saveFmFavs(favs); updateFmFavUI() }
}

function updateFmFavUI() {
  const favs = getFmFavs()
  const isFav = favs.some(f => f.khz === fmFreqKHz)
  const star = document.getElementById('fmFavStar')
  if (star) {
    star.classList.toggle('active', isFav)
    star.innerHTML = isFav ? '&#9733;' : '&#9734;'
    star.title = isFav ? 'Remove favorite' : 'Add favorite'
  }
  const list = document.getElementById('fmFavList')
  if (!list) return
  if (!favs.length) {
    list.innerHTML = '<div class="fm-fav-empty">&#9734; on the station name adds it here</div>'
    return
  }
  list.innerHTML = ''
  favs.forEach(f => {
    const row = document.createElement('div')
    row.className = 'svc-scan-item fm-fav-item' + (f.khz === fmFreqKHz ? ' active' : '')
    row.onclick = () => tuneFmTo(f.khz)
    // logo-ul postului (acelasi ca in zona de artwork), daca stim PI-ul si serverul il gaseste
    const logo = document.createElement('span')
    logo.className = 'fm-fav-logo'
    if (f.pi) {
      const img = document.createElement('img')
      img.alt = ''
      img.loading = 'lazy'
      img.onerror = () => img.remove()
      img.src = `/fmlogo?freq=${f.khz}&pi=${f.pi}`
      logo.appendChild(img)
    }
    const freq = document.createElement('span')
    freq.className = 'fm-fav-freq'
    freq.textContent = (f.khz / 1000).toFixed(1)
    const name = document.createElement('span')
    name.className = 'svc-scan-item-label'
    name.textContent = f.name || ''
    const del = document.createElement('span')
    del.className = 'fm-fav-del'
    del.title = 'Remove favorite'
    del.textContent = '\u2715'
    del.onclick = (e) => { e.stopPropagation(); removeFmFav(f.khz) }
    row.append(logo, freq, name, del)
    list.appendChild(row)
  })
}

// fmFreqKHz e declarat in main.js (incarcat dupa fm.js)
document.addEventListener('DOMContentLoaded', updateFmFavUI)
