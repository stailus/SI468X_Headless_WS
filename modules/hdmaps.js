// hdmaps.js — harti TTN din HD Radio (posturi iHeart): trafic + radar meteo
//
// FW (HDMAP=1) trimite pachetele brute ale serviciului de date "TTN STM":
//   $HDRAW=<port hex>,<len>,<hex>
// Fiecare pachet = antet LOT + fragment (ca la coperti, vezi Si468x_FM.cpp):
//   [0] hdrlen, [2..3] LOT id, [4..7] seq (fragmentul nr.), daca hdrlen >= 24:
//   [16..19] marime fisier, [20..23] MIME, [24..hdrlen) nume fisier
//   fragmentul incepe la hdrlen; offset in fisier = seq * 256
// Fisierele (ca in nrsc5-gui):
//   TMT_..._<rand 1-3>_<col 1-3>_<YYYYMMDD_HHMM>...png  — harta trafic, 9 bucati 200x200
//   DWRO_<zona>_..._<YYYYMMDD_HHMM>...png               — radar meteo (transparent)
//   DWRI_...                                             — text: DWR_Area_ID="..",
//                                                          Coordinates=..(lat,lon)..(lat,lon)
//   TMI_... / DWRI_...                                   — text: randuri/coloane, coordonate
// Bucatile stau in MEMORIE; cand un set e complet il lipim (pngjs) intr-o singura
// imagine. Pe disc, un folder pe frecventa, data/hd-maps/<freqKHz>/:
//   traffic.png/.json, radar.png/.json  — ultimele primite (cu coordonatele)
//   frame-YYYYMMDD-HHMM.png + frames.json — ultimele 12 cadre (trafic + radar
//   combinate), pentru animatie; cel mai vechi se sterge automat
// si data/hd-maps/info.json (TMI/DWRI: coordonate, legenda; vin rar).
// Fisierele brute doar cu config.hdMap.saveRaw = true (in data/hd-maps/raw/).
// Rute: GET /hdmap/info, /hdmap/frame/<nume>, /hdmap/traffic.png, /hdmap/radar.png
//       [?freq=<kHz>, implicit frecventa curenta]
// WS:   { type: 'hdMap', freq, frames, traffic, radar }

const fs = require('fs')
const path = require('path')
const { info, warn } = require('./logger')
let PNG = null
try { PNG = require('pngjs').PNG } catch (e) { warn('[HDMAP] pngjs missing (npm install pngjs) — maps will not be composed') }

const DIR = path.resolve('./data/hd-maps')
const FRAG = 256
const MAX_SIZE = 512 * 1024
const STALE_MS = 15 * 60 * 1000

const lots = new Map()   // "<port>:<lot>" -> { frags: Map(seq -> Buffer), size, name, mime, ts }
const portMime = new Map()   // port -> MIME (din $HDMAPPORT=)
const hereState = new Map()  // port -> { sync, payloadLen, buf, idx, lastTs }

const MIME_HERE_IMAGE = 0xB7F03DFC

// $HDMAPPORT=0404,B7F03DFC
// serviciul de harti al statiei curente (indicatorul MAP din pagina): 'HERE' / 'TTN' / null
let mapSvc = null
function setMapSvc(v) {
  if (mapSvc === v) return
  mapSvc = v
  if (broadcastFn) broadcastFn({ type: 'hdMapStatus', freq: curFreq(), svc: mapSvc })
}

function onPort(line) {
  const m = line.match(/^\$HDMAPPORT=([0-9A-Fa-f]{4}),([0-9A-Fa-f]{8})/)
  if (!m) return
  portMime.set(m[1].toUpperCase(), parseInt(m[2], 16) >>> 0)
  setMapSvc((parseInt(m[2], 16) >>> 0) === MIME_HERE_IMAGE ? 'HERE' : 'TTN')
  info(`[HDMAP] port ${m[1].toUpperCase()} = ${m[2].toUpperCase()}${parseInt(m[2], 16) >>> 0 === MIME_HERE_IMAGE ? ' (HERE Images)' : ' (TTN STM)'}`)
}

