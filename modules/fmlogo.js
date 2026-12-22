// fmlogo.js — logo pentru posturile FM (ca in aplicatia Android)
// 1) identifica emitatorul (ITU + nume) dupa frecventa + PI din baza maps.fmdx.org,
//    descarcata pentru locatia din setup (filtrata pe 1500 km, cache 7 zile pe disc)
// 2) descarca logo-ul de pe mqtt.e-pmc.ro/logos/{ITU}/{PI}[_{PROGRAM}].svg|png
//    si il tine in cache pe disc (data/fm-logos)
// Ruta: GET /fmlogo?freq=<kHz>&pi=<PI>  -> imaginea sau 404

const fs = require('fs')
const path = require('path')
const { state } = require('./state')
const { info, warn } = require('./logger')

const DATA_DIR = './data'
const DB_FILE = path.join(DATA_DIR, 'tx_db_fm.json')
const LOGO_DIR = path.join(DATA_DIR, 'fm-logos')
const LOGO_BASE = 'http://mqtt.e-pmc.ro/logos'
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000
const MAX_RANGE_KM = 1500
const DB_VER = 4                          // 2: + nume locatie (l); 3: + toate statiile (si fara PI), id amplasament (s), polarizare (p);
                                          // 4: fisierul are o statie pe linie (se incarca pe bucati, fara sa tina serverul pe loc)
const NEG_TTL_MS = 6 * 3600 * 1000        // "nu exista logo" se retine 6 ore

let index = null        // "freq|PI" -> [{ f, pi, ps, e, n, i, la, lo }]
let dbLat = 0, dbLon = 0, dbTs = 0
let dbPromise = null
const negCache = new Map()   // key -> timestamp
const pending = new Map()    // key -> Promise<file|null>

function readCfg() {
  try { return JSON.parse(fs.readFileSync('./config.json', 'utf8')) } catch (e) { return {} }
}

function haversine(lat1, lon1, lat2, lon2) {
  const r = 6371, rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

let siteIndex = null   // id amplasament -> [statii]
function addStation(ix, sx, s) {
  const sk = s.s || `${s.la},${s.lo}`
  if (!sx.has(sk)) sx.set(sk, [])
  sx.get(sk).push(s)
  if (!s.pi) return
  const k = `${s.f}|${s.pi}`
  if (!ix.has(k)) ix.set(k, [])
  ix.get(k).push(s)
}

function needsRefresh(lat, lon) {
  return Date.now() - dbTs > SEVEN_DAYS_MS || haversine(lat, lon, dbLat, dbLon) > MAX_RANGE_KM
}

// Baza e mare (zeci de mii de emitatoare). Tot ce e greu se face in afara firului principal sau pe
// bucati, ca serverul sa nu stea pe loc (sunetul si paginile trec prin acelasi fir):
//   - descarcarea, filtrarea si scrierea fisierului: intr-un fir separat (fmlogo-db.js)
//   - incarcarea fisierului: cate 500 de linii, cu pauza intre ele
const tick = () => new Promise(r => setImmediate(r))
function dbWorker(data) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads')
    const w = new Worker(path.join(__dirname, 'fmlogo-db.js'), { workerData: { file: DB_FILE, dir: DATA_DIR, ver: DB_VER, maxKm: MAX_RANGE_KM, ...data } })
    w.once('message', m => m && m.error ? reject(new Error(m.error)) : resolve(m))
    w.once('error', reject)
    w.once('exit', code => { if (code) reject(new Error('fmlogo-db: exit code ' + code)) })
  })
}

async function loadCache() {
  try {
    let txt = await fs.promises.readFile(DB_FILE, 'utf8')
    if (txt.slice(0, 200).includes('"stations"')) {          // format vechi (un singur JSON): il rescrie firul separat
      txt = null
      await dbWorker({ mode: 'convert' })
      txt = await fs.promises.readFile(DB_FILE, 'utf8')
    }
    const nl = txt.indexOf('\n')
    const head = JSON.parse(nl < 0 ? txt : txt.slice(0, nl))
    if (head.v !== DB_VER) return false
    const ix = new Map(), sx = new Map()
    let pos = nl + 1, n = 0
    while (nl >= 0 && pos < txt.length) {
      for (let k = 0; k < 500 && pos < txt.length; k++) {
        let e = txt.indexOf('\n', pos); if (e < 0) e = txt.length
        if (e > pos) { addStation(ix, sx, JSON.parse(txt.slice(pos, e))); n++ }
        pos = e + 1
      }
      await tick()
    }
    index = ix; siteIndex = sx
    dbLat = head.lat; dbLon = head.lon; dbTs = head.ts || 0
    return n
  } catch (e) { return false }
}

async function download(lat, lon) {
  info(`[FMLOGO] downloading the fmdx transmitter list for ${lat},${lon}`)
  await dbWorker({ mode: 'download', lat, lon, url: `https://maps.fmdx.org/api?qth=${lat},${lon}` })
  const n = await loadCache()
  if (n === false) throw new Error('the transmitter list file could not be read')
  info(`[FMLOGO] fmdx transmitter list: ${n} FM transmitters, ${index.size} keys, ${siteIndex.size} sites`)
}

