const { WebSocketServer } = require('ws')
const geoip = require('geoip-lite')
const fs = require('fs')
const path = require('path')
const CONFIG_PATH = path.join(__dirname, '../config.json')
function readConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) } catch(e) { return {} } }
const { state, getScanResultsCompact } = require('./state')
let config = {}
try { config = require('../config.json') } catch (e) {}
const { encoders, resolveRequestedCodec } = require('./audio')
const { info, warn } = require('./logger')
const { getLastState, saveLastState, getDeemph } = require('./laststate')
const { ipFromReq, registerClient, touchClient, unregisterClient } = require('./clients')

const APP_VERSION = require('../package.json').version

let wssData = null
let wssAudio = null
let wssRds   = null
let connectionCount = 0
let port = null
let pendingService = null
let pendingServiceTimer = null
let epgGrabOwnerWs = null
let epgGrabOwnerIp = null
let epgGrabTimeout = null
let fmSeekTimer = null
let fmSeekDirection = 0

function epgGrabActive() { return epgGrabOwnerWs !== null }

function doStopEpgGrab(reason) {
  if (!epgGrabActive()) return
  if (epgGrabTimeout) { clearTimeout(epgGrabTimeout); epgGrabTimeout = null }
  epgGrabOwnerWs = null
  epgGrabOwnerIp = null
  const { stopEpgGrab } = require('./serial')
  stopEpgGrab()
  if (port) port.write('EPGSTOP=0\n')
  info(`EPG grab stopped: ${reason}`)
  broadcast({ type: 'epgGrabStatus', status: 'processing' })
}

// ===== EPG GRAB HISTORY (cooldown 24h per mux) =====
const EPG_GRAB_LOG = './epg-grab-log.json'
const EPG_COOLDOWN_MS = 24 * 60 * 60 * 1000 // 24 ore

function readEpgGrabLog() {
  try { return JSON.parse(fs.readFileSync(EPG_GRAB_LOG, 'utf8')) } catch (e) { return {} }
}

function recordEpgGrab(ensembleId, ensembleName, serviceId, serviceName) {
  try {
    const log = readEpgGrabLog()
    const key = ensembleId || 'unknown'
    log[key] = {
      ensembleId, ensembleName, serviceId, serviceName,
      ts: Date.now(), date: new Date().toISOString()
    }
    fs.writeFileSync(EPG_GRAB_LOG, JSON.stringify(log, null, 2))
    info(`EPG grab recorded for mux ${key} (${ensembleName || '?'})`)
  } catch (e) { warn(`Failed to record EPG grab: ${e.message}`) }
}

// Returneaza { blocked, hoursLeft, lastGrab } daca s-a facut grab pe acest mux in 24h
function checkEpgGrabCooldown(ensembleId) {
  const log = readEpgGrabLog()
  const key = ensembleId || 'unknown'
  const last = log[key]
  if (!last || !last.ts) return { blocked: false }
  const elapsed = Date.now() - last.ts
  if (elapsed >= EPG_COOLDOWN_MS) return { blocked: false }
  const hoursLeft = Math.ceil((EPG_COOLDOWN_MS - elapsed) / (60 * 60 * 1000))
  return { blocked: true, hoursLeft, lastGrab: last }
}