// ── Verificare PNG (semnatura, CRC pe fiecare chunk, IEND) ──────────────────
// Chip-ul nu da numarul de secventa al pachetelor, deci un pachet pierdut (semnal
// slab) nu se vede la asamblare: imaginea iese stricata. O salvam doar daca e valida.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf, start, end) {
  let c = 0xFFFFFFFF
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}
function pngValid(b) {
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504E47 || b.readUInt32BE(4) !== 0x0D0A1A0A) return false
  let off = 8
  while (off + 12 <= b.length) {
    const len = b.readUInt32BE(off)
    if (off + 12 + len > b.length) return false
    const type = b.toString('latin1', off + 4, off + 8)
    if (crc32(b, off + 4, off + 8 + len) !== b.readUInt32BE(off + 8 + len)) return false
    if (type === 'IEND') return true
    off += 12 + len
  }
  return false
}
let hereOk = 0, hereBad = 0

// ── HERE Images: flux de octeti (portat din nrsc5 src/here_images.c) ────────
// sincronizare FF F7 FF F7 + lungime (2 octeti), apoi payload+2:
//   [0] tip<<4 | seq (8 = trafic, 13 = meteo), [2..3] n1 (nr. bucata trafic 1-9),
//   [4..5] n2, [9..12] timestamp, [14..26] coordonate (lat1,lon1,lat2,lon2 /100000),
//   [27] lungime nume, [28..] nume, [32+nl..33+nl] lungime fisier, [34+nl..] fisier
function herePush(port, buf) {
  let st = hereState.get(port)
  if (!st) { st = { sync: 0n, payloadLen: -1, buf: Buffer.alloc(65538), idx: 0, lastTs: {} }; hereState.set(port, st) }
  for (const b of buf) {
    st.sync = ((st.sync << 8n) | BigInt(b)) & 0xFFFFFFFFFFFFn
    // Sincronizarea o cautam MEREU, nu doar intre cadre: fara numere de secventa
    // nu stim cand s-a pierdut un pachet, iar un cadru stricat ar "inghiti" si
    // inceputul cadrului urmator. Un FFF7FFF7 intr-o imagine e foarte improbabil.
    if (((st.sync >> 16n) & 0xFFFFFFFFn) === 0xFFF7FFF7n) {
      if (st.payloadLen !== -1 && st.idx > 6) hereBad++   // cadru intrerupt
      st.payloadLen = Number(st.sync & 0xFFFFn)
      st.idx = 0
      continue
    }
    if (st.payloadLen !== -1) {
      st.buf[st.idx++] = b
      if (st.idx === st.payloadLen + 2) {
        try { hereProcess(port, st, st.buf.subarray(0, st.idx)) } catch (e) { warn(`[HDMAP] HERE: ${e.message}`) }
        st.payloadLen = -1
      }
    }
  }
}

