// bandscan.js — desenare spectru FM (drawFmSpectrum) si grafic scan DAB (drawScanChart)
// Variabile globale (in main.js): scanResults, fmBandscanData, fmFreqKHz,
// scanCanvas, scanCtx
// Functii externe: themeColor, tuneFmTo, wsSend

function drawScanChart(results) {
  const W = scanCanvas.width
  const H = scanCanvas.height
  scanCtx.clearRect(0, 0, W, H)

  if (!results || results.length === 0) return

  const barW = Math.floor(W / 38) - 1.47
  const maxSig = 80

  for (let i = 0; i < 38; i++) {
    const r = results[i]
    if (!r) continue
    const x = i * (barW + 2) + 1
    const sig = Math.max(0, r.signal || 0)
    const h = Math.max(2, (sig / maxSig) * (H - 16))
    const y = H - h

    let color
    if (!r.lock || sig < 3)  color = '#1a3a4a'
    else if (sig < 15)        color = themeColor('--sig-weak', '#e74c3c')   // slab
    else if (sig < 30)        color = themeColor('--sig-mid', '#f1c40f')    // mediu
    else                      color = themeColor('--sig-strong', '#2ecc71') // puternic

    const grad = scanCtx.createLinearGradient(0, y, 0, H)
    grad.addColorStop(0, color)
    grad.addColorStop(1, color + '44')
    scanCtx.fillStyle = grad
    scanCtx.fillRect(x, y, barW, h)
    scanCtx.fillStyle = (r.lock && sig > 3) ? color : '#ffffff'
    scanCtx.font = '12px ' + skinFont('--font-mono', 'Share Tech Mono')
    scanCtx.textAlign = 'center'
    if (r.name) scanCtx.fillText(r.name, x + barW / 2, y - 2)
  }
  scanCtx.strokeStyle = 'rgba(0,210,255,0.1)'
  scanCtx.lineWidth = 1
  scanCtx.beginPath()
  scanCtx.moveTo(0, H - 1)
  scanCtx.lineTo(W, H - 1)
  scanCtx.stroke()
}

// The stations of a scan: its peaks at or above minLvl, as { i, r } (point of the scan, level).
// With steps of 100 kHz or more: every peak, as before. With finer steps on the FM band the receiver's
// filter draws a station as a flat or two-humped top a few points wide, so the points within 3 dB under a
// peak are taken as one station, placed at their weighted middle on the 100 kHz raster, and two tops
// closer than 150 kHz are one station (the higher is kept).
function fmScanStations(d, minLvl) {
  const r = d.rssi, n = r.length, out = []
  const fine = d.step < 100 && d.stop > 74000
  for (let i = 1; i < n - 1; i++) {
    if (!(r[i] >= minLvl && r[i] >= r[i - 1] && r[i] > r[i + 1])) continue
    if (!fine) { out.push({ i, r: r[i] }); continue }
    let a = i, b = i
    while (a > 0 && r[a - 1] >= r[i] - 3 && r[a - 1] <= r[i]) a--
    while (b < n - 1 && r[b + 1] >= r[i] - 3 && r[b + 1] <= r[i]) b++
    let sw = 0, sx = 0
    for (let k = a; k <= b; k++) { const w = r[k] - (r[i] - 4); sw += w; sx += w * k }
    const khz = Math.round((d.start + (sx / sw) * d.step) / 100) * 100
    out.push({ i: Math.max(0, Math.min(n - 1, Math.round((khz - d.start) / d.step))), r: r[i], khz })
  }
  if (!fine) return out
  out.sort((x, y) => x.khz - y.khz)
  const merged = []
  for (const p of out) {
    const last = merged[merged.length - 1]
    if (last && p.khz - last.khz < 150) { if (p.r > last.r) merged[merged.length - 1] = p }
    else merged.push(p)
  }
  return merged
}

function fmBandscan() {
  if (typeof lockBlocks === 'function' && lockBlocks()) return
  setFmBandscanBusy(true)
  wsSend({ type: 'startFmBandscan' })
}

function setFmBandscanBusy(busy) {
  const btn = document.getElementById('fmBandscanBtn')
  if (btn) {
    // in timpul EPG grab butonul ramane blocat cu textul corect
    if (epgGrabbing) { btn.disabled = true; btn.textContent = 'EPG Grab in progress...'; return }
    btn.disabled = busy
    btn.textContent = busy ? t('scanning') : t('scan')
  }
  const st = document.getElementById('fmBandscanStatus')
  if (st && busy) st.textContent = t('scanning_band')
}

