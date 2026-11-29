// journaline.js — decodorul Journaline (ETSI TS 102 979): stiri text pe pagini (meniuri si
// mesaje), ca teletextul. Firmware-ul trimite fiecare grup de date MSC asa cum vine:
//   $JML=<SID>,<DATA_SRC/DSCTy>,<SEG_NUM>,<NUM_SEGS>,<grup de date hex>
// Un grup = un obiect intreg (Journaline nu segmenteaza) sau un bloc de management (TOC).
//
// Obiect: ID (2 octeti), descriptor (tip 3 biti, static, comprimat, revizie 3 biti), antet
// extins (lungimea vine din FIG 0/13; la noi se detecteaza, de obicei 0), apoi continutul,
// optional comprimat: 0x08 + deflate brut. Continutul = coduri de control + text UTF-8:
//   0x01 titlu, 0x02 <ID 2 octeti> intrare de meniu, 0x03 text, 0x04 rand de lista,
//   0x05 coloana, 0x10 rand nou, 0x11 despartire de cuvant, 0x1A/0x1B sectiune de date
//   (len-1, date): 0x01 expira, 0x02 timeout, 0x03 link (obiect / URL / telefon / SMS).
// Obiectele se tin in memorie pe SID; un TOC spune ce obiecte nu mai exista.
'use strict'
const zlib = require('zlib')

const MAX_OBJECTS  = 600            // pe serviciu
const MAX_INFLATED = 64 * 1024      // continut decomprimat (protectie)
const TYPES = { 1: 'menu', 2: 'text', 3: 'title', 4: 'list' }
const EPOCH_2000 = 946684800

const services = new Map()          // sid -> { objects: Map(id -> obj), raw: Map(id -> hex), toc, updated, stats }

function svcStore(sid) {
  let s = services.get(sid)
  if (!s) {
    s = { objects: new Map(), raw: new Map(), toc: null, updated: 0, stats: { groups: 0, crc: 0, bad: 0, objects: 0 } }
    services.set(sid, s)
  }
  return s
}

