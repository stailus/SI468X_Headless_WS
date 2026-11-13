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

function buildIndex(list) {
  index = new Map()
  for (const s of list) {
    const k = `${s.f}|${s.pi}`
    if (!index.has(k)) index.set(k, [])
    index.get(k).push(s)
  }
}

function needsRefresh(lat, lon) {
  return Date.now() - dbTs > SEVEN_DAYS_MS || haversine(lat, lon, dbLat, dbLon) > MAX_RANGE_KM
}

function loadCache() {
  try {
    const j = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
    dbLat = j.lat; dbLon = j.lon; dbTs = j.ts || 0
    buildIndex(j.stations || [])
    return true
  } catch (e) { return false }
}

async function download(lat, lon) {
  info(`[FMLOGO] Download baza fmdx pentru ${lat},${lon}`)
  const res = await fetch(`https://maps.fmdx.org/api?qth=${lat},${lon}`, { signal: AbortSignal.timeout(90000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const j = await res.json()
  const out = []
  for (const loc of Object.values(j.locations || {})) {
    if (!loc || !loc.itu || loc.lat == null || loc.lon == null) continue
    if (haversine(lat, lon, loc.lat, loc.lon) > MAX_RANGE_KM) continue
    for (const s of loc.stations || []) {
      if (!s || s.inactive) continue
      const f = Number(s.freq)
      if (!(f >= 87.5 && f <= 108)) continue
      const pi = String(s.pi || '').toUpperCase().trim()
      if (!pi) continue
      out.push({ f, pi, ps: s.ps || '', e: Number(s.erp) || 1, n: s.station || '', i: loc.itu, la: loc.lat, lo: loc.lon })
    }
  }
  dbLat = lat; dbLon = lon; dbTs = Date.now()
  buildIndex(out)
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(DB_FILE, JSON.stringify({ lat, lon, ts: dbTs, stations: out }))
  info(`[FMLOGO] Baza fmdx: ${out.length} emitatoare FM, ${index.size} chei`)
}

async function ensureDb(lat, lon) {
  if (index && !needsRefresh(lat, lon)) return true
  if (!index) loadCache()
  if (index && !needsRefresh(lat, lon)) return true
  if (!dbPromise) {
    dbPromise = download(lat, lon)
      .catch(e => warn(`[FMLOGO] Download baza fmdx esuat: ${e.message}`))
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
  info(`[FMLOGO] Fara logo pt ${pi} (${itu} ${station}), incercat: ${urls.join(' ')}`)
  return null
}

async function resolveLogo(freqKhz, pi) {
  const cfg = readCfg()
  const lat = Number(cfg.location?.lat), lon = Number(cfg.location?.lon)
  if (!lat && !lon) throw new Error('fara locatie')    // nu se retine ca negativ
  if (!(await ensureDb(lat, lon))) throw new Error('baza fmdx indisponibila')
  const ps = Number(state.fmFreq) === freqKhz ? (state.fmPS || '') : ''
  let m = lookup(freqKhz, pi, ps, lat, lon)
  if (!m) {
    // PI-ul nu e in baza fmdx (ex. PI nestandard) -> incearca direct {ITU local}/{PI}
    const itu = localItu(lat, lon)
    if (!itu) return null
    info(`[FMLOGO] PI ${pi} @${freqKhz} negasit in fmdx -> incerc ${itu}/${pi}`)
    m = { i: itu, n: '' }
  }
  for (const ext of ['svg', 'png']) {                 // deja in cache pe disc?
    const f = path.join(LOGO_DIR, `${m.i.toUpperCase()}_${pi}.${ext}`)
    if (fs.existsSync(f)) return f
  }
  return fetchLogo(m.i, pi, m.n)
}

function registerFmLogo(app) {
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
      res.type(file.endsWith('.svg') ? 'image/svg+xml' : 'image/png')
      res.sendFile(path.resolve(file))
    } catch (e) {
      res.status(404).end()
    }
  })
}

module.exports = { registerFmLogo }
