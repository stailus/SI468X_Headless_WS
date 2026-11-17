const { SerialPort } = require('serialport')
const { ReadlineParser } = require('@serialport/parser-readline')
const fs = require('fs')
let config = { serial: {}, audio: {}, server: {}, scan: {}, leds: {}, antenna: {}, motDebug: {}, dab: {}, fm: { hd: {}, seek: {} }, rds: {}, ui: {}, location: {}, auth: {}, lastState: {} }
try { config = require('../config.json') } catch (e) {}
const { state, DAB_CHANNELS, AUDIO_MODES, getScanResultsCompact, saveScanResults } = require('./state')

// Restaureaza ultimul FM bandscan la pornire
try {
  const bs = JSON.parse(require('fs').readFileSync('./fm-bandscan.json', 'utf8'))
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
    try { require('fs').writeFileSync('./fm-bandscan.json', JSON.stringify(state.fmBandscan)) } catch (e) {}
  }, 2000)
}
const { broadcast, setSerialPort: setWsPort, onServicesListReady, broadcastRdsRaw } = require('./websocket')
const { setSerialPort: setScannerPort } = require('./scanner')
const { info, warn, error } = require('./logger')
const { initRds, rdsParseString, rdsClear } = require('./rds')
const { getLastState, saveLastState, getDeemph } = require('./laststate')
const hdLogos = require('./hdlogos')

const SERIAL_LOG_TO_FILE = true
const SERIAL_LOG_TO_FILE_SLIDESHOW = false
const EPG_SAVE_RAW = false
const SAVE_SLIDESHOW_IMAGES = false
const logStream = SERIAL_LOG_TO_FILE ? fs.createWriteStream('./serial.log', { flags: 'a' }) : null

// Helper de logare in serial.log, apelabil si din alte module (ex. websocket
// pentru a marca momentul comenzii TUNE trimise). Util la diagnostic phantom mux.
function logSerial(msg) {
  if (!logStream) return
  try { logStream.write(`${new Date().toISOString()} ${msg}\n`) } catch (e) {}
}

// Salveaza o imagine slideshow (base64) pe disc daca SAVE_SLIDESHOW_IMAGES=true.
// mime: 'image/jpeg' sau 'image/png' -> extensia fisierului.
let _lastSavedSlideHash = null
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
  try { return _utf8Strict.decode(bytes) } catch (e) {}
  return _cp1252.decode(bytes).replace(/[\u0080-\u009F]/g, '')
}

function getServiceType(id) {
  const svc = state.servicesList.find(s => s.id === String(id))
  return svc ? svc.type : null
}

