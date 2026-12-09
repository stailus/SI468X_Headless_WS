// radiodns.js — logo-uri prin internet (RadioDNS, ETSI TS 103 270 / TS 102 818),
// DOAR pentru posturile care nu au logo din SPI (descarcat din eter).
//
// Pentru un post DAB (ECC, EID, SID):
//   1. CNAME  <scids>.<sid>.<eid>.<gcc>.dab.radiodns.org  -> domeniul radiodifuzorului
//   2. SRV    _radiospi._tcp.<domeniu> (sau _radioepg._tcp) -> server:port
//   3. GET    http(s)://server/radiodns/spi/3.1/SI.xml      -> <service> cu <bearer> = postul
//   4. logo-urile 32x32, 320x240, 128x128 din <multimedia>, salvate ca si cele SPI:
//      data/epg/logos/<gcc><eid>_<sid>_<WxH>.png   (128x128 in extra/)
//
// Reguli: un logo RadioDNS nu suprascrie niciodata unul SPI; un logo SPI venit mai tarziu
// il inlocuieste (onSpiLogosSaved). Rezultatele se tin minte in data/radiodns.json:
// "ok" se reverifica dupa 30 de zile, "fara RadioDNS" dupa 7, erorile dupa o zi.
// Doar adrese publice de internet (nu retea locala). Radioplayer cere identificator de
// client (401) -> tratat ca "fara RadioDNS".
'use strict'
const fs = require('fs')
const path = require('path')
const dns = require('dns').promises
const net = require('net')
const { info, warn } = require('./logger')

const LOGO_DIR   = './data/epg/logos'
const EXTRA_DIR  = './data/epg/logos/extra'
const CACHE_FILE = './data/radiodns.json'
const DAY = 24 * 3600 * 1000
const TTL = { ok: 30 * DAY, none: 7 * DAY, nospi: 7 * DAY, nologo: 7 * DAY, unauth: 7 * DAY, error: DAY }
const SIZES = { '32x32': LOGO_DIR, '320x240': LOGO_DIR, '128x128': EXTRA_DIR }
const PACE_MS = 250

let cache = {}
try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) } catch (e) { cache = {} }
function saveCache() {
  try { fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true }); fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1)) } catch (e) {}
}

const siCache = new Map()   // url -> { ts, status, xml }
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ── siguranta: doar adrese publice ──────────────────────────────────────────
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
           (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  const l = ip.toLowerCase()
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:127.') || l.startsWith('::ffff:10.') || l.startsWith('::ffff:192.168.')
}
async function publicUrl(u) {
  let url
  try { url = new URL(u) } catch (e) { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  try {
    const addrs = await dns.lookup(url.hostname, { all: true })
    return addrs.length > 0 && addrs.every(a => !privateIp(a.address))
  } catch (e) { return false }
}
async function httpGet(u, maxBytes) {
  try {
    let r = null
    for (let hop = 0; hop < 4; hop++) {
      if (!(await publicUrl(u))) return { status: 0 }
      r = await fetch(u, { signal: AbortSignal.timeout(15000), redirect: 'manual', headers: { 'User-Agent': 'Si468x-Webserver RadioDNS' } })
      const loc = r.status >= 300 && r.status < 400 && r.headers.get('location')
      if (!loc) break
      u = new URL(loc, u).href
      r = null
    }
    if (!r) return { status: 0 }
    if (!r.ok) return { status: r.status }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length > maxBytes) return { status: 413 }
    return { status: 200, buf }
  } catch (e) { return { status: 0 } }
}

// ── SI.xml ──────────────────────────────────────────────────────────────────
async function getSi(url) {
  const c = siCache.get(url)
  if (c && Date.now() - c.ts < 30 * 60 * 1000) return c
  const r = await httpGet(url, 8 * 1024 * 1024)
  const e = { ts: Date.now(), status: r.status, xml: r.buf ? r.buf.toString('utf8') : null }
  siCache.set(url, e)
  return e
}
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i')); return m ? m[1].replace(/&amp;/g, '&') : null }
// logo-urile unui post din SI.xml: { 'WxH': url }
function logosFor(xml, gcc, sid, base) {
  const re = new RegExp(`dab:${gcc}\\.[0-9a-f]{4}\\.${sid}\\.`, 'i')
  for (const block of xml.split(/<service[\s>]/i).slice(1)) {
    const body = block.split(/<\/service>/i)[0]
    if (!re.test(body)) continue
    const out = {}
    for (const m of body.match(/<multimedia\b[^>]*>/gi) || []) {
      let url = attr(m, 'url'); if (!url) continue
      let w = parseInt(attr(m, 'width')), h = parseInt(attr(m, 'height'))
      const type = (attr(m, 'type') || '').toLowerCase()
      if (!w && type === 'logo_colour_square')    { w = 32;  h = 32 }
      if (!w && type === 'logo_colour_rectangle') { w = 112; h = 32 }
      if (!url.startsWith('http')) url = base + '/' + url.replace(/^\/+/, '')
      out[`${w}x${h}`] = url
    }
    return out
  }
  return null
}

