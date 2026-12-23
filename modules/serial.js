const { SerialPort } = require('serialport')
const { ReadlineParser } = require('@serialport/parser-readline')
const fs = require('fs')
let config = { serial: {}, audio: {}, server: {}, scan: {}, leds: {}, antenna: {}, motDebug: {}, dab: {}, fm: { hd: {}, seek: {} }, rds: {}, ui: {}, location: {}, auth: {}, lastState: {} }
try { config = require('../config.json') } catch (e) {}
const { state, DAB_CHANNELS, AUDIO_MODES, getScanResultsCompact, saveScanResults } = require('./state')

// Restaureaza ultimul FM bandscan la pornire (data/fm-bandscan.json; mutat automat din radacina)
const { dataFile, writeDataFile } = require('./datafile')
const FM_BANDSCAN_FILE = dataFile('fm-bandscan.json')
try {
  const bs = JSON.parse(require('fs').readFileSync(FM_BANDSCAN_FILE, 'utf8'))
  if (bs && Array.isArray(bs.rssi)) state.fmBandscan = bs
} catch (e) {}

// Actualizeaza dinamic punctul din bandscan pentru frecventa curenta
// (RSSI live de la $S inlocuieste valoarea din scan; salvare cu debounce)
let _bsSaveTimer = null
function updateBandscanPoint(rssi) {
  const bs = state.fmBandscan
  if (!bs || !Array.isArray(bs.rssi) || !state.fmFreq || !isFinite(rssi)) return
  if (state.fmSeeking) return // in timpul seek-ului $S vine de pe frecvente in tranzit
  if (Date.now() - (state.fmFreqTs || 0) < 1500) return // gratie dupa tune — semnal inca nestabilizat
  const idx = (state.fmFreq - bs.start) / bs.step
  if (!Number.isInteger(idx) || idx < 0 || idx >= bs.rssi.length) return
  const val = Math.round(rssi)
  if (bs.rssi[idx] === val) return
  bs.rssi[idx] = val
  broadcast({ type: 'fmBandscanPoint', idx, rssi: val })
  clearTimeout(_bsSaveTimer)
  _bsSaveTimer = setTimeout(() => {
    try { writeDataFile(FM_BANDSCAN_FILE, JSON.stringify(state.fmBandscan)) } catch (e) {}
  }, 2000)
}
const { broadcast, setSerialPort: setWsPort, onServicesListReady, broadcastRdsRaw } = require('./websocket')
const { setSerialPort: setScannerPort } = require('./scanner')
const { info, warn, error } = require('./logger')
const { initRds, rdsParseString, rdsClear } = require('./rds')
const { getLastState, saveLastState, getDeemph } = require('./laststate')
const hdLogos = require('./hdlogos')
// fereastra pentru rata de cadre audio HD cu erori (vezi $S)
const hdErrWin = []
const hdServices = require('./hdservices')
const hdMaps = require('./hdmaps')
const journaline = require('./journaline')
const bwsMod = require('./bws')
const xpadSpi = require('./xpadspi')
hdMaps.setBroadcast((m) => broadcast(m))
hdMaps.setFreqGetter(() => state.fmFreq)

const SERIAL_LOG_TO_FILE_SLIDESHOW = false
// EPG brut (.bin in data/epg/raw): din setup -> config.json epgRaw.enabled, citit la fiecare grab
function epgSaveRaw() { try { return JSON.parse(fs.readFileSync('./config.json', 'utf8')).epgRaw?.enabled === true } catch (e) { return false } }
const SAVE_SLIDESHOW_IMAGES = false
// serial.log: din Setup (config.json serialLog.enabled, implicit oprit). Cand e pornit, fiecare linie
// se scrie imediat (pentru depanare live, ex. tail -f); peste 20 MB fisierul trece in serial.log.old.
const SERIAL_LOG_FILE = './serial.log'
const SERIAL_LOG_MAX = 20 * 1024 * 1024
let logStream = null
let logBytes = 0
function setSerialLog(on) {
  if (on && !logStream) {
    try { logBytes = fs.statSync(SERIAL_LOG_FILE).size } catch (e) { logBytes = 0 }
    logStream = fs.createWriteStream(SERIAL_LOG_FILE, { flags: 'a' })
    logStream.on('error', () => { logStream = null })
  } else if (!on && logStream) {
    try { logStream.end() } catch (e) {}
    logStream = null
  }
}
try { setSerialLog(JSON.parse(fs.readFileSync('./config.json', 'utf8')).serialLog?.enabled === true) } catch (e) {}

// Helper de logare in serial.log, apelabil si din alte module (ex. websocket
// pentru a marca momentul comenzii TUNE trimise). Util la diagnostic phantom mux.
function logSerial(msg) {
  if (!logStream) return
  const line = `${new Date().toISOString()} ${msg}\n`
  try { logStream.write(line) } catch (e) {}
  logBytes += line.length
  if (logBytes > SERIAL_LOG_MAX) {           // rotatie: serial.log -> serial.log.old, apoi unul nou
    try { logStream.end() } catch (e) {}
    logStream = null
    try { fs.renameSync(SERIAL_LOG_FILE, SERIAL_LOG_FILE + '.old') } catch (e) {}
    setSerialLog(true)
  }
}

// Salveaza o imagine slideshow (base64) pe disc daca SAVE_SLIDESHOW_IMAGES=true.
// mime: 'image/jpeg' sau 'image/png' -> extensia fisierului.
let _lastSavedSlideHash = null
// ── Logo SPI ca imagine a serviciului, pana la primul SLS ───────────────────
// Ordinea: SLS (cand vine) > logo SPI 320x240 > 128x128 (extra/) > imaginea implicita.
// Logo-urile sunt cele descarcate automat din serviciul SPI al muxului (data/epg/logos).
// Mesajul are source:'logo' (nu e SLS: pagina nu aprinde chip-ul SLS).
function spiLogoBase64(sid) {
  if (!sid) return null
  const s = String(sid).toLowerCase()
  // prefixul fisierului = prima cifra a SID-ului + ECC (ex. "ae0" pentru Austria), ca sa nu
  // confundam acelasi SID din alta tara; fara potrivire exacta, primul gasit
  const pref = s[0] + String(state.ensembleEcc || '').toLowerCase()
  for (const [dir, size] of [['./data/epg/logos', '320x240'], ['./data/epg/logos/extra', '128x128']]) {
    let files = []
    try { files = fs.readdirSync(dir) } catch (e) { continue }
    const cand = files.filter(f => f.toLowerCase().endsWith(`_${s}_${size}.png`))
    const f = cand.find(n => pref.length > 1 && n.toLowerCase().startsWith(pref)) || cand[0]
    if (!f) continue
    try {
      const buf = fs.readFileSync(dir + '/' + f)
      // fisiere salvate gresit de parserul vechi (ex. logo 128x128 al altui post ca 320x240) -> sarim peste
      const real = require('./epg-parser').imageSize(buf)
      if (real && real !== size) continue
      return buf.toString('base64')
    } catch (e) {}
  }
  return null
}
function serviceImageMsg(serviceIdx) {
  const svc = (state.servicesList || []).find(x => String(x.id) === String(serviceIdx))
  const logo = spiLogoBase64(svc?.sid)
  if (logo) return { type: 'image', mime: logo.startsWith('/9j/') ? 'image/jpeg' : 'image/png', source: 'logo', data: logo }   // logo SPI: PNG sau JPEG
  // fara logo: ultimul SLS primit de la serviciu (modules/slidecache.js), marcat cu ora primirii
  const cached = require('./slidecache').get(serviceIdx)
  if (cached) return { type: 'image', mime: cached.mime, source: 'cached', received: cached.t, data: cached.b64 }
  return { type: 'image', mime: 'image/jpeg', isDefault: true, data: fs.readFileSync('./public/images/default.jpg').toString('base64') }
}

function saveSlideshowImage(base64, mime) {
  if (!SAVE_SLIDESHOW_IMAGES || !base64) return
  // dedup: postul retrimite aceeasi imagine des; salvam doar daca s-a schimbat
  const hash = base64.length + ':' + base64.slice(0, 32) + base64.slice(-32)
  if (hash === _lastSavedSlideHash) return
  _lastSavedSlideHash = hash
  try {
    const fsImg = require('fs')
    const pathImg = require('path')
    const dir = pathImg.resolve('./data/slideshow')
    fsImg.mkdirSync(dir, { recursive: true })
    const ext = (mime === 'image/png') ? 'png' : 'jpg'
    const eidTag = (state.ensemble || 'unknown').toLowerCase()
    const svcTag = (state.service || 'svc').toString().replace(/[^\w.-]/g, '')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const fname = `slide_${eidTag}_${svcTag}_${stamp}.${ext}`
    fsImg.writeFileSync(pathImg.join(dir, fname), Buffer.from(base64, 'base64'))
    info(`Slideshow image saved: ${fname}`)
  } catch (e) {
    warn(`Slideshow save error: ${e.message}`)
  }
}

// Salvare imagini HD Radio pe disc, in ./data/hdimages.
//   coperta : "<Artist> - <Titlu> (<frecventa> HD<n>).jpg"
//   logo    : "logo (<frecventa> HD<n>).jpg"
//   extra   : diagnostic (firmware cu HD_DIAG), nume cu LOT si timestamp
// Dedup: aceeasi imagine (acelasi continut) nu se salveaza de doua ori.
// Firmware-ul trimite coperta INAINTE de $T= al piesei noi, deci numele il
// luam din $T= care o cere prin XHDR=0,<lot> (asteptam max 10 s dupa el).
const SAVE_HD_IMAGES = true
const _savedHdHashes = new Set()
const _savedExtraHashes = new Set()
const _hdLotTitles   = new Map()   // lot -> 'Artist - Titlu' (din $T= ...;XHDR=0,lot)
const _hdPendingArt  = new Map()   // lot -> { base64, mime, timer } (coperta venita inaintea titlului)

function _safeFileName(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\x00-\x1F]/g, '')   // caractere interzise in nume de fisier
    .replace(/\s+/g, ' ').trim()
    .slice(0, 120)
}

function saveHdImage(kind, base64, mime, isExtra = false, label = null) {
  if ((!SAVE_HD_IMAGES && !isExtra) || !base64) return
  try {
    const crypto = require('crypto')
    const pathImg = require('path')
    const buf = Buffer.from(base64, 'base64')
    const hash = crypto.createHash('md5').update(buf).digest('hex')
    // extra (diagnostic) si imaginile afisate au evidente separate: o coperta
    // venita intai ca extra trebuie salvata si cu numele piesei cand e ceruta
    const seen = isExtra ? _savedExtraHashes : _savedHdHashes
    if (seen.has(hash)) {
      logSerial(`HD image repeat: ${kind} HD${(state.hdCurrentProgram || 0) + 1} (${buf.length} bytes, md5 ${hash.slice(0, 8)})`)
      return
    }
    seen.add(hash)
    const dir = pathImg.resolve('./data/hdimages')
    fs.mkdirSync(dir, { recursive: true })
    const ext  = (mime === 'image/png') ? 'png' : 'jpg'
    const prog = (state.hdCurrentProgram || 0) + 1
    const freq = state.fmFreq ? (state.fmFreq / 1000).toFixed(1) : 'nofreq'
    let fname
    if (isExtra) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      fname = `${state.fmFreq || 'nofreq'}_HD${prog}_${kind}_${stamp}.${ext}`
    } else {
      const base = _safeFileName(label) || kind
      fname = `${base} (${freq} HD${prog}).${ext}`
    }
    fs.writeFileSync(pathImg.join(dir, fname), buf)
    info(`HD image saved: ${fname} (${buf.length} bytes, md5 ${hash.slice(0, 8)})`)
    logSerial(`HD image saved: ${fname} (${buf.length} bytes, md5 ${hash.slice(0, 8)})`)
  } catch (e) {
    warn(`HD image save error: ${e.message}`)
  }
}

function _hdTitleLabel(artist, title) {
  if (artist && title && artist !== '-') return `${artist} - ${title}`
  return title || artist || ''
}

// Coperta primita: daca stim deja piesa care o cere (prin LOT) o salvam acum,
// altfel asteptam $T= cu XHDR=0,<lot> (max 10 s, apoi cu titlul curent)
function saveHdArt(base64, mime, lot) {
  if (!SAVE_HD_IMAGES || !base64) return
  if (lot === null) { saveHdImage('art', base64, mime, false, _hdTitleLabel(state.hdArtist, state.hdTitle)); return }
  if (_hdLotTitles.has(lot)) { saveHdImage('art', base64, mime, false, _hdLotTitles.get(lot)); return }
  const old = _hdPendingArt.get(lot)
  if (old) clearTimeout(old.timer)
  const timer = setTimeout(() => {
    _hdPendingArt.delete(lot)
    saveHdImage('art', base64, mime, false, _hdTitleLabel(state.hdArtist, state.hdTitle))
  }, 10000)
  _hdPendingArt.set(lot, { base64, mime, timer })
}

