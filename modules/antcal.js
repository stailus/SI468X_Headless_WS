// antcal.js — calibrarea acordului de intrare DAB (condensatorul variabil din cip)
//
// Firmware-ul are comanda ANTCAL: pe canalul curent incearca toate valorile
// condensatorului (1..128), masoara semnalul la fiecare si scoate pe serial
//   $CAL=START,DAB,ch=<idx>
//   $CAL=<cap>,<rssi in zecimi de dBµV>      (128 linii)
//   $CAL=DONE,best=<cap>,rssi=<zecimi>
// Aici: pornim comanda, adunam curba, gasim valoarea optima pe canal si, din
// 2+ canale, calculam dreapta CAP = panta*frecventa + offset -> cele doua
// proprietati de pus in firmware (0x1710 = panta, 0x1711 = offset).
//
// Pagina: /setup/antcal (protejata ca /setup)

const fs = require('fs')
const path = require('path')
const { state, DAB_CHANNELS } = require('./state')
const { info } = require('./logger')

const FILE = path.resolve('./data/antcal.json')
// valorile de acum din firmware (Si468x_DAB.cpp: 0x1710 = 0xFC4A, 0x1711 = 0x00F8)
const CUR_VARM = -950, CUR_VARB = 248

let results = {}          // ch -> { ch, name, freq, best, bestRssi, fwBest, curve:[[cap,rssi]], date }
let run = null            // { ch, points:[[cap,rssi]], startedAt }
let lastError = ''
let lastProp = ''        // ultima linie "$DBG PROP ..." (test setari front-end)
let lastSig = ''         // ultima linie "$DBG T+..." (semnal dupa tune)
let lastLock = ''        // ultima linie "$DBG LOCK ..."
let lastMisc = []         // ultimele linii $DBG FOFF / $DBG CTUN (test cristal)
let lastPropVal = null   // { prop:'1712', val } din ultima linie $DBG PROP

try { results = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch (e) { results = {} }

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(results))
  } catch (e) { /* best effort */ }
}

// Valoarea citita inapoi din cip (CAP din $DBG) pentru o pereche panta/offset.
// Dedus din loguri: CAP = floor(panta*f/1000 + offset) + 2  (f in MHz)
function capFor(varm, varb, freqMHz) {
  return Math.floor(varm * freqMHz / 1000 + varb) + 2
}

// Optimul pe o curba: netezire pe 5 puncte, apoi mijlocul zonei aflate la
// cel mult 0.5 dB sub maxim (varful e lat, iar un singur maxim e zgomotos)
function findBest(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0])
  if (!pts.length) return null
  const sm = pts.map((p, i) => {
    let s = 0, n = 0
    for (let k = -2; k <= 2; k++) { const q = pts[i + k]; if (q) { s += q[1]; n++ } }
    return [p[0], s / n]
  })
  const max = Math.max(...sm.map(p => p[1]))
  const min = Math.min(...sm.map(p => p[1]))
  const top = sm.filter(p => p[1] >= max - 5)
  let wsum = 0, w = 0
  for (const p of top) { const k = p[1] - (max - 5) + 1; wsum += p[0] * k; w += k }
  return {
    best: Math.round(wsum / w),
    bestRssi: Math.round(max),          // zecimi dBµV
    span: Math.round(max - min),        // cat de pronuntat e varful (zecimi dB)
    lo: top[0][0], hi: top[top.length - 1][0]
  }
}

function fit() {
  const list = Object.values(results).filter(r => r && r.best)
  if (list.length < 2) return null
  // x = valoarea din formula care da CAP = best  ->  best - 1.5 (mijlocul treptei)
  const n = list.length
  const sx = list.reduce((a, r) => a + r.freq, 0)
  const sy = list.reduce((a, r) => a + (r.best - 1.5), 0)
  const sxx = list.reduce((a, r) => a + r.freq * r.freq, 0)
  const sxy = list.reduce((a, r) => a + r.freq * (r.best - 1.5), 0)
  const den = n * sxx - sx * sx
  if (Math.abs(den) < 1e-9) return null
  const m = (n * sxy - sx * sy) / den
  const b = (sy - m * sx) / n
  const varm = Math.max(-32768, Math.min(32767, Math.round(m * 1000)))
  const varb = Math.max(-32768, Math.min(32767, Math.round(b)))
  const hex = v => '0x' + ((v & 0xFFFF).toString(16).toUpperCase().padStart(4, '0'))
  return { varm, varb, hexm: hex(varm), hexb: hex(varb) }
}