function resetMuxState() {
  state.ensemble     = null
  state.ensembleName = null
  state.servicesList = []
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
        if (config.antenna?.enabled) seq.push(`Z=${config.antenna?.current || 0}`)
        seq.push(`DEBUG=${config.motDebug?.enabled ? 1 : 0}`)
        seq.push(`DEEMPH=${getDeemph()}`)   // salvata sau implicita regiunii (RBDS = 75us)
        const seekCfg = config.fm?.seek
        if (seekCfg?.rssiThreshold !== undefined) seq.push(`FMSEEKRSSI=${seekCfg.rssiThreshold}`)
        if (seekCfg?.snrThreshold  !== undefined) seq.push(`FMSEEKSNR=${seekCfg.snrThreshold}`)
        // HDENABLE doar pe chip HD-capable (4688/4689) — pe Si4684 FW nu cunoaste comanda (#2)
        const hdCapable = config.chipType === 4688 || config.chipType === 4689
        if (hdCapable) seq.push(`HDENABLE=${config.fm?.hd?.enabled === true ? 1 : 0}`)
        if (hdCapable) seq.push(`HDDIAG=${config.hdDiag?.enabled === true ? (config.hdDiag.mode || 1) : 0}`)
        if (ls.fmFreq) seq.push(`TUNE=${ls.fmFreq}`)
      } else {
        // DAB: mode, led, antena, debug, tune (SERVICE se restaureaza la $L)
        seq.push('MODE=dab')
        seq.push(`LEDS=${ledsEnabled}`)
        if (config.antenna?.enabled) seq.push(`Z=${config.antenna?.current || 0}`)
        seq.push(`DEBUG=${config.motDebug?.enabled ? 1 : 0}`)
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
  port.on('close', () => warn(`Port Serial ${port.path} closed`))

  parser.on('data', raw => {
    const line = decodeSerialLine(raw).trim()
    if (!line) return
    // ===== LOG RAW SERIAL (diagnostic phantom mux) =====
    // Scriem in serial.log fiecare linie de pe serial, cu timestamp si canalul curent.
    // Sarim $S= (signal) si $R= (RDS) ca sa nu inundam fisierul. Slideshow-ul ($M=
    // plus chunk-urile base64 multi-linie) se logheaza doar daca
    // SERIAL_LOG_TO_FILE_SLIDESHOW=true (altfel umple log-ul cu base64 mare).
    // $EPGRAW= (date EPG brute) se sar mereu din serial.log — se salveaza separat
    // in fisier .bin daca EPG_SAVE_RAW=true (pt analiza).
    const isSlideshow = line.startsWith('$M=') || collectingBase64
    const isEpgRaw = line.startsWith('$EPGRAW=')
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

    // Calibrare acord intrare DAB (comanda ANTCAL) -> modules/antcal.js
    if (line.startsWith('$CAL=')) {
      try { require('./antcal').handleCalLine(line) } catch(e) {}
    } else if (line.startsWith('$DBG ')) {
      try { require('./antcal').handleDbgLine(line) } catch(e) {}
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
          try { fs.writeFileSync('./fm-bandscan.json', JSON.stringify(state.fmBandscan)) } catch (e) {}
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
      // blocurile nerecuperabile ca ----; BLE = 2 biti/bloc, A in bitii 7-6)
      if (payload.length >= 16 && /^[0-9A-Fa-f]+$/.test(payload)) {
        const ble = payload.length >= 18 ? parseInt(payload.slice(16, 18), 16) : 0
        const blk = []
        for (let i = 0; i < 4; i++) {
          const err = (ble >> (6 - i * 2)) & 0x03
          blk.push(err === 3 ? '----' : payload.slice(i * 4, i * 4 + 4).toUpperCase())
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
      line.slice(3).split(';').forEach(p => {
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

	  // broadcast doar daca s-a schimbat ceva important
	  if (newLogo    === state.hdLogo    &&
		  newAcq     === state.hdAcq     &&
		  newDigital === state.hdDigital &&
		  newAudAcq  === state.hdAudAcq  &&
		  newSubs    === state.hdSubs    &&
		  newCodec   === state.hdCodec) return

	  state.hdLogo    = newLogo
	  state.hdAcq     = newAcq
	  const wasDigital = state.hdDigital
	  state.hdDigital = newDigital
	  state.hdAudAcq  = newAudAcq
	  state.hdCdnr    = parseInt(obj.CDNR) || 0
	  state.hdSubs    = newSubs
	  state.hdCodec   = newCodec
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

	  broadcast({ type: 'hdStatus', data: {
		logo:    state.hdLogo,
		acq:     state.hdAcq,
		digital: state.hdDigital,
		audAcq:  state.hdAudAcq,
		cdnr:    state.hdCdnr,
		subs:    state.hdSubs,
		codec:   state.hdCodec,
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
          }
        })
      } else {
        slideshowChunks.push(line)
        return
      }
    }

    if (line.startsWith('$M=SLIDESHOW=1,BASE64=')) {
      const buf = line.slice(22).trim()
      state.slideshow = buf
      state.slideshowMime = 'image/jpeg'
      if (buf) {
        broadcast({ type: 'image', data: buf, mime: 'image/jpeg' })
        saveSlideshowImage(buf, 'image/jpeg')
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
      }
      return
    }

    if (line.startsWith('$M=SLIDESHOW=0') || line.startsWith('$M=SLIDESHOW=3')) {
      state.slideshow = ''
      state.slideshowMime = ''
      return
    }

    if (line.startsWith('*SERVICE=')) {
      state.service     = line.slice(9).trim()
      state.serviceType = getServiceType(state.service)
      saveLastState({ dabService: state.service })
      state.slideshow   = null
      // reset DL+ la schimbarea serviciului (nu doar la schimbarea muxului):
      // altfel raman artist/titlu/statie de la serviciul anterior
      state.dlPlus       = null
      state.dlPlusAcc    = {}
      state.dlPlusToggle = null
      state.dlPlusItemsVisible = true
      broadcast({ type: 'service', id: state.service, serviceType: state.serviceType })
      broadcast({ type: 'dlPlus', data: { running: false, toggle: false, objects: [] } })
      broadcast({ type: 'image', mime: 'image/jpeg', isDefault: true, data: fs.readFileSync('./public/images/default.jpg').toString('base64') })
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
          return { id, type, name: nameField, shortName: shortName || nameField }
        }).filter(s => s.id !== undefined && s.name)
      }
      if (state.service && !state.serviceType) {
        state.serviceType = getServiceType(state.service)
      }
      broadcast({ type: 'ensembleInfo', ensemble: state.ensemble, ensembleName: state.ensembleName, ensembleEcc: state.ensembleEcc || null })
      broadcast({ type: 'servicesList', data: state.servicesList })
      const hasDataService = state.servicesList.some(s => s.type === '3' && s.name.toUpperCase().includes('EPG'))
      broadcast({ type: 'hasDataService', data: hasDataService })
      onServicesListReady()

// Restore service from lastState if none is active yet
	  const ls = getLastState()
	  if (ls.dabService && !state.service && !serviceRestored) {
	    const exists = state.servicesList.some(s => String(s.id) === String(ls.dabService))
	    if (exists) {
		  serviceRestored = true
		  info(`Restoring service from lastState: ${ls.dabService}`)
		  port.write(`SERVICE=${ls.dabService}\n`)
		  broadcast({ type: 'activeService', ch: parseInt(state.tune), id: String(ls.dabService) })
		  broadcast({ type: 'image', mime: 'image/jpeg', isDefault: true, data: fs.readFileSync('./public/images/default.jpg').toString('base64') })
	    }
	  }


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
          .map(s => ({ id: s.id, name: s.name, type: s.type, shortName: s.shortName }))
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

function startEpgGrab(serviceId, serviceName, prevService) {
  if (epgGrabbing) stopEpgGrab()
  epgPrevService = prevService || null
  epgGrabServiceId = serviceId || null
  epgBufChunks = []
  epgGrabbing = true
  info(`EPG grab started for service ${serviceId} (${serviceName})`)
}

function stopEpgGrab() {
  if (!epgGrabbing) return
  epgGrabbing = false
  const chunks = epgBufChunks
  epgBufChunks = []
  info(`EPG grab stopped: ${chunks.length} packets received`)
  if (chunks.length === 0) return
  // Ruleaza parserul async
  setImmediate(() => {
    try {
      const { parseEpgPacketsFull } = require('./epg-parser')
      const { broadcast } = require('./websocket')
      const buffer = Buffer.concat(chunks)
      // Salveaza buffer-ul EPG brut pt analiza, daca EPG_SAVE_RAW=true
      if (EPG_SAVE_RAW) {
        try {
          const fsRaw = require('fs')
          const pathRaw = require('path')
          const rawDir = pathRaw.resolve('./data/epg/raw')
          fsRaw.mkdirSync(rawDir, { recursive: true })
          const eidTag = (state.ensemble || 'unknown').toLowerCase()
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
      const ecc = (state.ensembleEcc || (state.ensemble || '').slice(0, 2) || '00').toLowerCase()
      const eid = (state.ensemble || '').toLowerCase()
      const { xmlFiles, logos } = parseEpgPacketsFull(buffer, { ecc, eid })
      const fs2 = require('fs')
      const path2 = require('path')
      // Salveaza XML-uri
      const epgDir = path2.resolve('./data/epg')
      fs2.mkdirSync(epgDir, { recursive: true })
      for (const { filename, xml } of xmlFiles) {
        fs2.writeFileSync(path2.join(epgDir, filename), xml, 'utf8')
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
      broadcast({ type: 'epgGrabStatus', status: 'done', xmlCount: xmlFiles.length, logoCount: logos.length })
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

module.exports = { initSerial, resetMuxState, getPort, startEpgGrab, stopEpgGrab, getEpgGrabFile, getEpgPrevService, getEpgBufSize: () => epgBufChunks.length, logSerial, setAwaitingTune }