// ── fisierele de logo ───────────────────────────────────────────────────────
function existingLogo(sid, size) {
  const dir = SIZES[size]
  try { return fs.readdirSync(dir).find(f => f.toLowerCase().endsWith(`_${sid}_${size}.png`)) || null } catch (e) { return null }
}
const isImage = b => b.length > 8 && ((b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) || (b[0] === 0xff && b[1] === 0xd8))

// ── un post ─────────────────────────────────────────────────────────────────
async function lookupService(ecc, eid, sid) {
  const key = `${sid[0]}${ecc}.${eid}.${sid}`
  const c = cache[key]
  // ("ok" nu se ia din cache: checkMux intreaba doar posturile fara logo -> logo-ul lipseste)
  if (c && c.status !== 'ok' && Date.now() - c.ts < (TTL[c.status] || DAY)) return { cached: true, ...c }
  const gcc = sid[0] + ecc
  const res = { ts: Date.now(), status: 'none', files: (c && c.files) || [] }
  try {
    let target = null
    try { target = (await dns.resolveCname(`0.${sid}.${eid}.${gcc}.dab.radiodns.org`))[0] } catch (e) {}
    if (!target) { cache[key] = res; return res }
    let srv = null
    for (const k of ['_radiospi._tcp', '_radioepg._tcp']) {
      try { const r = await dns.resolveSrv(`${k}.${target}`); if (r.length) { srv = r[0]; break } } catch (e) {}
    }
    if (!srv) { res.status = 'nospi'; cache[key] = res; return res }
    const scheme = srv.port === 443 ? 'https' : 'http'
    const base = `${scheme}://${srv.name}${(srv.port === 80 || srv.port === 443) ? '' : ':' + srv.port}`
    res.host = srv.name
    const si = await getSi(`${base}/radiodns/spi/3.1/SI.xml`)
    if (!si.xml) { res.status = (si.status === 401 || si.status === 403) ? 'unauth' : 'error'; cache[key] = res; return res }
    const logos = logosFor(si.xml, gcc, sid, base)
    if (!logos || !Object.keys(logos).length) { res.status = 'nologo'; cache[key] = res; return res }
    res.status = 'ok'
    let added = 0
    for (const size of Object.keys(SIZES)) {
      if (!logos[size] || existingLogo(sid, size)) continue        // exista deja (SPI sau RadioDNS)
      await sleep(PACE_MS)
      const r = await httpGet(logos[size], 2 * 1024 * 1024)
      if (!r.buf || !isImage(r.buf)) continue
      const file = `${gcc}${eid}_${sid}_${size}.png`
      try {
        fs.mkdirSync(SIZES[size], { recursive: true })
        fs.writeFileSync(path.join(SIZES[size], file), r.buf)
        if (!res.files.includes(file)) res.files.push(file)
        added++
      } catch (e) {}
    }
    res.added = added
  } catch (e) { res.status = 'error' }
  cache[key] = res
  return res
}

// ── un mux: posturile audio fara logo SPI ───────────────────────────────────
let running = false
async function checkMux(ecc, eid, services, onNewLogos) {
  if (running || typeof fetch !== 'function') return
  ecc = String(ecc || '').toLowerCase(); eid = String(eid || '').toLowerCase()
  if (!/^[0-9a-f]{2}$/.test(ecc) || ecc === '00' || !/^[0-9a-f]{4}$/.test(eid)) return
  const todo = services.filter(s => /^[0-9a-f]{4}$/i.test(s.sid || '') && !existingLogo(s.sid.toLowerCase(), '32x32'))
  if (!todo.length) return
  running = true
  let added = 0, ok = 0, asked = 0
  try {
    for (const s of todo) {
      const r = await lookupService(ecc, eid, s.sid.toLowerCase())
      if (!r.cached) asked++
      if (r.status === 'ok') ok++
      added += r.added || 0
    }
  } finally { running = false; saveCache() }
  if (asked) info(`RadioDNS: mux ${eid.toUpperCase()} — ${todo.length} services without SPI logo, ${ok} found, ${added} logos downloaded`)
  if (added && onNewLogos) onNewLogos()
}

// Logo-urile SPI (din eter) au prioritate: la salvarea lor se sterg cele RadioDNS pentru
// acelasi SID si aceeasi dimensiune (altfel ar exista doua fisiere pentru acelasi post).
function onSpiLogosSaved(filenames) {
  let changed = false
  for (const f of filenames || []) {
    const m = String(f).toLowerCase().match(/_([0-9a-f]+)_(\d+x\d+)\.png$/)
    if (!m) continue
    const [, sid, size] = m
    for (const e of Object.values(cache)) {
      if (!Array.isArray(e.files)) continue
      e.files = e.files.filter(rf => {
        const mm = rf.toLowerCase().match(/_([0-9a-f]+)_(\d+x\d+)\.png$/)
        if (!mm || mm[1] !== sid || mm[2] !== size || rf.toLowerCase() === String(f).toLowerCase()) return true
        try { fs.unlinkSync(path.join(SIZES[size] || LOGO_DIR, rf)) } catch (er) {}
        changed = true
        return false
      })
    }
  }
  if (changed) saveCache()
}

module.exports = { checkMux, onSpiLogosSaved }