function status() {
  const f = fit()
  const rows = Object.values(results).sort((a, b) => a.freq - b.freq).map(r => ({
    ch: r.ch, name: r.name, freq: r.freq, best: r.best, lo: r.lo, hi: r.hi,
    bestRssi: r.bestRssi, span: r.span, date: r.date, curve: r.curve,
    capNow: capFor(CUR_VARM, CUR_VARB, r.freq),
    capNew: f ? capFor(f.varm, f.varb, r.freq) : null
  }))
  return {
    mode: state.mode,
    tune: state.tune != null ? parseInt(state.tune) : null,
    tuneName: DAB_CHANNELS[parseInt(state.tune)]?.name || null,
    running: !!run,
    progress: run ? run.points.length : 0,
    runCh: run ? run.ch : null,
    lastError, lastProp, lastSig, lastLock,
    acq: acqSummary(), lastMisc,
    current: { varm: CUR_VARM, varb: CUR_VARB },
    fit: f,
    rows
  }
}

// Linii "$DBG ..." folosite la testul de front-end (afisate pe pagina)
function handleDbgLine(line) {
  if (line.startsWith('$DBG PROP ')) {
    lastProp = line.slice(5) + '  @ ' + new Date().toLocaleTimeString()
    const m = line.match(/^\$DBG PROP ([0-9A-F]{4})=(\d+)/)
    if (m) lastPropVal = { prop: m[1], val: parseInt(m[2]) }
  }
  else if (line.startsWith('$DBG TUNE ')) { lastSig = ''; lastLock = ''; if (acq) acq.tuned = true }
  else if (line.startsWith('$DBG LOCK ')) {
    lastLock = line.slice(5)
    const m = line.match(/LOCK T\+(\d+)ms.*CYC=(\d+)/)
    if (m && acq && acq.tuned && acq.onLock) acq.onLock(parseInt(m[1]), parseInt(m[2]))
  }
  else if (line.startsWith('$DBG T+')) lastSig = line.slice(5)
  else if (line.startsWith('$DBG FOFF ') || line.startsWith('$DBG CTUN=') || line.startsWith('$DBG AGCRAW')) {
    lastMisc.unshift(new Date().toLocaleTimeString() + '  ' + line.slice(5))
    if (lastMisc.length > 12) lastMisc.pop()
  }
}

// ── Test de achizitie ────────────────────────────────────────────────────────
// Reacordeaza canalul curent de N ori si noteaza timpul pana la lock (masurat de
// firmware, "$DBG LOCK T+..ms"). Optional alterneaza doua valori ale unei proprietati
// (A, B, A, B...) ca efectul setarii sa poata fi deosebit de variatia in timp.
const ACQ_FILE = path.resolve('./data/acqtest.json')
let acq = null            // testul in curs
let acqLast = null        // ultimul test (si cel in curs), pentru pagina
try { acqLast = JSON.parse(fs.readFileSync(ACQ_FILE, 'utf8')) } catch (e) { acqLast = null }
if (acqLast) acqLast.running = false   // un test intrerupt de restart nu mai ruleaza
const sleep = ms => new Promise(r => setTimeout(r, ms))

function acqSave() {
  try { fs.mkdirSync(path.dirname(ACQ_FILE), { recursive: true }); fs.writeFileSync(ACQ_FILE, JSON.stringify(acqLast)) } catch (e) {}
}