// Varful scalei automate, tinut pe loc cat timp maximul se misca. Punctul frecventei curente se
// actualizeaza live ($S); cand el e maximul din banda (post puternic), fara asta tot graficul s-ar
// rescala odata cu el, adica ar pulsa. Varful e rotunjit in sus la 5 dB, urca imediat si coboara
// abia dupa ce maximul a stat mai jos 30 s fara intrerupere.
let _fmTopSrc = null, _fmTop = 0, _fmLowSince = 0
function fmSpecTop(d, max) {
  const want = Math.ceil(max / 5) * 5, now = Date.now()
  if (d !== _fmTopSrc) { _fmTopSrc = d; _fmTop = want; _fmLowSince = 0 }   // scan nou
  else if (want >= _fmTop) { _fmTop = want; _fmLowSince = 0 }
  else if (!_fmLowSince) _fmLowSince = now
  else if (now - _fmLowSince > 30000) { _fmTop = want; _fmLowSince = 0 }
  return _fmTop
}

function drawFmSpectrum() {
  const d = fmBandscanData
  const canvas = document.getElementById('fmSpectrum')
  if (!canvas || !d || !Array.isArray(d.rssi) || d.rssi.length < 2) return

  const dpr = window.devicePixelRatio || 1
  const cssW = canvas.clientWidth || canvas.parentElement.clientWidth || 0
  if (cssW < 50) return // panou ascuns (mod DAB) — se redeseneaza la setMode('fm')
  const cssH = canvas.clientHeight || 80   // inaltimea vine din CSS (skin-ul o poate schimba)
  canvas.width = Math.round(cssW * dpr)
  canvas.height = Math.round(cssH * dpr)
  const ctx = canvas.getContext('2d')
  ctx.scale(dpr, dpr)

  // status: numar de varfuri (statii probabile)
  const st = document.getElementById('fmBandscanStatus')
  if (st) st.textContent = t('found_n').replace('{n}', fmScanStations(d, 22).length)

  const css = getComputedStyle(document.documentElement)
  const accent = (css.getPropertyValue('--accent') || '#00d2ff').trim()
  const muted  = (css.getPropertyValue('--muted')  || '#8aa1b5').trim()

  // stilul spectrului il alege skin-ul: --spectrum-style: line (implicit) | bars
  if ((css.getPropertyValue('--spectrum-style') || '').trim() === 'bars') {
    drawFmSpectrumBars(ctx, d, cssW, cssH, css, accent, muted)
    return
  }

  ctx.clearRect(0, 0, cssW, cssH)

  const n = d.rssi.length
  // scala: fixa 0-60 dBuV (comparabila intre scanuri) sau, daca skin-ul cere
  // (--spectrum-autoscale: 1), de la podeaua de zgomot la cel mai puternic semnal
  let lo = 0, hi = 60, topPad = 0
  if ((css.getPropertyValue('--spectrum-autoscale') || '').trim() === '1') {
    topPad = 12   // varful cel mai inalt nu intra peste marcajele HD
    const sorted = d.rssi.slice().sort((a, b) => a - b)
    lo = Math.max(0, (sorted[Math.floor(n * 0.3)] || 0) - 3)   // podeaua de zgomot ~ percentila 30, putin sub
    hi = Math.max(fmSpecTop(d, sorted[n - 1] || 0), lo + 15)    // minim 15 dB de plaja
  }
  const padB = 12 // loc pentru etichete frecventa
  const plotH = cssH - padB

  const xAt = i => (i / (n - 1)) * cssW
  const yAt = r => plotH - ((Math.max(lo, Math.min(hi, r)) - lo) / (hi - lo)) * (plotH - 2 - topPad)

  // gradient vertical aliniat cu scala RSSI: slab=rosu, mediu=galben, puternic=verde
  const grad = ctx.createLinearGradient(0, plotH, 0, 0)
  grad.addColorStop(0.0,  themeColor('--sig-weak', '#e74c3c'))
  grad.addColorStop(0.45, themeColor('--sig-mid', '#f1c40f'))
  grad.addColorStop(0.75, themeColor('--sig-strong', '#2ecc71'))
  grad.addColorStop(1.0,  themeColor('--sig-strong', '#2ecc71'))

  // umplere sub curba
  ctx.beginPath()
  ctx.moveTo(0, plotH)
  for (let i = 0; i < n; i++) ctx.lineTo(xAt(i), yAt(d.rssi[i]))
  ctx.lineTo(cssW, plotH)
  ctx.closePath()
  ctx.globalAlpha = 0.25
  ctx.fillStyle = grad
  ctx.fill()
  ctx.globalAlpha = 1

  // linia spectrului
  ctx.beginPath()
  for (let i = 0; i < n; i++) {
    const x = xAt(i), y = yAt(d.rssi[i])
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
  }
  ctx.strokeStyle = grad
  ctx.lineWidth = 1.4
  ctx.stroke()

  // etichete frecventa la fiecare 4 MHz
  ctx.fillStyle = muted
  ctx.font = '8px ' + skinFont('--font-display', 'Orbitron, monospace')
  ctx.textAlign = 'center'
  for (let f = Math.ceil(d.start / 4000) * 4000; f <= d.stop; f += 4000) {
    const i = (f - d.start) / d.step
    ctx.fillText((f / 1000).toFixed(0), xAt(i), cssH - 3)
  }

  // marker pe frecventa curenta
  if (fmFreqKHz >= d.start && fmFreqKHz <= d.stop) {
    const i = (fmFreqKHz - d.start) / d.step
    const x = xAt(i)
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 1
    ctx.setLineDash([2, 2])
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, plotH); ctx.stroke()
    ctx.setLineDash([])
  }

  // marcaje HD Radio: frecventele pe care s-a prins HD digital (server: data/hd-stations.json)
  const hdList = (typeof fmHdStations === 'object' && fmHdStations) ? fmHdStations : {}
  const hdCol = themeColor('--accent', accent)
  ctx.font = 'bold 7px ' + skinFont('--font-display', 'Orbitron, monospace')
  ctx.textAlign = 'center'
  for (const k of Object.keys(hdList)) {
    const f = +k
    if (!(f >= d.start && f <= d.stop)) continue
    const i = Math.round((f - d.start) / d.step)
    const x = xAt(i)
    // eticheta fixa, sus de tot (nu urmareste varful)
    const y = 8
    ctx.fillStyle = 'rgba(0,0,0,0.55)'
    ctx.fillRect(x - 7, y - 7, 14, 8)
    ctx.fillStyle = hdCol
    ctx.fillText('HD', x, y)
  }
}

