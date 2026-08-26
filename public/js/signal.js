// signal.js — grafic putere semnal (canvas) + actualizare bare CNR/FIC/lock
// Auto-continut: globale canvas/ctx/signalHistory/MAX_POINTS + init resize
// Functii externe: themeColor

const canvas = document.getElementById('signalCanvas')
const ctx = canvas.getContext('2d')
const signalHistory = []
const MAX_POINTS = 200
function resizeCanvas() {
  canvas.width = canvas.offsetWidth
  canvas.height = 70
}
resizeCanvas()
window.addEventListener('resize', resizeCanvas)

function drawGraph() {
  const W = canvas.width
  const H = canvas.height
  ctx.clearRect(0, 0, W, H)

  if (signalHistory.length < 2) return

  const min = 0, max = 80
  const pts = signalHistory.slice(-MAX_POINTS)

  ctx.beginPath()
  ctx.moveTo(0, H)
  pts.forEach((v, i) => {
    const x = (i / (pts.length - 1)) * W
    const y = H - ((v - min) / (max - min)) * H
    i === 0 ? ctx.lineTo(x, y) : ctx.lineTo(x, y)
  })
  ctx.lineTo(W, H)
  ctx.closePath()
  const grad = ctx.createLinearGradient(0, 0, 0, H)
  grad.addColorStop(0, 'rgba(0,210,255,0.25)')
  grad.addColorStop(1, 'rgba(0,210,255,0)')
  ctx.fillStyle = grad
  ctx.fill()

  ctx.beginPath()
  pts.forEach((v, i) => {
    const x = (i / (pts.length - 1)) * W
    const y = H - ((v - min) / (max - min)) * H
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
  })
  ctx.strokeStyle = themeColor('--accent', '#00d2ff')
  ctx.lineWidth = 1.5
  ctx.stroke()
}

function updateSignal(data) {
  const sig = parseFloat(data.SIGNAL)
  if (!isNaN(sig)) {
    signalHistory.push(sig)
    if (signalHistory.length > MAX_POINTS * 2) signalHistory.splice(0, MAX_POINTS)
    document.getElementById('signalBig').innerHTML = sig.toFixed(1) + '<span>dBuV</span>'
  }

  const isLocked  = data.LOCK === '1' || data.LOCK === 1

  // CNR: carrier-to-noise DAB (AN649: 0-54 dB). Ca SNR, fara lock nu e masurat -> "-".
  setBar('cnr', isLocked ? normalize(data.CNR, 0, 54) : 0)
  setBar('fic', normalize(data.FIC,  0, 100))
  // SNR: estimarea digitala DAB (AN649: unsigned 0-20 dB). Fara lock, chipul nu
  // are semnal de masurat -> valoarea 0 e "N/A", nu o masuratoare reala. Afisam "-".
  if (data.SNR !== undefined) setBar('snr', isLocked ? normalize(data.SNR, 0, 20) : 0)

  const cnr = parseFloat(data.CNR)
  const fic = parseFloat(data.FIC)
  const snr = parseFloat(data.SNR)
  const cnrEl = document.getElementById('cnrVal')
  if (cnrEl) cnrEl.textContent = (isLocked && !isNaN(cnr)) ? (cnr.toFixed(0) + ' dB') : '-'
  if (!isNaN(fic)) document.getElementById('ficVal').textContent = fic.toFixed(0) + '%'
  const snrEl = document.getElementById('snrVal')
  // SNR valid cu lock (AN649: 0-20 dB). Fara lock -> "-" (nemasurat)
  if (snrEl) snrEl.textContent = (isLocked && !isNaN(snr)) ? (snr.toFixed(0) + ' dB') : '-'

  const lockEl    = document.getElementById('lock')
  const lockLabel = document.getElementById('lockLabel')
  if (lockEl)    lockEl.classList.toggle('locked', isLocked)
  if (lockLabel) lockLabel.textContent = isLocked ? 'Locked' : 'No Lock'
}

function setBar(id, value) {
  const el = document.getElementById(id)
  if (el) el.style.width = value + '%'
}

function normalize(val, min, max) {
  val = parseFloat(val)
  if (isNaN(val)) return 0
  return Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100))
}