function hereProcess(port, st, b) {
  if (b.length < 28) return
  const type = b[0] >> 4
  if (type !== 8 && type !== 13) return
  const n1 = (b[2] << 8) | b[3]
  const ts = ((b[9] << 24) | (b[10] << 16) | (b[11] << 8) | b[12]) >>> 0
  const sgn = (v, neg) => neg ? -v : v
  const lat1 = sgn(((b[14] & 0x7f) << 18) | (b[15] << 10) | (b[16] << 2) | (b[17] >> 6), b[14] & 0x80) / 100000
  const lon1 = sgn(((b[17] & 0x1f) << 20) | (b[18] << 12) | (b[19] << 4) | (b[20] >> 4), b[17] & 0x20) / 100000
  const lat2 = sgn(((b[20] & 0x07) << 22) | (b[21] << 14) | (b[22] << 6) | (b[23] >> 2), b[20] & 0x08) / 100000
  const lon2 = sgn(((b[23] & 0x01) << 24) | (b[24] << 16) | (b[25] << 8) | b[26], b[23] & 0x02) / 100000
  const nl = b[27]
  if (b.length < 34 + nl) return
  const fileLen = (b[32 + nl] << 8) | b[33 + nl]
  if (b.length < 34 + nl + fileLen) return
  const name = b.subarray(28, 28 + nl).toString('latin1').replace(/[^\x20-\x7E]/g, '_')
  const slot = type === 8 ? n1 : 0
  if (st.lastTs[slot] === ts) return      // aceeasi imagine, deja primita intreaga
  const img = b.subarray(34 + nl, 34 + nl + fileLen)
  const kindTxt = type === 8 ? `HERE traffic tile ${n1}` : 'HERE weather'
  if (/\.png$/i.test(name) && !pngValid(img)) {
    hereBad++
    info(`[HDMAP] ${kindTxt}: incomplete (lost packets), dropped — ok ${hereOk} / bad ${hereBad}`)
    return                                // la urmatoarea retransmisie poate iese intreaga
  }
  hereOk++
  st.lastTs[slot] = ts
  const fname = `HERE_${type === 8 ? 'traffic_' + n1 : 'weather'}_${ts}_${name || 'img.png'}`
  if (saveRaw()) save(port, 0, fname, Buffer.from(img), kindTxt)
  const rc = name.match(/_(\d+)_(\d+)_[^_]*\.png$/i)     // trafficMap_<r>_<c>_... (de la 0)
  onHereImage({
    traffic: type === 8, tile: n1, count: (b[4] << 8) | b[5], ts,
    r: rc ? +rc[1] : Math.floor((n1 - 1) / 3), c: rc ? +rc[2] : (n1 - 1) % 3,
    bounds: { n: Math.max(lat1, lat2), s: Math.min(lat1, lat2), w: Math.min(lon1, lon2), e: Math.max(lon1, lon2) },
    png: Buffer.from(img)
  })
}
let lastPacketLog = 0
let packets = 0

function onRaw(line) {
  const m = line.match(/^\$HDRAW=([0-9A-Fa-f]{4}),(\d+),([0-9A-Fa-f]*)$/)
  if (!m) return
  const port = m[1].toUpperCase()
  const pay = Buffer.from(m[3], 'hex')
  if (portMime.get(port) === MIME_HERE_IMAGE) {
    packets++
    if (Date.now() - lastPacketLog > 30000) {
      lastPacketLog = Date.now()
      info(`[HDMAP] receiving: ${packets} packets so far (HERE stream on ${port})`)
    }
    herePush(port, pay)
    return
  }
  if (pay.length < 8) return
  const hdrlen = pay[0]
  if (hdrlen < 8 || hdrlen > pay.length) return
  const lot = pay.readUInt16LE(2)
  const seq = pay.readUInt32LE(4)
  if (seq > MAX_SIZE / FRAG) return
  const frag = pay.subarray(hdrlen)

  packets++
  if (Date.now() - lastPacketLog > 30000) {
    lastPacketLog = Date.now()
    info(`[HDMAP] receiving: ${packets} packets so far, ${lots.size} files in progress`)
  }

  const key = `${port}:${lot}`
  let o = lots.get(key)
  if (!o) {
    o = { frags: new Map(), size: 0, name: '', mime: 0, ts: Date.now(), done: false }
    lots.set(key, o)
    cleanup()
  }
  o.ts = Date.now()
  if (o.done) return
  if (hdrlen >= 24) {
    o.size = pay.readUInt32LE(16)
    o.mime = pay.readUInt32LE(20)
    o.name = pay.subarray(24, hdrlen).toString('latin1').replace(/[^\x20-\x7E]/g, '_')
  }
  if (frag.length && !o.frags.has(seq)) o.frags.set(seq, Buffer.from(frag))

  if (!o.size || o.size > MAX_SIZE) return
  const need = Math.ceil(o.size / FRAG)
  for (let i = 0; i < need; i++) if (!o.frags.has(i)) return

  o.done = true
  const buf = Buffer.alloc(o.size)
  for (let i = 0; i < need; i++) o.frags.get(i).copy(buf, i * FRAG)
  o.frags.clear()
  if (saveRaw()) save(port, lot, o.name, buf)
  try { onTtnFile(o.name, buf) } catch (e) { warn(`[HDMAP] ${o.name}: ${e.message}`) }
}

