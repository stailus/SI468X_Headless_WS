// dabwatch.js — scanare continua DAB (pagina /setup/dabscan)
//
// Repeta scanul complet (lock + ensemble, ca scanul normal: scanner.scanChannel) pe un
// interval de canale ales, la nesfarsit, pana la Stop. Cat ruleaza, tunerul e ocupat
// (state.scanning = true): pagina principala nu poate acorda, sunetul se opreste.
//
// Pastreaza:
//   - ultimele MAX_SWEEPS treceri in memorie (waterfall + export CSV)
//   - jurnalul de ensemble-uri vazute (canal + EId): prima/ultima data, de cate ori,
//     nivel si CNR maxim — salvat in data/dabwatch.json (ramane si dupa restart)

const fs = require('fs')
const path = require('path')
const { state, DAB_CHANNELS } = require('./state')
const { info, warn } = require('./logger')

const FILE = path.resolve('./data/dabwatch.json')
const MAX_SWEEPS = 300

let watch = null          // { running, cfg, sweepNo, cur, startedAt, sweepStart, lastSweepMs, origTune }
let sweeps = []           // [{ t, from, lv:[dBuV*10], lk:[0/1] }]
let lastByCh = {}         // ch -> ultimul rezultat
let log = {}              // "ch|eid" -> intrare jurnal
let cfg = { from: 0, to: 37, pause: 5, lockWait: 4, altAnt: false }
let lastError = ''

// Starea pentru pagina principala (perdeaua "Automatic band scan running"):
// in state (ajunge in fullState la conectare) + mesaj 'dabWatch' la fiecare schimbare
state.dabWatch = { running: false }
function publish() {
  state.dabWatch = watch && watch.running
    ? { running: true, cur: watch.cur != null ? DAB_CHANNELS[watch.cur].name : null, sweepNo: watch.sweepNo,
        from: DAB_CHANNELS[cfg.from].name, to: DAB_CHANNELS[cfg.to].name }
    : { running: false }
  try { require('./websocket').broadcast({ type: 'dabWatch', data: state.dabWatch }) } catch (e) {}
}

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    if (d.log && typeof d.log === 'object') log = d.log
    if (d.cfg) cfg = { ...cfg, ...d.cfg }
  } catch (e) {}
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify({ cfg, log }))
  } catch (e) { warn(`dabwatch save: ${e.message}`) }
}
load()

const sleep = ms => new Promise(r => setTimeout(r, ms))

// Comutatorul de antene din config (setup): { enabled, names }
function antInfo() {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(__dirname, '../config.json'), 'utf8')).antenna || {}
    return { enabled: a.enabled === true, names: Array.isArray(a.names) && a.names.length >= 2 ? a.names : ['ANT 1', 'ANT 2'] }
  } catch (e) { return { enabled: false, names: ['ANT 1', 'ANT 2'] } }
}
function setAnt(port, ant) {
  if (!port || !port.isOpen) return
  port.write(`Z=${ant}\n`)
  state.antenna = ant
  try { require('./websocket').broadcast({ type: 'antenna', data: ant }) } catch (e) {}
}

function busyReason() {
  if (state.mode !== 'dab') return 'The receiver is in FM mode. Switch to DAB first.'
  const scanner = require('./scanner')
  if (scanner.isScanning()) return 'A scan is already running.'
  if (state.fmBandscanning) return 'An FM band scan is running.'
  try { if (require('./websocket').epgBusy()) return 'An EPG grab is running.' } catch (e) {}
  return ''
}