// CRC-16 CCITT (init FFFF, rezultat inversat) peste tot grupul fara ultimii 2 octeti
function crcOk(b) {
  let c = 0xffff
  for (let i = 0; i < b.length - 2; i++) {
    c ^= b[i] << 8
    for (let k = 0; k < 8; k++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
  }
  return ((~c) & 0xffff) === b.readUInt16BE(b.length - 2)
}

// grup de date MSC (EN 300 401 5.3.3) -> { type, data } sau null
function parseGroup(b) {
  if (b.length < 4) return null
  const ext = b[0] & 0x80, crc = b[0] & 0x40, seg = b[0] & 0x20, ua = b[0] & 0x10, type = b[0] & 0x0f
  if (!crc || !crcOk(b)) return { crcError: true }
  let o = 2 + (ext ? 2 : 0)
  if (seg) {
    const last = b[o] & 0x80, n = b.readUInt16BE(o) & 0x7fff
    if (n !== 0 || !last) return null          // obiectele vin intregi
    o += 2
  }
  if (ua) o += 1 + (b[o] & 0x0f)
  if (o > b.length - 2) return null
  return { type, data: b.subarray(o, b.length - 2) }
}

function inflate(buf) {
  for (const fn of [zlib.inflateRawSync, zlib.inflateSync]) {
    try { const out = fn(buf, { maxOutputLength: MAX_INFLATED }); if (out.length) return out } catch (e) {}
  }
  return null
}

// sectiune de date 0x1A (+ continuari 0x1B): o lungime (n-1) si n octeti
function readSection(c, i) {
  const parts = []
  while (i < c.length) {
    const n = c[i] + 1
    parts.push(c.subarray(i + 1, Math.min(c.length, i + 1 + n)))
    i += 1 + n
    if (n < 256 || c[i] !== 0x1b) break
    i++
  }
  return { data: Buffer.concat(parts), next: i }
}

function cleanText(bytes) {
  return Buffer.from(bytes).toString('utf8').replace(/[ \t]+\n/g, '\n').trim()
}

// continutul unui obiect -> { title, items: [{link, text} | {text} | {cells}], links, expires, timeout }
function parseContent(c) {
  const o = { title: '', items: [], links: [] }
  let block = 0, link = null, text = [], cells = [], hasTitle = false
  const flush = () => {
    const t = cleanText(text); text = []
    if (block === 0x01 && !hasTitle) { o.title = t; hasTitle = true }
    else if (block === 0x02) o.items.push({ link, text: t })
    else if (block === 0x03 && t) o.items.push({ text: t })
    else if (block === 0x04) { cells.push(t); if (cells.some(x => x)) o.items.push({ cells }) }
    cells = []; block = 0; link = null
  }
  let i = 0
  while (i < c.length) {
    const b = c[i]
    if (b >= 0x20) {
      let e = i; while (e < c.length && c[e] >= 0x20) e++
      for (let k = i; k < e; k++) text.push(c[k])
      i = e; continue
    }
    i++
    if (b === 0x02) {                                    // intrare de meniu: ID-ul obiectului tinta
      if (i + 2 > c.length) break
      flush(); block = 0x02; link = c.readUInt16BE(i); i += 2
    } else if (b <= 0x04 || (b >= 0x06 && b <= 0x0f)) { flush(); block = b }
    else if (b === 0x05) { if (block === 0x04) { cells.push(cleanText(text)); text = [] } else text.push(0x20) }
    else if (b === 0x10) text.push(0x0a)
    else if (b === 0x11) text.push(0xc2, 0xad)           // despartire de cuvant (soft hyphen)
    else if (b === 0x1a || b === 0x1b) {
      const s = readSection(c, i); i = s.next
      if (b === 0x1a) dataSection(o, s.data)
    } else if (b === 0x1c || b === 0x1d) i++              // cod extins: inca un octet, nedefinit
  }
  flush()
  return o
}

function dataSection(o, d) {
  if (!d.length) return
  const t = d[0], p = d.subarray(1)
  if (t === 0x01 && p.length >= 3) o.expires = EPOCH_2000 + ((p[0] << 16) | (p[1] << 8) | p[2]) * 900
  else if (t === 0x02 && p.length >= 2) o.timeout = p.readUInt16BE(0)
  else if (t === 0x03 && p.length >= 1 && o.links.length < 8) {
    const kind = ['object', 'dab', 'url', 'phone', 'sms'][p[0]]
    if (!kind) return
    const r = p.subarray(1)
    if (kind === 'object') {
      if (r.length >= 2) o.links.push({ kind, target: r.readUInt16BE(0), label: labelText(r.subarray(3)) })
      return
    }
    const z = r.indexOf(0)
    const address = cleanText(z >= 0 ? r.subarray(0, z) : r)
    if (address) o.links.push({ kind, address, label: z >= 0 ? labelText(r.subarray(z + 1)) : '' })
  }
}
function labelText(b) {
  return cleanText(Array.from(b).filter(x => x >= 0x20 || x === 0x10).map(x => x === 0x10 ? 0x20 : x))
}

// obiect brut -> obiect decodat (sau null). Antetul extins: lungimea nu o stim din FIG 0/13,
// asa ca la obiectele comprimate o gasim dupa octetul 0x08 (deflate) urmat de date valide.
function parseObject(raw) {
  if (raw.length < 3) return null
  const desc = raw[2], type = TYPES[desc >> 5]
  if (!type) return null
  let content = null
  if (desc & 0x08) {
    for (let ext = 0; ext <= 8 && 3 + ext < raw.length; ext++) {
      if (raw[3 + ext] !== 0x08) continue
      content = inflate(raw.subarray(4 + ext))
      if (content) break
    }
    if (!content) return null
  } else content = raw.subarray(3)
  return { id: raw.readUInt16BE(0), type, rev: desc & 7, static: !!(desc & 0x10), ...parseContent(content) }
}

// TOC (bloc de management 'T'): obiectele din intervalul acoperit care nu apar au disparut
function applyToc(s, b) {
  if (b.length < 13 || b[0] !== 0x54) return []
  const count = b[2], index = b[3], preceding = b.readUInt16BE(4)
  const entity = b[10], start = 13 + b.readUInt16BE(11)
  if (entity < 2 || index >= count || start > b.length) return []
  const listed = new Set()
  let last = -1
  for (let i = start; i + entity <= b.length; i += entity) { last = b.readUInt16BE(i); listed.add(last) }
  if (last < 0) return []
  s.toc = { objects: b.readUInt16BE(6), timeout: b.readUInt16BE(8) }
  const lo = index === 0 ? 0 : preceding + 1, hi = index + 1 === count ? 0xffff : last
  const gone = []
  for (const id of s.objects.keys()) if (id >= lo && id <= hi && !listed.has(id)) gone.push(id)
  for (const id of gone) { s.objects.delete(id); s.raw.delete(id) }
  return gone
}

function normSid(sid) {
  const v = parseInt(sid, 16)
  return isNaN(v) ? String(sid).toUpperCase() : v.toString(16).toUpperCase().padStart(4, '0')
}

// o linie $JML= -> { sid, changed: [id...] } (changed gol = nimic nou)
function pushLine(payload) {
  const p = payload.split(',')
  if (p.length < 5) return null
  const sid = normSid(p[0])
  const hex = p[4].trim()
  if (!/^([0-9a-f]{2})+$/i.test(hex)) return null
  const s = svcStore(sid)
  s.stats.groups++
  const g = parseGroup(Buffer.from(hex, 'hex'))
  if (!g) { s.stats.bad++; return { sid, changed: [] } }
  if (g.crcError) { s.stats.crc++; return { sid, changed: [] } }
  let changed = []
  if (g.type === 0) {
    if (g.data.length < 3) return { sid, changed }
    const id = g.data.readUInt16BE(0)
    const key = g.data.toString('hex')
    if (s.raw.get(id) === key) return { sid, changed }        // repetat neschimbat
    const obj = parseObject(g.data)
    if (!obj) { s.stats.bad++; return { sid, changed } }
    s.objects.delete(id)
    s.objects.set(id, obj); s.raw.set(id, key); s.stats.objects++
    while (s.objects.size > MAX_OBJECTS) {                     // cel mai vechi primit pleaca
      const old = s.objects.keys().next().value
      s.objects.delete(old); s.raw.delete(old)
    }
    changed = [id]
  } else if (g.type === 6) changed = applyToc(s, g.data)
  if (changed.length) s.updated = Date.now()
  return { sid, changed }
}

function count(sid) { const s = services.get(normSid(sid)); return s ? s.objects.size : 0 }

// pentru pagina: toate obiectele serviciului (pagina navigheaza singura intre ele)
function dump(sid) {
  const s = services.get(normSid(sid))
  const now = Date.now() / 1000
  const objects = {}
  if (s) for (const [id, o] of s.objects) if (!o.expires || o.expires > now) objects[id] = o
  return { sid: normSid(sid), root: 0, updated: s ? s.updated : 0, objects }
}

function stats(sid) { const s = services.get(normSid(sid)); return s ? { ...s.stats, count: s.objects.size } : null }

module.exports = { pushLine, count, dump, stats, normSid, _parseObject: parseObject }
