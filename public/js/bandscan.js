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
    scanCtx.font = '12px Share Tech Mono'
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

function fmBandscan() {
  setFmBandscanBusy(true)
  wsSend({ type: 'startFmBandscan' })
}

function setFmBandscanBusy(busy) {
  const btn = document.getElementById('fmBandscanBtn')
  if (btn) {
    // in timpul EPG grab butonul ramane blocat cu textul corect
    if (epgGrabbing) { btn.disabled = true; btn.textContent = 'EPG Grab in progress...'; return }
    btn.disabled = busy
    btn.textContent = busy ? 'Scanning…' : 'Scan'
  }
  const st = document.getElementById('fmBandscanStatus')
  if (st && busy) st.textContent = 'Scanning band…'
}

function drawFmSpectrum() {
  const d = fmBandscanData
  const canvas = document.getElementById('fmSpectrum')
  if (!canvas || !d || !Array.isArray(d.rssi) || d.rssi.length < 2) return

  const dpr = window.devicePixelRatio || 1
  const cssW = canvas.clientWidth || canvas.parentElement.clientWidth || 0
  if (cssW < 50) return // panou ascuns (mod DAB) — se redeseneaza la setMode('fm')
  const cssH = 80
  canvas.width = Math.round(cssW * dpr)
  canvas.height = Math.round(cssH * dpr)
  const ctx = canvas.getContext('2d')
  ctx.scale(dpr, dpr)

  // status: numar de varfuri (statii probabile)
  const st = document.getElementById('fmBandscanStatus')
  if (st) {
    let peaks = 0
    for (let i = 1; i < d.rssi.length - 1; i++) {
      if (d.rssi[i] >= 22 && d.rssi[i] >= d.rssi[i - 1] && d.rssi[i] > d.rssi[i + 1]) peaks++
    }
    st.textContent = `${peaks} found`
  }

  const css = getComputedStyle(document.documentElement)
  const accent = (css.getPropertyValue('--accent') || '#00d2ff').trim()
  const muted  = (css.getPropertyValue('--muted')  || '#8aa1b5').trim()

  ctx.clearRect(0, 0, cssW, cssH)

  const n = d.rssi.length
  const maxR = 60 // scala fixa 0-60 dBuV, comparabila intre scanuri
  const padB = 12 // loc pentru etichete frecventa
  const plotH = cssH - padB

  const xAt = i => (i / (n - 1)) * cssW
  const yAt = r => plotH - (Math.max(0, Math.min(maxR, r)) / maxR) * (plotH - 2)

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
  ctx.font = '8px Orbitron, monospace'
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
  tip.textContent = level != null ? `${mhz} MHz · ${level} dBµV` : `${mhz} MHz`
  tip.style.left = ev.clientX + 'px'
  tip.style.top  = ev.clientY + 'px'
  tip.style.display = 'block'
}

function fmSpectrumLeave() {
  const tip = document.getElementById('fmSpectrumTip')
  if (tip) tip.style.display = 'none'
}