async function run() {
  const scanner = require('./scanner')
  const { broadcast } = require('./websocket')
  const { getPort } = require('./serial')
  const port = getPort()
  info(`DAB continuous scan started: ${DAB_CHANNELS[cfg.from].name}-${DAB_CHANNELS[cfg.to].name}, lock wait ${cfg.lockWait}s, pause ${cfg.pause}s${cfg.altAnt ? ', alternating antennas' : ''}`)

  while (watch.running && scanner.isScanning()) {
    watch.sweepNo++
    // antene alternate: A la trecerile impare, B la cele pare
    if (cfg.altAnt) {
      watch.ant = (watch.sweepNo - 1) % 2
      setAnt(port, watch.ant)
      await sleep(300)
    }
    watch.sweepStart = Date.now()
    const lv = [], lk = []
    for (let ch = cfg.from; ch <= cfg.to; ch++) {
      if (!watch.running || !scanner.isScanning()) break
      watch.cur = ch
      publish()
      let r
      try { r = await scanner.scanChannel(ch, cfg.lockWait * 1000) } catch (e) { lastError = e.message; break }
      const now = Date.now()
      lv.push(Math.round((r.signal || 0) * 10))
      lk.push(r.lock ? 1 : 0)
      const ant = cfg.altAnt ? watch.ant : null
      lastByCh[ch] = { t: now, signal: r.signal, lock: r.lock, cnr: r.cnr, fic: r.fic,
                       eid: r.ensembleId, ens: r.ensemble, svc: r.services.length, ant }
      if (r.lock && r.ensembleId) {
        // cu antene alternate, fiecare antena are randul ei in jurnal
        const key = ant === null ? `${ch}|${r.ensembleId}` : `${ch}|${r.ensembleId}|${ant}`
        const e = log[key] || (log[key] = { ch, chName: DAB_CHANNELS[ch].name, eid: r.ensembleId, ant,
                                           ens: '', first: now, last: now, seen: 0, maxSig: -99, maxCnr: null })
        if (!e.seen) info(`DAB continuous scan: new ensemble ${e.eid} ${r.ensemble || ''} on ${e.chName}`)
        e.last = now
        e.seen++
        if (r.ensemble) e.ens = r.ensemble
        if (r.signal > e.maxSig) e.maxSig = r.signal
        if (r.cnr != null && (e.maxCnr == null || r.cnr > e.maxCnr)) e.maxCnr = r.cnr
      }
    }
    if (lv.length) {
      sweeps.push({ t: watch.sweepStart, from: cfg.from, lv, lk, ant: cfg.altAnt ? watch.ant : null })
      if (sweeps.length > MAX_SWEEPS) sweeps.shift()
      watch.lastSweepMs = Date.now() - watch.sweepStart
      save()
    }
    // pauza intre treceri (oprirea o intrerupe)
    const until = Date.now() + cfg.pause * 1000
    watch.cur = null
    publish()
    while (watch.running && scanner.isScanning() && Date.now() < until) await sleep(250)
  }

  // revenim pe canalul de dinainte
  if (watch.origTune !== null && watch.origTune !== undefined && port && port.isOpen) {
    port.write(`TUNE=${watch.origTune}\n`)
    state.tune = String(watch.origTune)
    broadcast({ type: 'tune', data: state.tune })
  }
  // revenim pe antena de dinainte
  if (cfg.altAnt && watch.origAnt != null) setAnt(port, watch.origAnt)
  scanner.setScanning(false)
  info(`DAB continuous scan stopped after ${watch.sweepNo} sweep(s)`)
  watch.running = false
  watch.cur = null
  publish()
}

function start(body) {
  if (watch && watch.running) return 'Already running.'
  const why = busyReason()
  if (why) return why
  const { getPort } = require('./serial')
  const p = getPort()
  if (!p || !p.isOpen) return 'The serial port is not open.'
  const from = parseInt(body.from), to = parseInt(body.to)
  const pause = Math.max(0, Math.min(3600, parseInt(body.pause) || 0))
  // cat asteapta lock-ul pe fiecare canal (dupa cele 400 ms de asezare): 2-15 s
  const lockWait = Math.max(2, Math.min(15, parseFloat(body.lockWait) || 4))
  if (isNaN(from) || isNaN(to) || from < 0 || to > 37 || from > to) return 'Invalid channel range.'
  // alt interval decat inainte -> waterfall-ul vechi nu se mai potriveste
  const altAnt = body.altAnt === true && antInfo().enabled
  if (from !== cfg.from || to !== cfg.to || altAnt !== !!cfg.altAnt) { sweeps = []; lastByCh = {} }
  cfg = { from, to, pause, lockWait, altAnt }
  save()
  lastError = ''
  require('./scanner').setScanning(true)
  state.signal = {}
  watch = { running: true, sweepNo: 0, cur: null, startedAt: Date.now(), sweepStart: 0,
            lastSweepMs: 0, origTune: state.tune, origAnt: state.antenna, ant: null }
  publish()
  run().catch(e => {
    lastError = e.message
    warn(`DAB continuous scan: ${e.message}`)
    try { require('./scanner').setScanning(false) } catch (_) {}
    if (watch) { watch.running = false; watch.cur = null }
    publish()
  })
  return ''
}