async function acqRun(cfg) {
  const { getPort, setAwaitingTune } = require('./serial')
  const port = () => { const p = getPort(); if (!p || !p.isOpen) throw new Error('port serial inchis'); return p }
  const ch = parseInt(state.tune)
  const me = acq = { stop: false, tuned: false, onLock: null }
  acqLast = { ch, name: DAB_CHANNELS[ch]?.name, prop: cfg.prop, a: cfg.a, b: cfg.b, total: cfg.total,
              maxWait: cfg.maxWait, pause: cfg.pause, started: new Date().toISOString(), running: true, tries: [], orig: null }
  try {
    if (cfg.prop) {                       // valoarea de acum, ca s-o punem la loc la sfarsit
      lastPropVal = null
      port().write(`PROP=${cfg.prop}\n`)
      await sleep(500)
      if (lastPropVal && lastPropVal.prop === cfg.prop.toUpperCase().padStart(4, '0')) acqLast.orig = lastPropVal.val
    }
    for (let i = 0; i < cfg.total && !me.stop; i++) {
      const val = cfg.prop ? (i % 2 === 0 ? cfg.a : cfg.b) : null
      if (cfg.prop) { port().write(`PROP=${cfg.prop},${val}\n`); await sleep(300) }
      me.tuned = false
      const res = await new Promise(resolve => {
        const t = setTimeout(() => { me.onLock = null; resolve(null) }, cfg.maxWait * 1000 + 1500)
        me.onLock = (ms, cyc) => { clearTimeout(t); me.onLock = null; resolve({ ms, cyc }) }
        try { setAwaitingTune(true); port().write(`TUNE=${ch}\n`) } catch (e) { clearTimeout(t); resolve(null) }
      })
      if (me.stop) break
      acqLast.tries.push({ t: new Date().toISOString(), val, ms: res ? res.ms : null, cyc: res ? res.cyc : null })
      acqSave()
      // pauza intre incercari (intreruptibila)
      for (let w = 0; w < cfg.pause * 2 && !me.stop; w++) await sleep(500)
    }
    if (cfg.prop && acqLast.orig != null) {
      port().write(`PROP=${cfg.prop},${acqLast.orig}\n`); await sleep(300)
      setAwaitingTune(true); port().write(`TUNE=${ch}\n`)
    }
  } catch (e) {
    acqLast.error = e.message
  }
  acqLast.running = false
  acqLast.stopped = me.stop
  acqSave()
  if (acq === me) acq = null
}

function acqSummary() {
  if (!acqLast) return null
  const groups = {}
  for (const t of acqLast.tries) {
    const k = t.val == null ? 'retune' : String(t.val)
    const g = groups[k] || (groups[k] = { val: k, n: 0, locked: 0, times: [] })
    g.n++
    if (t.ms != null) { g.locked++; g.times.push(t.ms) }
  }
  const sum = Object.values(groups).map(g => {
    const s = g.times.slice().sort((x, y) => x - y)
    return { val: g.val, n: g.n, locked: g.locked,
             median: s.length ? s[Math.floor((s.length - 1) / 2)] : null,
             min: s.length ? s[0] : null, max: s.length ? s[s.length - 1] : null,
             fast: s.filter(x => x < 3000).length }
  })
  return { ...acqLast, summary: sum }
}

