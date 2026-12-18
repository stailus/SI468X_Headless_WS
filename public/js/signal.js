// signal.js — grafic putere semnal (canvas) + actualizare bare CNR/FIC/lock
// Auto-continut: globale canvas/ctx/signalHistory/MAX_POINTS + init resize
// Functii externe: themeColor

const canvas = document.getElementById('signalCanvas')
const ctx = canvas.getContext('2d')
const signalHistory = []
const MAX_POINTS = 200
// Panza are atatea puncte cate are pe ecran (inaltimea vine din CSS: 70 sau 86 px, inmultita cu
// densitatea ecranului). Cu inaltimea fixa de 70 desenul era intins de browser si cifrele ieseau deformate.
let sigW = 0, sigH = 70
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1
  sigW = canvas.offsetWidth
  sigH = canvas.offsetHeight || 70
  canvas.width = Math.round(sigW * dpr)
  canvas.height = Math.round(sigH * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (typeof drawGraph === 'function' && signalHistory.length > 1) drawGraph()
}
resizeCanvas()
window.addEventListener('resize', resizeCanvas)

// Scala verticala se strange singura pe ce se vede in fereastra (minimul si maximul ultimelor puncte),
// ca variatiile mici sa se vada. Marginile stau pe linii de reper intregi (din 1 in 1 dB la plaje mici,
// apoi 2, 5, 10, 20), cu cel putin 3 pasi intre ele: liniile si cifrele raman pe loc cat timp semnalul
// nu iese din ele, iar zgomotul de cateva zecimi nu umple tot graficul.
function signalScale(pts) {
  let lo = Infinity, hi = -Infinity
  for (const v of pts) { if (v < lo) lo = v; if (v > hi) hi = v }
  const dLo = lo, dHi = hi, raw = hi - lo
  const step = raw <= 5 ? 1 : raw <= 12 ? 2 : raw <= 30 ? 5 : raw <= 60 ? 10 : 20
  lo = Math.floor(lo / step) * step
  hi = Math.ceil(hi / step) * step
  while (hi - lo < 3 * step) { if (dLo - lo < hi - dHi) lo -= step; else hi += step }   // pasul in plus, in partea cu mai putin loc
  const want = { lo, hi, step }
  // Scala gasita se tine pe loc cat timp semnalul incape in ea: altfel, la un semnal aflat la mijloc
  // intre doua linii, pasul adaugat sarea cand sus, cand jos, si tot graficul juca. Se schimba doar
  // cand semnalul iese din ea, sau dupa 30 s in care una mai stransa ar fi fost de ajuns.
  const cur = _sigScale, now = Date.now()
  if (cur && dLo >= cur.lo && dHi <= cur.hi) {
    if (cur.hi - cur.lo <= want.hi - want.lo) { _sigLooseSince = 0; return cur }
    if (!_sigLooseSince) _sigLooseSince = now
    if (now - _sigLooseSince < 30000) return cur
  }
  _sigLooseSince = 0
  _sigScale = want
  return want
}
let _sigScale = null, _sigLooseSince = 0

// La alt post (alt canal DAB, alta frecventa FM, alt mod) graficul porneste de la zero: altfel scala ar
// cuprinde si nivelul postului dinainte (ex. 20..60 dupa trecerea de la 25 la 55) pana ies punctele
// vechi din fereastra. Chemata din main.js la mesajele fullState / mode / tune / fmFreq; o reconectare a paginii
// retrimite aceleasi valori si nu sterge nimic.
const _sigStation = { mode: null, ch: null, fm: null, key: null }
function signalGraphStation(what, value) {
  if (what && typeof what === 'object') {            // starea intreaga (fullState): toate odata
    for (const k of ['mode', 'ch', 'fm']) if (what[k] != null) _sigStation[k] = String(what[k])
  } else _sigStation[what] = String(value)
  if (_sigStation.mode == null) return
  const key = _sigStation.mode === 'fm' ? 'fm:' + _sigStation.fm : 'dab:' + _sigStation.ch
  if (key === _sigStation.key) return
  const first = _sigStation.key == null
  _sigStation.key = key
  if (first) return
  signalHistory.length = 0
  _sigScale = null; _sigLooseSince = 0
  ctx.clearRect(0, 0, sigW, sigH)
}