function save(port, lot, name, buf, kindOverride) {
  const safe = (name || `lot_${port}_${lot}.bin`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)
  try {
    const rawDir = path.join(DIR, 'raw')
    fs.mkdirSync(rawDir, { recursive: true })
    const file = path.join(rawDir, safe)
    if (!fs.existsSync(file)) fs.writeFileSync(file, buf)
    let kind = kindOverride || 'file'
    if (kindOverride) { /* HERE */ }
    else if (/^TMT_/.test(safe)) kind = 'traffic tile'
    else if (/^DWRO_/.test(safe)) kind = 'weather overlay'
    else if (/^DWRI_/.test(safe)) kind = 'weather info'
    info(`[HDMAP] ${kind}: ${safe} (${buf.length} bytes, port ${port}, LOT ${lot})`)
    if (kind === 'weather info') info(`[HDMAP] ${buf.toString('latin1').replace(/\s+/g, ' ').slice(0, 300)}`)
  } catch (e) {
    warn(`[HDMAP] save error: ${e.message}`)
  }
}

// ═════════════════════════ Harti: memorie + lipire ══════════════════════════
const LATEST = new Map()      // freqKHz -> { traffic, radar }  fiecare { png, bounds, stamp, source, legend? }
const FRAMES_MAX = 12         // ~2 ore la o harta / 10 min
const FRAMES_SPAN_MS = 2 * 3600 * 1000   // cadre mai vechi de 2 ore fata de cel nou se sterg
let freqGetter = () => 0
const curFreq = () => Number(freqGetter()) || 0
function slot(freq) {
  if (!LATEST.has(freq)) LATEST.set(freq, { traffic: null, radar: null })
  return LATEST.get(freq)
}
// data/hd-maps/<freqKHz>/ : traffic.png/.json, radar.png/.json, frame-YYYYMMDD-HHMM.png, frames.json
const freqDir = (freq) => path.join(DIR, String(freq))
function loadFromDisk(freq, kind) {
  try {
    const png = fs.readFileSync(path.join(freqDir(freq), `${kind}.png`))
    const meta = JSON.parse(fs.readFileSync(path.join(freqDir(freq), `${kind}.json`), 'utf8'))
    return { png, ...meta }
  } catch (e) { return null }
}
function getLatest(freq, kind) {
  const sl = slot(freq)
  if (!sl[kind]) sl[kind] = loadFromDisk(freq, kind)
  return sl[kind]
}
function loadFrames(freq) {
  try {
    const a = JSON.parse(fs.readFileSync(path.join(freqDir(freq), 'frames.json'), 'utf8'))
    return Array.isArray(a) ? a : []
  } catch (e) { return [] }
}
function saveFrames(freq, frames) {
  fs.writeFileSync(path.join(freqDir(freq), 'frames.json'), JSON.stringify(frames, null, 2))
}