// Spectru cu bare (stil FM-DX): o bara la fiecare pas, 3 nuante ale accentului dupa nivel,
// frecventa scrisa pe cele mai puternice varfuri, linie la frecventa curenta.
// --spectrum-autoscale: 1 -> scala de la podeaua de zgomot la cel mai puternic semnal.
function drawFmSpectrumBars(ctx, d, cssW, cssH, css, accent, muted) {
  const n = d.rssi.length
  const auto = (css.getPropertyValue('--spectrum-autoscale') || '').trim() === '1'
  const fMono = skinFont('--font-mono', 'monospace')
  const marker = (css.getPropertyValue('--spectrum-marker') || '').trim() || '#ff5776'

  // scala
  let lo = 0, hi = 60
  if (auto) {
    const sorted = d.rssi.slice().sort((a, b) => a - b)
    lo = sorted[Math.floor(n * 0.5)] || 0                 // podeaua de zgomot ~ mediana (banda aglomerata)
    hi = Math.max(fmSpecTop(d, sorted[n - 1] || 0), lo + 15)   // minim 15 dB de plaja
  }
  const topPad = 30            // sus: randul HD + randul cu frecventele varfurilor
  const padB = 13              // jos: gradatii
  const plotH = cssH - padB - topPad
  const barW = cssW / n
  // curba usor exponentiala: "iarba" de zgomot ramane jos, varfurile ies in evidenta
  const frac = r => Math.pow(Math.max(0, Math.min(1, (r - lo) / (hi - lo))), auto ? 1.4 : 1)

  ctx.clearRect(0, 0, cssW, cssH)
  const shade = (a, alpha) => {
    // accent in format #rrggbb -> rgba cu transparenta
    const m = /^#?([0-9a-f]{6})$/i.exec(a)
    if (!m) return a
    const v = parseInt(m[1], 16)
    return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${alpha})`
  }
  const light = (a) => {                                  // accent amestecat cu alb
    const m = /^#?([0-9a-f]{6})$/i.exec(a); if (!m) return a
    const v = parseInt(m[1], 16), mix = c => Math.round(c + (255 - c) * 0.55)
    return `rgb(${mix(v >> 16)},${mix((v >> 8) & 255)},${mix(v & 255)})`
  }
  const cDark = shade(accent, 0.35), cMid = accent, cLight = light(accent)

  for (let i = 0; i < n; i++) {
    const f = frac(d.rssi[i])
    const h = Math.max(2, f * plotH)
    const x = i * barW, y = topPad + plotH - h
    const col = f < 0.3 ? cDark : f < 0.6 ? cMid : cLight
    const g = ctx.createLinearGradient(0, y, 0, topPad + plotH)
    g.addColorStop(0, col)
    g.addColorStop(1, shade(accent, 0.12))
    ctx.fillStyle = g
    ctx.fillRect(x, y, barW > 4 ? barW - 1 : barW + 0.5, h)   // bare lipite cand sunt inguste (fara "pieptene")
  }

  // gradatii jos, la fiecare 2 MHz
  ctx.fillStyle = muted
  ctx.font = '10px ' + fMono
  ctx.textAlign = 'center'
  for (let f = Math.ceil(d.start / 2000) * 2000; f <= d.stop; f += 2000) {
    const x = (f - d.start) / d.step * barW + barW / 2
    if (x < 10 || x > cssW - 10) continue      // nu taia gradatiile de la margini
    ctx.fillText((f / 1000).toFixed(0), x, cssH - 2)
  }

  // frecventa pe cele mai puternice varfuri (max 10, distantate)
  const minLvl = lo + (hi - lo) * 0.3
  const peaks = fmScanStations(d, minLvl)
  peaks.sort((a, b) => b.r - a.r)
  const chosen = []
  for (const p of peaks) {
    if (chosen.length >= 10) break
    if (chosen.every(c => Math.abs(c.i - p.i) * barW > 44)) chosen.push(p)
  }
  const hdList = (typeof fmHdStations === 'object' && fmHdStations) ? fmHdStations : {}
  ctx.font = '11px ' + fMono
  for (const p of chosen) {
    const khz = d.start + p.i * d.step
    const x = Math.min(Math.max(p.i * barW + barW / 2, 18), cssW - 18)   // eticheta intreaga si la margini
    ctx.fillStyle = '#ffffffd9'
    ctx.fillText((khz / 1000).toFixed(1), x, 24)
  }

  // marcaje HD Radio (randul de sus)
  ctx.font = 'bold 8px ' + fMono
  for (const k of Object.keys(hdList)) {
    const f = +k
    if (!(f >= d.start && f <= d.stop)) continue
    const x = Math.round((f - d.start) / d.step) * barW + barW / 2
    ctx.fillStyle = shade(accent, 0.18)
    ctx.fillRect(x - 8, 1, 16, 10)
    ctx.fillStyle = accent
    ctx.fillText('HD', x, 9)
  }

  // frecventa curenta
  if (fmFreqKHz >= d.start && fmFreqKHz <= d.stop) {
    const x = (fmFreqKHz - d.start) / d.step * barW + barW / 2
    ctx.strokeStyle = marker
    ctx.lineWidth = 1.5
    ctx.beginPath(); ctx.moveTo(x, topPad - 2); ctx.lineTo(x, topPad + plotH); ctx.stroke()
  }

}

function fmSpectrumClick(ev) {
  if (typeof scanRunning !== 'undefined' && scanRunning) return // nu tuna in timpul scanarii DAB
  if (typeof fmBandscanning !== 'undefined' && fmBandscanning) return // nu tuna in timpul FM bandscan
  const d = fmBandscanData
  const canvas = document.getElementById('fmSpectrum')
  if (!canvas || !d) return
  const rect = canvas.getBoundingClientRect()
  const frac = (ev.clientX - rect.left) / rect.width
  let khz = d.start + frac * (d.stop - d.start)
  khz = Math.round(khz / 100) * 100 // rotunjire la 100 kHz
  tuneFmTo(khz)
  drawFmSpectrum() // muta markerul
}

// Tooltip cu frecventa de sub cursor (mousemove peste spectru)
function fmSpectrumHover(ev) {
  const d = fmBandscanData
  const canvas = document.getElementById('fmSpectrum')
  if (!canvas || !d) return
  let tip = document.getElementById('fmSpectrumTip')
  if (!tip) {
    tip = document.createElement('div')
    tip.id = 'fmSpectrumTip'
    tip.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;background:var(--bg2,#0d1620);border:1px solid var(--accent);color:var(--accent);font-family:monospace;font-size:12px;font-weight:700;padding:3px 8px;border-radius:4px;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.4);transform:translate(-50%,-140%);'
    document.body.appendChild(tip)
  }
  const rect = canvas.getBoundingClientRect()
  const frac = (ev.clientX - rect.left) / rect.width
  let khz = d.start + frac * (d.stop - d.start)
  khz = Math.round(khz / 100) * 100
  const mhz = (khz / 1000).toFixed(1)
  // nivelul (RSSI) din binul corespunzator frecventei
  let level = null
  if (Array.isArray(d.rssi) && d.rssi.length) {
    const step = d.step || ((d.stop - d.start) / (d.rssi.length - 1))
    const idx = Math.round((khz - d.start) / step)
    if (idx >= 0 && idx < d.rssi.length) level = d.rssi[idx]
  }
  const hd = (typeof fmHdStations === 'object' && fmHdStations) ? fmHdStations[String(khz)] : null
  const hdTxt = hd ? ` · HD${hd.progs > 1 ? ' (' + hd.progs + ' prog)' : ''}${hd.name ? ' ' + hd.name : ''}` : ''
  tip.textContent = (level != null ? `${mhz} MHz · ${level} dBµV` : `${mhz} MHz`) + hdTxt
  tip.style.left = ev.clientX + 'px'
  tip.style.top  = ev.clientY + 'px'
  tip.style.display = 'block'
}

function fmSpectrumLeave() {
  const tip = document.getElementById('fmSpectrumTip')
  if (tip) tip.style.display = 'none'
}
