// slidecache.js — ultimul SLS al fiecarui serviciu DAB, aratat cand revii pe el
//
// Cand un serviciu nu are inca SLS live si nici logo (SPI / RadioDNS), pagina primeste
// ultimul SLS primit de la el, marcat "salvat" cu data primirii (source:'cached').
//
// Cheie: <canal>_<EId>_<SId>. Daca serviciul nu are imagine salvata pe muxul curent, se ia cea mai
// noua imagine a aceluiasi SId de pe alt mux din aceeasi tara (acelasi post difuzat pe mai multe
// muxuri regionale, ex. Towercom 10C / 12A). Fisiere in data/slides:
//   <cheie>.jpg|png  +  <cheie>.json { mime, t }
//
// Card SD: imaginile stau in RAM; pe disc se scriu doar cele schimbate, la plecarea de pe
// serviciu (schimbare post / mux / mod), o data la 30 min si la oprirea serverului.
// La o cadere de curent se pierde cel mult ultima imagine a postului ascultat.

const fs = require('fs')
const path = require('path')
const { state, DAB_CHANNELS } = require('./state')
const { warn } = require('./logger')

const DIR = path.join(__dirname, '../data/slides')
const FLUSH_MS = 30 * 60 * 1000
const mem = new Map()   // cheie -> { b64, mime, t, dirty }

function keyFor(serviceIdx) {
  const svc = (state.servicesList || []).find(s => String(s.id) === String(serviceIdx))
  if (!svc?.sid || state.tune == null || !state.ensemble) return null
  const ch = DAB_CHANNELS[parseInt(state.tune)]?.name || String(state.tune)
  return `${ch}_${String(state.ensemble).toUpperCase()}_${String(svc.sid).toUpperCase()}`.replace(/[^\w]/g, '')
}

function load() {
  let files = []
  try { files = fs.readdirSync(DIR) } catch (e) { return }
  for (const f of files) {
    if (!f.endsWith('.json')) continue
    const k = f.slice(0, -5)
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))
      const ext = meta.mime === 'image/png' ? 'png' : 'jpg'
      const b64 = fs.readFileSync(path.join(DIR, `${k}.${ext}`)).toString('base64')
      mem.set(k, { b64, mime: meta.mime || 'image/jpeg', t: meta.t || 0, dirty: false })
    } catch (e) {}
  }
}

// SLS live primit pentru serviciul curent
function remember(b64, mime) {
  if (!b64 || state.mode !== 'dab') return
  const k = keyFor(state.service)
  if (!k) return
  const cur = mem.get(k)
  if (cur && cur.b64 === b64) { cur.t = Date.now(); return }   // aceeasi imagine: doar ora (scrisa la urmatorul flush, daca e alta imagine)
  mem.set(k, { b64, mime: mime === 'image/png' ? 'image/png' : 'image/jpeg', t: Date.now(), dirty: true })
}

// scrie pe disc doar imaginile schimbate
function flush() {
  const dirty = [...mem.entries()].filter(([, v]) => v.dirty)
  if (!dirty.length) return
  try { fs.mkdirSync(DIR, { recursive: true }) } catch (e) {}
  for (const [k, v] of dirty) {
    try {
      const ext = v.mime === 'image/png' ? 'png' : 'jpg'
      for (const e of ['png', 'jpg']) if (e !== ext) { try { fs.unlinkSync(path.join(DIR, `${k}.${e}`)) } catch (er) {} }
      fs.writeFileSync(path.join(DIR, `${k}.${ext}`), Buffer.from(v.b64, 'base64'))
      fs.writeFileSync(path.join(DIR, `${k}.json`), JSON.stringify({ mime: v.mime, t: v.t }))
      v.dirty = false
    } catch (e) { warn(`Slide cache write error: ${e.message}`) }
  }
}

// ultimul SLS salvat al serviciului (sau null)
function get(serviceIdx) {
  const k = keyFor(serviceIdx)
  if (!k) return null
  let v = mem.get(k)
  if (!v) {
    // acelasi SId pe alt mux (SId e unic pe tara; tara = prima cifra a EId-ului + ECC)
    const [, eid, sid] = k.split('_')
    for (const [kk, vv] of mem) {
      const p = kk.split('_')
      if (p.length !== 3 || p[2] !== sid || p[1][0] !== eid[0]) continue
      if (!v || vv.t > v.t) v = vv
    }
  }
  return v ? { b64: v.b64, mime: v.mime, t: v.t } : null
}

load()
setInterval(flush, FLUSH_MS).unref()
process.on('exit', flush)

module.exports = { remember, flush, get }