function stop() { if (watch) watch.running = false }

function status() {
  const chans = []
  for (let ch = cfg.from; ch <= cfg.to; ch++) chans.push(DAB_CHANNELS[ch].name)
  return {
    running: !!(watch && watch.running),
    cfg, chans, error: lastError,
    sweepNo: watch ? watch.sweepNo : 0,
    cur: watch && watch.cur != null ? DAB_CHANNELS[watch.cur].name : null,
    startedAt: watch ? watch.startedAt : null,
    lastSweepMs: watch ? watch.lastSweepMs : 0,
    sweeps: sweeps.slice(-120),
    last: lastByCh,
    log: Object.values(log).sort((a, b) => b.last - a.last),
    busy: watch && watch.running ? '' : busyReason(),
    antEnabled: antInfo().enabled,
    antNames: antInfo().names,
    ant: watch && watch.running && cfg.altAnt ? watch.ant : null,
  }
}

function csv(rows) {
  return rows.map(r => r.map(v => {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }).join(',')).join('\n') + '\n'
}

// Tema (culoarea de accent) din config, ca la /setup
function uiTheme() {
  try {
    const t = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../config.json'), 'utf8')).ui?.theme
    return /^[a-z0-9_-]+$/i.test(t || '') ? t : 'cyan'
  } catch (e) { return 'cyan' }
}

function registerDabWatch(app, requireAuth, express) {
  app.get('/setup/dabscan', requireAuth, (req, res) => res.type('html').send(PAGE.replace('__UI_THEME__', uiTheme())))
  app.get('/setup/dabscan/status', requireAuth, (req, res) => res.json(status()))
  app.post('/setup/dabscan/start', requireAuth, express.json(), (req, res) => {
    const err = start(req.body || {})
    if (err) return res.status(400).json({ error: err })
    res.json({ ok: true })
  })
  app.post('/setup/dabscan/stop', requireAuth, (req, res) => { stop(); res.json({ ok: true }) })
  app.post('/setup/dabscan/clear', requireAuth, (req, res) => {
    log = {}; save(); res.json({ ok: true })
  })
  app.get('/setup/dabscan/log.csv', requireAuth, (req, res) => {
    const iso = t => t ? new Date(t).toISOString() : ''
    const names = antInfo().names
    const rows = [['channel', 'eid', 'ensemble', 'antenna', 'first_seen', 'last_seen', 'times_seen', 'max_signal_dBuV', 'max_cnr_dB']]
    for (const e of Object.values(log).sort((a, b) => a.ch - b.ch))
      rows.push([e.chName, e.eid, e.ens, e.ant != null ? names[e.ant] : '', iso(e.first), iso(e.last), e.seen, e.maxSig, e.maxCnr])
    res.type('text/csv').attachment('dab-ensembles.csv').send(csv(rows))
  })
  app.get('/setup/dabscan/sweeps.csv', requireAuth, (req, res) => {
    const names = antInfo().names
    const rows = [['time', 'antenna', 'channel', 'signal_dBuV', 'lock']]
    for (const s of sweeps)
      s.lv.forEach((v, i) => rows.push([new Date(s.t).toISOString(), s.ant != null ? names[s.ant] : '', DAB_CHANNELS[s.from + i].name, (v / 10).toFixed(1), s.lk[i]]))
    res.type('text/csv').attachment('dab-sweeps.csv').send(csv(rows))
  })
}

const OPTS = DAB_CHANNELS.map(c => `<option value="${c.ch}">${c.name} (${c.freq.toFixed(3)})</option>`).join('')

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DAB continuous scan</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<script src="/js/themes.js"></script>
<script>
  // aceeasi culoare ca /setup: tema aleasa in browser, altfel cea din config
  let _t = null
  try { _t = localStorage.getItem('ui_theme') } catch (e) {}
  applyThemeVarsOnly(_t || '__UI_THEME__')
