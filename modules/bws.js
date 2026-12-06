// bws.js — Broadcast Website (ETSI TS 101 498, UA 0x003): un mini-site HTML trimis ca
// carusel MOT (mod director) intr-un serviciu de date in pachete (ex. "BR News", 13D Bayern).
//
// Descarcare automata, ca SPI: pe muxul curent, dupa SPI (sau daca muxul nu are SPI), o data pe
// zi. Foloseste aceeasi cale din firmware ca SPI (EPGSTART=<index> -> pachete $EPGRAW), deci nu
// ruleaza niciodata in acelasi timp cu descarcarea SPI. Fisierele se salveaza cu numele lor
// (ContentName) in data/bws/<EID>_<SID>/ si se servesc la /bws/<EID>_<SID>/ (fara scripturi).
'use strict'
const fs = require('fs')
const path = require('path')
const { state } = require('./state')
const { info, warn } = require('./logger')

const ROOT = './data/bws'
const INDEX_FILE = path.join(ROOT, 'index.json')
const COOLDOWN_MS = 24 * 3600 * 1000
const MAX_BYTES = 8 * 1024 * 1024        // memorie maxima pentru un carusel
const SAFETY_MS = 25 * 60 * 1000          // limita de siguranta pentru o descarcare

let port = null, broadcast = () => {}
let grab = null                            // descarcarea in curs
let autoKey = null, autoTimer = null, watchdog = null

function setPort(p) { port = p }
function setBroadcast(fn) { broadcast = fn }