async function ensureDb(lat, lon) {
  if (index && !needsRefresh(lat, lon)) return true
  if (!dbPromise) {
    dbPromise = (async () => {
      if (!index) await loadCache()
      if (index && !needsRefresh(lat, lon)) return
      await download(lat, lon)
    })()
      .catch(e => warn(`[FMLOGO] fmdx transmitter list download failed: ${e.message}`))
      .finally(() => { dbPromise = null })
  }
  await dbPromise
  return !!index
}

function lookup(freqKhz, pi, ps, lat, lon) {
  let cands = index?.get(`${freqKhz / 1000}|${pi}`)
  if (!cands || !cands.length) return null
  if (cands.length > 1 && ps && ps.trim()) {
    const psNorm = ps.trim().replace(/ /g, '_').toLowerCase()
    const byPs = cands.filter(c => c.ps.toLowerCase().includes(psNorm))
    if (byPs.length) cands = byPs
  }
  let best = null, bestScore = -Infinity
  for (const c of cands) {
    const d = Math.max(haversine(lat, lon, c.la, c.lo), 0.1)
    const erp = c.e > 0 ? c.e : 1
    const score = erp === 0.001 ? erp / d : (10 * Math.log10(erp * 1000)) / d
    if (score > bestScore) { bestScore = score; best = c }
  }
  return best
}

// ITU-ul celui mai apropiat emitator din baza (tara receptorului)
let ituCache = null
function localItu(lat, lon) {
  if (ituCache && ituCache.ts === dbTs) return ituCache.itu
  let best = null, bestD = Infinity
  for (const list of index?.values() || []) for (const c of list) {
    const d = haversine(lat, lon, c.la, c.lo)
    if (d < bestD) { bestD = d; best = c.i }
  }
  ituCache = { ts: dbTs, itu: best }
  return best
}

function programSlug(station) {
  return station
    .replace(/R\./g, 'Radio ')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[\/\-*+:.,§%&"!?|><=)(\[\]´`'~#\s]/g, '')
}

async function fetchLogo(itu, pi, station) {
  const base = `${LOGO_BASE}/${itu.toUpperCase()}/${pi}`
  const prog = programSlug(station)
  const urls = []
  if (prog) urls.push(`${base}_${prog}.svg`, `${base}_${prog}.png`)
  urls.push(`${base}.svg`, `${base}.png`)
  for (const u of urls) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(10000) })
      if (!res.ok) continue
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length < 50) continue
      const ext = u.endsWith('.svg') ? 'svg' : 'png'
      fs.mkdirSync(LOGO_DIR, { recursive: true })
      const file = path.join(LOGO_DIR, `${itu.toUpperCase()}_${pi}.${ext}`)
      fs.writeFileSync(file, buf)
      info(`[FMLOGO] Logo ${pi} (${itu} ${station}) <- ${u}`)
      return file
    } catch (e) { /* urmatorul URL */ }
  }
  info(`[FMLOGO] no logo for ${pi} (${itu} ${station}), tried: ${urls.join(' ')}`)
  return null
}

async function resolveLogo(freqKhz, pi) {
  const cfg = readCfg()
  const lat = Number(cfg.location?.lat), lon = Number(cfg.location?.lon)
  if (!lat && !lon) throw new Error('no location set')    // nu se retine ca negativ
  if (!(await ensureDb(lat, lon))) throw new Error('fmdx transmitter list not available')
  const ps = Number(state.fmFreq) === freqKhz ? (state.fmPS || '') : ''
  let m = lookup(freqKhz, pi, ps, lat, lon)
  if (!m) {
    // PI-ul nu e in baza fmdx (ex. PI nestandard) -> incearca direct {ITU local}/{PI}
    const itu = localItu(lat, lon)
    if (!itu) return null
    info(`[FMLOGO] PI ${pi} @${freqKhz} not found in fmdx -> trying ${itu}/${pi}`)
    m = { i: itu, n: '' }
  }
  for (const ext of ['svg', 'png']) {                 // deja in cache pe disc?
    const f = path.join(LOGO_DIR, `${m.i.toUpperCase()}_${pi}.${ext}`)
    if (fs.existsSync(f)) return f
  }
  return fetchLogo(m.i, pi, m.n)
}

// Emitatoarele din baza fmdx pentru frecventa + PI (pop-up harta la hover pe PI)
function scoreOf(c, lat, lon) {
  const d = Math.max(haversine(lat, lon, c.la, c.lo), 0.1)
  const erp = c.e > 0 ? c.e : 1
  return erp === 0.001 ? erp / d : (10 * Math.log10(erp * 1000)) / d
}

