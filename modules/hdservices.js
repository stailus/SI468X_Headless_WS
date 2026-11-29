// hdservices.js — inventarul serviciilor de date HD Radio vazute pe fiecare frecventa
//
// Sursa: liniile $SIGRAW=<tip>,<lungime>,<hex> (lista de servicii a cipului,
// trimisa de FW doar cu HDDIAG=1). Cautam in ele hash-urile MIME cunoscute
// (din nrsc5, include/nrsc5.h) — in SIG sunt little-endian.
//
// Rezultat:
//  - in log, o singura data pe frecventa+serviciu:  [HDSVC] 105.1 TTN STM weather (EF042E96)
//  - data/hd-services.json  { "<freqKHz>": { name, seen, services: { "<MIME hex>": "<nume>" } } }
// Scop: aflam ce posturi transmit HERE Images (harti trafic + radar meteo) inainte
// sa implementam decodarea.

const fs = require('fs')
const path = require('path')
const { info, warn } = require('./logger')

const FILE = path.resolve('./data/hd-services.json')

const KNOWN = {
  0xBE4B7536: 'Primary image (cover art)',
  0xD9C72536: 'Station logo',
  0x2D42AC3E: 'NAVTEQ',
  0x82F03DFC: 'HERE TPEG',
  0xB7F03DFC: 'HERE Images (traffic map / weather radar)',
  0xEECB55B6: 'HD TMC',
  0x4DC66C5A: 'HDC audio',
  0xBB492AAC: 'Text',
  0x1E653E9C: 'JPEG',
  0x4F328CA0: 'PNG',
  0xB39EBEB2: 'TTN TPEG 1',
  0x4EB03469: 'TTN TPEG 2',
  0x52103469: 'TTN TPEG 3',
  0xFF8422D7: 'TTN STM traffic',
  0xEF042E96: 'TTN STM weather',
}
// prezente la orice post HD -> nu le listam
const SKIP = new Set([0xBE4B7536, 0xD9C72536, 0x4DC66C5A])
// cele care merita anuntate separat
const HIGHLIGHT = new Set([0xB7F03DFC, 0x82F03DFC, 0x2D42AC3E, 0xEECB55B6])

let db = null
function load() {
  if (db) return db
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch (e) { db = {} }
  return db
}
function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify(db, null, 2))
  } catch (e) { warn(`[HDSVC] save error: ${e.message}`) }
}

// $SIGRAW=0,307,0301...
function onSigRaw(line, freqKHz, stationName) {
  const m = line.match(/^\$SIGRAW=(\d),(\d+),([0-9A-Fa-f]*)/)
  if (!m || !freqKHz) return
  const hex = m[3]
  if (hex.length < 8) return
  const bytes = Buffer.from(hex.length % 2 ? hex.slice(0, -1) : hex, 'hex')
  const found = new Map()
  for (let i = 0; i + 4 <= bytes.length; i++) {
    const v = bytes.readUInt32LE(i)
    if (!KNOWN[v] || SKIP.has(v)) continue
    // componenta: 01 [port lo] [port hi] [6 octeti] [MIME] -> portul e la -8/-7
    const port = (i >= 9 && bytes[i - 9] === 0x01) ? (bytes[i - 8] | (bytes[i - 7] << 8)) : 0
    const label = KNOWN[v] + (port ? ` @ port ${port.toString(16).toUpperCase().padStart(4, '0')}` : '')
    found.set(`${v.toString(16).toUpperCase().padStart(8, '0')}${port ? ':' + port.toString(16).toUpperCase().padStart(4, '0') : ''}`, { v, label })
  }
  if (!found.size) return

  const d = load()
  const key = String(freqKHz)
  const e = d[key] || (d[key] = { name: '', seen: '', services: {} })
  let changed = false
  if (stationName && e.name !== stationName) { e.name = stationName; changed = true }
  for (const [key, { v, label }] of found) {
    if (e.services[key] === label) continue
    // intrare veche fara port (versiunea anterioara) -> o inlocuim
    const h = v.toString(16).toUpperCase().padStart(8, '0')
    if (key !== h && e.services[h]) delete e.services[h]
    e.services[key] = label
    changed = true
    const star = HIGHLIGHT.has(v) ? ' ***' : ''
    info(`[HDSVC] ${freqKHz / 1000}${stationName ? ' ' + stationName : ''}: ${label} (${h})${star}`)
  }
  if (changed) { e.seen = new Date().toISOString(); save() }
}