// $T= cu XHDR=0,<lot>: tine minte titlul pentru LOT si salveaza coperta daca astepta
function hdLotTitleSeen(lot, label) {
  if (!label) return
  _hdLotTitles.set(lot, label)
  if (_hdLotTitles.size > 30) _hdLotTitles.delete(_hdLotTitles.keys().next().value)
  const p = _hdPendingArt.get(lot)
  if (p) {
    clearTimeout(p.timer)
    _hdPendingArt.delete(lot)
    saveHdImage('art', p.base64, p.mime, false, label)
  }
}

// ── HD SIS / alerte (firmware trimite datele brute) ─────────────────────────
// Formatul 2206 nu e documentat in AN649 -> decodare euristica: secventele de
// text tiparibil (Latin-1). Liniile brute raman in serial.log pentru analiza.
function _sisTextRuns(buf, minLen = 3) {
  let b = buf
  // UCS-2 (octetii impari 0) -> Latin-1
  if (b.length >= 4 && b.length % 2 === 0) {
    let zeros = 0
    for (let i = 1; i < b.length; i += 2) if (b[i] === 0) zeros++
    if (zeros >= (b.length / 2) * 0.8) b = Buffer.from(b.filter((_, i) => i % 2 === 0))
  }
  const runs = []
  let cur = ''
  for (const c of b) {
    if ((c >= 0x20 && c <= 0x7E) || c >= 0xA0) cur += String.fromCharCode(c)
    else { if (cur.trim().length >= minLen) runs.push(cur.trim()); cur = '' }
  }
  if (cur.trim().length >= minLen) runs.push(cur.trim())
  return runs
}

// BASIC SIS (HD_GET_STATION_INFO opt. 5) — structura dedusa din date reale:
//   [0]=0x05 [1]=lungime rest [2..9]=contor/timp [10]=nr. elemente,
//   apoi {tip, flag, lungime, date}: 0=ID statie, 1=nume scurt, 2=nume lung, 4=locatie
// ID statie (ca in nrsc5): 2 x 5 biti tara, 3 rezervati, 19 biti FCC facility ID.
const _SIS_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ ?-*$ '
function decodeBasicSis(buf) {
  const out = { callsign: '', longName: '', country: '', facilityId: null }
  const latin = d => Buffer.from(d).toString('latin1').replace(/\0.*$/s, '').replace(/[\x00-\x1F\x7F]/g, '').trim()
  if (buf.length > 11 && buf[0] === 0x05) {
    let off = 11
    for (let i = 0; i < buf[10] && off + 3 <= buf.length; i++) {
      const type = buf[off], len = buf[off + 2], d = buf.subarray(off + 3, off + 3 + len)
      if (d.length < len) break
      if (type === 0 && len >= 4) {
        const v = d.readUInt32BE(0)
        out.country = _SIS_CHARS[(v >>> 27) & 0x1F] + _SIS_CHARS[(v >>> 22) & 0x1F]
        out.facilityId = v & 0x7FFFF
      } else if (type === 1) out.callsign = latin(d)
      else if (type === 2) out.longName = latin(d)
      off += 3 + len
    }
    if (out.callsign || out.longName) return out
  }
  // format necunoscut -> euristica pe secventele de text
  const runs = _sisTextRuns(buf)
  const callRe = /(?:^|[^A-Za-z])([KW][A-Z]{2,3})(-FM)?(?![A-Za-z])/
  for (const r of runs) { const m = r.match(callRe); if (m) { out.callsign = m[1]; break } }
  out.longName = runs.filter(r => !callRe.test(r) || r.length > 8).sort((x, y) => y.length - x.length)[0] || ''
  return out
}

function decodeHdAlert(buf) {
  // textul alertei = cea mai lunga secventa tiparibila (restul: date de control CNT)
  const runs = _sisTextRuns(buf, 8)
  return runs.sort((a, b) => b.length - a.length)[0] || ''
}

function hdStationReset() {
  hdMaps.reset()
  state.hdStation = null
  state.hdAlert = null
  state.hdPty = null
  broadcast({ type: 'hdPty', data: null })
  broadcast({ type: 'hdStation', data: null })
  broadcast({ type: 'hdAlert', data: null })
}

function hdImagesResetStation() {
  _hdLotTitles.clear()
  for (const p of _hdPendingArt.values()) clearTimeout(p.timer)
  _hdPendingArt.clear()
}

let port = null
let serviceRestored = false

// lastState pentru serviciul activ: indexul se poate schimba intre doua acorduri
// (firmware-ul ordoneaza lista dupa cum apar serviciile) -> retinem si SID + nume
function sidOf(id) {
  const svc = (state.servicesList || []).find(s => String(s.id) === String(id))
  return svc?.sid || null
}
function lastServicePatch(id) {
  const svc = (state.servicesList || []).find(s => String(s.id) === String(id))
  return { dabService: id, dabSid: svc?.sid || null, dabName: svc?.name || null }
}

// La pornire si la revenirea din FM: reporneste serviciul din lastState, cautat
// dupa SID (+nume), doar pe canalul salvat. Se incearca la fiecare $L/$SIDS pana
// apare in lista; un serviciu ales intre timp de utilizator are prioritate.
function armServiceRestore() { serviceRestored = false }
function tryRestoreService() {
  if (serviceRestored || state.service || state.mode === 'fm') return
  const ls = getLastState()
  if (ls.dabService == null || String(state.tune) !== String(ls.dabTune)) return
  let id = null
  if (ls.dabSid) id = require('./websocket').resolveServiceId({ id: String(ls.dabService), sid: ls.dabSid, name: ls.dabName }, false)
  else if ((state.servicesList || []).some(s => String(s.id) === String(ls.dabService))) id = String(ls.dabService)
  if (id === null) return
  const svc = state.servicesList.find(s => String(s.id) === id)
  if (!svc || !svc.name) return                     // asteptam lista cu nume
  serviceRestored = true
  info(`Restoring service from lastState: ${svc.name} (${ls.dabSid || '-'}) -> ${id}`)
  port.write(`SERVICE=${id}\n`)
  broadcast({ type: 'activeService', ch: parseInt(state.tune), id, sid: sidOf(id) })
  broadcast(serviceImageMsg(id))
}
let epgGrabbing = false
let _awaitingTune = false   // true intre >>> TUNE=X si *TUNE=X — ignora $L= in aceasta fereastra
let epgGrabFile = null
let epgGrabStream = null
let epgBufChunks = []
let slideshowChunks = []
let collectingBase64 = false
let epgPktCount = 0;
let epgStartTime = 0;

// Decodare linie seriala citita ca latin1: ASCII trece direct; daca bytes-ii
// formeaza UTF-8 valid -> UTF-8; altfel sunt tratati ca Windows-1252.
// Windows-1252 = Latin-1 + caracterele tipografice din zona 0x80-0x9F
// (0x92 = apostrof ’, 0x93/0x94 = ghilimele “ ”, 0x96 = –, 0x85 = …), pe care
// multe statii HD Radio le trimit in titlu/artist. Citite ca Latin-1 pur ele
// devin caractere de control invizibile in browser, dar afisate ca semne
// ciudate in Android Auto. Ce ramane caracter de control se elimina.
const _utf8Strict = new TextDecoder('utf-8', { fatal: true })
const _cp1252 = new TextDecoder('windows-1252')
function decodeSerialLine(raw) {
  if (!/[\x80-\xFF]/.test(raw)) return raw
  const bytes = Buffer.from(raw, 'latin1')
  try { return fixMojibake(_utf8Strict.decode(bytes)) } catch (e) {}
  return fixMojibake(_cp1252.decode(bytes).replace(/[\u0080-\u009F]/g, ''))
}

// Texte codate de doua ori la statie: UTF-8 citit ca Latin-1 si retrimis
// (ex. "BeyoncÃ©" in loc de "Beyoncé", "MÃ¼nchen" in loc de "München").
// Doar secventele care formeaza un caracter UTF-8 valid sunt refacute.
const _mojiRe = /[\u00C2-\u00DF][\u0080-\u00BF]|[\u00E0-\u00EF][\u0080-\u00BF]{2}|[\u00F0-\u00F4][\u0080-\u00BF]{3}/g
function fixMojibake(s) {
  if (!/[\u00C2-\u00F4]/.test(s)) return s
  return s.replace(_mojiRe, m => {
    try { return _utf8Strict.decode(Buffer.from(m, 'latin1')) } catch (e) { return m }
  })
}

function getServiceType(id) {
  const svc = state.servicesList.find(s => s.id === String(id))
  return svc ? svc.type : null
}

// lista de servicii catre pagina, cu datele din cache-ul FIC al muxului (modules/figcache.js)
function broadcastServicesList() {
  try { const fc = require('./figcache'); fc.capture(); fc.attach() } catch (e) {}
  broadcast({ type: 'servicesList', data: state.servicesList })
  broadcast({ type: 'freqInfoCache', data: state.freqInfoCache || null })
}

function resetMuxState() {
  try { require('./figcache').capture(); require('./figcache').flush() } catch (e) {}   // datele FIC ale muxului vechi
  try { require('./slidecache').flush() } catch (e) {}   // SLS-urile primite pe muxul vechi -> pe disc
  state.ensemble     = null
  state.ensembleName = null
  state.ensembleEcc  = null   // altfel ramane ECC-ul muxului anterior (RadioDNS / SPI cu tara gresita)
  state.servicesList = []
  state.announcements = []   // anunturile active (FIG 0/19) tin de mux
  state.freqInfo = []        // FIG 0/21 ($FI) tine de mux
  state.freqInfoCache = null
  broadcast({ type: 'freqInfo', data: [] })
  broadcast({ type: 'freqInfoCache', data: null })
  broadcast({ type: 'announcements', data: [] })
  state.serviceInfo  = {}
  state.serviceType  = null
  state.service      = null
  state.dynamicLabel = null
  state.dlPlus       = null
  state.dlPlusAcc    = {}
  state.dlPlusToggle = null
  state.dlPlusItemsVisible = true
  state.slideshow    = null
  slideshowChunks    = []
  collectingBase64   = false
  state._cachedServicesList = null
  // mux nou / acelasi mux dupa alt canal = vizita noua: descarcarile automate (SPI, BWS) pot reincerca
  try { require('./websocket').onMuxReset() } catch (e) {}
  try { bwsMod.resetAuto() } catch (e) {}
  broadcast({ type: 'muxReset' })
  broadcast({ type: 'image', mime: 'image/jpeg', isDefault: true, data: fs.readFileSync('./public/images/default.jpg').toString('base64') })
}

function resetFmState() {
  state.fmPI  = null
  state.fmPS  = null
  state.fmRT  = null
  state.fmAF  = null
  rdsClear()
}