// Apelat din serial.js pentru fiecare linie care incepe cu "$CAL="
function handleCalLine(line) {
  const v = line.slice(5)
  if (v.startsWith('START,')) {
    const m = v.match(/^START,(\w+),ch=(\d+)/)
    if (!m || m[1] !== 'DAB') { run = null; return }
    run = { ch: parseInt(m[2]), points: [], startedAt: Date.now() }
    lastError = ''
    return
  }
  if (v.startsWith('ERR')) { lastError = v; run = null; return }
  if (v.startsWith('DONE')) {
    if (!run) return
    const ch = DAB_CHANNELS[run.ch]
    const b = findBest(run.points)
    const fw = v.match(/best=(\d+)/)
    if (ch && b && run.points.length >= 100) {
      results[run.ch] = {
        ch: run.ch, name: ch.name, freq: ch.freq,
        best: b.best, lo: b.lo, hi: b.hi, bestRssi: b.bestRssi, span: b.span,
        fwBest: fw ? parseInt(fw[1]) : null,
        curve: run.points, date: new Date().toISOString()
      }
      save()
      info(`[ANTCAL] ${ch.name}: optim CAP=${b.best} (zona ${b.lo}-${b.hi}), semnal ${(b.bestRssi / 10).toFixed(1)} dBµV`)
    } else {
      lastError = 'calibrare incompleta (' + run.points.length + ' puncte)'
    }
    run = null
    return
  }
  const m = v.match(/^(\d+),(-?\d+)$/)
  if (m && run) run.points.push([parseInt(m[1]), parseInt(m[2])])
}

// Tema (culoarea de accent) din config, ca la /setup
function uiTheme() {
  try {
    const t = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../config.json'), 'utf8')).ui?.theme
    return /^[a-z0-9_-]+$/i.test(t || '') ? t : 'cyan'
  } catch (e) { return 'cyan' }
}

