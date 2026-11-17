// hdlogos.js — cache permanent pentru logo-urile HD Radio
//
// Statiile retransmit logo-ul rar (la ~15 min; la noi 2-6 minute pana se
// completeaza), asa ca il pastram pe disc si il afisam imediat la tune /
// schimbare de program, pana vine cel transmis.
//
// - fisierele: data/hd-logos/<numele original LOT>, ex. SLWWPR$$0111160000.png
//   (SL + indicativ + $$ + program 01..08 + versiune). Versiunile diferite nu se
//   suprascriu -> colectie completa.
// - index:     data/hd-logos/index.json  { "<freqKHz>:<prog 0..7>": { file, mime, md5, ts } }
//   La tune indicativul nu e mereu cunoscut (ex. WWPR nu trimite numele scurt
//   in SIS, iar PI-ul RBDS decodeaza KDNZ), deci cautam dupa frecventa+program.
//
// Numele vine de la FW in linia $HDNAME=<ART|LOGO>,LOT=<id>,PROG=<n>,NAME=<nume>,
// trimisa imediat inainte de $M=HDLOGO cu acelasi LOT. FW vechi -> fara nume,
// salvam ca <freq>_HD<n>.<ext>.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { info, warn } = require('./logger')

const DIR = path.resolve('./data/hd-logos')
const INDEX_FILE = path.join(DIR, 'index.json')

let index = null
let pendingName = null   // { kind, lot, prog, name, ts }

function loadIndex() {
  if (index) return index
  try { index = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')) } catch (e) { index = {} }
  return index
}

function saveIndex() {
  try {
    fs.mkdirSync(DIR, { recursive: true })
    fs.writeFileSync(INDEX_FILE, JSON.stringify(index, null, 2))
  } catch (e) { warn(`[HDLOGO] index save error: ${e.message}`) }
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').replace(/^\.+/, '').trim().slice(0, 100)
}

// $HDNAME=LOGO,LOT=29185,PROG=0,NAME=SLWWPR$$0111160000.png
function noteName(line) {
  const m = line.match(/^\$HDNAME=(ART|LOGO),LOT=(\d+),PROG=(\d+),NAME=(.*)$/)
  if (!m) return
  pendingName = { kind: m[1], lot: parseInt(m[2]), prog: parseInt(m[3]), name: m[4].trim(), ts: Date.now() }
}

// Logo primit de la FW. Il salveaza (daca e nou) si actualizeaza indexul.
function onLogo(freqKHz, prog, base64, mime, lot) {
  if (!base64 || !freqKHz) return
  let name = ''
  if (pendingName && pendingName.kind === 'LOGO' && pendingName.lot === lot &&
      Date.now() - pendingName.ts < 10000) {
    name = safeName(pendingName.name)
    if (pendingName.prog >= 0 && pendingName.prog <= 7) prog = pendingName.prog
  }
  pendingName = null
  const ext = mime === 'image/png' ? 'png' : 'jpg'

  try {
    const buf = Buffer.from(base64, 'base64')
    const md5 = crypto.createHash('md5').update(buf).digest('hex')
    const idx = loadIndex()
    const key = `${freqKHz}:${prog}`
    const cur = idx[key]
    // acelasi logo, fara nume (FW vechi / retrimis) -> pastram intrarea existenta
    if (!name && cur && cur.md5 === md5) return
    if (!name) name = `${freqKHz}_HD${prog + 1}.${ext}`
    else if (!/\.(png|jpe?g)$/i.test(name)) name += '.' + ext
    if (cur && cur.md5 === md5 && cur.file === name && fs.existsSync(path.join(DIR, name))) return
    fs.mkdirSync(DIR, { recursive: true })
    const file = path.join(DIR, name)
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, buf)
      info(`[HDLOGO] saved ${name} (${freqKHz / 1000} HD${prog + 1}, ${buf.length} bytes)`)
    }
    idx[key] = { file: name, mime, md5, ts: new Date().toISOString() }
    saveIndex()
  } catch (e) {
    warn(`[HDLOGO] save error: ${e.message}`)
  }
}

// Logo-ul din cache pentru frecventa+program, sau null
function getCached(freqKHz, prog) {
  const e = loadIndex()[`${freqKHz}:${prog}`]
  if (!e) return null
  try {
    const buf = fs.readFileSync(path.join(DIR, e.file))
    return { data: buf.toString('base64'), mime: e.mime, file: e.file }
  } catch (err) {
    return null
  }
}

// Afiseaza logo-ul din cache daca suntem pe FM, HD e prins si nu e deja o
// imagine pe ecran. Apelat la achizitia HD si la schimbarea programului.
function showCached(state, broadcast, reason = '') {
  if (state.mode !== 'fm' || !state.hdDigital || state.hdArt || state.hdLogo64) return
  const prog = state.hdCurrentProgram || 0
  const c = getCached(state.fmFreq, prog)
  if (!c) return
  state.hdLogo64 = c.data
  broadcast({ type: 'hdLogo', data: c.data, mime: c.mime, lot: null, cached: true })
  info(`[HDLOGO] cached ${c.file} -> ${state.fmFreq / 1000} HD${prog + 1}${reason ? ' (' + reason + ')' : ''}`)
}

module.exports = { noteName, onLogo, getCached, showCached }