</script>
<style>
  :root { --bg:#080e14; --panel:#0d1821; --line:#1a2d42; --text:#c8dce8; --dim:#8aa0b4; --accent:#00d2ff; --acc:var(--accent); --ok:#3ecf8e; --bad:#ff6b6b; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  main { max-width:1200px; margin:0 auto; padding:24px 16px 48px; }
  h1 { font-size:20px; margin:0 0 4px; }
  h2 { font-size:15px; margin:0 0 10px; color:var(--acc); font-weight:600; }
  p { margin:0 0 10px; color:var(--dim); }
  .panel { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:16px; margin-top:16px; }
  button { background:var(--acc); color:#111; border:0; border-radius:6px; padding:9px 16px; font:inherit; font-weight:600; cursor:pointer; }
  button:disabled { opacity:.45; cursor:default; }
  button#toggle { min-width:84px; color:#fff; }
  button#toggle.go { background:#1f9d55; }
  button#toggle.halt { background:#d64545; }
  button.ghost, a.ghost { background:transparent; color:var(--dim); border:1px solid var(--line); font-weight:400; padding:4px 10px; border-radius:6px; text-decoration:none; }
  .row { display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
  select, input { background:#0b1118; color:var(--text); border:1px solid var(--line); border-radius:6px; padding:5px 8px; font:inherit; }
  .scroll { overflow-x:auto; }
  table { border-collapse:collapse; width:100%; min-width:640px; }
  th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; font-variant-numeric:tabular-nums; }
  th { color:var(--dim); font-weight:500; font-size:12px; }
  td.n, th.n { text-align:right; }
  tr.now td { color:var(--ok); }
  .dim { color:var(--dim); } .err { color:var(--bad); margin-top:8px; }
  a { color:var(--acc); }
  #wf { width:100%; display:block; image-rendering:pixelated; background:#06090d; border:1px solid var(--line); border-radius:4px; }
  .axis { display:grid; font-size:11px; color:var(--dim); margin-top:4px; }
  .axis span { text-align:center; overflow:hidden; }
  .legend { display:flex; align-items:center; gap:8px; font-size:12px; color:var(--dim); margin-top:8px; }
  .legend i { display:inline-block; width:160px; height:10px; border-radius:3px; }
  .bars { display:grid; gap:2px; align-items:end; height:110px; margin-top:12px; }
  .bars div { background:#2a3a4c; border-radius:2px 2px 0 0; position:relative; min-height:2px; }
  .bars div.lk { background:var(--ok); }
  .antTag { display:inline-block; width:10px; height:10px; border-radius:2px; vertical-align:middle; margin:0 4px 0 8px; }
</style></head><body><main>
<h1>DAB continuous scan</h1>
<p>Scans the selected channel range again and again (full scan: lock, ensemble ID and name), until you press Stop. Audio stops while it runs and the main page cannot tune. <a href="/setup">Back to setup</a></p>

<div class="panel">
  <h2>Range</h2>
  <div class="row">
    <label class="dim">from <select id="from">${OPTS}</select></label>
    <label class="dim">to <select id="to">${OPTS}</select></label>
    <label class="dim" title="How long to wait for lock on each channel. Longer = weak multiplexes are not missed, but each sweep takes longer.">lock wait (s) <input id="lockWait" size="3" value="4" style="width:48px"></label>
    <label class="dim">pause between sweeps (s) <input id="pause" size="4" value="5" style="width:56px"></label>
    <label class="dim" id="altWrap" style="display:none" title="Each sweep switches the antenna: A, B, A, B... The ensembles list then has one row per antenna, so you can compare them."><input type="checkbox" id="altAnt"> <span id="altLbl">alternate antennas</span></label>
    <button id="toggle" class="go">Start</button>
  </div>
  <p id="stat" style="margin:12px 0 0"></p>
  <div id="err" class="err"></div>
</div>

<div class="panel">
  <h2>Waterfall</h2>
  <p>One row per sweep, newest on top. Colour = signal level; a white mark = locked ensemble.<span id="antLegend"></span></p>
  <canvas id="wf" height="240"></canvas>
  <div class="axis" id="axis"></div>
  <div class="legend">0 dB&micro;V <i style="background:linear-gradient(90deg,#06090d,#1d3b6e,#2f7fbf,#3ecf8e,#f5c518,#ff6b6b)"></i> 60+ dB&micro;V</div>
  <div class="bars" id="bars"></div>
  <div class="axis" id="axis2"></div>
</div>

<div class="panel">
  <h2>Ensembles seen</h2>
  <div class="row" style="margin-bottom:8px">
    <a class="ghost" href="/setup/dabscan/log.csv">Export CSV</a>
    <a class="ghost" href="/setup/dabscan/sweeps.csv">Export sweeps CSV</a>
    <button class="ghost" id="clear">Clear list</button>
    <span class="dim">Green = locked in the last sweep.</span>
  </div>
  <div class="scroll"><table>
    <thead><tr><th>Channel</th><th>EId</th><th>Ensemble</th><th class="antCol">Antenna</th><th>First seen</th><th>Last seen</th><th class="n">Times</th><th class="n">Max signal</th><th class="n">Max CNR</th></tr></thead>
    <tbody id="rows"></tbody>
  </table></div>
</div>
</main>
<script>
const $ = id => document.getElementById(id)
let inited = false
function fmtT(t) {
  if (!t) return ''
  const d = new Date(t), now = new Date()
  const time = d.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit', second:'2-digit' })
  return d.toDateString() === now.toDateString() ? time : d.toLocaleDateString() + ' ' + time
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c])) }
// 0..60 dBuV -> culoare
const ANT_COL = ['#00d2ff', '#ff9f1c']
const STOPS = [[0,[6,9,13]],[12,[29,59,110]],[24,[47,127,191]],[36,[62,207,142]],[48,[245,197,24]],[60,[255,107,107]]]
function color(db) {
  if (db <= STOPS[0][0]) return STOPS[0][1]
  for (let i = 1; i < STOPS.length; i++) {
    if (db <= STOPS[i][0]) {
      const [a, ca] = STOPS[i-1], [b, cb] = STOPS[i], k = (db - a) / (b - a)
      return ca.map((v, j) => Math.round(v + (cb[j] - v) * k))
    }
  }
  return STOPS[STOPS.length - 1][1]
}
function drawWf(s) {
  const cv = $('wf'), n = s.chans.length || 1
  const w = cv.clientWidth || 800
  cv.width = w
  const rows = s.sweeps.slice().reverse(), rh = Math.max(2, Math.min(12, Math.floor(cv.height / Math.max(rows.length, 1))))
  const ctx = cv.getContext('2d')
  ctx.fillStyle = '#06090d'; ctx.fillRect(0, 0, cv.width, cv.height)
  const alt = rows.some(r => r.ant != null)
  const off = alt ? 6 : 0                     // dunga de antena in stanga (A / B)
  const cw = (w - off) / n
  rows.forEach((sw, y) => {
    if (y * rh >= cv.height) return
    if (alt && sw.ant != null) { ctx.fillStyle = ANT_COL[sw.ant]; ctx.fillRect(0, y * rh, off - 2, rh) }
    sw.lv.forEach((v, i) => {
      const x = off + (sw.from - s.cfg.from + i) * cw
      const [r, g, b] = color(v / 10)
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')'
      ctx.fillRect(Math.floor(x), y * rh, Math.ceil(cw) - 1, rh - (rh > 3 ? 1 : 0))
      if (sw.lk[i]) { ctx.fillStyle = '#fff'; ctx.fillRect(Math.floor(x + cw / 2) - 1, y * rh + Math.max(0, rh / 2 - 1), 2, Math.min(2, rh)) }
    })
  })
  const cols = 'repeat(' + n + ', 1fr)'
  $('axis').style.gridTemplateColumns = cols
  $('axis2').style.gridTemplateColumns = cols
  $('bars').style.gridTemplateColumns = cols
  const every = Math.max(1, Math.ceil(n * 30 / w))   // etichete rare pe ecran ingust
  const lab = s.chans.map((c, i) => '<span>' + (i % every ? '' : c) + '</span>').join('')
  $('axis').innerHTML = lab
  $('axis2').innerHTML = lab
  // ultima valoare per canal
  let bars = ''
  for (let i = 0; i < n; i++) {
    const r = s.last[s.cfg.from + i]
    const db = r ? r.signal : 0
    const h = Math.max(2, Math.min(100, db / 60 * 100))
    const tip = s.chans[i] + (r && r.ant != null ? ' (' + s.antNames[r.ant] + ')' : '') + ': ' + (r ? db.toFixed(1) + ' dBuV' + (r.lock ? ' · ' + (r.ens || r.eid || 'lock') + (r.cnr != null ? ' · CNR ' + r.cnr + ' dB' : '') : ' · no lock') : 'not scanned yet')
    bars += '<div class="' + (r && r.lock ? 'lk' : '') + '" style="height:' + h + '%" title="' + esc(tip) + '"></div>'
  }
  $('bars').innerHTML = bars
}
async function refresh() {
  let s
  try { s = await (await fetch('/setup/dabscan/status')).json() } catch (e) { return }
  if (!inited) {
    $('from').value = s.cfg.from; $('to').value = s.cfg.to; $('pause').value = s.cfg.pause; $('lockWait').value = s.cfg.lockWait || 4
    $('altAnt').checked = !!s.cfg.altAnt
    inited = true
  }
  // un singur buton: Start (verde) / Stop (rosu)
  const tg = $('toggle')
  tg.dataset.running = s.running ? '1' : ''
  tg.textContent = s.running ? 'Stop' : 'Start'
  tg.className = s.running ? 'halt' : 'go'
  tg.disabled = !s.running && !!s.busy
  for (const id of ['from', 'to', 'pause', 'lockWait', 'altAnt']) $(id).disabled = s.running
  // antene alternate: doar daca e activat comutatorul de antene in setup
  $('altWrap').style.display = s.antEnabled ? '' : 'none'
  $('altLbl').textContent = 'alternate antennas (' + s.antNames[0] + ' / ' + s.antNames[1] + ')'
  const altUsed = s.sweeps.some(w => w.ant != null) || s.log.some(e => e.ant != null)
  $('antLegend').innerHTML = altUsed ? ' Left stripe = antenna:<i class="antTag" style="background:' + ANT_COL[0] + '"></i>' + esc(s.antNames[0]) +
    '<i class="antTag" style="background:' + ANT_COL[1] + '"></i>' + esc(s.antNames[1]) : ''
  document.querySelectorAll('.antCol').forEach(el => el.style.display = altUsed ? '' : 'none')
  let st
  if (s.running) {
    st = 'Running · sweep ' + s.sweepNo + (s.ant != null ? ' · ' + s.antNames[s.ant] : '') + (s.cur ? ' · now on ' + s.cur : ' · pause') +
         (s.lastSweepMs ? ' · last sweep ' + Math.round(s.lastSweepMs / 1000) + ' s' : '') +
         ' · started ' + fmtT(s.startedAt)
  } else {
    st = s.busy ? s.busy : 'Stopped.'
  }
  $('stat').textContent = st
  $('err').textContent = s.error || ''
  drawWf(s)
  const lastSweep = s.sweeps.length ? s.sweeps[s.sweeps.length - 1].t : 0
  $('rows').innerHTML = s.log.map(e => {
    const now = e.last >= lastSweep && lastSweep > 0
    const antTd = '<td class="antCol"' + (altUsed ? '' : ' style="display:none"') + '>' + (e.ant != null ? '<i class="antTag" style="margin-left:0;background:' + ANT_COL[e.ant] + '"></i>' + esc(s.antNames[e.ant]) : '') + '</td>'
    return '<tr class="' + (now ? 'now' : '') + '"><td>' + esc(e.chName) + '</td><td>' + esc(e.eid) + '</td><td>' + esc(e.ens) +
      '</td>' + antTd + '<td>' + fmtT(e.first) + '</td><td>' + fmtT(e.last) + '</td><td class="n">' + e.seen +
      '</td><td class="n">' + (e.maxSig != null ? Number(e.maxSig).toFixed(1) : '') + '</td><td class="n">' + (e.maxCnr != null ? e.maxCnr : '') + '</td></tr>'
  }).join('') || '<tr><td colspan="9" class="dim">Nothing yet.</td></tr>'
}
$('toggle').onclick = async () => {
  const tg = $('toggle')
  tg.disabled = true
  if (tg.dataset.running) { await fetch('/setup/dabscan/stop', { method:'POST' }); refresh(); return }
  $('err').textContent = ''
  const body = { from: $('from').value, to: $('to').value, pause: $('pause').value, lockWait: $('lockWait').value, altAnt: $('altAnt').checked }
  const r = await fetch('/setup/dabscan/start', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) })
  if (!r.ok) { try { $('err').textContent = (await r.json()).error } catch (e) {} }
  refresh()
}
$('clear').onclick = async () => {
  if (!confirm('Clear the list of ensembles seen?')) return
  await fetch('/setup/dabscan/clear', { method:'POST' }); refresh()
}
window.addEventListener('resize', () => inited && refresh())
refresh()
setInterval(refresh, 2000)
</script>
</body></html>`

module.exports = { registerDabWatch }