// Linia desenata e netezita: fiecare punct e media lui cu cate doua vecine din fiecare parte, iar
// punctele sunt unite cu curbe. Citirile brute au un zgomot de cateva zecimi de la una la alta, care
// marit pe toata inaltimea arata ca un fierastrau. Cifra de langa titlu ramane cea citita, nenetezita.
function signalSmooth(pts) {
  const out = new Array(pts.length)
  for (let i = 0; i < pts.length; i++) {
    let s = 0, n = 0
    for (let k = Math.max(0, i - 2); k <= Math.min(pts.length - 1, i + 2); k++) { s += pts[k]; n++ }
    out[i] = s / n
  }
  return out
}
function signalPath(pts, X, Y, start) {
  if (start) ctx.moveTo(X(0), Y(pts[0])); else ctx.lineTo(X(0), Y(pts[0]))
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (X(i) + X(i + 1)) / 2, my = (Y(pts[i]) + Y(pts[i + 1])) / 2
    ctx.quadraticCurveTo(X(i), Y(pts[i]), mx, my)
  }
  ctx.lineTo(X(pts.length - 1), Y(pts[pts.length - 1]))
}

function drawGraph() {
  const W = sigW
  const H = sigH
  ctx.clearRect(0, 0, W, H)

  if (signalHistory.length < 2) return

  const pts = signalSmooth(signalHistory.slice(-MAX_POINTS))
  const { lo: min, hi: max, step } = signalScale(pts)
  const L = 30                                   // loc pentru valorile din stanga
  const X = i => L + (i / (pts.length - 1)) * (W - L)
  const PAD = 8                                  // sus si jos, ca liniile de la margini sa incapa cu cifra lor
  const Y = v => PAD + (1 - (v - min) / (max - min)) * (H - 2 * PAD)

  // liniile de reper si valorile lor
  ctx.font = '10px sans-serif'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 1
  for (let g = min; g <= max + 1e-9; g += step) {
    const y = Math.round(Y(g)) + 0.5
    ctx.strokeStyle = 'rgba(128,128,128,0.18)'
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(W, y); ctx.stroke()
    ctx.fillStyle = themeColor('--text-dim', '#8a93a0')
    ctx.globalAlpha = 0.7
    ctx.fillText(String(g), L - 5, y)
    ctx.globalAlpha = 1
  }

  ctx.beginPath()
  ctx.moveTo(L, H)
  signalPath(pts, X, Y, false)
  ctx.lineTo(W, H)
  ctx.closePath()
  const grad = ctx.createLinearGradient(0, 0, 0, H)
  grad.addColorStop(0, 'rgba(0,210,255,0.25)')
  grad.addColorStop(1, 'rgba(0,210,255,0)')
  ctx.fillStyle = grad
  ctx.fill()

  ctx.beginPath()
  signalPath(pts, X, Y, true)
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
  // CNR si SNR pot fi negative la semnal slab (sub zgomot): bara porneste de la o valoare
  // negativa, ca sa se vada si atunci; rosu sub 0, galben sub pragul dat (CNR 5 dB)
  setBar('cnr', isLocked ? normalize(data.CNR, -10, 40) : 0)
  setBarZone('cnr', isLocked ? parseFloat(data.CNR) : NaN, 5)
  setBar('fic', normalize(data.FIC,  0, 100))
  // SNR: estimarea digitala DAB (AN649: unsigned 0-20 dB). Fara lock, chipul nu
  // are semnal de masurat -> valoarea 0 e "N/A", nu o masuratoare reala. Afisam "-".
  if (data.SNR !== undefined) {
    setBar('snr', isLocked ? normalize(data.SNR, -20, 20) : 0)
    setBarZone('snr', isLocked ? parseFloat(data.SNR) : NaN, 0)
  }

  const cnr = parseFloat(data.CNR)
  const fic = parseFloat(data.FIC)
  const snr = parseFloat(data.SNR)
  const cnrEl = document.getElementById('cnrVal')
  if (cnrEl) cnrEl.textContent = (isLocked && !isNaN(cnr)) ? (cnr.toFixed(0) + ' dB') : '-'
  if (!isNaN(fic)) document.getElementById('ficVal').textContent = fic.toFixed(0) + '%'
  const snrEl = document.getElementById('snrVal')
  // SNR valid cu lock (AN649: 0-20 dB). Fara lock -> "-" (nemasurat)
  if (snrEl) snrEl.textContent = (isLocked && !isNaN(snr)) ? (snr.toFixed(0) + ' dB') : '-'

  updateFibErrors(data, isLocked)

  // CU decodate = marimea sub-canalului ascultat (in timpul SPI se aduna si cel de date -> nu actualizam)
  const cu = parseInt(data.CU)
  if (isLocked && cu > 0 && !(typeof epgGrabbing !== 'undefined' && epgGrabbing)) {
    window._lastCu = cu
    const cuEl = document.getElementById('svcCuVal')
    if (cuEl && typeof cuText === 'function') cuEl.textContent = cuText(cu)
  }

  const lockEl    = document.getElementById('lock')
  const lockLabel = document.getElementById('lockLabel')
  if (lockEl)    lockEl.classList.toggle('locked', isLocked)
  if (lockLabel) lockLabel.textContent = isLocked ? t('locked') : t('no_lock')
}