// Comuta modul DAB/FM pe device + salveaza in lastState + anunta clientii.
// Reutilizat de: handler WS setMode SI de endpoint-urile /setup/dab|fm (on-the-fly).
function performModeSwitch(mode) {
  mode = (mode === 'fm') ? 'fm' : 'dab'
  if (!port || !port.isOpen) { warn('performModeSwitch: port not open'); return false }
  if (state.mode === mode) return true // deja in modul cerut

  // Anuleaza orice restore programat dintr-o comutare anterioara
  cancelPendingModeRestore()

  if (mode === 'fm') {
    if (epgGrabActive()) doStopEpgGrab('mode-switch-fm')
    saveLastState({ dabTune: state.tune, dabService: state.service })
    port.write('MODE=fm\n')
    const cfg3 = readConfig()
    const seekCfg = cfg3.fm?.seek
    if (seekCfg?.rssiThreshold !== undefined) setTimeout(() => port.write(`FMSEEKRSSI=${seekCfg.rssiThreshold}\n`), 800)
    if (seekCfg?.snrThreshold  !== undefined) setTimeout(() => port.write(`FMSEEKSNR=${seekCfg.snrThreshold}\n`),   900)
    // cipul porneste FM cu de-emfaza implicita (50us) -> retrimitem alegerea curenta
    setTimeout(() => port.write(`DEEMPH=${getDeemph()}\n`), 1000)
    const ls = getLastState()
    // Restore frecventa veche — DAR anulabil daca vine un tune explicit (setFmFrequency)
    // inainte sa se declanseze. Asa, selectarea unei statii din UI/Android Auto castiga.
    if (ls.fmFreq) pendingModeRestore = setTimeout(() => { pendingModeRestore = null; port.write(`TUNE=${ls.fmFreq}\n`) }, 1500)
  } else {
    if (state.fmFreq) saveLastState({ fmFreq: state.fmFreq })
    port.write('MODE=dab\n')
    const { resetMuxState, setAwaitingTune } = require('./serial')
    resetMuxState()
    state.service = null
    const ls = getLastState()
    // Restore canal vechi — anulabil daca vine un setTune explicit inainte.
    if (ls.dabTune !== null) pendingModeRestore = setTimeout(() => { pendingModeRestore = null; setAwaitingTune(true); port.write(`TUNE=${ls.dabTune}\n`) }, 500)
  }
  state.mode = mode
  saveLastState({ mode }) // persista modul nou (la restart porneste corect)
  broadcast({ type: 'mode', data: mode })
  return true
}

// Handle al restore-ului de mod programat (ca sa-l putem anula la tune explicit).
let pendingModeRestore = null
function cancelPendingModeRestore() {
  if (pendingModeRestore) {
    clearTimeout(pendingModeRestore)
    pendingModeRestore = null
  }
}

function setSerialPort(p) {
  port = p
}

function clearFmUiState() {
  const { rdsClear } = require('./rds')
  rdsClear()
  state.fmPI = null
  state.fmPS = null
  state.fmRT = null
  state.fmAF = null
  state.fmSignal = null
  state.fmSNR = null
  state.fmPilot = false
  state.fmTP = null
  state.fmTA = null
  state.fmMS = null
  state.fmPTY = null
  state.hdLogo = false
  state.hdAcq = false
  state.hdDigital = false
  state.hdAudAcq = false
  state.hdCdnr = 0
  state.hdSubs = 0
  state.hdTitle = ''
  state.hdArtist = ''
  state.hdCurrentProgram = 0
  state.hdSigList = {}
  state.hdArt = null
  state.hdLogo64 = null
  state.hdStation = null
  state.hdAlert = null
  state.hdPty = null
}

function broadcastFmClear() {
  broadcast({ type: 'fmPI',   data: null })
  broadcast({ type: 'fmPS',   data: null })
  broadcast({ type: 'fmRT',   data: null })
  broadcast({ type: 'fmAF',   data: null })
  broadcast({ type: 'fmTP',   data: null })
  broadcast({ type: 'fmTA',   data: null })
  broadcast({ type: 'fmMS',   data: null })
  broadcast({ type: 'fmPTY',  data: null })
  broadcast({ type: 'hdArtClear' })
  broadcast({ type: 'hdStatus', data: {
    logo: false, acq: false, digital: false,
    audAcq: false, cdnr: 0, subs: 0
  }})
  broadcast({ type: 'hdPSD', data: { title: '', artist: '' } })
  broadcast({ type: 'hdProgram', data: 0 })
}

function tuneFmFrequency(freq) {
  clearFmUiState()
  state.fmFreq = freq
  if (port) port.write(`TUNE=${freq}\n`)
  saveLastState({ fmFreq: freq })
  broadcast({ type: 'fmFreq', data: freq })
  broadcastFmClear()
}

function stopFmSeek(reason, notify = true) {
  if (fmSeekTimer) clearTimeout(fmSeekTimer)
  fmSeekTimer = null
  fmSeekDirection = 0
  state.fmSeeking = false
  if (reason === 'done' && state.fmFreq) saveLastState({ fmFreq: state.fmFreq })
  if (notify) broadcast({ type: 'fmSeekStatus', active: false, reason: reason || 'stopped', freq: state.fmFreq || null })
}

function startFmSeek(direction, ip) {
  if (!port) return
  direction = direction < 0 ? -1 : 1
  if (fmSeekDirection === direction) {
    stopFmSeek('toggle')
    return
  }
  fmSeekDirection = direction
  state.fmSeeking = true
  info(`startFmSeek hardware: ${direction > 0 ? 'up' : 'down'} from (${ip})`)
  broadcast({ type: 'fmSeekStatus', active: true, direction, freq: state.fmFreq || null })
  if (direction > 0) port.write('SEEKUP=1\n')
  else               port.write('SEEKDOWN=1\n')
}