// TMI / DWRI vin rar (DWRI ~o data pe ora) -> tinute si pe disc (info.json)
const INFO_FILE = path.join(DIR, 'info.json')
let ttnInfo = {}       // area -> { rows, cols, bounds }   (TMI)
let ttnRadarInfo = {}  // area -> { bounds, legend }        (DWRI)
try {
  const j = JSON.parse(fs.readFileSync(INFO_FILE, 'utf8'))
  ttnInfo = j.ttnInfo || {}; ttnRadarInfo = j.ttnRadarInfo || {}
} catch (e) { /* inca nu exista */ }
function saveInfo() {
  try {
    fs.mkdirSync(DIR, { recursive: true })
    fs.writeFileSync(INFO_FILE, JSON.stringify({ ttnInfo, ttnRadarInfo }, null, 2))
  } catch (e) { warn(`[HDMAP] info save: ${e.message}`) }
}
const ttnTiles = new Map()   // "area|stamp" -> Map("r_c" -> png)
// HERE: ultima bucata intreaga pe fiecare pozitie. Statia trimite fiecare bucata o
// singura data la 5 min (ciclu nou = imagine noua), iar pe semnal slab rar vin toate 9
// intregi in acelasi ciclu. Compunem harta din cele mai noi bucati, fiecare de cel
// mult HERE_REUSE_S fata de ciclul curent (traficul nu se schimba mult in 15 min).
const hereLatest = new Map() // "r_c" -> { ts, png, bounds }
const HERE_REUSE_S = 15 * 60
const HERE_SETTLE_MS = 60 * 1000   // fara bucata noua 60 s = ciclul s-a terminat
let hereCycle = null               // { ts, count, timer }
let broadcastFn = null
let cfgCache = { t: 0, v: false }

function saveRaw() {
  if (Date.now() - cfgCache.t > 10000) {
    try { cfgCache.v = JSON.parse(fs.readFileSync('./config.json', 'utf8')).hdMap?.saveRaw === true } catch (e) { cfgCache.v = false }
    cfgCache.t = Date.now()
  }
  return cfgCache.v
}