function setBarZone(id, v, warnBelow) {
  const el = document.getElementById(id)
  if (!el) return
  el.style.background = isNaN(v) ? '' : v < 0 ? 'var(--sig-weak, #e74c3c)' : v < warnBelow ? 'var(--sig-mid, #f1c40f)' : ''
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

// ===== FIC ERRORS =====
// FIBERR = FIB-uri cu erori cumulate de la acord. Rata = diferenta pe ultimele ~5 s;
// istoricul = erori noi pe fiecare secunda, ultimele 30 s. Contor scazut = acord nou -> reset.
const FIB_HIST_LEN = 30
let fibWin = [], fibHist = [], fibSec = null, fibSecBase = null
function fibReset() { fibWin = []; fibHist = []; fibSec = null; fibSecBase = null }
function updateFibErrors(data, isLocked) {
  const row = document.getElementById('fibErrRow')
  const valEl = document.getElementById('fibErrVal')
  const spark = document.getElementById('fibSpark')
  if (!row || !valEl || !spark) return
  const total = parseInt(data.FIBERR)
  if (!isLocked || isNaN(total)) {
    fibReset(); valEl.textContent = '-'; valEl.className = 'sig-value'; spark.innerHTML = ''; row.title = ''
    return
  }
  const now = Date.now()
  if (fibWin.length && total < fibWin[fibWin.length - 1].v) fibReset()
  fibWin.push({ t: now, v: total })
  while (fibWin.length > 2 && now - fibWin[0].t > 5000) fibWin.shift()

  // galeti de 1 s pentru istoric
  const sec = Math.floor(now / 1000)
  if (fibSec === null) { fibSec = sec; fibSecBase = total }
  while (fibSec < sec) {
    fibHist.push(Math.max(0, total - fibSecBase)); fibSecBase = total; fibSec++
    if (fibHist.length > FIB_HIST_LEN) fibHist.shift()
    if (sec - fibSec > FIB_HIST_LEN) { fibSec = sec; break }
  }

  const dt = (now - fibWin[0].t) / 1000
  const rate = dt >= 1 ? (total - fibWin[0].v) / dt : 0
  valEl.textContent = rate.toFixed(1) + '/s'
  valEl.className = 'sig-value ' + (rate === 0 ? 'ok' : rate < 3 ? 'warn' : 'bad')
  row.title = `FIC errors: ${total} since tune`

  const max = Math.max(5, ...fibHist)
  const bars = Array(FIB_HIST_LEN - fibHist.length).fill(0).concat(fibHist)
  spark.innerHTML = bars.map(n => `<i class="${n === 0 ? '' : n < 3 ? 'e1' : 'e2'}" style="height:${n ? Math.max(15, n / max * 100) : 8}%"></i>`).join('')
}