function initSerial() {
  if (!config.serial.port) {
    warn('Serial port not configured, skipping. Use /setup to configure.')
    return null
  }
  port = new SerialPort({
    path: config.serial.port,
    baudRate: config.serial.baudRate
  })

  // Protectie: o scriere = O SINGURA comanda. O valoare venita din afara care contine
  // CR/LF (ex. "0\nPROP=...") ar strecura alte comenzi in firmware -> refuzata.
  const rawWrite = port.write.bind(port)
  port.write = (data, ...rest) => {
    if (typeof data === 'string') {
      const body = data.endsWith('\n') ? data.slice(0, -1) : data
      if (/[\r\n\0]/.test(body)) {
        warn(`[SERIAL] blocked multi-line command: ${JSON.stringify(data).slice(0, 120)}`)
        return false
      }
    }
    return rawWrite(data, ...rest)
  }

  setScannerPort(port)
  setWsPort(port)
  initRds()

  // Citim liniile ca latin1 (1 byte = 1 caracter, nimic nu se pierde) si decodam
  // noi: UTF-8 valid ramane UTF-8, altfel textul e tratat ca ISO-8859-1.
  // HD Radio PSD/SIG vin in Latin-1 (ex. 0xE1 = 'á'); citite direct ca UTF-8
  // deveneau '�' (semnul intrebarii in romb).
  const parser = port.pipe(new ReadlineParser({ delimiter: '\n', encoding: 'latin1' }))

  port.on('open', () => {
    info(`Port Serial ${port.path} opened`)
    port.write('ENABLE=0\n')
    setTimeout(() => {
      port.write('ENABLE=1\n')
      state.enabled = true
      info('SI468X Receiver enabled')
      // versiunea firmware-ului (data compilarii); firmware vechi raspunde cu eroare -> ignorat
      setTimeout(() => { try { port.write('VER=1\n') } catch (e) {} }, 300)

      // Pornire din lastState
      const ls = getLastState()
      // Determinare mod valid la boot, robust la config gresit/corupt.
      // Reguli: respecta lastState daca modul lui e activat; altfel cade pe
      // celalalt mod activ. Daca ambele sunt dezactivate (config editat gresit),
      // forteaza DAB ca fallback sigur si avertizeaza.
      const dabOn = config.dab?.enabled !== false
      const fmOn  = config.fm?.enabled !== false
      let bootMode = ls.mode === 'fm' ? 'fm' : 'dab'

      if (!dabOn && !fmOn) {
        warn('Both DAB and FM are disabled in config — forcing DAB as fallback')
        bootMode = 'dab'
      } else if (bootMode === 'fm' && !fmOn) {
        bootMode = 'dab' // FM cerut dar dezactivat -> DAB
      } else if (bootMode === 'dab' && !dabOn) {
        bootMode = 'fm'  // DAB cerut dar dezactivat -> FM
      }
      ls.mode = bootMode
      state.mode = bootMode

      // Secventa ordonata de pornire — un singur timeline, comenzi distantate
      const seq = []
      const ledsEnabled = config.leds?.enabled !== false ? 1 : 0

      if (state.mode === 'fm') {
        // FM: mode, led, antena, debug, deemph, seek thresholds, (hd), tune
        seq.push('MODE=fm')
        seq.push(`LEDS=${ledsEnabled}`)
        if (config.antenna?.enabled) seq.push(`Z=${require('./antenna').inputFor(config, 'fm')}`)
        seq.push(`DEBUG=${config.motDebug?.enabled ? 1 : 0}`)
        seq.push(`DEEMPH=${getDeemph()}`)   // salvata sau implicita regiunii (RBDS = 75us)
        const seekCfg = config.fm?.seek
        if (seekCfg?.rssiThreshold !== undefined) seq.push(`FMSEEKRSSI=${seekCfg.rssiThreshold}`)
        if (seekCfg?.snrThreshold  !== undefined) seq.push(`FMSEEKSNR=${seekCfg.snrThreshold}`)
        // prag AGC FM ales in setup (implicit 0 = valoarea cipului, nu mai trimitem)
        if (parseInt(config.fm?.agcThreshold)) seq.push(`PROP=170C,${parseInt(config.fm.agcThreshold)}`)
        // HDENABLE doar pe chip HD-capable (4688/4689) — pe Si4684 FW nu cunoaste comanda (#2)
        const hdCapable = config.chipType === 4688 || config.chipType === 4689
        if (hdCapable) seq.push(`HDENABLE=${config.fm?.hd?.enabled === true ? 1 : 0}`)
        if (hdCapable) seq.push(`HDDIAG=${config.hdDiag?.enabled === true ? (config.hdDiag.mode || 1) : 0}`)
        if (hdCapable) seq.push(`HDMAP=${config.hdMap?.enabled === true ? 1 : 0}`)
        const hdPortsCmd = hdCapable ? hdServices.initCommand() : null   // porturi HD tinute minte
        if (hdPortsCmd) seq.push(hdPortsCmd)
        // reglaje fine FM/HD din setup (blend, high-cut, prag HD), doar cele schimbate
        seq.push(...require('./fmtuning').fmTuningCommands(config, hdCapable && config.fm?.hd?.enabled === true))
        if (ls.fmFreq) seq.push(`TUNE=${ls.fmFreq}`)
      } else {
        // DAB: mode, led, antena, debug, tune (SERVICE se restaureaza la $L)
        seq.push('MODE=dab')
        seq.push(`LEDS=${ledsEnabled}`)
        if (config.antenna?.enabled) seq.push(`Z=${require('./antenna').inputFor(config, 'dab')}`)
        seq.push(`DEBUG=${config.motDebug?.enabled ? 1 : 0}`)
        // soft mute / comfort noise DAB din setup (FW porneste cu ele oprite)
        if (require('./fmtuning').dabAcfValue(config)) seq.push(require('./fmtuning').dabAcfCmd(config))
        if (ls.dabTune !== null) seq.push(`TUNE=${ls.dabTune}`)
      }

      // MODE pleaca imediat; restul la 200ms distanta, TUNE cu pauza mai mare
      // dupa MODE (begin-ul din FW dureaza ~1s cu upload de firmware)
      let t = 0
      seq.forEach((cmd, i) => {
        if (i === 0) t = 0
        else if (cmd.startsWith('TUNE=')) t += 1200
        else t += 200
        setTimeout(() => port.write(cmd + '\n'), t)
      })

      if (config.scan?.autoScanOnStart) {
        setTimeout(() => {
          const { startScan } = require('./scanner')
          startScan(null)
        }, t + 3000)
      }
    }, 300)
  })

  port.on('error', err => error(`Serial error: ${err.message}`))
  port.on('close', () => {
    warn(`Port Serial ${port.path} closed`)
    try { require('./websocket').endFmBandscan('port closed') } catch (e) {}
  })
  // board that no longer takes commands, port that closed: see boardwatch.js
  const boardWatch = require('./boardwatch').attach(port, { info, warn, baudRate: config.serial.baudRate })
  let fwLogged = false   // the firmware build is logged once after each opening of the port (and when it changes)
  port.on('open', () => { fwLogged = false })

  parser.on('data', raw => {
    const line = decodeSerialLine(raw).trim()
    if (!line) return
    boardWatch.onLine(line)
    // ===== LOG RAW SERIAL (diagnostic phantom mux) =====
    // Scriem in serial.log fiecare linie de pe serial, cu timestamp si canalul curent.
    // Sarim $S= (signal) si $R= (RDS) ca sa nu inundam fisierul. Slideshow-ul ($M=
    // plus chunk-urile base64 multi-linie) se logheaza doar daca
    // SERIAL_LOG_TO_FILE_SLIDESHOW=true (altfel umple log-ul cu base64 mare).
    // $EPGRAW= (date EPG brute) se sar mereu din serial.log — se salveaza separat
    // in fisier .bin daca e activ "Save raw EPG" in setup (pt analiza).
    const isSlideshow = line.startsWith('$M=') || collectingBase64
    const isEpgRaw = line.startsWith('$EPGRAW=') || line.startsWith('$JML=') || line.startsWith('$XSPI=')   // Journaline / SPI din X-PAD la fel: mult si brut
    if (!line.startsWith('$S=') && !line.startsWith('$R=') && !isEpgRaw &&
        (!isSlideshow || SERIAL_LOG_TO_FILE_SLIDESHOW)) {
      logSerial(`${state.mode === 'fm' ? 'fm=' + state.fmFreq : 'tune=' + state.tune} | ${line}`)
    }
    // ===== END LOG RAW =====
	//if (!line.startsWith('$S=') && !line.startsWith('$R=') && !line.startsWith('$DBG=')) console.log('[SERIAL]', line)
//    if (!line.startsWith('$S=') && !line.startsWith('$R=')) console.log('[SERIAL]', line)
//    console.log('[SERIAL]', line)

    // Forward mesaje MOT debug catre clienti
    const isDebugMsg = line.startsWith('G ') || line.startsWith('ASM') ||
                       line.startsWith('TRY ASM') || line.startsWith('SLIDE SENT') ||
                       line.startsWith('INVALID HDR') || line.startsWith('SAME IMAGE') ||
                       line.startsWith('PRE-RESET') || line.startsWith('hdr=') ||
                       line.startsWith('writeOff=') || line.startsWith('PANIC') ||
                       line.startsWith('DBG')
    if (isDebugMsg) {
      broadcast({ type: 'motDebug', data: line })
      return
    }

    // Versiunea firmware a chipului: "$DBG FW dab_radio 6.0.9" / "$DBG FW fmhd_radio 5.3.3"
    // (trimisa de FW la fiecare pornire de mod) -> salvata in config.json ca chipFw.{dab,fm}
    const fwm = line.match(/^\$DBG FW (dab_radio|fmhd_radio) (\d+\.\d+\.\d+)/)
    if (fwm) {
      const key = fwm[1] === 'dab_radio' ? 'dab' : 'fm'
      state.chipFw = { ...(state.chipFw || {}), [key]: fwm[2] }
      try {
        const cfg = JSON.parse(fs.readFileSync('./config.json', 'utf8'))
        if (cfg.chipFw?.[key] !== fwm[2]) {
          cfg.chipFw = { ...(cfg.chipFw || {}), [key]: fwm[2] }
          fs.writeFileSync('./config.json', JSON.stringify(cfg, null, 2))
        }
      } catch(e) {}
      broadcast({ type: 'chipFw', data: state.chipFw })
    }

    if (line.startsWith('*VER=')) {
      const fwBuild = line.slice(5).trim()
      // also asked by the watchdog while nothing else is sent: logged once per opening of the port and when it changes
      if (!fwLogged || fwBuild !== state.fwBuild) info(`Firmware build: ${fwBuild}`)
      fwLogged = true
      state.fwBuild = fwBuild
      return
    }

    if (line.startsWith('$CHIP=')) {
      const chipType = parseInt(line.slice(6).trim())
      state.chipType = chipType
      try {
        const cfg = JSON.parse(fs.readFileSync('./config.json', 'utf8'))
        if (cfg.chipType !== chipType) {
          cfg.chipType = chipType
          if (!cfg.fm) cfg.fm = {}
          if (!cfg.fm.hd) cfg.fm.hd = {}
          const hdCapable = (chipType === 4688 || chipType === 4689)
          cfg.fm.hd.enabled = hdCapable
          fs.writeFileSync('./config.json', JSON.stringify(cfg, null, 2))
          broadcast({ type: 'hdRadioEnabled', data: hdCapable })
        }
      } catch(e) {}
      // Trimite HDENABLE doar pe chip HD-capable (4688/4689), doar in DAB mode
      // — pe Si4684/4686 FW e compilat fara HD si nu cunoaste comanda (#2)
      const hdCapable = (chipType === 4688 || chipType === 4689)
      if (hdCapable && state.mode !== 'fm' && port && port.isOpen) {
        const cfg2 = (() => { try { return JSON.parse(fs.readFileSync('./config.json', 'utf8')) } catch(e) { return {} } })()
        port.write(`HDENABLE=${cfg2.fm?.hd?.enabled ? 1 : 0}\n`)
      }
      broadcast({ type: 'chipType', data: chipType })
      return
    }

    if (line.startsWith('*BANDSCAN=')) {
      const body = line.slice(10)
      const ci = body.indexOf(':')
      if (ci > 0) {
        const head = body.slice(0, ci).split(',').map(Number)
        const rssi = body.slice(ci + 1).split(',').map(Number)
        if (head.length === 3 && rssi.length > 1) {
          state.fmBandscan = { start: head[0], stop: head[1], step: head[2], rssi, ts: Date.now() }
          state.fmBandscanning = false
          try { writeDataFile(FM_BANDSCAN_FILE, JSON.stringify(state.fmBandscan)) } catch (e) {}
          broadcast({ type: 'fmBandscan', data: state.fmBandscan })
          info(`FM bandscan: ${rssi.length} points (${head[0]}-${head[1]} kHz)`)
        }
      }
      return
    }

    if (line.startsWith('*EPGSTART=')) {
      info(`EPG data service started: ${line.slice(10).trim()}`)
      return
    }

    if (line.startsWith('*EPGSTOP')) {
      info('EPG data service stopped')
      return
    }

    // ===== FM MODE MESSAGES =====
    if (line.startsWith('*MODE=')) {
      const mode = line.slice(6).trim().toLowerCase()
      state.mode = mode
      if (mode === 'fm') {
        resetFmState()
      }
      saveLastState({ mode })
      broadcast({ type: 'mode', data: mode })
      return
    }

    if (line.startsWith('$P=')) {
      // PI trimis separat — librdsparser il citeste din $R=
      return
    }

    if (line.startsWith('$R=')) {
      const payload = line.slice(3).trim()
      rdsParseString(payload)
      // Forward grupul brut catre /rds (format RDSExpert: AAAA BBBB CCCC DDDD,
      // BLE = 2 biti/bloc, A in bitii 7-6). Ca ---- trimitem blocurile
      // necorectabile (3) si pe cele cu 3-5 biti corectati (2), des corectate
      // gresit (ex. AF false 107.8 / 87.6 la WWPR, care emite E0CD = 0 AF)
      if (payload.length >= 16 && /^[0-9A-Fa-f]+$/.test(payload)) {
        const ble = payload.length >= 18 ? parseInt(payload.slice(16, 18), 16) : 0
        const blk = []
        for (let i = 0; i < 4; i++) {
          const err = (ble >> (6 - i * 2)) & 0x03
          blk.push(err >= 2 ? '----' : payload.slice(i * 4, i * 4 + 4).toUpperCase())
        }
        broadcastRdsRaw(blk.join(' ') + '\n')
      }
      return
    }

    // $N=NAME=..;SLOGAN=..;MSG=.. (MSG poate contine ';')
    if (line.startsWith('$N=')) {
      const m = line.match(/^\$N=NAME=(.*?);SLOGAN=(.*?);MSG=(.*)$/)
      if (m) {
        state.hdStation = { ...(state.hdStation || {}), name: m[1].trim(), slogan: m[2].trim(), message: m[3].trim() }
        broadcast({ type: 'hdStation', data: state.hdStation })
      }
      return
    }

    // $HDPTY=<prog>:<tip>;... — tipul programelor HD (prog 0-based -> cheie 1-based ca hdSigList)
    if (line.startsWith('$HDPTY=')) {
      const map = {}
      line.slice(7).split(';').forEach(p => {
        const [a, b] = p.split(':')
        if (b !== undefined && !isNaN(+a) && !isNaN(+b)) map[+a + 1] = +b
      })
      state.hdPty = map
      broadcast({ type: 'hdPty', data: map })
      return
    }

    // $SIS=BASIC,<len>,<hex> — ID statie / nume scurt si lung / locatie, brut
    if (line.startsWith('$SIS=BASIC,')) {
      const parts = line.slice(11).split(',')
      const buf = Buffer.from((parts[1] || '').trim(), 'hex')
      if (buf.length) {
        state.hdStation = { ...(state.hdStation || {}), ...decodeBasicSis(buf) }
        broadcast({ type: 'hdStation', data: state.hdStation })
      }
      return
    }

    // $HDALERT=<id>,<len>,<hex> — alerta de urgenta, bruta
    if (line.startsWith('$HDALERT=')) {
      const parts = line.slice(9).split(',')
      const buf = Buffer.from((parts[2] || '').trim(), 'hex')
      const text = decodeHdAlert(buf)
      state.hdAlert = { id: parseInt(parts[0]) || 0, text, freq: state.fmFreq || null, at: Date.now() }
      logSerial(`HD ALERT id=${state.hdAlert.id} (${buf.length} bytes): ${text || '(no text decoded)'}`)
      broadcast({ type: 'hdAlert', data: state.hdAlert })
      return
    }

    if (line.startsWith('$T=')) {
      const obj = {}
      // fields are split at ';' only before a field name: the text itself may hold ';'
      // ("DUELO; LOS INVASORES DE NUEVO LEON" was cut to "DUELO")
      line.slice(3).split(/;(?=(?:TITLE|ARTIST|XHDR)=)/).forEach(p => {
        const idx = p.indexOf('=')
        if (idx === -1) return
        obj[p.slice(0, idx).trim()] = p.slice(idx + 1).trim()
      })
      // Unele statii trimit in pauze ARTIST=- (sau doar spatii/liniute) cu
      // TITLE=numele statiei -> tratam campurile "goale" ca lipsa, altfel UI
      // afiseaza "- – Air1"
      const clean  = v => (/^[\s\-–—_.]*$/.test(v || '') ? '' : String(v).trim())
      const title  = clean(obj.TITLE)
      const artist = clean(obj.ARTIST)
      state.hdTitle  = title
      state.hdArtist = artist
      broadcast({ type: 'hdPSD', data: { title, artist } })
      // XHDR=0,<lot> -> coperta acestei piese are LOT-ul <lot> (pt. numele fisierului)
      const xm = (obj.XHDR || '').match(/^0,(\d+)$/)
      if (xm) hdLotTitleSeen(parseInt(xm[1]), _hdTitleLabel(artist, title))
      return
    }

	// $HD=PROG=n — FW anunta programul HD efectiv redat (ex. revine singur pe HD1
	// cand programul cerut nu poate fi decodat). Sincronizam UI-ul cu cipul.
	if (line.startsWith('$HD=')) {
	  const m = line.match(/PROG=(\d+)/)
	  if (m) {
	    const prog = parseInt(m[1])
	    if (prog >= 0 && prog <= 7 && prog !== state.hdCurrentProgram) {
	      state.hdCurrentProgram = prog
	      state.hdArt = null
	      state.hdLogo64 = null
	      broadcast({ type: 'hdProgram', data: prog })
	      broadcast({ type: 'hdArtClear' })
	      hdLogos.showCached(state, broadcast, 'fallback')
	    }
	  }
	  return
	}

	if (line.startsWith('$H=')) {
	  const obj = {}
	  line.slice(3).split(',').forEach(p => {
		const idx = p.indexOf('=')
		if (idx === -1) return
		obj[p.slice(0, idx).trim()] = p.slice(idx + 1).trim()
	  })
	  
	  const newLogo    = obj.LOGO   === '1'
	  const newAcq     = obj.ACQ    === '1'
	  // DIG=1 fara ACQ=1 e imposibil (FW trimite uneori un $H rezidual imediat
	  // dupa tune, cu starea frecventei anterioare) — il tratam ca DIG=0
	  const newDigital = obj.DIG    === '1' && obj.ACQ === '1'
	  const newAudAcq  = obj.AUDACQ === '1'
	  const newSubs    = parseInt(obj.SUBS) || 0
	  const newCodec   = parseInt(obj.CODEC) ?? 0xFF
	  const newPsMode  = parseInt(obj.PSMODE) || 0      // modul de serviciu primar (1 = MP1, 3 = MP3 ...)

	  const newCdnr    = parseInt(obj.CDNR) || 0
	  const newDaai    = obj.DAAI !== undefined ? (parseInt(obj.DAAI) || 0) / 4 : null

	  // broadcast doar daca s-a schimbat ceva (FW trimite $H doar la schimbari, iar
	  // C/N si DAAI sunt afisate in pagina -> trebuie sa ajunga si ele)
	  if (newLogo    === state.hdLogo    &&
		  newAcq     === state.hdAcq     &&
		  newDigital === state.hdDigital &&
		  newAudAcq  === state.hdAudAcq  &&
		  newSubs    === state.hdSubs    &&
		  newCodec   === state.hdCodec   &&
		  newPsMode  === state.hdPsMode  &&
		  newCdnr    === state.hdCdnr    &&
		  newDaai    === state.hdDaai) return

	  state.hdLogo    = newLogo
	  state.hdAcq     = newAcq
	  const wasDigital = state.hdDigital
	  state.hdDigital = newDigital
	  state.hdAudAcq  = newAudAcq
	  state.hdCdnr    = newCdnr
	  // DAAI = calitatea audio a programului ascultat (format 4.2 -> 0..15.75); FW vechi nu-l trimite
	  state.hdDaai    = newDaai
	  state.hdSubs    = newSubs
	  state.hdCodec   = newCodec
	  state.hdPsMode  = newPsMode
	  const codecBitrate = { 0: 96, 1: 96, 2: 40, 3: 144, 10: 36, 13: 96 }
	  state.hdBitrate = codecBitrate[state.hdCodec] || 0

	  // daca am pierdut semnalul digital, curatam arta si resetam programul.
	  // hdSigList NU se sterge aici: e lista de programe a frecventei curente,
	  // iar FW nu retrimite $SIG= la re-achizitie. Se goleste doar la schimbarea
	  // frecventei (*TUNE= in FM).
	  if (wasDigital && !newDigital) {
	    state.hdArt = null
	    state.hdLogo64 = null
	    state.hdTitle = ''
	    state.hdArtist = ''
	    state.hdCurrentProgram = 0
	    broadcast({ type: 'hdArtClear' })
	    broadcast({ type: 'hdProgram', data: 0 })
	    broadcast({ type: 'hdPSD', data: { title: '', artist: '' } })
	  }

	  // HD tocmai prins -> logo-ul din cache pana vine cel transmis (minute)
	  if (!wasDigital && newDigital) hdLogos.showCached(state, broadcast, 'acq')

	  // frecventa cu HD -> marcaj pe spectrul FM
	  // doar dupa 3 s de la tune: statusul digital al statiei anterioare poate sosi
	  // dupa schimbarea frecventei si ar marca gresit frecventa noua ca HD
	  if (newDigital && state.mode === 'fm' && Date.now() - (state.fmFreqTs || 0) > 3000 &&
	      hdServices.noteStation(state.fmFreq, newSubs, state.hdStation && state.hdStation.name)) {
	    broadcast({ type: 'hdStations', data: hdServices.stationList() })
	  }

	  broadcast({ type: 'hdStatus', data: {
		logo:    state.hdLogo,
		acq:     state.hdAcq,
		digital: state.hdDigital,
		audAcq:  state.hdAudAcq,
		cdnr:    state.hdCdnr,
		daai:    state.hdDaai,
		subs:    state.hdSubs,
		codec:   state.hdCodec,
		psMode:  state.hdPsMode,
		bitrate: state.hdBitrate,
	  }})
	  return
	}

	if (line.startsWith('$SIG=')) {
	  const entries = line.slice(5).split(';')
	  entries.forEach(e => {
		const idx = e.indexOf(',')
		if (idx === -1) return
		const num = parseInt(e.slice(0, idx))
		const name = e.slice(idx + 1).trim()
		if (!isNaN(num) && name) {
		  if (!state.hdSigList) state.hdSigList = {}
		  state.hdSigList[num] = name // acumuleaza, nu inlocuieste (SIG vine fragmentat)
		}
	  })
	  broadcast({ type: 'hdSig', data: state.hdSigList })
	  return
	}

    // ===== SEMNAL — DAB sau FM =====
    if (line.startsWith('$S=')) {
      const obj = {}
      line.slice(3).split(',').forEach(p => {
        const idx = p.indexOf('=')
        if (idx === -1) return
        obj[p.slice(0, idx).trim()] = p.slice(idx + 1).trim()
      })

		if (state.mode === 'fm') {
		  if (obj.SIGNAL !== undefined) state.fmSignal = obj.SIGNAL
		  if (obj.SNR    !== undefined) state.fmSNR    = obj.SNR
		  if (obj.PILOT  !== undefined) state.fmPilot  = obj.PILOT === '1'
		  if (obj.BLEND  !== undefined) state.fmBlend  = parseInt(obj.BLEND)
		  if (obj.MULT !== undefined) state.fmMult = parseInt(obj.MULT)
		  // FW nou: HDLEVEL (0..100) + contoare cumulate de cadre audio HD cu erori.
		  // Le transformam in erori/secunda pe ultimele ~5 s (AERRS / EERRS).
		  if (obj.AERR !== undefined) {
		    const now = Date.now(), a = parseInt(obj.AERR) || 0, e = parseInt(obj.EERR) || 0
		    const w = hdErrWin
		    if (w.length && (a < w[w.length - 1].a || e < w[w.length - 1].e)) w.length = 0   // contor resetat (tune / program)
		    w.push({ t: now, a, e })
		    while (w.length > 2 && now - w[0].t > 5000) w.shift()
		    const dt = (now - w[0].t) / 1000
		    if (dt >= 1) {
		      obj.AERRS = ((a - w[0].a) / dt).toFixed(1)
		      obj.EERRS = ((e - w[0].e) / dt).toFixed(1)
		    }
		  }
		  broadcast({ type: 'fmSignal', data: obj })
		  updateBandscanPoint(parseFloat(obj.SIGNAL))
		} else {
        state.signal = obj
        broadcast({ type: 'signal', data: obj })
        const ch = parseInt(state.tune)
        if (!isNaN(ch) && state.scanResults[ch]) {
          state.scanResults[ch].signal = parseFloat(obj.SIGNAL) || 0
          state.scanResults[ch].lock   = obj.LOCK === '1'
          broadcast({ type: 'scanUpdate', ch, signal: state.scanResults[ch].signal, lock: obj.LOCK === '1' })
        }
      }
      return
    }

    // ===== DAB MODE MESSAGES =====
    if (collectingBase64) {
      if (line.startsWith('$') || line.startsWith('*')) {
        collectingBase64 = false
        const buf = slideshowChunks.join('')
        slideshowChunks = []
        setImmediate(() => {
          state.slideshow = buf
          if (buf) {
            broadcast({ type: 'image', data: buf })
            saveSlideshowImage(buf, state.slideshowMime || 'image/jpeg')
            require('./slidecache').remember(buf, state.slideshowMime || 'image/jpeg')
          }
        })
      } else {
        slideshowChunks.push(line)
        return
      }
    }

    // Progres descarcare slideshow (FW: o linie la fiecare 10%) -> bara sub chip-ul SLS
    if (line.startsWith('$M=SLSRX=')) {
      const pct = parseInt(line.slice(9)) || 0
      broadcast({ type: 'slsRx', pct })
      return
    }

    if (line.startsWith('$M=SLIDESHOW=1,BASE64=')) {
      const buf = line.slice(22).trim()
      state.slideshow = buf
      state.slideshowMime = 'image/jpeg'
      if (buf) {
        broadcast({ type: 'image', data: buf, mime: 'image/jpeg' })
        saveSlideshowImage(buf, 'image/jpeg')
        require('./slidecache').remember(buf, 'image/jpeg')
      }
      return
    }

    if (line.startsWith('$M=SLIDESHOW=2,BASE64=')) {
      const buf = line.slice(22).trim()
      state.slideshow = buf
      state.slideshowMime = 'image/png'
      if (buf) {
        broadcast({ type: 'image', data: buf, mime: 'image/png' })
        saveSlideshowImage(buf, 'image/png')
        require('./slidecache').remember(buf, 'image/png')
      }
      return
    }

    if (line.startsWith('$M=SLIDESHOW=0') || line.startsWith('$M=SLIDESHOW=3')) {
      state.slideshow = ''
      state.slideshowMime = ''
      return
    }

    if (line.startsWith('*SERVICE=')) {
      try { require('./slidecache').flush() } catch (e) {}   // SLS-ul serviciului parasit -> pe disc
      state.service     = line.slice(9).trim()
      state.serviceType = getServiceType(state.service)
      saveLastState(lastServicePatch(state.service))
      state.slideshow   = null
      // reset DL+ la schimbarea serviciului (nu doar la schimbarea muxului):
      // altfel raman artist/titlu/statie de la serviciul anterior
      state.dlPlus       = null
      state.dlPlusAcc    = {}
      state.dlPlusToggle = null
      state.dlPlusItemsVisible = true
      broadcast({ type: 'service', ch: parseInt(state.tune), id: state.service, sid: sidOf(state.service), serviceType: state.serviceType })
      broadcast({ type: 'dlPlus', data: { running: false, toggle: false, objects: [] } })
      broadcast(serviceImageMsg(state.service))   // logo SPI daca exista, altfel imaginea implicita
      return
    }

    if (line.startsWith('*HDENABLE=')) {
      const enabled = line.slice(10).trim() === '1'
      state.hdEnabled = enabled
      broadcast({ type: 'hdEnabled', data: enabled })
      return
    }

    if (line.startsWith('*SEEKFAIL=')) {
      broadcast({ type: 'fmSeekStatus', active: false, reason: 'no-station', freq: state.fmFreq || null })
      const { stopFmSeek } = require('./websocket')
      if (typeof stopFmSeek === 'function') stopFmSeek('no-station', false)
      return
    }

    if (line.startsWith('*TUNE=')) {
      const newTune = line.slice(6).trim()
      _awaitingTune = false   // confirmare primita — $L= de acum incolo sunt valide
      if (state.mode === 'fm') {
        state.fmFreq = parseInt(newTune)
        state.fmFreqTs = Date.now()
        state.hdSigList = {}
        hdStationReset()        // SIS / alerta sunt per statie
        hdImagesResetStation()  // LOT-urile sunt per statie // frecventa noua -> lista de programe HD a celei vechi nu mai e valida
        rdsClear() // reseteaza decodorul RDS — altfel campurile neschimbate (MS, PS...) nu se mai reemit pe noua statie
        broadcastRdsRaw('RESET-------#\n') // '#' rupe merge-ul regex-ului RDSExpert intre liniute si grupul urmator
        broadcast({ type: 'fmFreq', data: state.fmFreq })
        broadcast({ type: 'fmRdsClear' })
        // Seek hardware terminat — reseteaza directia
        const { stopFmSeek } = require('./websocket')
        if (typeof stopFmSeek === 'function') stopFmSeek('done', true)
      } else {
        if (state.tune !== newTune) {
          state.tune = newTune
          resetMuxState()
        }
        saveLastState({ dabTune: state.tune })
        broadcast({ type: 'tune', data: state.tune })
      }
      return
    }

    // Harti TTN: pachete brute de la FW (HDMAP=1)
    if (line.startsWith('$HDRAW=')) {
      hdMaps.onRaw(line)
      return
    }
    if (line.startsWith('$HDPORTSNEW=')) {
      hdServices.onPortsNew(line)
      return
    }
    if (line.startsWith('$HDMAPPORT=')) {
      hdMaps.onPort(line)
      return
    }

    // Lista de servicii HD (doar cu HDDIAG=1) -> inventar servicii de date pe frecventa
    if (line.startsWith('$SIGRAW=')) {
      hdServices.onSigRaw(line, state.fmFreq, state.hdStation && state.hdStation.name)
      return
    }

    // Numele original al imaginii HD care urmeaza (FW nou)
    if (line.startsWith('$HDNAME=')) {
      hdLogos.noteName(line)
      return
    }

    // Imagini HD: $M=HDART=<1|2>[,LOT=<id>],BASE64=...  /  $M=HDLOGO=...
    // (1 = JPEG, 2 = PNG; LOT e trimis de firmware-ul nou, optional)
    const hdImg = line.match(/^\$M=(HDART|HDLOGO|HDEXTRA)=(\d)(?:,LOT=(\d+))?,BASE64=(.*)$/)
    if (hdImg) {
      const isArt = hdImg[1] === 'HDART'
      const mime  = hdImg[2] === '2' ? 'image/png' : 'image/jpeg'
      const lot   = hdImg[3] ? parseInt(hdImg[3]) : null
      const buf   = hdImg[4].trim()
      const lotTag = lot !== null ? `-L${lot}` : ''
      // HDEXTRA = diagnostic: imagine primita dar necontata de nicio piesa
      // (firmware cu HD_DIAG). Doar o salvam pe disc, nu o afisam.
      if (hdImg[1] === 'HDEXTRA') {
        if (buf) saveHdImage('extra' + lotTag, buf, mime, true)
        return
      }
      // firmware-ul trimite exact imaginea de afisat acum (aleasa dupa XHDR);
      // pastram doar ultima, ca la refresh pagina sa arate tot pe ea
      if (isArt) { state.hdArt = buf;    state.hdLogo64 = null }
      else       { state.hdLogo64 = buf; state.hdArt = null }
      if (buf) {
        broadcast({ type: isArt ? 'hdArt' : 'hdLogo', data: buf, mime, lot })
        if (isArt) saveHdArt(buf, mime, lot)
        else {
          saveHdImage('logo', buf, mime, false, 'logo')
          hdLogos.onLogo(state.fmFreq, state.hdCurrentProgram || 0, buf, mime, lot)
        }
      }
      return
    }

    if (line.startsWith('$M=')) return

	if (line.startsWith('$EPGRAW=')) {
		// descarcarea site-ului BWS foloseste aceeasi cale (pe rand cu SPI)
		if (bwsMod.active()) { bwsMod.onPacket(Buffer.from(line.substring(20), 'hex')); return }
		if (!epgGrabbing) return
		const hex = line.substring(8);
		const segNum  = parseInt(hex.substring(0, 4), 16);
		const numSegs = parseInt(hex.substring(4, 8), 16);
		const pktLen  = parseInt(hex.substring(8, 12), 16);
		const payload = Buffer.from(hex.substring(12), 'hex');
		const hdr = Buffer.alloc(6);
		hdr.writeUInt16LE(segNum,  0);
		hdr.writeUInt16LE(numSegs, 2);
		hdr.writeUInt16LE(pktLen,  4);
		epgBufChunks.push(Buffer.concat([hdr, payload]));
		epgTrackPacket(payload)
	}

    if (line.startsWith('$L=')) {
      if (_awaitingTune) {
        logSerial(`tune=${state.tune} | $L= IGNORED (awaitingTune)`)
        return
      }
      const content = line.slice(3)
      const [headerPart, servicesPartRaw] = content.split(';SERVICES=')
      const headerParts = headerPart.split(',')
      const ensembleField = headerParts.find(x => x.startsWith('ENSEMBLE='))
      if (ensembleField) state.ensemble = ensembleField.slice(9).trim()
      const ensembleIndex = headerParts.indexOf(ensembleField)
      if (ensembleIndex !== -1 && headerParts[ensembleIndex + 1]) {
        state.ensembleName = headerParts[ensembleIndex + 1].trim()
      }
      // ECC real din firmware (din DAB_GET_ENSEMBLE_INFO), nu dedus din EID
      const eccField = headerParts.find(x => x.startsWith('ECC='))
      if (eccField) {
        const eccVal = eccField.slice(4).trim()
        if (eccVal && eccVal !== '00') state.ensembleEcc = eccVal
      }
      if (servicesPartRaw) {
        // lista se retrimite de cateva ori dupa acord (pe masura ce vin numele): pastram de la
        // lista anterioara SID-ul si tipurile UA ($SIDS / $DSUA vin abia dupa $L)
        const prevList = state.servicesList || []
        state.servicesList = servicesPartRaw.split(';').map(s => {
          const parts = s.split(',')
          const id = parts[0]?.trim()
          const type = parts[1]?.trim()
          let nameField = parts.slice(2).join(',').trim()
          // firmware trimite "label|shortname" ('|' separa short de label)
          let shortName = null
          const pipe = nameField.lastIndexOf('|')
          if (pipe >= 0) {
            shortName = nameField.slice(pipe + 1).trim() || null
            nameField = nameField.slice(0, pipe).trim()
          }
          const svc = { id, type, name: nameField, shortName: shortName || nameField }
          const prev = prevList.find(p => p.id === id && p.type === type)
          if (prev?.sid) svc.sid = prev.sid
          if (prev?.ua) svc.ua = prev.ua
          if (prev?.sub) svc.sub = prev.sub
          if (prev?.ext) svc.ext = prev.ext
          if (prev?.links) svc.links = prev.links   // $LNK (FIG 0/6 + 0/24)
          if (prev?.oe) svc.oe = prev.oe
          if (prev?.cache) svc.cache = prev.cache   // cache FIC (figcache.js)
          if (prev && prev.parent != null && prev.name === svc.name) svc.parent = prev.parent   // vine din $SEC
          return svc
        }).filter(s => s.id !== undefined && s.name)
      }
      if (state.service && !state.serviceType) {
        state.serviceType = getServiceType(state.service)
      }
      broadcast({ type: 'ensembleInfo', ensemble: state.ensemble, ensembleName: state.ensembleName, ensembleEcc: state.ensembleEcc || null })
      broadcastServicesList()
      const hasDataService = !!require('./websocket').findEpgService()
      broadcast({ type: 'hasDataService', data: hasDataService })
      onServicesListReady()

      tryRestoreService()   // serviciul de pe care am plecat (pornire / revenire din FM)


      const ch = parseInt(state.tune)
      if (!isNaN(ch)) {
        if (state.scanResults[ch] && state.ensemble &&
            state.scanResults[ch].ensembleId &&
            state.scanResults[ch].ensembleId !== state.ensemble) {
          state.scanResults[ch] = null
        }
        if (!state.scanResults[ch]) {
          state.scanResults[ch] = {
            ch,
            name:       DAB_CHANNELS[ch].name,
            freq:       DAB_CHANNELS[ch].freq,
            signal:     parseFloat(state.signal?.SIGNAL) || 0,
            lock:       true,
            ensemble:   state.ensembleName,
            ensembleId: state.ensemble,
            services:   []
          }
        }
        const newServices = state.servicesList
          .filter(s => AUDIO_MODES.includes(s.type))
          .map(s => ({ id: s.id, name: s.name, type: s.type, shortName: s.shortName, ...(s.sid ? { sid: s.sid } : {}), ...(s.parent != null ? { parent: s.parent } : {}) }))
        if (newServices.length > 0) {
          if (newServices.length >= (state.scanResults[ch].services?.length || 0)) {
            state.scanResults[ch].ensemble   = state.ensembleName
            state.scanResults[ch].ensembleId = state.ensemble
            state.scanResults[ch].lock       = true
            state.scanResults[ch].services   = newServices
            broadcast({ type: 'scanResultsUpdated', data: getScanResultsCompact() })
            saveScanResults()
          }
        }
      }
      return
    }

    // SID-ul fiecarui serviciu din lista: "$SIDS=0:D201;1:D202;..." (firmware nou, dupa fiecare $L)
    if (line.startsWith('$SIDS=')) {
      if (!state.servicesMap) state.servicesMap = {}
      line.slice(6).split(';').forEach(p => {
        const [idx, sid] = p.split(':')
        if (!sid) return
        const svc = (state.servicesList || []).find(s => String(s.id) === String(idx).trim())
        if (!svc) return
        svc.sid = sid.trim().toUpperCase()
        if (svc.name) state.servicesMap[svc.sid] = svc.name
      })
      // SID in lista salvata a muxului curent (pagina leaga logo-ul SPI de serviciu dupa SID)
      const chS = parseInt(state.tune)
      const saved = !isNaN(chS) && state.scanResults[chS]
      if (saved && Array.isArray(saved.services) && saved.ensembleId === state.ensemble) {
        let changed = false
        for (const sv of saved.services) {
          const cur = (state.servicesList || []).find(x => String(x.id) === String(sv.id) && x.name === sv.name)
          if (cur?.sid && sv.sid !== cur.sid) { sv.sid = cur.sid; changed = true }
        }
        if (changed) {
          broadcast({ type: 'scanResultsUpdated', data: getScanResultsCompact() })
          saveScanResults()
        }
      }
      try { require('./websocket').retryPendingService() } catch (e) {}   // serviciul cerut se poate gasi acum dupa SID
      tryRestoreService()
      return
    }

    // SPI din X-PAD-ul postului (logo-uri): grupuri MOT adunate in fundal (xpadspi.js)
    if (line.startsWith('$XSPI=')) { xpadSpi.push(line.slice(6)); return }

    // Componentele secundare (SCIdS>0) din lista: "$SEC=<index>:<index parinte>;..." (dupa $SIDS)
    // sub-canalele serviciilor (harta capacitatii muxului):
    // "$SUB=<idx>:<CU start>,<nr CU>,<kbps>,<protectie>,<tip>,<compID hex>;..."
    if (line.startsWith('$SUB=')) {
      let changed = false
      for (const p of line.slice(5).split(';')) {
        const [idx, rest] = p.split(':')
        if (rest === undefined) continue
        const [start, cu, kbps, prot, mode, comp] = rest.split(',')
        const svc = (state.servicesList || []).find(s => String(s.id) === String(idx).trim())
        if (!svc) continue
        const sub = { start: +start, cu: +cu, kbps: +kbps, prot: +prot, mode: +mode, comp: (comp || '').trim().toUpperCase() }
        if (!(sub.cu > 0) || sub.start + sub.cu > 864) continue      // necitit / invalid
        if (JSON.stringify(svc.sub) !== JSON.stringify(sub)) { svc.sub = sub; changed = true }
      }
      if (changed) broadcastServicesList()
      return
    }

    if (line.startsWith('$SEC=')) {
      const map = {}
      for (const p of line.slice(5).split(';')) { const [i, par] = p.split(':'); if (par !== undefined) map[i.trim()] = par.trim() }
      for (const sv of state.servicesList || []) { if (map[sv.id] !== undefined) sv.parent = map[sv.id]; else delete sv.parent }
      // si in lista salvata a muxului curent (pagina le arata sub serviciul parinte)
      const chS = parseInt(state.tune)
      const saved = !isNaN(chS) && state.scanResults[chS]
      if (saved && Array.isArray(saved.services) && saved.ensembleId === state.ensemble) {
        let changed = false
        for (const sv of saved.services) {
          const cur = (state.servicesList || []).find(x => String(x.id) === String(sv.id) && x.name === sv.name)
          const par = cur && cur.parent != null ? cur.parent : undefined
          if (sv.parent !== par) { if (par === undefined) delete sv.parent; else sv.parent = par; changed = true }
        }
        if (changed) { broadcast({ type: 'scanResultsUpdated', data: getScanResultsCompact() }); saveScanResults() }
      }
      broadcastServicesList()
      try { require('./websocket').retryPendingService() } catch (e) {}
      return
    }

    // Journaline (stiri text) din X-PAD: un grup de date MSC per linie, decodat in journaline.js
    if (line.startsWith('$JML=')) {
      const r = journaline.pushLine(line.slice(5))
      if (r && r.changed.length) jmlChanged(r.sid, r.changed)
      return
    }

    // Tipurile de aplicatie ale serviciilor de date (FIG 0/13, firmware nou, dupa $SIDS):
    // "$DSUA=0:007;3:002/007" -> svc.ua = ['007']. SPI/EPG = 007 (vezi findEpgService in websocket.js)
    // detalii per serviciu: "$SVX=<idx>:<PTY>,<ECC hex>,<limba>,<UADATA hex>[/...],<ASU hex>,<cluster hex>[/...];..."
    // (PTY si ECC din 0xC0, limba si primii 2 octeti UADATA din 0xBB) -> harta capacitatii
    if (line.startsWith('$SVX=')) {
      let changed = false
      for (const p of line.slice(5).split(';')) {
        const [idx, rest] = p.split(':')
        if (rest === undefined) continue
        const [pty, ecc, lang, uad, asu, cl] = rest.split(',')
        const svc = (state.servicesList || []).find(s => String(s.id) === String(idx).trim())
        if (!svc) continue
        const ext = { pty: +pty, ecc: (ecc || '').trim().toUpperCase(), lang: +lang,
                      uad: (uad || '').trim() ? uad.trim().toUpperCase().split('/') : [],
                      asu: parseInt(asu, 16) || 0,    // anunturi suportate (FIG 0/18), firmware nou
                      cl: (cl || '').trim() ? cl.trim().split('/').map(x => parseInt(x, 16)).filter(n => !isNaN(n)) : [] }   // clusterele de anunturi (FIG 0/18)
        if (JSON.stringify(svc.ext) !== JSON.stringify(ext)) { svc.ext = ext; changed = true }
      }
      if (changed) broadcastServicesList()
      return
    }

    // service linking (FIG 0/6) + alte multiplexuri (FIG 0/24) pentru un serviciu:
    //   "$LNK=<idx>:<LSN>,<activ><hard><intl>,<tip>:<id>/<id>|...#<EId>/<EId>"
    //   tip 0 = DAB SId, 1 = RDS PI, 2 = FM/AM, 3 = DRM/AMSS
    if (line.startsWith('$LNK=')) {
      const body = line.slice(5)
      const c = body.indexOf(':')
      if (c < 0) return
      const svc = (state.servicesList || []).find(s => String(s.id) === body.slice(0, c).trim())
      if (!svc) return
      const [lnkS, oeS] = body.slice(c + 1).split('#')
      const links = (lnkS || '').split('|').filter(Boolean).map(seg => {
        const [hdr, ids] = seg.split(':')
        const [lsn, fl, type] = (hdr || '').split(',')
        return { lsn: (lsn || '').toUpperCase(), active: fl?.[0] === '1', hard: fl?.[1] === '1', intl: fl?.[2] === '1',
                 type: +type || 0, ids: (ids || '').split('/').filter(Boolean).map(x => x.toUpperCase()) }
      })
      const oe = (oeS || '').split('/').map(x => x.trim().toUpperCase()).filter(Boolean)
      if (JSON.stringify([svc.links || [], svc.oe || []]) !== JSON.stringify([links, oe])) {
        svc.links = links; svc.oe = oe
        broadcastServicesList()
      }
      return
    }

    // frecvente (FIG 0/21): "$FI=<id>:<kHz>:<RNM>:<cont>;..."  RNM 0/1 = DAB (id = EId), 8/9 = FM (id = PI)
    // Cipul da la fiecare citire doar o parte (ce a sosit nou) -> le adunam pe mux, dupa id + frecventa
    if (line.startsWith('$FI=')) {
      const add = line.slice(4).split(';').filter(Boolean).map(e => {
        const [id, khz, rnm, cont] = e.split(':')
        return { id: (id || '').toUpperCase(), khz: +khz || 0, rnm: +rnm || 0, cont: +cont || 0 }
      }).filter(f => f.khz)
      const list = (state.freqInfo || []).slice()
      let changed = false
      for (const f of add) {
        const i = list.findIndex(x => x.id === f.id && x.khz === f.khz)
        if (i < 0) { list.push(f); changed = true }
        else if (list[i].rnm !== f.rnm || list[i].cont !== f.cont) { list[i] = f; changed = true }
      }
      if (changed) {
        state.freqInfo = list.sort((a, b) => a.id.localeCompare(b.id) || a.khz - b.khz)
        broadcast({ type: 'freqInfo', data: state.freqInfo })
        try { require('./figcache').capture() } catch (e) {}
      }
      return
    }

    // anunt pornit / oprit (FIG 0/19): "$ANNO=<1|0>,<src>,<ASW hex>,<ID1 hex>,<ID2 hex>,<cluster>"
    // src 0 = muxul curent (ID1 = SId-ul serviciului cu anuntul), 1 = alt mux (EId), 2 = FM (PI)
    if (line.startsWith('$ANNO=')) {
      const [st, src, asw, id1, id2, cl] = line.slice(6).split(',').map(x => x.trim())
      const a = { src: +src, asw: parseInt(asw, 16) || 0, id1: (id1 || '').toUpperCase(), id2: (id2 || '').toUpperCase(), cluster: +cl, t: Date.now() }
      const same = x => x.src === a.src && x.id1 === a.id1 && x.cluster === a.cluster
      let list = (state.announcements || []).filter(x => !same(x))
      if (st === '1') list.push(a)
      state.announcements = list
      broadcast({ type: 'announcements', data: list })
      return
    }

    if (line.startsWith('$DSUA=')) {
      line.slice(6).split(';').forEach(p => {
        const [idx, uas] = p.split(':')
        if (!uas) return
        const svc = (state.servicesList || []).find(s => String(s.id) === String(idx).trim())
        if (svc) svc.ua = uas.split('/').map(u => u.trim().toUpperCase().padStart(3, '0'))
      })
      // serviciul SPI poate fi altul decat cel ghicit dupa nume (ex. "SPI OS") -> reanunta
      // clientii si porneste descarcarea automata (la $L nu se stia inca tipul)
      try {
        const ws = require('./websocket')
        ws.maybeStartAutoEpg()
        bwsMod.maybeStart()          // site BWS (porneste doar daca SPI nu ruleaza / nu urmeaza)
        broadcast({ type: 'hasDataService', data: !!ws.findEpgService() })
        broadcast(ws.spiStatusMsg())
      } catch (e) {}
      broadcast(jmlStatusMsg())
      broadcast(bwsMod.statusMsg())
      return
    }

    if (line.startsWith('$I=')) {
      const obj = {}
      line.slice(3).split(';').forEach(p => {
        const idx = p.indexOf('=')
        if (idx === -1) return
        obj[p.slice(0, idx).trim()] = p.slice(idx + 1).trim()
      })
      obj.TYPE = state.serviceType
      state.serviceInfo = obj
      // Actualizeaza SID in servicesList daca stim indexul
      if (obj.ID !== undefined && obj.SID) {
        const svcIdx = state.servicesList.findIndex(s => String(s.id) === String(obj.ID))
        if (svcIdx >= 0) {
          state.servicesList[svcIdx].sid = obj.SID.toUpperCase()
          // Actualizeaza si servicesMap pentru lookup rapid SID -> name
          if (!state.servicesMap) state.servicesMap = {}
          state.servicesMap[obj.SID.toUpperCase()] = state.servicesList[svcIdx].name
        }
      }
      broadcast({ type: 'serviceInfo', data: obj })
      broadcast(jmlStatusMsg())   // chip-ul JML al serviciului curent
      return
    }

    // DL+ (DL Plus): $DP=IR=x|IT=y|NAME=text|... — INAINTE de $D= (ambele incep cu $D)
    if (line.startsWith('$DP=')) {
      // Acumulare stil AbracaDABra: tipurile vin pe rand (Title/Artist intr-un
      // mesaj, Station/Phone in altul). Le tinem minte intr-un dictionar.
      // La schimbarea Item Toggle (piesa noua) resetam DOAR tipurile de "item"
      // (title/artist/album...), pastram statie/contact/programme.
      let running = false, toggle = null, hasIR = false
      const incoming = {}
      for (const p of line.slice(4).split('|')) {
        const eq = p.indexOf('=')
        if (eq < 0) continue
        const key = p.slice(0, eq)
        const val = p.slice(eq + 1)
        if (key === 'IR') { running = val === '1'; hasIR = true }
        else if (key === 'IT') toggle = val === '1'
        else if (val !== '' && incoming[key] === undefined) incoming[key] = val
      }

      // tipuri "de item" (legate de piesa curenta) — se sterg la IT nou
      const ITEM_TYPES = new Set([
        'TITLE','ALBUM','TRACKNUMBER','ARTIST','COMPOSITION','MOVEMENT',
        'CONDUCTOR','COMPOSER','BAND','COMMENT','GENRE'
      ])

      // colectia acumulata (map type->text) pastrata pe state
      let acc = state.dlPlusAcc || {}
      // AbracaDABra (dlplusmodel.cpp): la IT schimbat -> STERGE tipurile de item
      // (melodie noua). La IR=0 -> le ASCUNDE (nu sterge), la IR=1 -> le re-afiseaza.
      // Deci pastram datele; controlam doar vizibilitatea cu itemsVisible.
      if (toggle !== null && toggle !== state.dlPlusToggle) {
        for (const k of Object.keys(acc)) if (ITEM_TYPES.has(k)) delete acc[k]
        state.dlPlusToggle = toggle
      }
      // vizibilitatea itemelor: IR explicit o seteaza; altfel pastram starea
      if (hasIR) state.dlPlusItemsVisible = running
      const itemsVisible = state.dlPlusItemsVisible !== false
      // aplica tipurile primite acum (suprascriu / adauga)
      for (const [k, v] of Object.entries(incoming)) acc[k] = v
      state.dlPlusAcc = acc

      // construieste lista pt UI, in ordine logica (item intai, apoi programme/contact)
      const ORDER = ['TITLE','ARTIST','ALBUM','BAND','GENRE','COMPOSER','CONDUCTOR',
        'TRACKNUMBER','COMMENT','PROGRAMME.NOW','PROGRAMME.NEXT','PROGRAMME.HOST',
        'STATIONNAME.LONG','STATIONNAME.SHORT','PROGRAMME.HOMEPAGE','URL',
        'PHONE.HOTLINE','PHONE.STUDIO','SMS.STUDIO','EMAIL.STUDIO']
      const keys = Object.keys(acc).sort((a,b) => {
        const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b)
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
      })
      // daca itemele sunt ascunse (IR=0), nu le includem in afisare, dar raman in acc
      const objects = keys
        .filter(k => itemsVisible || !ITEM_TYPES.has(k))
        .map(k => ({ type: k, text: acc[k] }))

      const dlp = { running, toggle: !!state.dlPlusToggle, objects }
      state.dlPlus = dlp
      broadcast({ type: 'dlPlus', data: dlp })
      return
    }

    if (line.startsWith('$D=')) {
      let text = line.slice(3)
      if (text.startsWith('RT=')) text = text.slice(3)
      // "clear display" de la post (DLS gol, ex. intre piese): pastram ultimul text afisat
      // pana vine unul nou. La schimbarea serviciului textul se goleste separat.
      if (!text.trim() && state.dynamicLabel) return
      state.dynamicLabel = text.trim()
      broadcast({ type: 'dynamicLabel', data: state.dynamicLabel })
      return
    }

    if (line.startsWith('*Z=')) {
      state.antenna = parseInt(line.slice(3))
      broadcast({ type: 'antenna', data: state.antenna })
      return
    }
  })

  return port
}