function registerAntcal(app, requireAuth, express) {
  app.get('/setup/antcal/status', requireAuth, (req, res) => res.json(status()))

  app.post('/setup/antcal/start', requireAuth, (req, res) => {
    if (state.mode === 'fm') return res.status(400).json({ error: 'Receptorul e pe FM. Treci pe DAB si acordeaza canalul dorit.' })
    if (run && Date.now() - run.startedAt < 6 * 60000) return res.status(400).json({ error: 'O calibrare este deja in curs.' })
    const { getPort } = require('./serial')
    const p = getPort()
    if (!p || !p.isOpen) return res.status(500).json({ error: 'Portul serial nu este deschis.' })
    run = null; lastError = ''
    p.write('ANTCAL=1\n')
    res.json({ ok: true })
  })

  // Test: scrie o proprietate a cipului (comanda PROP= din firmware), apoi reacordeaza
  // canalul curent ca sa se aplice. Semnalul de dupa apare in liniile $DBG.
  app.post('/setup/antcal/prop', requireAuth, express.json(), (req, res) => {
    if (state.mode === 'fm') return res.status(400).json({ error: 'Receptorul e pe FM.' })
    if (run) return res.status(400).json({ error: 'O calibrare este in curs.' })
    const prop = String(req.body?.prop || '').replace(/^0x/i, '')
    const val = String(req.body?.val ?? '').trim()
    if (!/^[0-9a-f]{1,4}$/i.test(prop)) return res.status(400).json({ error: 'Adresa proprietatii: 1-4 cifre hexa.' })
    if (val !== '' && !/^(0x[0-9a-f]{1,4}|-?\d{1,5})$/i.test(val)) return res.status(400).json({ error: 'Valoare: zecimal sau 0x....' })
    const { getPort, setAwaitingTune } = require('./serial')
    const p = getPort()
    if (!p || !p.isOpen) return res.status(500).json({ error: 'Portul serial nu este deschis.' })
    p.write(`PROP=${prop}${val !== '' ? ',' + val : ''}\n`)
    const ch = parseInt(state.tune)
    if (val !== '' && !isNaN(ch)) setTimeout(() => {
      try { setAwaitingTune(true); p.write(`TUNE=${ch}\n`) } catch (e) {}
    }, 300)
    res.json({ ok: true })
  })

  // Comanda bruta catre firmware (diagnostic): NUME=valoare
  app.post('/setup/antcal/cmd', requireAuth, express.json(), (req, res) => {
    const cmd = String(req.body?.cmd || '').trim()
    if (!/^[A-Za-z]{2,12}=[\w,.\-]{0,24}$/.test(cmd)) return res.status(400).json({ error: 'Format: NUME=valoare' })
    const { getPort } = require('./serial')
    const p = getPort()
    if (!p || !p.isOpen) return res.status(500).json({ error: 'Portul serial nu este deschis.' })
    p.write(cmd + '\n')
    res.json({ ok: true })
  })

  app.post('/setup/antcal/acq', requireAuth, express.json(), (req, res) => {
    if (req.body?.stop) { if (acq) acq.stop = true; return res.json({ ok: true }) }
    if (state.mode === 'fm') return res.status(400).json({ error: 'Receptorul e pe FM.' })
    if (run) return res.status(400).json({ error: 'O calibrare este in curs.' })
    if (acq) return res.status(400).json({ error: 'Un test este deja in curs.' })
    if (isNaN(parseInt(state.tune))) return res.status(400).json({ error: 'Niciun canal acordat.' })
    const prop = String(req.body?.prop || '').replace(/^0x/i, '').trim()
    const num = v => { const n = /^0x/i.test(String(v)) ? parseInt(v, 16) : parseInt(v); return isNaN(n) ? null : n }
    const cfg = {
      prop: prop || null, a: num(req.body?.a), b: num(req.body?.b),
      total: Math.max(1, Math.min(2000, parseInt(req.body?.total) || 20)),
      maxWait: Math.max(5, Math.min(170, parseInt(req.body?.maxWait) || 30)),
      pause: Math.max(1, Math.min(3600, parseInt(req.body?.pause) || 3))
    }
    if (cfg.prop && !/^[0-9a-f]{1,4}$/i.test(cfg.prop)) return res.status(400).json({ error: 'Adresa proprietatii: 1-4 cifre hexa.' })
    if (cfg.prop && (cfg.a == null || cfg.b == null)) return res.status(400).json({ error: 'Completeaza valorile A si B (sau lasa proprietatea goala).' })
    acqRun(cfg)
    res.json({ ok: true })
  })

  app.post('/setup/antcal/delete', requireAuth, express.json(), (req, res) => {
    const ch = parseInt(req.body?.ch)
    if (req.body?.all) results = {}
    else delete results[ch]
    save()
    res.json({ ok: true })
  })

  app.get('/setup/antcal', requireAuth, (req, res) => res.type('html').send(PAGE.replace('__UI_THEME__', uiTheme())))
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DAB front-end calibration</title>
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
  main { max-width:860px; margin:0 auto; padding:24px 16px 48px; }
  h1 { font-size:20px; margin:0 0 4px; }
  h2 { font-size:15px; margin:0 0 10px; color:var(--acc); font-weight:600; }
  p { margin:0 0 10px; color:var(--dim); }
  .panel { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:16px; margin-top:16px; }
  button { background:var(--acc); color:#111; border:0; border-radius:6px; padding:9px 16px; font:inherit; font-weight:600; cursor:pointer; }
  button:disabled { opacity:.45; cursor:default; }
  button.ghost { background:transparent; color:var(--dim); border:1px solid var(--line); font-weight:400; padding:4px 10px; }
  .row { display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
  .bar { height:8px; background:var(--line); border-radius:4px; overflow:hidden; flex:1; min-width:160px; }
  .bar > div { height:100%; background:var(--acc); width:0; transition:width .4s; }
  .scroll { overflow-x:auto; }
  table { border-collapse:collapse; width:100%; min-width:560px; }
  th, td { text-align:right; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; font-variant-numeric:tabular-nums; }
  th { color:var(--dim); font-weight:500; font-size:12px; }
  th:first-child, td:first-child { text-align:left; }
  .big { font:600 18px ui-monospace,Consolas,monospace; color:var(--text); }
  .ok { color:var(--ok); } .bad { color:var(--bad); } .dim { color:var(--dim); }
  label { white-space:nowrap; }
  input { background:#0b1118; color:var(--text); border:1px solid var(--line); border-radius:6px; padding:5px 8px; font:inherit; }
  code { font-family:ui-monospace,Consolas,monospace; background:#0b1118; padding:2px 6px; border-radius:4px; border:1px solid var(--line); }
  svg { display:block; width:100%; height:120px; }
  .err { color:var(--bad); margin-top:8px; }
  a { color:var(--acc); }
</style></head><body><main>
<h1>DAB front-end calibration</h1>
<p>Finds the best antenna-tuning capacitor value on each channel and computes the two firmware settings from them. <a href="/setup">Back to setup</a></p>

<div class="panel">
  <h2>1. Measure the current channel</h2>
  <p>Tune a strong, stable multiplex in the main page, then start. It takes 1&ndash;4 minutes; audio stops meanwhile. Repeat on 2 or more channels, as far apart in the band as possible.</p>
  <div class="row">
    <button id="start">Calibrate</button>
    <span id="chan" class="big"></span>
    <div class="bar"><div id="prog"></div></div>
    <span id="pct" class="dim"></span>
  </div>
  <div id="err" class="err"></div>
</div>

<div class="panel">
  <h2>2. Results per channel</h2>
  <div class="scroll"><table>
    <thead><tr><th>Channel</th><th>MHz</th><th>Best CAP</th><th>Flat zone</th><th>Peak signal</th><th>Peak height</th><th>CAP used now</th><th>CAP with new values</th><th></th></tr></thead>
    <tbody id="rows"></tbody>
  </table></div>
  <div id="curves"></div>
</div>

<div class="panel">
  <h2>3. Values for the firmware</h2>
  <div id="fit"></div>
</div>

<div class="panel">
  <h2>4. Front-end setting test</h2>
  <p>Writes a chip property, then re-tunes the current channel so it takes effect. Needs firmware with the <code>PROP=</code> command. Not saved: an MCU restart or mode switch restores the defaults.</p>
  <div class="row">
    <button class="ghost" data-p="1712" data-v="0">0x1712 = 0</button>
    <button class="ghost" data-p="1712" data-v="1">0x1712 = 1</button>
    <button class="ghost" data-p="1712" data-v="">read 0x1712</button>
    <span class="dim">or</span>
    <input id="pp" placeholder="prop (hex)" size="8"> <input id="pv" placeholder="value" size="8">
    <button class="ghost" id="psend">send</button>
  </div>
  <p style="margin-top:12px">Last property: <code id="lprop">&ndash;</code></p>
  <p>Lock: <code id="llock">&ndash;</code></p>
  <p>Signal: <code id="lsig">&ndash;</code></p>
</div>

<div class="panel">
  <h2>5. Acquisition test</h2>
  <p>Re-tunes the current channel many times and records the time to lock. Leave the property empty to only watch how lock time varies (e.g. 100 tries, 300 s pause). With a property, it alternates value A and B on every try, then restores the original value.</p>
  <div class="row">
    <input id="qp" placeholder="prop (hex, optional)" size="16">
    <input id="qa" placeholder="value A" size="7">
    <input id="qb" placeholder="value B" size="7">
    <label class="dim">tries <input id="qn" value="20" size="4"></label>
    <label class="dim">max wait (s) <input id="qw" value="30" size="4"></label>
    <label class="dim">pause (s) <input id="qs" value="3" size="4"></label>
    <button id="qstart">Start</button>
    <button class="ghost" id="qstop">stop</button>
  </div>
  <div id="qsum" style="margin-top:12px"></div>
  <div class="scroll" id="qtries"></div>
</div>

<div class="panel">
  <h2>6. Crystal frequency check</h2>
  <p>In FM mode the firmware prints the frequency offset against the tuned station 3 s after every tune (<code>$DBG FOFF</code>). Broadcast FM carriers are accurate, so <b>ppm</b> is the error of the board's crystal. <code>CTUN=n</code> (0&ndash;63, default 31) changes the crystal tuning; it applies after the next mode switch (DAB &harr; FM). Higher CTUN = lower crystal frequency.</p>
  <div class="row">
    <input id="rc" placeholder="command, e.g. CTUN=40" size="24">
    <button class="ghost" id="rsend">send</button>
  </div>
  <pre id="misc" style="margin:12px 0 0;white-space:pre-wrap;font:12px ui-monospace,Consolas,monospace;color:var(--text)"></pre>
</div>

<script>
const $ = id => document.getElementById(id)
let busy = false
function curveSvg(r) {
  const pts = r.curve.slice().sort((a,b)=>a[0]-b[0])
  const ys = pts.map(p=>p[1]); const mn = Math.min(...ys), mx = Math.max(...ys), sp = Math.max(1, mx-mn)
  const X = c => (c-1)/127*600, Y = v => 110 - (v-mn)/sp*100
  const d = pts.map((p,i)=>(i?'L':'M')+X(p[0]).toFixed(1)+' '+Y(p[1]).toFixed(1)).join(' ')
  const mark = (c,col,lab) => '<line x1="'+X(c)+'" x2="'+X(c)+'" y1="4" y2="116" stroke="'+col+'" stroke-width="1.5"/><text x="'+(X(c)+4)+'" y="14" fill="'+col+'" font-size="11">'+lab+'</text>'
  return '<p style="margin:14px 0 2px">'+r.name+' &mdash; signal vs. CAP (1&ndash;128)</p><svg viewBox="0 0 600 120" preserveAspectRatio="none"><path d="'+d+'" fill="none" stroke="#8296aa" stroke-width="1.5"/>'+mark(r.best,'#3ecf8e','best '+r.best)+mark(r.capNow,'#ff6b6b','now '+r.capNow)+'</svg>'
}
async function refresh() {
  let s
  try { s = await (await fetch('/setup/antcal/status')).json() } catch(e) { return }
  busy = s.running
  $('start').disabled = s.running || s.mode === 'fm'
  $('chan').textContent = s.mode === 'fm' ? 'FM mode' : (s.tuneName || '')
  $('prog').style.width = (s.running ? s.progress/128*100 : 0) + '%'
  $('pct').textContent = s.running ? s.progress + ' / 128' : ''
  $('err').textContent = s.lastError || ''
  $('lprop').textContent = s.lastProp || '\u2013'
  $('llock').textContent = s.lastLock || '\u2013'
  $('lsig').textContent = s.lastSig || '\u2013'
  $('misc').textContent = (s.lastMisc || []).join('\\n')
  const q = s.acq
  $('qstart').disabled = !!(q && q.running) || s.running || s.mode === 'fm'
  if (!q) { $('qsum').innerHTML = ''; $('qtries').innerHTML = '' }
  else {
    const sec = ms => ms == null ? '&ndash;' : (ms/1000).toFixed(1) + ' s'
    $('qsum').innerHTML = '<p>' + q.name + (q.prop ? ', property 0x' + q.prop.toUpperCase() + ' (original ' + (q.orig == null ? '?' : q.orig) + ')' : ', no property change')
      + ' &mdash; ' + q.tries.length + ' / ' + q.total + ' tries' + (q.running ? ' <span class="ok">running</span>' : (q.stopped ? ' (stopped)' : ' (done)')) + (q.error ? ' <span class="bad">' + q.error + '</span>' : '') + '</p>'
      + '<div class="scroll"><table><thead><tr><th>Value</th><th>Tries</th><th>Locked</th><th>Under 3 s</th><th>Median</th><th>Fastest</th><th>Slowest</th></tr></thead><tbody>'
      + q.summary.map(g => '<tr><td class="big">' + g.val + '</td><td>' + g.n + '</td><td>' + g.locked + '</td><td>' + g.fast + '</td><td>' + sec(g.median) + '</td><td>' + sec(g.min) + '</td><td>' + sec(g.max) + '</td></tr>').join('')
      + '</tbody></table></div>'
    $('qtries').innerHTML = '<table style="margin-top:10px"><thead><tr><th>Time</th><th>Value</th><th>Lock after</th><th>Failed attempts</th></tr></thead><tbody>'
      + q.tries.slice().reverse().slice(0, 200).map(t => '<tr><td>' + new Date(t.t).toLocaleTimeString() + '</td><td>' + (t.val == null ? '&ndash;' : t.val) + '</td><td class="' + (t.ms == null ? 'bad' : (t.ms < 3000 ? 'ok' : '')) + '">' + (t.ms == null ? 'no lock in ' + q.maxWait + ' s' : sec(t.ms)) + '</td><td>' + (t.cyc == null ? '&ndash;' : t.cyc) + '</td></tr>').join('')
      + '</tbody></table>'
  }
  $('rows').innerHTML = s.rows.map(r => {
    const off = r.capNow - r.best
    const cls = Math.abs(off) <= 2 ? 'ok' : 'bad'
    return '<tr><td>'+r.name+'</td><td>'+r.freq.toFixed(3)+'</td><td class="big">'+r.best+'</td><td>'+r.lo+'&ndash;'+r.hi+'</td><td>'+(r.bestRssi/10).toFixed(1)+' dB\\u00b5V</td><td>'+(r.span/10).toFixed(1)+' dB</td><td class="'+cls+'">'+r.capNow+' ('+(off>0?'+':'')+off+')</td><td>'+(r.capNew==null?'&ndash;':r.capNew)+'</td><td><button class="ghost" data-ch="'+r.ch+'">delete</button></td></tr>'
  }).join('') || '<tr><td colspan="9" class="dim" style="text-align:left">No channel measured yet.</td></tr>'
  $('curves').innerHTML = s.rows.map(curveSvg).join('')
  $('fit').innerHTML = s.fit
    ? '<p>From '+s.rows.length+' channels. In <code>Si468x_DAB.cpp</code> (both places):</p>'
      + '<p class="big">_setProperty(0x1710, '+s.fit.hexm+');&nbsp; // slope '+s.fit.varm+'</p>'
      + '<p class="big">_setProperty(0x1711, '+s.fit.hexb+');&nbsp; // offset '+s.fit.varb+'</p>'
      + '<p>Current values: slope '+s.current.varm+', offset '+s.current.varb+'. After flashing, the CAP value in the <code>$DBG</code> lines should match the &ldquo;Best CAP&rdquo; column within 1&ndash;2.</p>'
    : '<p>Measure at least 2 channels to compute the values.</p>'
}
$('start').onclick = async () => {
  $('start').disabled = true
  const r = await fetch('/setup/antcal/start', { method:'POST' })
  if (!r.ok) { try { $('err').textContent = (await r.json()).error } catch(e) {} }
  refresh()
}
$('rows').onclick = async e => {
  const ch = e.target.dataset && e.target.dataset.ch
  if (ch == null) return
  await fetch('/setup/antcal/delete', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ ch: +ch }) })
  refresh()
}
async function sendProp(prop, val) {
  const r = await fetch('/setup/antcal/prop', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ prop, val }) })
  if (!r.ok) { try { $('err').textContent = (await r.json()).error } catch(e) {} }
  refresh()
}
document.querySelectorAll('button[data-p]').forEach(b => b.onclick = () => sendProp(b.dataset.p, b.dataset.v))
$('qstart').onclick = async () => {
  const body = { prop: $('qp').value.trim(), a: $('qa').value.trim(), b: $('qb').value.trim(), total: $('qn').value, maxWait: $('qw').value, pause: $('qs').value }
  const r = await fetch('/setup/antcal/acq', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) })
  if (!r.ok) { try { $('err').textContent = (await r.json()).error } catch(e) {} }
  refresh()
}
$('qstop').onclick = async () => { await fetch('/setup/antcal/acq', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ stop: true }) }); refresh() }
$('rsend').onclick = async () => {
  const r = await fetch('/setup/antcal/cmd', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ cmd: $('rc').value.trim() }) })
  if (!r.ok) { try { $('err').textContent = (await r.json()).error } catch(e) {} }
  refresh()
}
$('psend').onclick = () => sendProp($('pp').value.trim(), $('pv').value.trim())
refresh(); setInterval(refresh, 1500)
</script>
</main></body></html>`

module.exports = { registerAntcal, handleCalLine, handleDbgLine }