// ── Porturi HD din afara intervalelor implicite (0x1000-0x100F, 0x0800-0x080F) ──
// FW le anunta cu $HDPORTSNEW=0407,0411,... cand le gaseste in SIG; le tinem minte
// si i le trimitem la pornire (HDPORTS=...), ca sa fie active de la prima achizitie
// (altfel FW trebuie sa refaca tune-ul o data). Un port in plus activat nu costa
// nimic, deci o lista veche nu strica; un fisier stricat e ignorat.
const PORTS_FILE = path.resolve('./data/hd-ports.json')
const PORTS_MAX = 32

function loadPorts() {
  try {
    const a = JSON.parse(fs.readFileSync(PORTS_FILE, 'utf8'))
    return Array.isArray(a) ? a.filter(p => /^[0-9A-F]{4}$/.test(p)).slice(0, PORTS_MAX) : []
  } catch (e) { return [] }
}

// $HDPORTSNEW=0407,0411,0408
function onPortsNew(line) {
  const list = line.slice('$HDPORTSNEW='.length).split(',').map(p => p.trim().toUpperCase())
    .filter(p => /^[0-9A-F]{4}$/.test(p))
  const cur = loadPorts()
  const add = list.filter(p => !cur.includes(p))
  if (!add.length) return
  const all = cur.concat(add).slice(0, PORTS_MAX)
  try {
    fs.mkdirSync(path.dirname(PORTS_FILE), { recursive: true })
    fs.writeFileSync(PORTS_FILE, JSON.stringify(all))
    info(`[HDPORTS] saved: ${all.join(',')}`)
  } catch (e) { warn(`[HDPORTS] save error: ${e.message}`) }
}

// pentru secventa de initializare: "HDPORTS=0407,0411" sau null
function initCommand() {
  const ports = loadPorts()
  return ports.length ? `HDPORTS=${ports.join(',')}` : null
}

// ── Frecvente pe care s-a prins HD Radio (marcate pe spectrul FM) ──────────────
// data/hd-stations.json  { "<freqKHz>": { progs, name, last } }
// progs = cele mai multe programe audio vazute simultan (bitii din SUBS)
const STATIONS_FILE = path.resolve('./data/hd-stations.json')
let stations = null
let stationsTimer = null
function loadStations() {
  if (stations) return stations
  try { stations = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8')) } catch (e) { stations = {} }
  if (typeof stations !== 'object' || Array.isArray(stations)) stations = {}
  return stations
}
function saveStationsSoon() {
  if (stationsTimer) return
  stationsTimer = setTimeout(() => {
    stationsTimer = null
    try {
      fs.mkdirSync(path.dirname(STATIONS_FILE), { recursive: true })
      fs.writeFileSync(STATIONS_FILE, JSON.stringify(stations, null, 2))
    } catch (e) { warn(`[HDSTATIONS] save error: ${e.message}`) }
  }, 5000)
}

// Apelat cand HD e prins (digital). Intoarce true daca lista vizibila s-a schimbat.
function noteStation(freqKHz, subs, name) {
  if (!freqKHz) return false
  const d = loadStations()
  const key = String(freqKHz)
  let progs = 0
  for (let m = subs | 0; m; m >>= 1) progs += m & 1
  const e = d[key]
  const now = new Date().toISOString()
  if (!e) {
    d[key] = { progs: Math.max(1, progs), name: name || '', last: now }
    info(`[HDSTATIONS] new: ${freqKHz / 1000}${name ? ' ' + name : ''} (${Math.max(1, progs)} prog)`)
    saveStationsSoon()
    return true
  }
  let changed = false
  if (progs > (e.progs || 0)) { e.progs = progs; changed = true }
  if (name && e.name !== name) { e.name = name; changed = true }
  // "last" il actualizam rar, ca sa nu scriem pe disc la fiecare achizitie
  if (changed || Date.now() - Date.parse(e.last || 0) > 3600000) { e.last = now; saveStationsSoon() }
  return changed
}

// pentru client: { "<freqKHz>": { progs, name } }
function stationList() {
  const out = {}
  for (const [k, v] of Object.entries(loadStations())) out[k] = { progs: v.progs || 1, name: v.name || '' }
  return out
}

module.exports = { onSigRaw, onPortsNew, initCommand, noteStation, stationList }