function bearing(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180
  const y = Math.sin((lon2 - lon1) * rad) * Math.cos(lat2 * rad)
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos((lon2 - lon1) * rad)
  return Math.round((Math.atan2(y, x) / rad + 360) % 360)
}

// Toate emitatoarele de pe o frecventa (si cele fara PI in baza), pentru pop-up-ul fara PI.
// Indexul pe frecvente se face la prima cerere, din amplasamente, si se reface cand se reincarca baza.
const NEAR_KM = 200
let freqIndex = null, freqIndexOf = null
function onFrequency(freqKhz) {
  if (!siteIndex) return []
  if (freqIndexOf !== siteIndex) {
    freqIndex = new Map(); freqIndexOf = siteIndex
    for (const list of siteIndex.values()) for (const s of list) {
      const k = Math.round(s.f * 1000)
      if (!freqIndex.has(k)) freqIndex.set(k, [])
      freqIndex.get(k).push(s)
    }
  }
  return freqIndex.get(freqKhz) || []
}

function registerFmLogo(app) {
  app.get('/fmtx', async (req, res) => {
    const freq = parseInt(req.query.freq)
    const pi = String(req.query.pi || '').toUpperCase().trim()
    if (!(freq >= 64000 && freq <= 108000) || (pi && !/^[0-9A-F]{4}$/.test(pi))) return res.status(400).json({ error: 'bad params' })
    const cfg = readCfg()
    const lat = Number(cfg.location?.lat), lon = Number(cfg.location?.lon)
    if (!lat && !lon) return res.json({ rx: null, list: [], error: 'no location' })
    try { if (!(await ensureDb(lat, lon))) throw new Error() } catch (e) { return res.json({ rx: { lat, lon }, list: [], error: 'db unavailable' }) }
    if (!pi) {
      // fara PI (post neidentificat): ce emite pe frecventa asta in jurul receptorului, cel mai probabil primul
      const near = onFrequency(freq).map(c => ({ c, km: haversine(lat, lon, c.la, c.lo) })).filter(x => x.km <= NEAR_KM)
        .sort((a, b) => scoreOf(b.c, lat, lon) - scoreOf(a.c, lat, lon)).slice(0, 40)
      res.setHeader('Cache-Control', 'no-store')
      return res.json({
        rx: { lat, lon }, near: NEAR_KM, site: null,
        list: near.map(({ c, km }) => ({ name: c.n, ps: c.ps, pi: c.pi || '', loc: c.l || '', itu: c.i, erp: c.e, pol: c.p || '',
                                         lat: c.la, lon: c.lo, km: Math.round(km), az: bearing(lat, lon, c.la, c.lo), best: false }))
      })
    }
    const ps = Number(state.fmFreq) === freq ? (state.fmPS || '') : ''
    const best = lookup(freq, pi, ps, lat, lon)
    const cands = (index?.get(`${freq / 1000}|${pi}`) || []).slice()
      .sort((a, b) => scoreOf(b, lat, lon) - scoreOf(a, lat, lon)).slice(0, 25)
    res.setHeader('Cache-Control', 'no-store')
    res.json({
      rx: { lat, lon },
      list: cands.map(c => ({
        name: c.n, ps: c.ps, loc: c.l || '', itu: c.i, erp: c.e, lat: c.la, lon: c.lo,
        km: Math.round(haversine(lat, lon, c.la, c.lo)), best: c === best
      })),
      // amplasamentul emitatorului probabil, cu toate statiile de acolo (ca pe maps.fmdx.org)
      site: best ? {
        name: best.l || '', itu: best.i,
        km: Math.round(haversine(lat, lon, best.la, best.lo)), az: bearing(lat, lon, best.la, best.lo),
        stations: (siteIndex?.get(best.s || `${best.la},${best.lo}`) || [])
          .slice().sort((a, b) => a.f - b.f || a.n.localeCompare(b.n))
          .map(x => ({ f: x.f, name: x.n, pi: x.pi, erp: x.e, pol: x.p, cur: x === best }))
      } : null
    })
  })

  app.get('/fmlogo', async (req, res) => {
    const freq = parseInt(req.query.freq)
    const pi = String(req.query.pi || '').toUpperCase().trim()
    if (!(freq >= 64000 && freq <= 108000) || !/^[0-9A-F]{4}$/.test(pi) || pi === '0000') return res.status(404).end()
    const key = `${freq}|${pi}`
    const neg = negCache.get(key)
    if (neg && Date.now() - neg < NEG_TTL_MS) return res.status(404).end()
    try {
      if (!pending.has(key)) pending.set(key, resolveLogo(freq, pi).finally(() => pending.delete(key)))
      const file = await pending.get(key)
      if (!file) { negCache.set(key, Date.now()); return res.status(404).end() }
      res.setHeader('Cache-Control', 'public, max-age=86400')
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      res.type(file.endsWith('.svg') ? 'image/svg+xml' : 'image/png')
      res.sendFile(path.resolve(file))
    } catch (e) {
      res.status(404).end()
    }
  })
}

module.exports = { registerFmLogo }
