// xpadspi.js — SPI trimis in X-PAD-ul unui post audio (ex. ANTENNE BAYERN: logo-urile postului).
// Firmware-ul trimite grupurile de date MOT ca linii $XSPI=<SID>,<seg>,<nsegs>,<hex>. Vin odata
// cu audio (nu ocupa tunerul), deci se aduna in fundal cat asculti postul. Cand caruselul e
// complet (director + toate fisierele), logo-urile se scot cu parserul SPI si se salveaza ca cele
// SPI (data/epg/logos, 128x128 in extra/). Un carusel deja salvat nu se mai proceseaza pana nu
// i se schimba directorul.
'use strict'
const fs = require('fs')
const path = require('path')
const { state } = require('./state')
const { info } = require('./logger')

const LOGO_DIR = './data/epg/logos'
const MAX_BYTES = 1024 * 1024        // pe post

const cur = new Map()                // sid -> { ens, chunks, bytes, dirTid, dirSegs, dirLast, entries, bodies }
const saved = new Map()              // `${ens}_${sid}` -> TID-ul directorului deja salvat

function reset(ens, sid) {
  const c = { ens, chunks: [], bytes: 0, dirTid: null, dirSegs: new Map(), dirLast: -1, entries: null, bodies: new Map() }
  cur.set(sid, c)
  return c
}

function push(payload) {
  const p = payload.split(',')
  if (p.length < 4) return
  const sid = (parseInt(p[0], 16) || 0).toString(16).toUpperCase().padStart(4, '0')
  const hex = p[3].trim()
  if (!state.ensemble || !/^([0-9a-f]{2})+$/i.test(hex)) return
  const ens = state.ensemble.toUpperCase()
  let c = cur.get(sid)
  if (!c || c.ens !== ens) c = reset(ens, sid)
  const pkt = Buffer.from(hex, 'hex')
  if (pkt.length < 4) return
  // antetul grupului MOT: tip, segment, TID
  const b0 = pkt[0], dg = b0 & 0x0f
  let q = 2 + ((b0 & 0x80) ? 2 : 0), seg = 0, last = true
  if (b0 & 0x20) { last = (pkt[q] & 0x80) !== 0; seg = ((pkt[q] & 0x7f) << 8) | pkt[q + 1]; q += 2 }
  let tid = null
  if (b0 & 0x10) { const u = pkt[q++]; if (u & 0x10) tid = (pkt[q] << 8) | pkt[q + 1]; q += u & 0x0f }
  if (tid === null || q + 2 > pkt.length) return
  const size = ((pkt[q] & 0x1f) << 8) | pkt[q + 1]
  if (dg === 6) {
    if (saved.get(`${ens}_${sid}`) === tid) { if (c.chunks.length) reset(ens, sid); return }   // carusel neschimbat, deja salvat
    if (c.dirTid !== tid) {                                  // director nou: se reia de la zero
      if (c.dirTid !== null) c = reset(ens, sid)
      c.dirTid = tid
    }
    c.dirSegs.set(seg, pkt.subarray(q + 2, q + 2 + size))
    if (last) c.dirLast = seg
    if (!c.entries && c.dirLast >= 0 && c.dirSegs.size === c.dirLast + 1) {
      const dir = Buffer.concat([...c.dirSegs].sort((a, b) => a[0] - b[0]).map(x => x[1]))
      const r = require('./bws')._parseDirectory(dir)
      if (r && r.entries.size) c.entries = r.entries
    }
  } else if (dg === 4) {
    let b = c.bodies.get(tid)
    if (!b) c.bodies.set(tid, b = { segs: new Set(), last: -1 })
    if (b.segs.has(seg)) return                              // repetat
    b.segs.add(seg)
    if (last) b.last = seg
  } else return
  if (c.bytes + pkt.length > MAX_BYTES) return
  const h = Buffer.alloc(6)
  h.writeUInt16LE(seg, 0); h.writeUInt16LE(0, 2); h.writeUInt16LE(pkt.length, 4)
  c.chunks.push(h, pkt); c.bytes += pkt.length + 6
  if (!c.entries) return
  for (const t of c.entries.keys()) {
    const b = c.bodies.get(t)
    if (!b || b.last < 0 || b.segs.size < b.last + 1) return
  }
  saved.set(`${ens}_${sid}`, c.dirTid)
  const chunks = c.chunks
  cur.delete(sid)
  setImmediate(() => saveLogos(sid, ens, Buffer.concat(chunks)))
}

function saveLogos(sid, ens, buffer) {
  try {
    const ecc = (state.ensembleEcc || '00').toLowerCase()
    const { logos } = require('./epg-parser').parseEpgPacketsFull(buffer, { ecc, eid: ens.toLowerCase() })
    const written = []
    for (const { filename, data, extra } of logos) {
      const dir = extra ? path.join(LOGO_DIR, 'extra') : LOGO_DIR
      const file = path.join(dir, filename)
      try { if (fs.readFileSync(file).equals(data)) continue } catch (e) {}   // acelasi logo: nimic de facut
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(file, data)
      written.push(filename)
    }
    info(`X-PAD SPI: ${sid} carousel complete, ${logos.length} logos${written.length ? `, ${written.length} new/updated` : ' (unchanged)'}`)
    if (!written.length) return
    try { require('./radiodns').onSpiLogosSaved(written) } catch (e) {}
    const ws = require('./websocket')
    ws.broadcast({ type: 'spiLogos' })                       // pagina reincarca logo-urile
    if (!state.slideshow && state.service) ws.broadcast(require('./serial').serviceImageMsg(state.service))
  } catch (e) {}
}

module.exports = { push }