function parseCoords(str) {
  const pts = []
  for (const m of String(str || '').matchAll(/\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/g)) pts.push([+m[1], +m[2]])
  return pts
}
function boundsOf(pts) {
  if (!pts.length) return null
  return { n: Math.max(...pts.map(p => p[0])), s: Math.min(...pts.map(p => p[0])),
           w: Math.min(...pts.map(p => p[1])), e: Math.max(...pts.map(p => p[1])) }
}
function kv(text) {
  const o = {}
  for (const m of text.matchAll(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/gm)) o[m[1]] = m[2].trim()
  return o
}
// "20261118_1544" (UTC) -> ISO
function stampIso(d, t) { return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:00Z` }

function compose(tiles, rows, cols) {
  if (!PNG) return null
  const dec = new Map()
  let tw = 0, th = 0
  for (const [k, buf] of tiles) {
    const im = PNG.sync.read(buf)
    dec.set(k, im); tw = im.width; th = im.height
  }
  const out = new PNG({ width: tw * cols, height: th * rows })
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const im = dec.get(`${r}_${c}`)
    if (!im) continue
    for (let y = 0; y < Math.min(th, im.height); y++) {
      const src = y * im.width * 4
      const dst = ((r * th + y) * out.width + c * tw) * 4
      im.data.copy(out.data, dst, src, src + Math.min(tw, im.width) * 4)
    }
  }
  return PNG.sync.write(out)
}

function writeMeta(freq, kind, entry) {
  const { png: _p, ...m } = entry
  fs.writeFileSync(path.join(freqDir(freq), `${kind}.json`), JSON.stringify(m, null, 2))
}

function publish(kind, png, meta) {
  const freq = curFreq()
  if (!freq) return
  const entry = { png, freq, ...meta, received: new Date().toISOString() }
  slot(freq)[kind] = entry
  try {
    fs.mkdirSync(freqDir(freq), { recursive: true })
    fs.writeFileSync(path.join(freqDir(freq), `${kind}.png`), png)
    writeMeta(freq, kind, entry)
  } catch (e) { warn(`[HDMAP] save ${kind}: ${e.message}`) }
  info(`[HDMAP] ${freq / 1000} ${kind} map ${meta.stamp} (${meta.source}, ${png.length} bytes)`)
  try { updateFrames(freq, kind) } catch (e) { warn(`[HDMAP] frame: ${e.message}`) }
}

// ── Cadre pentru animatie: trafic + ultimul radar, combinate pe server ──────
// Trafic nou  -> cadru nou (trafic + cel mai recent radar), cel mai vechi se sterge.
// Radar nou   -> refacem ultimul cadru cu radarul nou (traficul vine la :44, radarul la :45).
const RADAR_OPACITY = 0.65
function overlayRadar(trafficPng, tb, radarPng, rb) {
  const t = PNG.sync.read(trafficPng)
  if (!radarPng || !rb || !tb) return PNG.sync.write(t)
  const r = PNG.sync.read(radarPng)
  const W = t.width, H = t.height, RW = r.width, RH = r.height
  const rd = r.data, td = t.data
  const px = (x, y, c) => rd[(y * RW + x) * 4 + c]
  for (let y = 0; y < H; y++) {
    const lat = tb.n - (y + 0.5) / H * (tb.n - tb.s)
    const fy = (rb.n - lat) / (rb.n - rb.s) * RH - 0.5
    if (fy < 0 || fy > RH - 1) continue
    const y0 = Math.floor(fy), y1 = Math.min(y0 + 1, RH - 1), wy = fy - y0
    for (let x = 0; x < W; x++) {
      const lon = tb.w + (x + 0.5) / W * (tb.e - tb.w)
      const fx = (lon - rb.w) / (rb.e - rb.w) * RW - 0.5
      if (fx < 0 || fx > RW - 1) continue
      const x0 = Math.floor(fx), x1 = Math.min(x0 + 1, RW - 1), wx = fx - x0
      // bilinear, cu alpha premultiplicat (marginile ploii netede)
      const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy
      const a = (px(x0, y0, 3) * w00 + px(x1, y0, 3) * w10 + px(x0, y1, 3) * w01 + px(x1, y1, 3) * w11) / 255
      if (a <= 0.01) continue
      const o = (y * W + x) * 4
      const k = a * RADAR_OPACITY
      for (let c = 0; c < 3; c++) {
        const v = (px(x0, y0, c) * px(x0, y0, 3) * w00 + px(x1, y0, c) * px(x1, y0, 3) * w10 +
                   px(x0, y1, c) * px(x0, y1, 3) * w01 + px(x1, y1, c) * px(x1, y1, 3) * w11) / (a * 255)
        td[o + c] = Math.round(td[o + c] * (1 - k) + v * k)
      }
    }
  }
  return PNG.sync.write(t)
}

function updateFrames(freq, kind) {
  if (!PNG) return
  const tr = getLatest(freq, 'traffic')
  if (!tr) return                                   // fara harta de trafic nu avem cadru
  const ra = getLatest(freq, 'radar')
  const frames = loadFrames(freq)
  const name = 'frame-' + tr.stamp.slice(0, 16).replace(/[-:]/g, '').replace('T', '-') + '.png'
  const last = frames[frames.length - 1]
  if (kind === 'radar' && (!last || last.file !== name)) return   // radar fara cadru de trafic nou
  const png = overlayRadar(tr.png, tr.bounds, ra && ra.png, ra && ra.bounds)
  fs.writeFileSync(path.join(freqDir(freq), name), png)
  const entry = { file: name, traffic: tr.stamp, radar: ra ? ra.stamp : null, source: tr.source }
  if (tr.oldTiles) { entry.oldTiles = tr.oldTiles; entry.oldMaxMin = tr.oldMaxMin }   // HERE: bucati refolosite
  if (last && last.file === name) frames[frames.length - 1] = entry
  else frames.push(entry)
  // revenit pe frecventa dupa ore: cadrele vechi nu se amesteca cu cele noi
  const newest = Date.parse(entry.traffic)
  while (frames.length > FRAMES_MAX ||
         (frames.length > 1 && newest - Date.parse(frames[0].traffic) > FRAMES_SPAN_MS)) {
    const old = frames.shift()
    try { fs.unlinkSync(path.join(freqDir(freq), old.file)) } catch (e) {}
  }
  saveFrames(freq, frames)
  if (broadcastFn) broadcastFn({ type: 'hdMap', freq, frames: frames.length, traffic: tr.stamp, radar: entry.radar })
}

// TTN (iHeart): fisiere LOT complete
function onTtnFile(name, buf) {
  let m
  if ((m = name.match(/^TMI_([^_]+)_/))) {
    const k = kv(buf.toString('latin1'))
    const pts = Object.keys(k).filter(x => /^CoordinatesRow/i.test(x)).flatMap(x => parseCoords(k[x]))
    ttnInfo[m[1]] = { rows: +k.NumRows || 3, cols: +k.NumColumns || 3, bounds: boundsOf(pts) }
    saveInfo()
    return
  }
  if ((m = name.match(/^DWRI_([^_]+)_/))) {
    const k = kv(buf.toString('latin1'))
    const legend = {}
    for (const x of ['Rain', 'MixIce', 'Snow']) {
      const v = k['Legend_' + x]
      if (v) legend[x] = [...v.matchAll(/\((\d+),\((\d+),(\d+),(\d+)\)\)/g)].map(q => `rgb(${q[2]},${q[3]},${q[4]})`)
    }
    ttnRadarInfo[m[1]] = { bounds: boundsOf(parseCoords(k.Coordinates)), legend }
    saveInfo()
    // radarul primit inainte de DWRI: ii completam coordonatele / legenda
    const f = curFreq(), r = f && getLatest(f, 'radar')
    if (r && r.area === m[1] && r.source === 'TTN') {
      r.bounds = ttnRadarInfo[m[1]].bounds; r.legend = legend
      try { writeMeta(f, 'radar', r) } catch (e) {}
    }
    return
  }
  if ((m = name.match(/^DWRO_([^_]+)_.*?_(\d{8})_(\d{4})/))) {
    const ri = ttnRadarInfo[m[1]] || {}
    publish('radar', buf, { stamp: stampIso(m[2], m[3]), source: 'TTN', area: m[1],
                            bounds: ri.bounds || null, legend: ri.legend || null })
    return
  }
  if ((m = name.match(/^TMT_([^_]+)_(\d+)_(\d+)_(\d{8})_(\d{4})/))) {
    const area = m[1], r = +m[2] - 1, c = +m[3] - 1, stamp = stampIso(m[4], m[5])
    const ti = ttnInfo[area] || { rows: 3, cols: 3, bounds: null }
    const key = `${area}|${stamp}`
    if (!ttnTiles.has(key)) ttnTiles.set(key, new Map())
    const set = ttnTiles.get(key)
    set.set(`${r}_${c}`, buf)
    // pastram doar ultimele 2 seturi in lucru
    while (ttnTiles.size > 2) ttnTiles.delete(ttnTiles.keys().next().value)
    if (set.size === ti.rows * ti.cols) {
      const png = compose(set, ti.rows, ti.cols)
      ttnTiles.delete(key)
      if (png) publish('traffic', png, { stamp, source: 'TTN', area, bounds: ti.bounds })
    }
  }
}

// HERE Images (alte posturi): bucati trafic 3x3 (0-based) + radar
function onHereImage(im) {
  const stamp = new Date(im.ts * 1000).toISOString()
  if (!im.traffic) {
    publish('radar', im.png, { stamp, source: 'HERE', bounds: im.bounds, legend: null })
    return
  }
  const n = im.count || 9
  // ciclu nou: intai incheiem ciclul vechi (inainte sa suprascriem pozitia cu bucata noua)
  if (hereCycle && hereCycle.ts !== im.ts) hereComposeCycle()
  hereLatest.set(`${im.r}_${im.c}`, { ts: im.ts, png: im.png, bounds: im.bounds })
  if (!hereCycle) hereCycle = { ts: im.ts, count: n, timer: null }
  clearTimeout(hereCycle.timer)
  // ultima pozitie din ciclu -> compunem acum; altfel cand nu mai vine nimic
  if (im.tile >= n) hereComposeCycle()
  else hereCycle.timer = setTimeout(hereComposeCycle, HERE_SETTLE_MS)
}

function hereComposeCycle() {
  const cyc = hereCycle
  hereCycle = null
  if (!cyc) return
  clearTimeout(cyc.timer)
  const side = Math.round(Math.sqrt(cyc.count)) || 3
  const tiles = new Map()
  let bounds = null, old = 0, maxAge = 0
  for (let r = 0; r < side; r++) for (let c = 0; c < side; c++) {
    const t = hereLatest.get(`${r}_${c}`)
    if (!t || cyc.ts - t.ts > HERE_REUSE_S || t.ts > cyc.ts) {
      info(`[HDMAP] HERE traffic ${new Date(cyc.ts * 1000).toISOString().slice(11, 16)}: tile ${r * side + c + 1} missing, no map`)
      return
    }
    tiles.set(`${r}_${c}`, t.png)
    if (t.ts < cyc.ts) { old++; maxAge = Math.max(maxAge, cyc.ts - t.ts) }
    const b = t.bounds
    bounds = bounds ? { n: Math.max(bounds.n, b.n), s: Math.min(bounds.s, b.s),
                        w: Math.min(bounds.w, b.w), e: Math.max(bounds.e, b.e) } : { ...b }
  }
  const png = compose(tiles, side, side)
  if (!png) return
  const meta = { stamp: new Date(cyc.ts * 1000).toISOString(), source: 'HERE', bounds }
  if (old) { meta.oldTiles = old; meta.oldMaxMin = Math.round(maxAge / 60) }
  publish('traffic', png, meta)
}

function registerHdMaps(app) {
  const freqOf = (req) => Number(req.query.freq) || curFreq()
  const noCache = (res) => res.setHeader('Cache-Control', 'no-store, max-age=0')
  // ultimele imagini brute (fara combinare)
  for (const kind of ['traffic', 'radar']) {
    app.get(`/hdmap/${kind}.png`, (req, res) => {
      noCache(res)
      const e = getLatest(freqOf(req), kind)
      if (!e) return res.status(404).end()
      res.type('image/png').send(e.png)
    })
  }
  // un cadru combinat: /hdmap/frame/frame-20261118-1544.png?freq=105100
  app.get('/hdmap/frame/:name', (req, res) => {
    noCache(res)
    if (!/^frame-\d{8}-\d{4}\.png$/.test(req.params.name)) return res.status(404).end()
    const f = path.join(freqDir(freqOf(req)), req.params.name)
    if (!fs.existsSync(f)) return res.status(404).end()
    res.type('image/png').sendFile(f)
  })
  // tot ce trebuie paginii: cadre (vechi -> nou), coordonate, legenda
  app.get('/hdmap/info', (req, res) => {
    noCache(res)
    const freq = freqOf(req)
    // fusul orar al serverului (= al receptorului): pagina afiseaza orele in el,
    // nu in fusul browserului (Stamford vazut din Romania)
    let tz = 'UTC'
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch (e) {}
    const out = { freq, tz, frames: loadFrames(freq), svc: freq === curFreq() ? mapSvc : null }
    for (const kind of ['traffic', 'radar']) {
      const e = getLatest(freq, kind)
      if (e) { const { png, ...m } = e; out[kind] = m }
    }
    res.json(out)
  })
}

function setBroadcast(fn) { broadcastFn = fn }
function setFreqGetter(fn) { freqGetter = fn }

function cleanup() {
  const now = Date.now()
  for (const [k, o] of lots) if (now - o.ts > STALE_MS) lots.delete(k)
}

function reset() {
  lots.clear(); portMime.clear(); hereState.clear(); hereLatest.clear(); packets = 0
  if (hereCycle) { clearTimeout(hereCycle.timer); hereCycle = null }
  setMapSvc(null)
}

module.exports = { onRaw, onPort, reset, registerHdMaps, setBroadcast, setFreqGetter }