function getPort() { return port }
let epgPrevService = null
let epgGrabServiceId = null

// ── Progresul caruselului MOT (live, in timpul grab-ului) ────────────────────
// Directorul MOT (data group tip 6, repetat des) listeaza toate obiectele din carusel
// (TID + dimensiune) si perioada caruselului. Un obiect (tip 4) e complet cand are
// segmentele 0..ultimul (flag "last"). Grab-ul e gata cand toate obiectele din director
// sunt complete -> websocket.onEpgCarouselEnd('complete'). Dupa 3 rotatii fara sa fie
// complet (receptie slaba) -> onEpgCarouselEnd('incomplete').
//
// Inventar: la final se pastreaza lista caruselului (nume + dimensiune + tip). La urmatoarea
// descarcare pe acelasi mux (known = inventarul vechi) se asteapta DOAR obiectele noi/schimbate;
// daca nu e nimic nou -> onEpgCarouselEnd('unchanged') imediat dupa director (~15-20 s).
let epgTrk = null
function epgTrackReset(known = null) {
  epgTrk = { dirTid: null, dirSegs: new Map(), dirLast: -1, dirParsedTid: null, entries: null, needed: null,
             known: known && known.length ? new Set(known.map(o => `${o.name}|${o.size}`)) : null,
             periodMs: 0, bodies: new Map(), done: 0, total: 0, t0: Date.now(), lastGain: Date.now(), ended: false }
}

