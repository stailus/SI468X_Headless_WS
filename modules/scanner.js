const { state, DAB_CHANNELS, AUDIO_MODES, getScanResultsCompact, saveScanResults } = require('./state')
const { broadcast } = require('./websocket')
const fs = require('fs')

let scanning = false
let serialPort = null

function setSerialPort(p) {
  serialPort = p
}

function stopScan() {
  scanning = false
}

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function waitForLock(maxMs) {
  return new Promise(async resolve => {
    const start = Date.now()
    while (Date.now() - start < maxMs) {
      if (state.signal?.LOCK === '1') return resolve(true)
      await sleepMs(100)
    }
    resolve(false)
  })
}

// Un canal: TUNE, asteapta lock + lista, intoarce rezultatul (folosit de scanul
// normal si de scanarea continua). firstWaitMs = asteptarea lock-ului (primul canal mai mult).
async function scanChannel(ch, firstWaitMs = 1800) {
  // Goleste starea ÎNAINTE de tune (lista/lock/ensemble de pe canalul anterior)
  state.servicesList = []
  state.ensembleName = null
  state.ensemble     = null
  state.signal       = {}

  serialPort.write(`TUNE=${ch}\n`)

  // CRITICAL: dupa TUNE, chip-ul are nevoie de timp sa abandoneze lock-ul vechi.
  // Daca incepem waitForLock imediat, putem citi LOCK=1 REZIDUAL de pe canalul
  // anterior (mai ales primul canal de scan, daca veneam tunati manual pe un mux
  // cu semnal) — si atunci lista veche se lipeste pe canalul nou.
  // Asteptam un settling fix + re-golim starea ca sa fim siguri ca orice $L/lock
  // sosit in tranzitie e descartat.
  await sleepMs(400)
  state.servicesList = []
  state.ensembleName = null
  state.ensemble     = null
  state.signal       = {}

  const locked = await waitForLock(firstWaitMs)
  if (locked) await sleepMs(1500)

  // Daca avem lock dar lista/ensemble inca nu au venit, mai asteapta scurt
  // (pot intarzia pe muxuri mari). O singura re-verificare, max 1s.
  if (locked && (!state.servicesList || state.servicesList.length === 0) && !state.ensembleName) {
    for (let w = 0; w < 10; w++) {
      await sleepMs(100)
      if ((state.servicesList && state.servicesList.length > 0) || state.ensembleName) break
    }
  }

  const sig  = parseFloat(state.signal?.SIGNAL) || 0
  const rawLock = state.signal?.LOCK === '1'

  // Considera serviciile valide DOAR daca avem lock REAL si lista chiar s-a populat
  // pe acest canal (dupa golirea de mai sus). Fara asta, un lock fals-pozitiv pe
  // un canal adiacent ar prelua lista ramasa.
  const hasOwnList = rawLock && Array.isArray(state.servicesList) && state.servicesList.length > 0

  // PHANTOM BLOCK FIX: langa o statie puternica, chip-ul poate raporta LOCK=1
  // tranzitoriu doar din spillover RSSI, fara mux real. Un mux DAB autentic are
  // ensemble + servicii. Deci consideram lock VALID doar daca avem si ensemble
  // (sau servicii). Altfel e fantoma (7A/7C cu "semnal plin" dar fara continut).
  const hasEnsemble = !!(state.ensembleName && state.ensembleName.trim())
  const lock = rawLock && (hasEnsemble || hasOwnList)

  return {
    ch,
    name:     DAB_CHANNELS[ch].name,
    freq:     DAB_CHANNELS[ch].freq,
    // RSSI-ul real se raporteaza MEREU (graficul arata nivelul RF pe fiecare canal).
    // Doar lock-ul e validat, ca sa nu apara servicii-fantoma pe canale fara mux real.
    signal:   sig,
    lock,
    cnr:      rawLock ? (parseInt(state.signal?.CNR) || 0) : null,
    fic:      rawLock ? (parseInt(state.signal?.FIC) || 0) : null,
    ensembleId: hasEnsemble ? (state.ensemble || null) : null,
    ensemble: hasOwnList ? (state.ensembleName || null) : null,
    services: hasOwnList ? state.servicesList
      .filter(s => AUDIO_MODES.includes(s.type))
      .map(s => ({ id: s.id, name: s.name, type: s.type, ...(s.sid ? { sid: s.sid } : {}) })) : []
  }
}

async function startScan(ws) {
  if (scanning) {
    if (ws) ws.send(JSON.stringify({ type: 'scanError', data: 'Scan already in progress' }))
    return
  }

  scanning = true
  state.scanning = true
  state.signal = {}

  try {
    const defaultImg = fs.readFileSync('./public/images/default.jpg')
    broadcast({ type: 'image', data: defaultImg.toString('base64') })
  } catch(e) {
    console.log('[SCANNER] Error loading default image:', e.message)
  }

  const originalTune = state.tune
  const results = []

  broadcast({ type: 'scanStart' })

  for (let ch = 0; ch <= 37; ch++) {
    if (!scanning) break
    const result = await scanChannel(ch, ch === 0 ? 2000 : 1800)
    results.push(result)
    broadcast({ type: 'scanProgress', ch, total: 37, result })
  }

  if (originalTune !== null) {
    serialPort.write(`TUNE=${originalTune}\n`)
    state.tune = String(originalTune)
    broadcast({ type: 'tune', data: state.tune })
  }

  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (!state.scanResults[i]) {
      state.scanResults[i] = r
    } else {
      state.scanResults[i].signal = r.signal
      if (r.services.length > 0) {
        state.scanResults[i].services   = r.services
        state.scanResults[i].lock       = true
        state.scanResults[i].ensemble   = r.ensemble
      }
    }
  }

  scanning = false
  state.scanning = false
  const compact = getScanResultsCompact()
  const found = compact.filter(r => r && r.services && r.services.length > 0).length
  state.scanStatus = `Done · ${found} found`
  broadcast({ type: 'scanComplete', data: compact })
  saveScanResults()
}

// Scanarea continua (modules/dabwatch.js) foloseste acelasi canal si acelasi blocaj
function isScanning() { return scanning }
function setScanning(v) { scanning = !!v; state.scanning = !!v }

module.exports = { startScan, stopScan, setSerialPort, scanChannel, isScanning, setScanning }