function executePendingService() {
  if (!pendingService) return
  const { id, ip } = pendingService
  pendingService = null
  if (pendingServiceTimer) { clearTimeout(pendingServiceTimer); pendingServiceTimer = null }
  info(`setService (pending executed): ${id} from (${ip})`)
  port.write(`SERVICE=${id}\n`)
  const ch = parseInt(state.tune)
  const defaultImg = fs.readFileSync('./public/images/default.jpg').toString('base64')
  broadcast({ type: 'activeService', ch, id: String(id) })
  broadcast({ type: 'image', mime: 'image/jpeg', isDefault: true, data: defaultImg })
  broadcast({ type: 'clearDynamicLabel' })
  state.dynamicLabel = ''
}

function onServicesListReady() {
  if (!pendingService) return
  const { id } = pendingService
  const exists = state.servicesList.some(s => String(s.id) === String(id))
  if (exists) executePendingService()
}

function broadcast(msg) {
  const str = JSON.stringify(msg)
  wssData.clients.forEach(ws => {
    if (ws.readyState === ws.OPEN) {
      try { ws.send(str) } catch(e) {}
    }
  })
}

function initWebSocket(server) {
  wssData  = new WebSocketServer({ noServer: true })
  wssAudio = new WebSocketServer({ noServer: true })
  wssRds   = new WebSocketServer({ noServer: true })

  server.on('upgrade', (request, socket, head) => {
    if (request.url === '/data-ws') {
      wssData.handleUpgrade(request, socket, head, ws => {
        wssData.emit('connection', ws, request)
      })
    } else if (request.url === '/audio-ws' || request.url.startsWith('/audio-ws?')) {
      wssAudio.handleUpgrade(request, socket, head, ws => {
        wssAudio.emit('connection', ws, request)
      })
    } else if (request.url === '/rds' || request.url.startsWith('/rds?')) {
      wssRds.handleUpgrade(request, socket, head, ws => {
        wssRds.emit('connection', ws, request)
      })
    } else {
      socket.destroy()
    }
  })

  // RDS raw WS — grupuri brute pentru decodoare externe (ex. RDSExpert)
  wssRds.on('connection', (ws, req) => {
    info(`WS RDS raw connected (${ipFromReq(req)})`)
    ws.on('close', () => info('WS RDS raw disconnected'))
  })

  // Audio WS
  wssAudio.on('connection', (ws, req) => {
    const ip = ipFromReq(req)
    info(`WS audio connected (${ip})`)

    const cfg = readConfig()
    const defaultCodec = cfg.audio?.codec === 'aac' ? 'aac' : 'mp3'
    let wanted = null
    try { wanted = new URL(req.url, 'http://localhost').searchParams.get('codec') } catch (e) {}
    wanted = resolveRequestedCodec(wanted)
    const clientId = registerClient('audio-ws', req, { codec: wanted })
    ws.send(JSON.stringify({ type: 'fallback', data: wanted }))
    info(`WS audio codec: ${wanted} (default ${defaultCodec})`)

    // Coalesces encoder chunks into ~[FLUSH_MS] writes to reduce WS message overhead.
    // If the client can't keep up (bufferedAmount grows), chunks are dropped, but the
    // client is notified once via a {type:'gap'} text frame so it can resync cleanly
    // instead of decoding a stream with holes (which causes glitches).
    const FLUSH_MS = 30
    const MAX_BACKLOG = 256 * 1024
    let pending = []
    let pendingBytes = 0
    let dropping = false

    const flushTimer = setInterval(() => {
      if (ws.readyState !== ws.OPEN) return
      touchClient(clientId)
      if (!pendingBytes) return
      const payload = pending.length === 1 ? pending[0] : Buffer.concat(pending)
      pending = []
      pendingBytes = 0
      if (ws.bufferedAmount > MAX_BACKLOG) {
        if (!dropping) {
          dropping = true
          try { ws.send(JSON.stringify({ type: 'gap' })) } catch(e) {}
        }
        return
      }
      dropping = false
      try { ws.send(payload) } catch(e) {}
    }, FLUSH_MS)

    const onChunk = chunk => {
      if (ws.readyState !== ws.OPEN) return
      pending.push(chunk)
      pendingBytes += chunk.length
    }

    encoders[wanted].on('chunk', onChunk)

    ws.on('close', () => {
      clearInterval(flushTimer)
      encoders[wanted].off('chunk', onChunk)
      unregisterClient(clientId)
      warn(`WS audio disconnected (${ip})`)
    })
  })

  // Data WS
  wssData.on('connection', (ws, req) => {
    connectionCount++
    const ip = ipFromReq(req)
    const clientId = registerClient('data-ws', req)

    const geo = geoip.lookup(ip)
    let location = 'Unknown'
    if (geo) location = `${geo.city || 'Unknown city'}, ${geo.region || ''}, ${geo.country || ''}`
    info(`Web client connected (${ip === '::1' ? 'localhost' : ip}) [${connectionCount}] Location: ${location}`)

    // Daca owner-ul EPG se reconecteaza de pe acelasi IP, transfera ownership
    if (epgGrabActive() && epgGrabOwnerIp === ip && epgGrabOwnerWs && epgGrabOwnerWs.readyState !== epgGrabOwnerWs.OPEN) {
      info(`EPG grab ownership transferred to reconnected client (${ip})`)
      epgGrabOwnerWs = ws
    }

    broadcast({ type: 'connectionCount', count: connectionCount })

    const defaultImg = fs.readFileSync('./public/images/default.jpg').toString('base64')
    const cfg = readConfig()   // fallback {} daca lipseste config.json (nu mai crapa)
    const fullState = {
      type: 'fullState',
      ...state,
      slideshow:       state.slideshow || defaultImg,
      hasSlideshow:    !!state.slideshow,
      fmBandscan:      state.fmBandscan || null,
      rdsRegion:       cfg.rds?.region || 'rds',   // din config-ul curent (se poate schimba din setup)
      hdRadioEnabled:  cfg.fm?.hd?.enabled === true, // tab-ul HD Radio din "More Info"
      deemph:          getDeemph(),
      uiTheme:         config.ui?.theme || 'cyan',
      serverName:      cfg.server?.name || 'Si468X Webserver',
      build:           APP_VERSION,
      uiLang:          cfg.ui?.lang || "en",
      shortNames:      cfg.shortNames?.enabled === true,
      scanResults:     getScanResultsCompact(),
      antennaEnabled:  cfg.antenna?.enabled === true,
      antenna:         cfg.antenna?.current || 0,
      antennaNames:    cfg.antenna?.names || ['ANT 1', 'ANT 2'],
      motDebugEnabled: cfg.motDebug?.enabled === true,
      fmEnabled:       cfg.fm?.enabled !== false,
      dabEnabled:      cfg.dab?.enabled !== false,
      location:        cfg.location || { lat: 0, lon: 0 },
      audioCodec:      cfg.audio?.codec === 'aac' ? 'aac' : 'mp3',
      audioBitrate:    (() => { const dc = cfg.audio?.codec === 'aac' ? 'aac' : 'mp3'; return cfg.audio?.[dc + 'Bitrate'] || cfg.audio?.bitrate || (dc === 'aac' ? '128k' : '320k') })(),
      // FM
      mode:      state.mode    || 'dab',
      fmFreq:    state.fmFreq  || null,
      fmSignal:  state.fmSignal|| null,
      fmSNR:     state.fmSNR   || null,
      fmPI:      state.fmPI    || null,
      fmPS:      state.fmPS    || null,
      fmRT:      state.fmRT    || null,
      fmAF:      state.fmAF    || null,
	  fmTP:      state.fmTP  ?? null,
      fmTA:      state.fmTA  ?? false,
      fmMS:      state.fmMS  ?? null,
      fmPTY:     state.fmPTY ?? null,
      fmPTYN:    state.fmPTYN   ?? null,
      fmLPS:     state.fmLPS    ?? null,
      fmERT:     state.fmERT    ?? null,
      fmERTPlus: state.fmERTPlus ?? null,
      fmECC:     state.fmECC    ?? null,
      fmDI:      state.fmDI     ?? null,
      fmRTPlus:  state.fmRTPlus ?? null,
      // HD Radio
      hdLogo:    state.hdLogo    || false,
      hdAcq:     state.hdAcq     || false,
      hdDigital: state.hdDigital || false,
      hdAudAcq:  state.hdAudAcq  || false,
      hdCdnr:    state.hdCdnr    || 0,
      hdSubs:    state.hdSubs    || 0,
      hdTitle:   state.hdTitle   || '',
      hdArtist:  state.hdArtist  || '',
	  hdCurrentProgram: state.hdCurrentProgram || 0,
      hdSigList:        state.hdSigList        || {},
      hdArt:            state.hdArt            || null,
      hdLogo64:         state.hdLogo64         || null,
      hdStation:        state.hdStation        || null,
      hdAlert:          state.hdAlert          || null,
      hdPty:            state.hdPty            || null,
	  }

/*
    if (!state.service  && state.mode !== 'fm') {
      setTimeout(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(fullState))
      }, 2000)
    } else {
      ws.send(JSON.stringify(fullState))
    }

*/
    ws.send(JSON.stringify(fullState))

    // Daca EPG grab e activ, anunta noul client
    if (epgGrabActive()) {
      ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'grabbing', ownerIp: epgGrabOwnerIp }))
    }

    ws.on('message', raw => {
      touchClient(clientId)
      let msg
      try { msg = JSON.parse(raw) } catch(e) { return }

      // ===== BLOCAJ EPG GRAB =====
      // In timpul EPG grab: DOAR setService (pe muxul curent), stopEpgGrab si setLeds sunt permise
      const epgAllowed = ['setService', 'stopEpgGrab', 'setLeds']
      if (epgGrabActive() && !epgAllowed.includes(msg.type)) {
        ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'locked', ownerIp: epgGrabOwnerIp }))
        return
      }

      // ===== BLOCAJ SCANARE =====
      // In timpul scanarii DAB, orice comanda care misca chip-ul (tune/mode/seek/
      // service/antenna) interfereaza cu scanul si produce muxuri-fantoma (servicii
      // de pe o statie puternica apar pe canale gresite 7A/7C). Le blocam pana la
      // finalul scanarii. Permitem doar oprirea scanului si LED-urile.
      const scanBlocked = ['setTune', 'setMode', 'setService', 'startFmSeek',
                           'stopFmSeek', 'setAntenna', 'startFmBandscan',
                           'startEpgGrab', 'toggleEnable', 'setHDProgram', 'setDeemph']
      if (state.scanning && scanBlocked.includes(msg.type)) {
        ws.send(JSON.stringify({ type: 'scanBusy', msg: 'Scan in progress — please wait' }))
        return
      }

      // ===== BLOCAJ FM BANDSCAN =====
      // La fel ca la scanul DAB: in timpul bandscan-ului FM, comenzile care misca
      // tunerul ar corupe scanarea spectrului. Blocam tune/seek/mode/bandscan.
      const fmScanBlocked = ['setFmFreq', 'startFmSeek', 'stopFmSeek', 'setTune',
                             'setMode', 'setAntenna', 'startFmBandscan', 'setDeemph']
      if (state.fmBandscanning && fmScanBlocked.includes(msg.type)) {
        ws.send(JSON.stringify({ type: 'scanBusy', msg: 'FM band scan in progress — please wait' }))
        return
      }

      // ===== FM COMMANDS =====
      if (msg.type === 'setMode') {
        const mode = msg.mode === 'fm' ? 'fm' : 'dab'
        info(`setMode: ${mode} from (${ip})`)
        if (mode === 'fm' && readConfig().fm?.enabled === false) {
          warn(`setMode fm blocked — FM disabled in config`)
          return
        }
        performModeSwitch(mode)
      }

		if (msg.type === 'setFmFreq') {
		  const freq = parseInt(msg.freq)
		  if (isNaN(freq) || freq < 87500 || freq > 108000) return
		  if (fmSeekDirection !== 0) return  // ignora tune manual cat timp seek hardware e activ
		  info(`setFmFreq: ${freq} from (${ip})`)
		  cancelPendingModeRestore()  // tune explicit -> anuleaza restore-ul de mod programat
          stopFmSeek('manual-tune')
		  tuneFmFrequency(freq)
		}

      if (msg.type === 'startFmSeek') {
        startFmSeek(parseInt(msg.direction), ip)
      }

      if (msg.type === 'startFmBandscan') {
        if (state.mode !== 'fm' || !port || !port.isOpen) return
        info(`FM bandscan started from (${ip})`)
        state.fmBandscanning = true
        broadcast({ type: 'fmBandscanStart' })
        port.write('BANDSCAN=1\n')
      }

      if (msg.type === 'stopFmSeek') {
        if (fmSeekDirection !== 0) return  // ignora stop cat timp seek hardware e activ — asteapta *TUNE=
        info(`stopFmSeek from (${ip})`)
        stopFmSeek('client')
      }

      // ===== DAB COMMANDS =====
      if (msg.type === 'setService') {
        const svcId = String(msg.id)
        const exists = state.servicesList.some(s => String(s.id) === svcId)
        if (exists) {
          info(`setService: ${svcId} from (${ip})`)
          port.write(`SERVICE=${svcId}\n`)
          const ch = parseInt(state.tune)
          const defaultImg = fs.readFileSync('./public/images/default.jpg').toString('base64')
          broadcast({ type: 'activeService', ch, id: svcId })
          broadcast({ type: 'image', mime: 'image/jpeg', isDefault: true, data: defaultImg })
          broadcast({ type: 'clearDynamicLabel' })
          state.dynamicLabel = ''
        } else {
          info(`setService: ${svcId} from (${ip}) [pending - servicesList empty]`)
          if (pendingServiceTimer) clearTimeout(pendingServiceTimer)
          pendingService = { id: svcId, ip }
          pendingServiceTimer = setTimeout(() => {
            info(`setService: ${svcId} from (${ip}) [pending timeout - forced]`)
            executePendingService()
          }, 3000)
        }
      }

      if (msg.type === 'setTune') {
        info(`setTune: ${msg.channel} from (${ip})`)
        const ch = parseInt(msg.channel)
        if (isNaN(ch) || ch < 0 || ch > 37) {
          ws.send(JSON.stringify({ type: 'tuneError', data: 'Invalid channel (0-37)' }))
          return
        }
        cancelPendingModeRestore()  // tune explicit -> anuleaza restore-ul de mod programat
        const { resetMuxState, logSerial, setAwaitingTune } = require('./serial')
        logSerial(`>>> TUNE=${ch} (sent, prev tune=${state.tune} EID=${state.ensemble})`)
        resetMuxState()
        setAwaitingTune(true)
        port.write(`TUNE=${ch}\n`)
        state.tune = String(ch)
        broadcast({ type: 'tune', data: state.tune })
      }

      if (msg.type === 'toggleEnable') {
        state.enabled = !state.enabled
        port.write(`ENABLE=${state.enabled ? 1 : 0}\n`)
        broadcast({ type: 'enableState', data: state.enabled })
      }

      if (msg.type === 'startScan') {
        const { startScan } = require('./scanner')
        startScan(ws)
      }
      if (msg.type === 'stopScan') {
        const { stopScan } = require('./scanner')
        stopScan()
      }

      if (msg.type === 'setLeds') {
        const val = msg.enabled ? 1 : 0
        info(`setLeds: ${val} from (${ip})`)
        port.write(`LEDS=${val}\n`)
        state.leds = msg.enabled
        broadcast({ type: 'leds', data: msg.enabled })
        try {
          const cfgPath = path.join(__dirname, '../config.json')
          const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
          cfg.leds = { enabled: msg.enabled }
          fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))
        } catch(e) { warn('Failed to save leds config: ' + e.message) }
      }

      if (msg.type === 'setHDProgram') {
        const prog = parseInt(msg.program)
        if (!isNaN(prog) && prog >= 0 && prog <= 7 && state.mode === 'fm') {
          info(`setHDProgram: ${prog} from (${ip})`)
		  state.hdCurrentProgram = prog
		  state.hdArt = null
		  state.hdLogo64 = null
          port.write(`HDPROG=${prog}\n`)
          broadcast({ type: 'hdProgram', data: prog })
		  broadcast({ type: 'hdArtClear' })
		  require('./hdlogos').showCached(state, broadcast, 'program')
        }
      }

      if (msg.type === 'setDeemph') {
        const val = parseInt(msg.value)
        if ([0, 50, 75].includes(val)) {
          info(`setDeemph: ${val} from (${ip})`)
          port.write(`DEEMPH=${val}\n`)
          saveLastState({ deemph: val })
          broadcast({ type: 'deemph', data: val })   // sincronizeaza toti clientii
        }
      }

      if (msg.type === 'startEpgGrab') {
        if (epgGrabActive()) {
          ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'locked', ownerIp: epgGrabOwnerIp }))
          return
        }
        // Cooldown 24h per mux — nu lasa pe nimeni sa re-grab-uiasca acelasi ensemble
        const cooldown = checkEpgGrabCooldown(state.ensemble)
        if (cooldown.blocked && !msg.force) {
          info(`startEpgGrab BLOCKED for mux ${state.ensemble}: ${cooldown.hoursLeft}h cooldown left`)
          ws.send(JSON.stringify({
            type: 'epgGrabStatus', status: 'cooldown',
            hoursLeft: cooldown.hoursLeft,
            lastGrabTs: cooldown.lastGrab?.ts || null,
            ensembleName: cooldown.lastGrab?.ensembleName || state.ensembleName || ''
          }))
          return
        }
        const epgSvc = state.servicesList.find(s => s.type === '3' && s.name.toUpperCase().includes('EPG'))
        if (!epgSvc) {
          ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'error', msg: 'No EPG service found' }))
          return
        }
        const epgIdx = state.servicesList.indexOf(epgSvc)
        info(`startEpgGrab: idx=${epgIdx} service ${epgSvc.id} (${epgSvc.name}) mux ${state.ensemble} from (${ip})`)
        const { startEpgGrab } = require('./serial')
        startEpgGrab(epgSvc.id, epgSvc.name, null)
        port.write(`EPGSTART=${epgIdx}\n`)
        epgGrabOwnerWs = ws
        epgGrabOwnerIp = ip
        // Inregistreaza in istoric (pentru cooldown)
        recordEpgGrab(state.ensemble, state.ensembleName, epgSvc.id, epgSvc.name)
        // Timeout 8 minute
        epgGrabTimeout = setTimeout(() => {
          info('EPG grab timeout - auto stop')
          doStopEpgGrab('timeout')
        }, 8 * 60 * 1000)
        broadcast({ type: 'epgGrabStatus', status: 'grabbing', serviceId: epgSvc.id, serviceName: epgSvc.name })
      }

      if (msg.type === 'stopEpgGrab') {
        if (!epgGrabActive()) return
        info(`stopEpgGrab attempt from (${ip}), owner: (${epgGrabOwnerIp}), sameWs: ${ws === epgGrabOwnerWs}`)
        if (ws !== epgGrabOwnerWs) {
          const ownerGone = !epgGrabOwnerWs || epgGrabOwnerWs.readyState !== epgGrabOwnerWs.OPEN
          info(`ownerGone: ${ownerGone}, ownerState: ${epgGrabOwnerWs?.readyState}`)
          if (!ownerGone) {
            ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'locked', ownerIp: epgGrabOwnerIp }))
            return
          }
        }
        info(`stopEpgGrab from (${ip})`)
        doStopEpgGrab('user request')
      }

      if (msg.type === 'setAntenna') {
        const ant = parseInt(msg.antenna)
        if (ant === 0 || ant === 1) {
          info(`setAntenna: ${ant} from (${ip})`)
          port.write(`Z=${ant}\n`)
          state.antenna = ant
          broadcast({ type: 'antenna', data: ant })
          try {
            const cfgPath = path.join(__dirname, '../config.json')
            const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
            if (cfg.antenna) cfg.antenna.current = ant
            fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))
          } catch(e) {}
        }
      }
    })

    ws.on('close', () => {
      connectionCount--
      unregisterClient(clientId)
      broadcast({ type: 'connectionCount', count: connectionCount })
      warn(`Web client disconnected (${ip}) [${connectionCount}]`)
      // Daca owner-ul EPG s-a deconectat, asteapta 5s (grace period pt. reconnect)
      // inainte sa opreasca grab-ul — clientul poate face refresh/reconnect rapid
      if (ws === epgGrabOwnerWs) {
        info('EPG grab owner disconnected - grace period 5s before auto stop')
        setTimeout(() => {
          // Daca tot e acelasi ws (nu s-a reconectat nimic care sa reseteze owner-ul)
          if (ws === epgGrabOwnerWs) {
            info('EPG grab owner did not reconnect - auto stop')
            doStopEpgGrab('owner disconnected')
          }
        }, 5000)
      }
    })
  })
}

function broadcastRdsRaw(text) {
  if (!wssRds) return
  wssRds.clients.forEach(ws => {
    if (ws.readyState === ws.OPEN) ws.send(text)
  })
}

module.exports = { initWebSocket, broadcast, setSerialPort, onServicesListReady, stopFmSeek, broadcastRdsRaw, performModeSwitch }