// ── Descarcare incompleta pastrata pe disc (data/epg/partial/<EID>.bin + .json) ──
// Pachetele unei descarcari neterminate (timeout, retune) se pastreaza; la urmatoarea vizita
// pe mux se incarca inapoi daca directorul caruselului e acelasi (acelasi TID) si se asteapta
// doar ce lipseste. Format .bin: [lungime uint32 LE][bucata] repetat (bucata = ca in epgBufChunks).
const EPG_PARTIAL_DIR = './data/epg/partial'
const EPG_PARTIAL_MAX = 6 * 1024 * 1024
let epgPreload = null          // { dirTid, chunks } pentru grab-ul curent
let epgGrabEid = null, epgGrabEcc = null
function epgPartialPaths(eid) {
  const k = String(eid || '').toUpperCase().replace(/[^0-9A-F]/g, '')
  return k ? { bin: `${EPG_PARTIAL_DIR}/${k}.bin`, meta: `${EPG_PARTIAL_DIR}/${k}.json` } : null
}
function epgPartialLoad(eid) {
  const p = epgPartialPaths(eid)
  if (!p) return null
  try {
    const meta = JSON.parse(fs.readFileSync(p.meta, 'utf8'))
    const buf = fs.readFileSync(p.bin)
    const chunks = []
    for (let o = 0; o + 4 <= buf.length;) {
      const n = buf.readUInt32LE(o); o += 4
      if (o + n > buf.length) break
      chunks.push(buf.subarray(o, o + n)); o += n
    }
    return chunks.length ? { dirTid: meta.dirTid, chunks, done: meta.done, total: meta.total } : null
  } catch (e) { return null }
}
function epgPartialSave(eid, dirTid, chunks, done, total) {
  const p = epgPartialPaths(eid)
  if (!p || dirTid == null || !chunks.length) return
  try {
    const parts = []
    let size = 0
    for (const c of chunks) {
      if (size + c.length + 4 > EPG_PARTIAL_MAX) break
      const h = Buffer.alloc(4); h.writeUInt32LE(c.length)
      parts.push(h, c); size += c.length + 4
    }
    fs.mkdirSync(EPG_PARTIAL_DIR, { recursive: true })
    fs.writeFileSync(p.bin, Buffer.concat(parts))
    fs.writeFileSync(p.meta, JSON.stringify({ dirTid, done, total, ts: Date.now() }))
    info(`EPG partial download kept for mux ${String(eid).toUpperCase()}: ${done}/${total} objects, ${chunks.length} packets`)
  } catch (e) {}
}
function epgPartialDelete(eid) {
  const p = epgPartialPaths(eid)
  if (!p) return
  try { fs.unlinkSync(p.bin) } catch (e) {}
  try { fs.unlinkSync(p.meta) } catch (e) {}
}
// corpurile (tip 4) dintr-un pachet -> in tracker (fara directoare, fara progres)
function epgTrackBody(t, pkt) {
  if (pkt.length < 4) return
  const b0 = pkt[0]
  if ((b0 & 0x0f) !== 4) return
  let q = 2 + ((b0 & 0x80) ? 2 : 0), seg = 0, last = true
  if (b0 & 0x20) { last = (pkt[q] & 0x80) !== 0; seg = ((pkt[q] & 0x7f) << 8) | pkt[q + 1]; q += 2 }
  let tid = null
  if (b0 & 0x10) { const u = pkt[q++]; if (u & 0x10) tid = (pkt[q] << 8) | pkt[q + 1]; q += u & 0x0f }
  if (tid === null) return
  let b = t.bodies.get(tid)
  if (!b) t.bodies.set(tid, b = { segs: new Set(), last: -1 })
  b.segs.add(seg)
  if (last) b.last = seg
}
// obiectele care trebuie asteptate: toate, sau (cu inventar) doar cele noi / schimbate
function epgNeeded(t) {
  if (!t.known) return new Set(t.entries.keys())
  const need = new Set()
  for (const [tid, e] of t.entries) if (!t.known.has(`${e.name}|${e.size}`)) need.add(tid)
  // logo nou -> si fisierul SI (leaga logo-ul de post); e mic
  if ([...need].some(tid => t.entries.get(tid).kind === 'img'))
    for (const [tid, e] of t.entries) if (e.kind === 'si') need.add(tid)
  return need
}
function epgParseMotDir(dir) {
  if (dir.length < 13) return null
  const nobj = dir.readUInt16BE(4)
  const periodMs = ((dir[6] << 16) | (dir[7] << 8) | dir[8]) * 100   // zecimi de secunda
  let d = 13 + dir.readUInt16BE(11)                                   // sare peste extensia directorului
  const entries = new Map()
  for (let i = 0; i < nobj && d + 9 <= dir.length; i++) {
    const tid = dir.readUInt16BE(d); d += 2
    const h = dir.slice(d)
    const hdrSize = ((h[3] & 0x0f) << 9) | (h[4] << 1) | (h[5] >> 7)
    if (hdrSize < 7) break
    const ctype = (h[5] >> 1) & 0x3f, cst = ((h[5] & 1) << 8) | h[6]
    // numele (parametrul ContentName 0x0C, primul octet = setul de caractere)
    let name = '', x = 7
    while (x < hdrSize && x < h.length) {
      const pli = h[x] >> 6, pid = h[x] & 0x3f; x++
      let len = pli === 0 ? 0 : pli === 1 ? 1 : pli === 2 ? 4 : 0
      if (pli === 3) { if (h[x] & 0x80) { len = ((h[x] & 0x7f) << 8) | h[x + 1]; x += 2 } else { len = h[x] & 0x7f; x++ } }
      if (pid === 0x0c && len > 1) name = h.slice(x + 1, x + len).toString('latin1')
      x += len
    }
    // tip: 7/1 = SPI program (PI), 7/0 = SPI servicii (SI), 7/2 = SPI grupuri (GI), 2/x = imagine
    const kind = ctype === 7 ? (cst === 1 ? 'pi' : cst === 2 ? 'gi' : 'si') : ctype === 2 ? 'img' : 'other'
    entries.set(tid, { size: h.readUInt32BE(0) >>> 4, kind, name })
    d += hdrSize
  }
  return { entries, periodMs }
}
// numara pe tipuri: { pi:{done,total}, si:{...}, gi:{...}, img:{...}, other:{...} }
// only = doar obiectele de asteptat (progresul); fara = tot caruselul (continutul)
function epgKinds(t, only = null) {
  const k = {}
  for (const [tid, e] of t.entries) {
    if (only && !only.has(tid)) continue
    const c = k[e.kind] || (k[e.kind] = { done: 0, total: 0 })
    c.total++
    // primit acum, sau deja avut de la descarcarea anterioara (in manifest -> nu e in "needed")
    const b = t.bodies.get(tid)
    if ((b && b.last >= 0 && b.segs.size >= b.last + 1) || (t.needed && !t.needed.has(tid))) c.done++
  }
  return k
}
function epgTrackPacket(pkt) {
  const t = epgTrk
  if (!t || t.ended || pkt.length < 4) return
  const b0 = pkt[0], dg = b0 & 0x0f
  let q = 2 + ((b0 & 0x80) ? 2 : 0), seg = 0, last = true
  if (b0 & 0x20) { last = (pkt[q] & 0x80) !== 0; seg = ((pkt[q] & 0x7f) << 8) | pkt[q + 1]; q += 2 }
  let tid = null
  if (b0 & 0x10) { const u = pkt[q++]; if (u & 0x10) tid = (pkt[q] << 8) | pkt[q + 1]; q += u & 0x0f }
  if (tid === null || q + 2 > pkt.length) return
  const size = ((pkt[q] & 0x1f) << 8) | pkt[q + 1]
  if (dg === 6) {
    if (t.dirTid !== tid) { t.dirTid = tid; t.dirSegs = new Map(); t.dirLast = -1 }   // director nou / versiune noua
    t.dirSegs.set(seg, pkt.slice(q + 2, q + 2 + size))
    if (last) t.dirLast = seg
    if (t.dirParsedTid !== tid && t.dirLast >= 0 && t.dirSegs.size === t.dirLast + 1) {
      const dir = Buffer.concat([...t.dirSegs].sort((a, b) => a[0] - b[0]).map(x => x[1]))
      const r = epgParseMotDir(dir)
      if (r && r.entries.size) {
        t.dirParsedTid = tid; t.entries = r.entries; t.periodMs = r.periodMs
        t.needed = epgNeeded(t)
        // descarcarea incompleta de data trecuta: acelasi carusel -> se reia de unde a ramas
        if (epgPreload) {
          const pre = epgPreload
          epgPreload = null
          if (pre.dirTid === tid) {
            for (const c of pre.chunks) epgTrackBody(t, c.subarray(6))
            epgBufChunks.unshift(...pre.chunks)
            info(`EPG partial download resumed: ${pre.chunks.length} packets from the previous visit (${pre.done}/${pre.total} objects)`)
          } else info('EPG carousel changed since the previous partial download — starting over')
        }
        const n = kd => [...r.entries.values()].filter(e => e.kind === kd).length
        info(`EPG carousel: ${r.entries.size} objects (programme ${n('pi')}, service info ${n('si')}, groups ${n('gi')}, images ${n('img')}, other ${n('other')}), period ${Math.round(r.periodMs / 1000)}s` +
             (t.known ? ` — new/changed: ${t.needed.size}` : ''))
        t.total = -1   // forteaza retrimiterea progresului (cu tipurile)
        if (!t.tDir) t.tDir = Date.now()   // de aici se numara rotatiile (directorul poate veni tarziu)
        if (t.needed.size === 0) {
          t.ended = true; t.total = 0
          info('EPG carousel unchanged since last download — nothing to fetch')
          setImmediate(() => require('./websocket').onEpgCarouselEnd('unchanged'))
          return
        }
      }
    }
  } else if (dg === 4) {
    let b = t.bodies.get(tid)
    if (!b) t.bodies.set(tid, b = { segs: new Set(), last: -1 })
    // segment nou dintr-un obiect asteptat = progres (la carusele lente o imagine mare
    // poate dura mai mult de 5 min; fara asta grab-ul se oprea desi inca veneau date)
    if (!b.segs.has(seg) && (!t.needed || t.needed.has(tid))) t.lastGain = Date.now()
    b.segs.add(seg)
    if (last) b.last = seg
  } else return
  if (!t.entries || !t.needed) return
  let done = 0
  for (const tidE of t.needed) {
    const b = t.bodies.get(tidE)
    if (b && b.last >= 0 && b.segs.size >= b.last + 1) done++
  }
  if (done !== t.done || t.needed.size !== t.total) {
    if (done > t.done || t.total <= 0) t.lastGain = Date.now()
    t.done = done; t.total = t.needed.size
    broadcast({ type: 'epgProgress', active: true, done, total: t.total, kinds: epgKinds(t, t.needed) })
  }
  if (done === t.total) {
    t.ended = true
    info(`EPG carousel complete: ${done}/${t.total} in ${Math.round((Date.now() - t.t0) / 1000)}s`)
    setImmediate(() => require('./websocket').onEpgCarouselEnd('complete'))
  } else if (t.periodMs && Date.now() - (t.tDir || t.t0) > Math.max(180000, 3 * t.periodMs) &&
             Date.now() - (t.lastGain || 0) > t.periodMs) {
    // 3 rotatii de la director si o rotatie intreaga fara nimic nou: ce lipseste nu mai vine
    // (cat timp vin obiecte / segmente noi se continua; limita de 30 min ramane in websocket.js)
    t.ended = true
    info(`EPG carousel incomplete after 3 rotations: ${done}/${t.total}`)
    setImmediate(() => require('./websocket').onEpgCarouselEnd('incomplete'))
  }
}
function getEpgProgress() {
  const t = epgTrk
  if (!t) return { done: 0, total: 0, complete: false, unchanged: false, kinds: null, manifest: null }
  const unchanged = !!(t.needed && t.needed.size === 0)
  return { done: t.done, total: Math.max(0, t.total), unchanged, t0: t.t0, lastGain: t.lastGain,
           complete: unchanged || (t.total > 0 && t.done === t.total),
           kinds: t.entries ? epgKinds(t) : null,   // continutul intregului carusel
           manifest: t.entries ? [...t.entries.values()].map(e => ({ name: e.name, size: e.size, kind: e.kind })) : null }
}