function readIndex() { try { return JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')) } catch (e) { return {} } }
function writeIndex(ix) {
  try { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(INDEX_FILE, JSON.stringify(ix, null, 1)) } catch (e) {}
}

function findService() {
  return (state.servicesList || []).find(s => s.type === '3' && Array.isArray(s.ua) && s.ua.includes('003')) || null
}
const keyOf = (ens, sid) => `${String(ens || '').toUpperCase()}_${String(sid || '').toUpperCase()}`
function siteFor(ens) {
  const svc = findService()
  if (!svc || !svc.sid) return null
  return { svc, key: keyOf(ens, svc.sid) }
}

function active() { return !!grab }

// starea pentru chip-ul WEB din pagina
function statusMsg() {
  const ens = state.ensemble
  const s = state.mode === 'dab' && ens ? siteFor(ens) : null
  if (!s) return { type: 'bwsStatus', available: false }
  const e = readIndex()[s.key]
  return {
    type: 'bwsStatus', available: true, name: s.svc.name || 'Website',
    loading: !!(grab && grab.key === s.key),
    done: grab && grab.key === s.key ? grab.done : 0, total: grab && grab.key === s.key ? grab.total : 0,
    have: !!(e && e.index), url: e && e.index ? `/bws/${encodeURI(s.key)}/${e.index.split('/').map(encodeURIComponent).join('/')}` : null,
    ts: e ? e.ts : null, complete: !!(e && e.complete),
  }
}

// ── pornire automata ────────────────────────────────────────────────────────
// apelat dupa SPI (terminat / neschimbat / nu e nevoie) si la lista de servicii
function maybeStart() {
  if (state.mode !== 'dab' || state.scanning || !state.ensemble || grab) return
  const s = siteFor(state.ensemble)
  if (!s) return
  const key = `${state.tune}|${state.ensemble}`
  if (autoKey === key) return
  const e = readIndex()[s.key]
  if (e && e.complete && Date.now() - e.ts < COOLDOWN_MS) { autoKey = key; return }
  const ws = require('./websocket')
  if (ws.epgBusy && ws.epgBusy()) return                   // SPI in curs: revine la final
  autoKey = key
  if (autoTimer) clearTimeout(autoTimer)
  autoTimer = setTimeout(() => {
    autoTimer = null
    if (`${state.tune}|${state.ensemble}` !== key || state.mode !== 'dab' || state.scanning || grab) return
    if (ws.epgBusy && ws.epgBusy()) { autoKey = null; return }
    const svc = findService()
    if (svc && port && port.isOpen) start(svc)
  }, 6000)
}

function start(svc) {
  const idx = state.servicesList.indexOf(svc)
  if (idx < 0) return
  grab = { key: keyOf(state.ensemble, svc.sid), ens: state.ensemble, tune: state.tune, name: svc.name,
           dirTid: null, dirSegs: new Map(), dirLast: -1, entries: null, period: 0,
           bodies: new Map(), bytes: 0, done: 0, total: 0, t0: Date.now() }
  info(`BWS: download started — ${svc.name} (SID ${svc.sid}) mux ${state.ensemble}`)
  require('./jmlsvc').yieldSlot()   // Journaline al muxului ocupa aceeasi cale: reporneste dupa BWS
  port.write(`EPGSTART=${idx}\n`)
  broadcast(statusMsg())
  // oprire daca s-a schimbat muxul / modul / a pornit o scanare; limita de siguranta
  watchdog = setInterval(() => {
    if (!grab) return
    if (state.mode !== 'dab' || state.scanning || state.ensemble !== grab.ens || state.tune !== grab.tune) stop('retune')
    else if (Date.now() - grab.t0 > SAFETY_MS) stop('timeout')
  }, 2000)
}

// ── pachetele ($EPGRAW cat timp ruleaza descarcarea BWS) ────────────────────
function onPacket(pkt) {
  const g = grab
  if (!g || pkt.length < 4) return
  const b0 = pkt[0], dg = b0 & 0x0f
  let q = 2 + ((b0 & 0x80) ? 2 : 0), seg = 0, last = true
  if (b0 & 0x20) { last = (pkt[q] & 0x80) !== 0; seg = ((pkt[q] & 0x7f) << 8) | pkt[q + 1]; q += 2 }
  let tid = null
  if (b0 & 0x10) { const u = pkt[q++]; if (u & 0x10) tid = (pkt[q] << 8) | pkt[q + 1]; q += u & 0x0f }
  if (tid === null || q + 2 > pkt.length) return
  const size = ((pkt[q] & 0x1f) << 8) | pkt[q + 1]
  const data = pkt.subarray(q + 2, q + 2 + size)
  if (dg === 6) {                                           // directorul MOT
    if (g.dirTid !== tid) { g.dirTid = tid; g.dirSegs = new Map(); g.dirLast = -1 }
    g.dirSegs.set(seg, Buffer.from(data))
    if (last) g.dirLast = seg
    if (g.dirParsed !== tid && g.dirLast >= 0 && g.dirSegs.size === g.dirLast + 1) {
      const r = parseDirectory(Buffer.concat([...g.dirSegs].sort((a, b) => a[0] - b[0]).map(x => x[1])))
      if (r && r.entries.size) {
        g.dirParsed = tid; g.entries = r.entries; g.period = r.periodMs
        info(`BWS: carousel ${r.entries.size} files, ${Math.round(r.total / 1024)} KB, period ${Math.round(r.periodMs / 1000)}s`)
      }
    }
  } else if (dg === 7) {
    if (!g.warned7) { g.warned7 = true; warn('BWS: compressed MOT directory not supported') }
    return
  } else if (dg === 4) {                                    // corpul unui fisier
    let b = g.bodies.get(tid)
    if (!b) g.bodies.set(tid, b = { segs: new Map(), last: -1 })
    if (!b.segs.has(seg)) {
      if (g.bytes + data.length > MAX_BYTES) return
      b.segs.set(seg, Buffer.from(data)); g.bytes += data.length
    }
    if (last) b.last = seg
  } else return
  if (!g.entries) return
  let done = 0
  for (const t of g.entries.keys()) if (isComplete(g.bodies.get(t))) done++
  if (done !== g.done || g.entries.size !== g.total) {
    g.done = done; g.total = g.entries.size
    broadcast(statusMsg())
  }
  if (done === g.total) stop('complete')
  else if (g.period && Date.now() - g.t0 > Math.max(240000, 3 * g.period)) stop('incomplete')
}
const isComplete = b => !!(b && b.last >= 0 && b.segs.size >= b.last + 1)

// directorul MOT (EN 301 234 7.2.2): antetul fiecarui obiect, cu ContentName
function parseDirectory(dir) {
  if (dir.length < 13) return null
  const nobj = dir.readUInt16BE(4)
  const periodMs = ((dir[6] << 16) | (dir[7] << 8) | dir[8]) * 100
  let d = 13 + dir.readUInt16BE(11)
  const entries = new Map()
  let total = 0
  for (let i = 0; i < nobj && d + 9 <= dir.length; i++) {
    const tid = dir.readUInt16BE(d); d += 2
    const h = dir.subarray(d)
    const bodySize = h.readUInt32BE(0) >>> 4
    const hdrSize = ((h[3] & 0x0f) << 9) | (h[4] << 1) | (h[5] >> 7)
    if (hdrSize < 7 || hdrSize > h.length) break
    const ctype = (h[5] >> 1) & 0x3f, cst = ((h[5] & 1) << 8) | h[6]
    let name = '', x = 7
    while (x < hdrSize) {
      const pli = h[x] >> 6, pid = h[x] & 0x3f; x++
      let len = pli === 0 ? 0 : pli === 1 ? 1 : pli === 2 ? 4 : 0
      if (pli === 3) { if (h[x] & 0x80) { len = ((h[x] & 0x7f) << 8) | h[x + 1]; x += 2 } else { len = h[x] & 0x7f; x++ } }
      if (pid === 0x0c && len > 1) {
        const cs = h[x] >> 4, raw = h.subarray(x + 1, x + len)
        name = cs === 15 ? raw.toString('utf8') : raw.toString('latin1')
      }
      x += len
    }
    if (name) { entries.set(tid, { name, size: bodySize, ctype, cst }); total += bodySize }
    d += hdrSize
  }
  return { entries, periodMs, total }
}

// numele din carusel -> cale sigura in folderul site-ului (fara "..", fara caractere ciudate)
function safePath(name) {
  const parts = String(name).replace(/\\/g, '/').split('/')
    .filter(p => p && p !== '.' && p !== '..')
    .map(p => p.replace(/[^\w.\-]/g, '_').slice(0, 100))
  return parts.length ? parts.join('/') : null
}

function pickIndex(files) {
  const lower = files.map(f => f.toLowerCase())
  for (const n of ['index.html', 'index.htm', 'default.html', 'default.htm', 'start.html']) {
    const i = lower.indexOf(n); if (i >= 0) return files[i]
  }
  const top = files.filter(f => !f.includes('/') && /\.html?$/i.test(f)).sort()
  if (top.length) return top[0]
  const any = files.filter(f => /\.html?$/i.test(f)).sort()
  return any.length ? any[0] : null
}

function stop(reason) {
  const g = grab
  if (!g) return
  grab = null
  if (watchdog) { clearInterval(watchdog); watchdog = null }
  if (port && port.isOpen) port.write('EPGSTOP=0\n')
  info(`BWS: download stopped (${reason}) — ${g.done}/${g.total} files`)
  try { save(g, reason === 'complete') } catch (e) { warn(`BWS save error: ${e.message}`) }
  broadcast(statusMsg())
}

function save(g, complete) {
  if (!g.entries) return
  const dir = path.join(ROOT, g.key)
  const tmp = dir + '.tmp'
  fs.rmSync(tmp, { recursive: true, force: true })
  // incomplet: se pastreaza ce exista si se adauga ce s-a primit intreg
  if (!complete && fs.existsSync(dir)) fs.cpSync(dir, tmp, { recursive: true })
  fs.mkdirSync(tmp, { recursive: true })
  let n = 0
  for (const [tid, e] of g.entries) {
    const b = g.bodies.get(tid)
    if (!isComplete(b)) continue
    const rel = safePath(e.name)
    if (!rel) continue
    const body = Buffer.concat([...b.segs].sort((a, c) => a[0] - c[0]).map(x => x[1]))
    const file = path.join(tmp, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
    n++
  }
  // XML-uri cunoscute (ex. BR News: stiri + vreme) -> o pagina HTML generata de noi
  for (const f of listFiles(tmp)) {
    if (!/\.xml$/i.test(f)) continue
    try {
      const html = renderNewsXml(fs.readFileSync(path.join(tmp, f), 'utf8'), g.name)
      if (html) fs.writeFileSync(path.join(tmp, f.replace(/\.xml$/i, '.html')), html)
    } catch (e) {}
  }
  const files = listFiles(tmp)
  if (!files.length) { fs.rmSync(tmp, { recursive: true, force: true }); return }
  let index = pickIndex(files)
  if (!index) {                                             // fara HTML: o pagina cu lista fisierelor
    const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
    fs.writeFileSync(path.join(tmp, '_files.html'), '<!doctype html><meta charset="utf-8"><ul>' +
      files.map(f => `<li><a href="${esc(f)}">${esc(f)}</a></li>`).join('') + '</ul>')
    index = '_files.html'
  }
  fs.rmSync(dir, { recursive: true, force: true })
  fs.renameSync(tmp, dir)
  const ix = readIndex()
  ix[g.key] = { name: g.name, ensemble: g.ens, ts: Date.now(), date: new Date().toISOString(), complete, index, files: files.length }
  writeIndex(ix)
  info(`BWS: saved ${n} files to ${dir} (index ${index})${complete ? '' : ' — incomplete'}`)
}

// ── XML de stiri (format "fahrgastinfo": data > category > newsfeed[rubrik] > news > titel/body) ──
// Grupat pe rubrici, in ordinea din fisier: stirile ca lista de titluri (cu textul, daca exista,
// desfasurabil fara JavaScript), vremea ca text, copyright-ul jos. Alt format -> null.
const xmlText = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const htmlEsc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const xmlAttr = (tag, n) => { const m = tag.match(new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`)); return m ? xmlText(m[1]) : '' }
function paragraphs(raw) {
  const out = []
  for (const p of raw.match(/<paragraph[^>]*>[\s\S]*?<\/paragraph>/gi) || [raw]) {
    let lines = xmlText(p).split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
    // "(" singur pe rand (ca la sursa "(BAYERN 2-Nachrichten ...)") se lipeste de randul urmator
    lines = lines.reduce((a, l) => { if (a.length && /^[(\[]$/.test(a[a.length - 1])) a[a.length - 1] += l; else a.push(l); return a }, [])
    out.push(...lines)
  }
  return out
}
function renderNewsXml(xml, siteName) {
  const feeds = xml.match(/<newsfeed\b[^>]*>[\s\S]*?<\/newsfeed>/gi)
  if (!feeds || !feeds.length) return null
  const groups = []          // [{ rubrik, items: [{ title, sub, paras, time }] }]
  let stand = null
  for (const f of feeds) {
    const rubrik = xmlAttr(f.match(/<newsfeed\b[^>]*>/i)[0], 'rubrik').toLowerCase() || 'news'
    for (const n of f.match(/<news\b[^>]*>[\s\S]*?<\/news>/gi) || []) {
      const tag = n.match(/<news\b[^>]*>/i)[0]
      const tm = n.match(/<titel[^>]*>([\s\S]*?)<\/titel>/i) || n.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
      const bm = n.match(/<body[^>]*>([\s\S]*?)<\/body>/i)
      const item = { title: tm ? xmlText(tm[1]).replace(/\s+/g, ' ').trim() : '', sub: xmlAttr(tag, 'rubrik'),
                     paras: bm ? paragraphs(bm[1]) : [], time: xmlAttr(tag, 'dateTime') }
      if (!item.title && !item.paras.length) continue
      if (item.time && (!stand || item.time > stand)) stand = item.time
      let g = groups[groups.length - 1]
      if (!g || g.rubrik !== rubrik) groups.push(g = { rubrik, items: [] })
      g.items.push(item)
    }
  }
  if (!groups.length) return null
  const LABEL = { nachrichten: 'Nachrichten', news: 'News', wetter: 'Wetter', weather: 'Weather', verkehr: 'Verkehr', sport: 'Sport' }
  let when = ''
  if (stand) { const d = new Date(stand); if (!isNaN(d)) when = d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) }
  let body = '', foot = ''
  for (const g of groups) {
    if (g.rubrik === 'copyright') { foot += g.items.map(i => htmlEsc(i.title)).join(' · '); continue }
    const label = LABEL[g.rubrik] || (g.rubrik.charAt(0).toUpperCase() + g.rubrik.slice(1))
    body += `<section><h2>${htmlEsc(label)}</h2>`
    const textual = g.items.every(i => i.paras.length)
    for (const i of g.items) {
      const sub = i.sub && i.sub.toLowerCase() !== g.rubrik && i.sub.toLowerCase() !== 'news' ? `<span class="sub">${htmlEsc(i.sub)}</span>` : ''
      const paras = i.paras.map(p => `<p>${htmlEsc(p)}</p>`).join('')
      if (textual) body += `<article><h3>${htmlEsc(i.title)}${sub}</h3>${paras}</article>`
      else if (paras) body += `<details><summary>${htmlEsc(i.title)}${sub}</summary>${paras}</details>`
      else body += `<div class="item">${htmlEsc(i.title)}${sub}</div>`
    }
    body += '</section>'
  }
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${htmlEsc(siteName || 'News')}</title><style>
body{margin:0;padding:22px 26px 30px;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1d1f23;background:#fff}
header{display:flex;align-items:baseline;justify-content:space-between;gap:12px;border-bottom:2px solid #1d1f23;padding-bottom:8px;margin-bottom:6px}
h1{font-size:24px;margin:0}.stand{color:#6b7078;font-size:13px;white-space:nowrap}
h2{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#6b7078;margin:22px 0 4px}
.item,summary{padding:9px 0;border-bottom:1px solid #e4e6ea;font-weight:600}
summary{cursor:pointer}details p{font-weight:400}
h3{font-size:17px;margin:8px 0 6px}p{margin:0 0 8px}
.sub{font-weight:400;color:#6b7078;font-size:13px;margin-left:8px}
footer{margin-top:26px;color:#8a8f98;font-size:12px}
</style></head><body><header><h1>${htmlEsc(siteName || 'News')}</h1>${when ? `<span class="stand">Stand: ${htmlEsc(when)}</span>` : ''}</header>
${body}${foot ? `<footer>${foot}</footer>` : ''}</body></html>`
}

function listFiles(dir, base = '') {
  const out = []
  for (const d of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${d.name}` : d.name
    if (d.isDirectory()) out.push(...listFiles(dir, rel)); else out.push(rel)
  }
  return out
}

function resetAuto() { autoKey = null }

module.exports = { resetAuto, _renderNewsXml: renderNewsXml, setPort, setBroadcast, active, onPacket, maybeStart, stop, statusMsg, _parseDirectory: parseDirectory }
