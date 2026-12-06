// figcache.js — date FIC care se repeta rar, tinute pe multiplex (ca la MagicDAB)
//
// PTY, limba, anunturile suportate, service linking, alte multiplexuri (FIG 0/17, 0/5, 0/18,
// 0/6, 0/24) si frecventele (FIG 0/21) pot veni abia dupa cateva minute. Ce s-a primit live se
// tine aici pe EId; la revenirea pe multiplex pagina le arata imediat, marcate "cache" cu ora,
// pana sosesc cele live.
//
// Card SD: in RAM; pe disc (data/figcache.json) doar ce s-a schimbat, la plecarea de pe
// multiplex, o data la 30 min si la oprirea serverului.

const fs = require('fs')
const path = require('path')
const { state } = require('./state')
const { warn } = require('./logger')

const FILE = path.join(__dirname, '../data/figcache.json')
const FLUSH_MS = 30 * 60 * 1000
let db = {}          // EId -> { t, services: { SID: { pty, lang, asu, links, oe, t } }, freqInfo: [], fiT }
let dirty = false

try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {} } catch (e) { db = {} }

const eidKey = () => state.ensemble ? String(state.ensemble).toUpperCase() : null
const sidKey = s => String(s || '').toUpperCase().replace(/^0+(?=.)/, '')

// ce e live acum pe muxul curent -> cache (doar valorile prezente le suprascriu pe cele vechi)
function capture() {
  const k = eidKey()
  if (!k || state.mode !== 'dab') return
  const e = db[k] || (db[k] = { t: 0, services: {}, freqInfo: [], fiT: 0 })
  const now = Date.now()
  for (const s of state.servicesList || []) {
    if (!s.sid) continue
    const sk = sidKey(s.sid)
    const c = e.services[sk] || {}
    const n = { ...c }
    const ext = s.ext || {}
    if (ext.pty) n.pty = ext.pty
    if (ext.lang) n.lang = ext.lang
    if (ext.asu) n.asu = ext.asu
    if (ext.cl && ext.cl.length) n.cl = ext.cl
    if (s.links && s.links.length) n.links = s.links
    if (s.oe && s.oe.length) n.oe = s.oe
    if (JSON.stringify(n) !== JSON.stringify(c)) { n.t = now; e.services[sk] = n; e.t = now; dirty = true }
  }
  const fi = state.freqInfo || []
  if (fi.length) {
    const list = (e.freqInfo || []).slice()
    let ch = false
    for (const f of fi) if (!list.some(x => x.id === f.id && x.khz === f.khz)) { list.push(f); ch = true }
    if (ch) { e.freqInfo = list; e.fiT = now; e.t = now; dirty = true }
  }
}

// cache-ul muxului curent pe servicii (svc.cache) si state.freqInfoCache
function attach() {
  const e = db[eidKey()]
  if (!e) { state.freqInfoCache = null; return }
  for (const s of state.servicesList || []) {
    if (!s.sid) continue
    const c = e.services[sidKey(s.sid)]
    s.cache = c || undefined
  }
  state.freqInfoCache = e.freqInfo && e.freqInfo.length ? { list: e.freqInfo, t: e.fiT } : null
}

function flush() {
  if (!dirty) return
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(db))
    dirty = false
  } catch (e) { warn(`FIC cache write error: ${e.message}`) }
}

setInterval(() => { capture(); flush() }, FLUSH_MS).unref()
process.on('exit', () => { try { capture() } catch (e) {} flush() })

module.exports = { capture, attach, flush }