function startEpgGrab(serviceId, serviceName, prevService, known = null) {
  if (epgGrabbing) stopEpgGrab()
  epgPrevService = prevService || null
  epgGrabServiceId = serviceId || null
  epgBufChunks = []
  epgGrabbing = true
  epgTrackReset(known)
  epgGrabEid = state.ensemble || null
  epgGrabEcc = state.ensembleEcc || null
  epgPreload = epgPartialLoad(epgGrabEid)
  info(`EPG grab started for service ${serviceId} (${serviceName})` +
       (epgPreload ? ` — partial download from a previous visit available (${epgPreload.done}/${epgPreload.total})` : ''))
}

function stopEpgGrab() {
  if (!epgGrabbing) return
  epgGrabbing = false
  const t = epgTrk
  const unchanged = !!(t && t.needed && t.needed.size === 0)
  const complete = unchanged || !!(t && t.total > 0 && t.done === t.total)
  epgTrk = null
  epgPreload = null
  broadcast({ type: 'epgProgress', active: false })
  const chunks = epgBufChunks
  epgBufChunks = []
  const eidG = epgGrabEid, eccG = epgGrabEcc
  // complet -> descarcarea partiala veche nu mai trebuie; incomplet -> se pastreaza pentru data viitoare
  if (complete) epgPartialDelete(eidG)
  else if (t && t.dirParsedTid != null && chunks.length) epgPartialSave(eidG, t.dirParsedTid, chunks, t.done, Math.max(0, t.total))
  info(`EPG grab stopped: ${chunks.length} packets received`)
  if (chunks.length === 0 || unchanged) return   // nimic nou de procesat
  // Ruleaza parserul async
  setImmediate(() => {
    try {
      const { parseEpgPacketsFull } = require('./epg-parser')
      const { broadcast } = require('./websocket')
      const buffer = Buffer.concat(chunks)
      // Salveaza buffer-ul EPG brut pt analiza, daca e activ in setup (epgRaw.enabled)
      if (epgSaveRaw()) {
        try {
          const fsRaw = require('fs')
          const pathRaw = require('path')
          const rawDir = pathRaw.resolve('./data/epg/raw')
          fsRaw.mkdirSync(rawDir, { recursive: true })
          const eidTag = (eidG || state.ensemble || 'unknown').toLowerCase()
          const svcTag = (epgGrabServiceId || 'svc').toString().replace(/[^\w.-]/g, '')
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          const fname = `epg_${eidTag}_${svcTag}_${stamp}.bin`
          fsRaw.writeFileSync(pathRaw.join(rawDir, fname), buffer)
          info(`EPG raw saved: ${fname} (${buffer.length} bytes)`)
        } catch (e) {
          warn(`EPG raw save error: ${e.message}`)
        }
      }
      // ECC real din firmware daca e disponibil, altfel dedus din EID (fallback)
      // muxul pe care s-a facut descarcarea (la "mux changed" state.ensemble e deja altul)
      const ecc = (eccG || state.ensembleEcc || (eidG || '').slice(0, 2) || '00').toLowerCase()
      const eid = (eidG || state.ensemble || '').toLowerCase()
      const { xmlFiles, logos } = parseEpgPacketsFull(buffer, { ecc, eid })
      const fs2 = require('fs')
      const path2 = require('path')
      // Salveaza XML-uri
      const epgDir = path2.resolve('./data/epg')
      fs2.mkdirSync(epgDir, { recursive: true })
      for (const { filename, xml } of xmlFiles) {
        const file = path2.join(epgDir, filename)
        // ziua in curs vine fara emisiunile deja trecute: se pastreaza din fisierul pe care il aveam
        let out = xml
        try { if (fs2.existsSync(file)) out = require('./epg-parser').keepEarlierProgrammes(fs2.readFileSync(file, 'utf8'), xml) } catch (e) {}
        fs2.writeFileSync(file, out, 'utf8')
      }
      // Salveaza logo-uri
      const logoDir = path2.resolve('./data/epg/logos')
      fs2.mkdirSync(logoDir, { recursive: true })
      for (const { filename, size, data, extra: isExtra } of logos) {
        const targetDir = isExtra ? path2.join(logoDir, 'extra') : logoDir
        fs2.mkdirSync(targetDir, { recursive: true })
        fs2.writeFileSync(path2.join(targetDir, filename), data)
      }
      info(`EPG parsed: ${xmlFiles.length} XML, ${logos.length} logos`)
      // logo-urile SPI au prioritate: cele luate prin RadioDNS pentru aceleasi posturi se sterg
      try { require('./radiodns').onSpiLogosSaved(logos.map(l => l.filename)) } catch (e) {}
      broadcast({ type: 'epgGrabStatus', status: 'done', xmlCount: xmlFiles.length, logoCount: logos.length })
      // dupa SPI: RadioDNS pentru posturile care tot n-au logo
      try { require('./websocket').maybeRadioDns(true) } catch (e) {}
      // fisierele XML abia acum exista -> butonul EPG poate aparea
      try { broadcast(require('./websocket').spiStatusMsg()) } catch (e) {}
    } catch(e) {
      const { warn } = require('./logger')
      warn(`EPG parse error: ${e.message}`)
    }
  })
}

function getEpgGrabFile() {
  return epgGrabFile
}

function getEpgPrevService() {
  return epgPrevService
}

function setAwaitingTune(val) { _awaitingTune = val }

// ── Journaline: starea pentru chip-ul JML al serviciului curent ──────────────
const jmlPending = new Map()   // sid -> Set(id) schimbate, trimise grupat (max 1/s)
let jmlTimer = null
function jmlCurrentSid() {
  const sid = state.serviceInfo && state.serviceInfo.SID
  const own = sid ? journaline.normSid(sid) : null
  const list = state.servicesList || []
  if (own) {                                   // Journaline in the station's X-PAD
    const svc = list.find(s => s.sid && journaline.normSid(s.sid) === own)
    if ((svc && Array.isArray(svc.ua) && svc.ua.includes('44A')) || journaline.count(own) > 0) return own
  }
  // Journaline as a data service of its own on the multiplex (packet mode, e.g. hr journaline):
  // the JML row of the Ensemble card opens it
  const pk = list.find(s => s.sid && Array.isArray(s.ua) && s.ua.includes('44A') && !AUDIO_MODES.includes(String(s.type)))
  return pk ? journaline.normSid(pk.sid) : own
}
function jmlStatusMsg() {
  const sid = state.mode === 'dab' ? jmlCurrentSid() : null
  const svc = sid && (state.servicesList || []).find(s => s.sid && journaline.normSid(s.sid) === sid)
  const ua = !!(svc && Array.isArray(svc.ua) && svc.ua.includes('44A'))
  const count = sid ? journaline.count(sid) : 0
  // mux: Journaline as a data service of the multiplex (packet mode), not in the station's X-PAD
  const mux = !!(svc && !AUDIO_MODES.includes(String(svc.type)))
  return { type: 'jmlStatus', sid, available: ua || count > 0, count, mux, name: mux ? String(svc.name || '').trim() : undefined }
}
function jmlChanged(sid, ids) {
  if (!jmlPending.has(sid)) jmlPending.set(sid, new Set())
  for (const id of ids) jmlPending.get(sid).add(id)
  if (jmlTimer) return
  jmlTimer = setTimeout(() => {
    jmlTimer = null
    const cur = jmlCurrentSid()
    for (const [s, set] of jmlPending) {
      if (s !== cur) continue                      // doar serviciul ascultat intereseaza pagina
      broadcast({ ...jmlStatusMsg(), changed: [...set] })
    }
    jmlPending.clear()
  }, 1000)
}

module.exports = { sidOf, armServiceRestore, lastServicePatch, jmlStatusMsg, initSerial, resetMuxState, getPort, serviceImageMsg, startEpgGrab, stopEpgGrab, getEpgProgress, getEpgGrabFile, getEpgPrevService, getEpgBufSize: () => epgBufChunks.length, logSerial, setSerialLog, setAwaitingTune }
