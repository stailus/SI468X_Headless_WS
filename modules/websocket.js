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
let epgGrabMode = null        // 'manual' (buton, blocheaza UI) | 'auto' (fundal, fara blocare) | null
let epgGrabEnsemble = null    // muxul pe care ruleaza grab-ul
let epgGrabSvc = null
let epgAutoKey = null         // tune|ensemble pe care s-a incercat deja grab-ul automat
let epgAutoTimer = null
let fmSeekTimer = null
let fmSeekDirection = 0

function epgGrabActive() { return epgGrabMode !== null }
function epgGrabLocked() { return epgGrabMode === 'manual' }   // doar grab-ul manual blocheaza UI-ul

function doStopEpgGrab(reason) {
  if (!epgGrabActive()) return
  if (epgGrabTimeout) { clearInterval(epgGrabTimeout); epgGrabTimeout = null }
  const mode = epgGrabMode, ens = epgGrabEnsemble, svc = epgGrabSvc
  epgGrabMode = null
  epgGrabEnsemble = null
  epgGrabSvc = null
  epgGrabOwnerWs = null
  epgGrabOwnerIp = null
  const { stopEpgGrab, getEpgProgress } = require('./serial')
  const prog = getEpgProgress()
  stopEpgGrab()
  if (port) port.write('EPGSTOP=0\n')
  const kd = prog.kinds ? ' ' + Object.entries(prog.kinds).map(([k, v]) => `${k} ${v.done}/${v.total}`).join(', ') : ''
  info(`EPG grab stopped (${mode}): ${reason} [${prog.done}/${prog.total}${kd}]`)
  // automat: intra in cooldown-ul de 24h doar daca s-a primit tot caruselul
  if (mode === 'auto' && prog.complete) recordEpgGrab(ens, state.ensembleName, svc?.id, svc?.name, prog.kinds, prog.manifest)
  if (prog.complete && prog.kinds) spiKinds.set(ens, prog.kinds)
  broadcast({ type: 'epgGrabStatus', status: 'processing', auto: mode === 'auto' })
  broadcast(spiStatusMsg())
  // dupa SPI (complet, neschimbat sau incomplet): RadioDNS pentru posturile ramase fara logo
  // (la parsare, serial.js il reprogrameaza dupa ce logo-urile SPI sunt scrise)
  if (reason !== 'retune' && reason !== 'scan' && reason !== 'mux changed') maybeRadioDns(true)
  // dupa SPI: site-ul BWS al muxului, daca are (aceeasi cale din firmware, deci pe rand)
  if (reason !== 'retune' && reason !== 'scan' && reason !== 'mux changed' && reason !== 'mode-switch-fm') require('./bws').maybeStart()
}

// tune nou (resetMuxState): revenirea pe un mux = vizita noua -> SPI automat poate reincerca
function onMuxReset() { epgAutoKey = null }

// apelat din serial.js cand caruselul MOT e complet / a expirat (3 rotatii)
function onEpgCarouselEnd(reason) { doStopEpgGrab(reason) }

// ── RadioDNS: logo-uri prin internet DOAR pentru posturile fara logo SPI ─────
// - mux fara serviciu SPI: la ~8 s dupa lista de servicii (sa apuce si $DSUA)
// - mux cu SPI: dupa ce descarcarea SPI s-a terminat (serial.js -> maybeRadioDns(true))
let radiodnsKey = null, radiodnsTimer = null
function maybeRadioDns(afterSpi = false) {
  if (readConfig().radiodns?.enabled === false) return
  if (state.mode !== 'dab' || state.scanning || !state.ensemble) return
  const key = `${state.tune}|${state.ensemble}`
  if (!afterSpi && radiodnsKey === key) return
  radiodnsKey = key
  if (radiodnsTimer) clearTimeout(radiodnsTimer)
  radiodnsTimer = setTimeout(() => {
    radiodnsTimer = null
    if (`${state.tune}|${state.ensemble}` !== key || state.mode !== 'dab' || state.scanning || epgGrabActive()) return
    // ECC-ul muxului inca necunoscut: nu intrebam cu o tara gresita; reincercam la urmatoarea lista de servicii
    if (!/^[0-9a-f]{2}$/i.test(state.ensembleEcc || '') || /^00$/.test(state.ensembleEcc)) { radiodnsKey = null; return }
    // muxul are SPI care inca nu s-a descarcat -> asteptam SPI-ul (revine din serial.js)
    if (!afterSpi && findEpgService() && !checkEpgGrabCooldown(state.ensemble).blocked) return
    const services = (state.servicesList || []).filter(s => s.type !== '3' && s.sid)
    require('./radiodns').checkMux(state.ensembleEcc, state.ensemble, services, () => {
      broadcast({ type: 'spiLogos' })                          // pagina reincarca harta de logo-uri
      if (!state.slideshow && state.service) broadcast(require('./serial').serviceImageMsg(state.service))
    }).catch(() => {})
  }, afterSpi ? 1000 : 8000)
}

// Starea SPI (EPG / logo-uri) a muxului curent, pentru chip-ul "SPI" din pagina:
// have = descarcat complet in ultimele 24h, loading = grab in curs (progresul vine separat: epgProgress)
const spiKinds = new Map()   // ensemble -> tipurile din ultimul carusel complet
function spiStatusMsg() {
  const ens = state.ensemble
  let epg = false
  try { epg = require('./epg').hasEpgData(ens) } catch (e) {}
  return { type: 'spiStatus', ensemble: ens || null, available: !!findEpgService(), loading: epgGrabActive(), epg,
           have: !!ens && checkEpgGrabCooldown(ens).blocked,
           kinds: (ens && (spiKinds.get(ens) || readEpgGrabLog()[ens]?.kinds)) || null }
}

// Setup -> Saved DAB Muxes: jurnalul descarcarilor SPI si resetarea lui (re-download)
function listEpgGrabs() { return readEpgGrabLog() }
function resetEpgGrab(ensembleId) {   // ensembleId = null -> toate
  const log = readEpgGrabLog()
  const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase()
  for (const k of Object.keys(log)) if (ensembleId == null || same(k, ensembleId)) { delete log[k]; spiKinds.delete(k) }
  fs.writeFileSync(EPG_GRAB_LOG, JSON.stringify(log, null, 2))
  info(`SPI download log reset: ${ensembleId == null ? 'all muxes' : 'mux ' + ensembleId}`)
  // muxul curent -> descarcarea porneste imediat (fara retune / restart)
  if (state.ensemble && (ensembleId == null || same(state.ensemble, ensembleId))) {
    epgAutoKey = null
    maybeStartAutoEpg()
  }
  broadcast(spiStatusMsg())
}

// Serviciul SPI (EPG / logo-uri) al muxului:
//  1. dupa tipul de aplicatie declarat (FIG 0/13, linia $DSUA de la firmware): UA 0x007 = SPI
//  2. fallback (firmware vechi / FIG 0/13 inca nesosit): serviciu de date cu "EPG" in nume,
//     doar daca serviciul nu are deja alte tipuri UA declarate (ex. TPEG numit "... EPG")
function findEpgService() {
  const list = state.servicesList || []
  const byUa = list.find(s => s.type === '3' && Array.isArray(s.ua) && s.ua.includes('007'))
  if (byUa) return byUa
  return list.find(s => s.type === '3' && !(Array.isArray(s.ua) && s.ua.length) && String(s.name || '').toUpperCase().includes('EPG'))
}

// Porneste efectiv grab-ul (comun pentru manual si automat)
function beginEpgGrab(mode, epgSvc, ws = null, ip = null) {
  const epgIdx = state.servicesList.indexOf(epgSvc)
  info(`startEpgGrab (${mode}): idx=${epgIdx} service ${epgSvc.id} (${epgSvc.name}) mux ${state.ensemble}${ip ? ' from (' + ip + ')' : ''}`)
  const { startEpgGrab } = require('./serial')
  // inventarul ultimei descarcari complete pe acest mux -> se asteapta doar obiectele noi
  const known = mode === 'auto' ? (readEpgGrabLog()[state.ensemble]?.manifest || null) : null
  startEpgGrab(epgSvc.id, epgSvc.name, null, known)
  require('./jmlsvc').yieldSlot()   // Journaline al muxului ocupa aceeasi cale: reporneste dupa SPI
  port.write(`EPGSTART=${epgIdx}\n`)
  epgGrabMode = mode
  epgGrabEnsemble = state.ensemble
  epgGrabSvc = { id: epgSvc.id, name: epgSvc.name }
  epgGrabOwnerWs = ws
  epgGrabOwnerIp = ip
  broadcast(spiStatusMsg())
  // limita de timp (oprirea normala vine din serial.js: carusel complet / 3 rotatii):
  // cat timp vin date noi (obiecte sau segmente noi) se continua pana la 30 min; 5 min fara nimic nou -> stop.
  // (multe carusele nu-si trimit perioada -> regula celor 3 rotatii nu se poate aplica)
  const MAX_MS = (mode === 'auto' ? 30 : 8) * 60 * 1000, IDLE_MS = 5 * 60 * 1000
  epgGrabTimeout = setInterval(() => {
    const p = require('./serial').getEpgProgress()
    const now = Date.now()
    if (p.t0 && now - p.t0 > MAX_MS) { info('EPG grab time limit reached - auto stop'); doStopEpgGrab('timeout') }
    else if (p.lastGain && now - p.lastGain > IDLE_MS) { info('EPG grab: no new data for 5 min - auto stop'); doStopEpgGrab('no progress') }
  }, 15000)
}

// Grab automat: o data pe acord, pe muxul curent, daca are serviciu EPG si nu exista
// un grab complet in ultimele 24h. Pornit cu 5 s intarziere (dupa restaurarea audio).
function maybeStartAutoEpg() {
  if (readConfig().epgAuto?.enabled === false) return
  if (state.mode !== 'dab' || state.scanning || epgGrabActive() || !state.ensemble) return
  if (require('./bws').active()) return                     // site BWS in curs pe aceeasi cale
  const key = `${state.tune}|${state.ensemble}`
  if (epgAutoKey === key) return
  if (!findEpgService()) { require('./bws').maybeStart(); return }   // mux fara SPI: direct BWS
  epgAutoKey = key
  const cd = checkEpgGrabCooldown(state.ensemble)
  if (cd.blocked) { info(`Auto EPG: mux ${state.ensemble} grabbed less than 24h ago, skip`); require('./bws').maybeStart(); return }
  if (epgAutoTimer) clearTimeout(epgAutoTimer)
  epgAutoTimer = setTimeout(() => {
    epgAutoTimer = null
    if (`${state.tune}|${state.ensemble}` !== key || state.mode !== 'dab' || state.scanning ||
        epgGrabActive() || require('./bws').active() || !port || !port.isOpen) return
    const svc = findEpgService()
    if (svc) beginEpgGrab('auto', svc)
  }, 5000)
}

// ===== EPG GRAB HISTORY (cooldown 24h per mux) =====
const EPG_GRAB_LOG = require('./datafile').dataFile('epg-grab-log.json')   // data/ (mutat automat din radacina)
const EPG_COOLDOWN_MS = 24 * 60 * 60 * 1000 // 24 ore

function readEpgGrabLog() {
  try { return JSON.parse(fs.readFileSync(EPG_GRAB_LOG, 'utf8')) } catch (e) { return {} }
}

function recordEpgGrab(ensembleId, ensembleName, serviceId, serviceName, kinds = null, manifest = null) {
  try {
    const log = readEpgGrabLog()
    const key = ensembleId || 'unknown'
    log[key] = {
      ensembleId, ensembleName, serviceId, serviceName,
      ts: Date.now(), date: new Date().toISOString(),
      ...(kinds ? { kinds } : {}),        // continutul caruselului pe tipuri (pi/si/gi/img/other)
      ...(manifest ? { manifest } : {})   // inventarul (nume, dimensiune, tip) -> data viitoare doar ce e nou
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
  try { require('./slidecache').flush() } catch (e) {}   // SLS-urile DAB -> pe disc inainte de comutare

  // Anuleaza orice restore programat dintr-o comutare anterioara
  cancelPendingModeRestore()

  if (mode === 'fm') {
    if (epgGrabActive()) doStopEpgGrab('mode-switch-fm')
    saveLastState({ dabTune: state.tune, ...(state.service != null ? require('./serial').lastServicePatch(state.service) : {}) })
    port.write('MODE=fm\n')
    const cfg3 = readConfig()
    const seekCfg = cfg3.fm?.seek
    if (seekCfg?.rssiThreshold !== undefined) setTimeout(() => port.write(`FMSEEKRSSI=${seekCfg.rssiThreshold}\n`), 800)
    if (seekCfg?.snrThreshold  !== undefined) setTimeout(() => port.write(`FMSEEKSNR=${seekCfg.snrThreshold}\n`),   900)
    // cipul porneste FM cu de-emfaza implicita (50us) -> retrimitem alegerea curenta
    setTimeout(() => port.write(`DEEMPH=${getDeemph()}\n`), 1000)
    // prag AGC FM din setup (cipul porneste FM cu valoarea implicita)
    if (parseInt(cfg3.fm?.agcThreshold)) setTimeout(() => port.write(`PROP=170C,${parseInt(cfg3.fm.agcThreshold)}\n`), 1050)
    // porturi HD tinute minte (FW le pierde la restart) — inainte de TUNE
    const hdPortsCmd = (cfg3.chipType === 4688 || cfg3.chipType === 4689) ? require('./hdservices').initCommand() : null
    if (hdPortsCmd) setTimeout(() => port.write(`${hdPortsCmd}\n`), 1100)
    // reglaje fine FM/HD din setup (blend, high-cut, prag HD) — cipul porneste FM cu implicitele
    {
      const hdOn = (cfg3.chipType === 4688 || cfg3.chipType === 4689) && cfg3.fm?.hd?.enabled === true
      require('./fmtuning').fmTuningCommands(cfg3, hdOn).forEach((c, i) => setTimeout(() => port.write(c + '\n'), 1150 + i * 60))
    }
    const ls = getLastState()
    // Restore frecventa veche — DAR anulabil daca vine un tune explicit (setFmFrequency)
    // inainte sa se declanseze. Asa, selectarea unei statii din UI/Android Auto castiga.
    if (ls.fmFreq) pendingModeRestore = setTimeout(() => { pendingModeRestore = null; port.write(`TUNE=${ls.fmFreq}\n`) }, 1500)
  } else {
    if (state.fmFreq) saveLastState({ fmFreq: state.fmFreq })
    startDab()
  }
  // antenna by mode (setup): the antenna of the new mode, before the tune that follows
  try {
    const cfgA = readConfig()
    if (require('./antenna').byBand(cfgA)) {
      const ant = require('./antenna').inputFor(cfgA, mode)
      setTimeout(() => { if (port && port.isOpen) port.write(`Z=${ant}\n`) }, 250)
      state.antenna = ant
      broadcast({ type: 'antenna', data: ant })
    }
  } catch (e) {}
  state.mode = mode
  saveLastState({ mode }) // persista modul nou (la restart porneste corect)
  broadcast({ type: 'mode', data: mode })
  return true
}

// Pornire DAB (MODE=dab + setari din setup + revenire pe canalul/serviciul salvat)
function startDab() {
  {
    port.write('MODE=dab\n')
    // soft mute / comfort noise DAB din setup (FW porneste DAB cu ele oprite) — inainte de TUNE
    {
      const cfgD = readConfig()
      if (require('./fmtuning').dabAcfValue(cfgD)) setTimeout(() => port.write(require('./fmtuning').dabAcfCmd(cfgD) + '\n'), 300)
    }
    const { resetMuxState, setAwaitingTune, armServiceRestore } = require('./serial')
    resetMuxState()
    armServiceRestore()
    state.service = null
    const ls = getLastState()
    // Restore canal vechi — anulabil daca vine un setTune explicit inainte.
    if (ls.dabTune !== null) pendingModeRestore = setTimeout(() => { pendingModeRestore = null; setAwaitingTune(true); port.write(`TUNE=${ls.dabTune}\n`) }, 500)
  }
}

// Reporneste DAB pe loc (ca o trecere FM -> DAB): unele proprietati (ex. DAB_ACF_ENABLE)
// le ia cipul doar la pornirea modului. Nu in timpul scanarii / EPG / scanarii continue.
function restartDab() {
  if (!port || !port.isOpen || state.mode !== 'dab') return false
  if (state.scanning || state.dabWatch?.running || epgGrabActive()) return false
  try { if (require('./scanner').isScanning()) return false } catch (e) {}
  cancelPendingModeRestore()
  saveLastState({ dabTune: state.tune, ...(state.service != null ? require('./serial').lastServicePatch(state.service) : {}) })
  startDab()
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
  require('./bws').setPort(p)
  require('./jmlsvc').setPort(p)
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
  state.hdDaai = null
  state.hdPsMode = 0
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
  state.fmFreqTs = Date.now()   // gratie dupa tune (bandscan live, marcaj HD)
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

// Serviciul cerut -> indexul lui in lista CURENTA a firmware-ului. Pagina trimite indexul din lista
// salvata (poate fi vechi: lista se sorteaza, serviciile apar pe rand dupa tune) plus SID + nume.
// Ordinea: SID (+ nume, pentru componentele secundare cu acelasi SID) -> nume -> index.
// final=false: daca lista nu are inca SID-ul, raspunde null (se asteapta).
function resolveServiceId(req, final = false) {
  const list = state.servicesList || []
  const sid = req.sid ? String(req.sid).toUpperCase() : null
  if (sid) {
    const bySid = list.filter(s => s.sid && String(s.sid).toUpperCase() === sid)
    const hit = bySid.find(s => req.name && s.name === req.name) || bySid.find(s => s.parent == null) || bySid[0]
    if (hit) return String(hit.id)
    if (!final) return null
  }
  if (req.name) {
    const byName = list.find(s => s.name === req.name)
    if (byName) return String(byName.id)
    if (!final && sid) return null
  }
  return list.some(s => String(s.id) === String(req.id)) || final ? String(req.id) : null
}

function executePendingService(final = true) {
  if (!pendingService) return
  const id = resolveServiceId(pendingService, final)
  if (id === null) return                                    // inca nu e in lista: mai asteptam
  const { ip } = pendingService
  pendingService = null
  if (!/^[0-9A-Fa-f]{1,8}$/.test(String(id))) return
  if (pendingServiceTimer) { clearTimeout(pendingServiceTimer); pendingServiceTimer = null }
  info(`setService (pending executed): ${id} from (${ip})`)
  port.write(`SERVICE=${id}\n`)
  const ch = parseInt(state.tune)
  broadcast({ type: 'activeService', ch, id: String(id), sid: require('./serial').sidOf(id) })
  broadcast(require('./serial').serviceImageMsg(id))   // logo SPI daca exista
  broadcast({ type: 'clearDynamicLabel' })
  state.dynamicLabel = ''
}

function onServicesListReady() {
  // grab pornit pe alt mux (acord facut pe alta cale) -> opreste-l
  if (epgGrabActive() && epgGrabEnsemble && state.ensemble && state.ensemble !== epgGrabEnsemble) doStopEpgGrab('mux changed')
  maybeStartAutoEpg()
  maybeRadioDns()
  broadcast(spiStatusMsg())
  broadcast(require('./bws').statusMsg())
  if (!pendingService) return
  executePendingService(false)          // doar daca serviciul cerut e deja in lista
}
// apelat dupa $SIDS / $SEC: SID-urile au venit -> serviciul cerut se poate gasi dupa SID
function retryPendingService() { if (pendingService) executePendingService(false) }

// Comenzile de pe WebSocket-ul de date. La nivel de modul, ca sa le poata trimite si un plugin
// (pluginCommand), prin exact aceleasi verificari ca o pagina.
function makeDataHandler({ ws, ip, isAdmin: adminAtConnect, isOperator: operatorAtConnect, req, clientId }) {
    // admin / operator: from the session cookies when the connection was opened, or told later by the
    // page with a one-time token (login / logout in the page's Settings panel, see modules/lock.js).
    // An operator (tune password, modules/operator.js) passes the control lock and nothing else.
    let isAdmin = adminAtConnect
    let operatorEpoch = require('./operator').currentEpoch()
    let operatorFlag = !!operatorAtConnect
    // (a changed or removed tune password ends the right of the connections that had it)
    const isOperatorNow = () => operatorFlag && operatorEpoch === require('./operator').currentEpoch()
    const lock = require('./lock')
    const lockRefused = type => {
      ws.send(JSON.stringify({ type: 'controlLock', data: true, refused: type }))
      if (typeof ws.resendFullState === 'function') ws.resendFullState()   // what the page changed on its own goes back
    }
    return raw => {
      touchClient(clientId)
      let msg
      try { msg = JSON.parse(raw) } catch(e) { return }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return
      if (msg.type === 'auth') {
        const role = msg.token ? lock.takeToken(String(msg.token)) : null
        isAdmin = role === 'admin'
        operatorFlag = role === 'operator'
        operatorEpoch = require('./operator').currentEpoch()
        ws.send(JSON.stringify({ type: 'controlLock', data: lock.isLocked() }))
        return
      }
      // ===== CONTROL LOCK =====
      // the admin locked the receiver: visitors listen and watch, they do not change the reception
      if (lock.isLocked() && !isAdmin && !isOperatorNow() && msg.type !== 'setLeds') { lockRefused(msg.type); return }

      if (!port) return   // fara port serial nu exista nimic de comandat

      // ===== BLOCAJ EPG GRAB =====
      // In timpul EPG grab: DOAR setService (pe muxul curent), stopEpgGrab si setLeds sunt permise
      const epgAllowed = ['setService', 'stopEpgGrab', 'setLeds']
      if (epgGrabLocked() && !epgAllowed.includes(msg.type)) {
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
        // a scan whose result never comes (receiver unplugged, port closed) must not block the server
        const scanNo = ++fmBandscanNo
        setTimeout(() => { if (scanNo === fmBandscanNo) endFmBandscan('no result') }, FM_BANDSCAN_MAX_MS)
        // test (din consola browserului):
        //   wsSend({type:'startFmBandscan', settle:150, attune:1})
        //   wsSend({type:'startFmBandscan', start:87900, stop:107900, step:200})
        const settle = parseInt(msg.settle), attune = msg.attune ? 1 : 0
        const hasSettle = Number.isInteger(settle) && settle >= 0 && settle <= 500
        let start = parseInt(msg.start), stop = parseInt(msg.stop), step = parseInt(msg.step)
        let hasRange = Number.isInteger(start) && Number.isInteger(stop) && Number.isInteger(step) &&
                       start >= 76000 && stop <= 108000 && start < stop && step >= 50 && step <= 1000
        // the FM band in 50 kHz steps (the firmware takes the range and the step): a finer graph, the same stations
        if (!hasRange) { start = 87500; stop = 108000; step = 50; hasRange = true }
        if (hasSettle || hasRange) {
          const s = hasSettle ? settle : 10
          info(`FM bandscan: ${start}-${stop}/${step} settle=${s}ms attune=${attune}`)
          port.write(`BANDSCAN=${start},${stop},${step},${s},${attune}\n`)
        } else {
          port.write('BANDSCAN=1\n')
        }
      }

      if (msg.type === 'stopFmSeek') {
        if (fmSeekDirection !== 0) return  // ignora stop cat timp seek hardware e activ — asteapta *TUNE=
        info(`stopFmSeek from (${ip})`)
        stopFmSeek('client')
      }

      // ===== DAB COMMANDS =====
      if (msg.type === 'setService') {
        // doar index / SID (hex); altfel textul ar ajunge direct in comanda SERVICE=
        if (!/^[0-9A-Fa-f]{1,8}$/.test(String(msg.id))) return
        const req = { id: String(msg.id),
                      sid: /^[0-9A-Fa-f]{4,8}$/.test(String(msg.sid || '')) ? String(msg.sid) : null,
                      name: typeof msg.name === 'string' ? msg.name.slice(0, 64) : null }
        const resolved = resolveServiceId(req, false)
        const svcId = resolved !== null ? resolved : req.id
        if (resolved !== null) {
          if (svcId !== req.id) info(`setService: ${req.id} -> ${svcId} (by SID ${req.sid || '-'} / name)`)
          info(`setService: ${svcId} from (${ip})`)
          port.write(`SERVICE=${svcId}\n`)
          const ch = parseInt(state.tune)
          broadcast({ type: 'activeService', ch, id: svcId, sid: require('./serial').sidOf(svcId) })
          broadcast(require('./serial').serviceImageMsg(svcId))   // logo SPI daca exista
          broadcast({ type: 'clearDynamicLabel' })
          state.dynamicLabel = ''
        } else {
          info(`setService: ${svcId} from (${ip}) [pending - not in the list yet]`)
          if (pendingServiceTimer) clearTimeout(pendingServiceTimer)
          pendingService = { ...req, ip }
          // cu SID: asteptam pana apare in lista (max 8 s); fara: ca inainte, 3 s
          pendingServiceTimer = setTimeout(() => {
            info(`setService: ${svcId} from (${ip}) [pending timeout - forced]`)
            executePendingService(true)
          }, req.sid ? 8000 : 3000)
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
        if (epgGrabActive()) doStopEpgGrab('retune')   // grab automat: se pastreaza ce s-a primit complet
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
        if (epgGrabActive()) doStopEpgGrab('scan')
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
        state.leds = !!msg.enabled
        broadcast({ type: 'leds', data: !!msg.enabled })
        if (isAdmin) try {     // vizitatorii schimba doar pana la restart
          const cfgPath = path.join(__dirname, '../config.json')
          const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
          cfg.leds = { enabled: !!msg.enabled }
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

      // Grab manual din pagina dezactivat: descarcarea SPI/EPG e automata (vezi maybeStartAutoEpg).
      // Pentru o descarcare fortata: sterge data/epg-grab-log.json si restart.
      // (codul de mai jos ramane nefolosit pana la curatenie)
      if (msg.type === 'startEpgGrab') {
        info(`startEpgGrab from (${ip}) ignored: manual grab disabled (auto download)`)
        ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'error', msg: 'Manual grab disabled — EPG downloads automatically' }))
        return
      }
      if (msg.type === 'startEpgGrab') {
        if (epgGrabLocked()) {
          ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'locked', ownerIp: epgGrabOwnerIp }))
          return
        }
        // Cooldown 24h per mux — nu lasa pe nimeni sa re-grab-uiasca acelasi ensemble
        const cooldown = checkEpgGrabCooldown(state.ensemble)
        if (cooldown.blocked && !(msg.force && isAdmin)) {
          info(`startEpgGrab BLOCKED for mux ${state.ensemble}: ${cooldown.hoursLeft}h cooldown left`)
          ws.send(JSON.stringify({
            type: 'epgGrabStatus', status: 'cooldown',
            hoursLeft: cooldown.hoursLeft,
            lastGrabTs: cooldown.lastGrab?.ts || null,
            ensembleName: cooldown.lastGrab?.ensembleName || state.ensembleName || ''
          }))
          return
        }
        const epgSvc = findEpgService()
        if (!epgSvc) {
          ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'error', msg: 'No EPG service found' }))
          return
        }
        if (epgGrabActive()) doStopEpgGrab('manual grab requested')   // grab automat in curs -> devine manual
        beginEpgGrab('manual', epgSvc, ws, ip)
        // Inregistreaza in istoric (pentru cooldown)
        recordEpgGrab(state.ensemble, state.ensembleName, epgSvc.id, epgSvc.name)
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
        // antenna by mode (setup): the server chooses, not the page
        if ((ant === 0 || ant === 1) && !require('./antenna').byBand(readConfig())) {
          info(`setAntenna: ${ant} from (${ip})`)
          const other = ant !== state.antenna
          port.write(`Z=${ant}\n`)
          state.antenna = ant
          broadcast({ type: 'antenna', data: ant })
          // FM: the other antenna can bring another station on the same frequency. RDS starts again,
          // as after a change of frequency (a moment later, when the switch has been made)
          if (other && state.mode === 'fm') setTimeout(() => {
            try { require('./rds').rdsClear() } catch (e) {}
            broadcastRdsRaw('RESET-------#\n')
            broadcast({ type: 'fmRdsClear' })
          }, 150)
          try {   // antena aleasa ramane si dupa restart (oricine o schimba)
            const cfgPath = path.join(__dirname, '../config.json')
            const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
            if (cfg.antenna) cfg.antenna.current = ant
            fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))
          } catch(e) {}
        }
      }
    }
}

// Pluginuri (modules/plugins.js): o comanda ca de la o pagina logata in Setup, pe postul principal
let pluginHandler = null
function pluginCommand(msg) {
  if (!msg || typeof msg !== 'object') return false
  if (!pluginHandler) {
    const ws = { send() {}, readyState: 3, plugin: true }
    pluginHandler = makeDataHandler({ ws, ip: 'plugin', isAdmin: true, req: { headers: {}, socket: {}, url: '' }, clientId: null })
  }
  try { pluginHandler(JSON.stringify(msg)); return true } catch (e) { warn(`plugin command ${msg.type}: ${e.message}`); return false }
}
// tot ce pleaca spre pagini ajunge si la pluginuri (starea receptorului, fara cod separat)
let broadcastTap = null
function onBroadcast(fn) { broadcastTap = fn }

function broadcast(msg) {
  if (broadcastTap) { try { broadcastTap(msg) } catch (e) {} }
  const str = JSON.stringify(msg)
  wssData.clients.forEach(ws => {
    if (ws.readyState === ws.OPEN) {
      try { ws.send(str) } catch(e) {}
    }
  })
}

function initWebSocket(server) {
  // maxPayload: implicit in 'ws' e 100 MB -> cateva mesaje mari umplu memoria.
  // Clientii trimit doar comenzi JSON mici; audio/rds nu primesc nimic.
  wssData  = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })
  wssAudio = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  wssRds   = new WebSocketServer({ noServer: true, maxPayload: 1024 })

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
    // Logat in /setup (cookie-ul de sesiune vine si la conexiunea WS): doar atunci
    // schimbarile se salveaza in config.json si se poate forta EPG peste cooldown
    const isAdmin = (() => { try { return require('./setup').isValidSession(req) } catch (e) { return false } })()
    const isOperator = (() => { try { return require('./operator').isValidSession(req) } catch (e) { return false } })()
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

    // Starea completa: la conectare si, din nou, dupa o comanda refuzata de blocare (pagina si aplicatiile
    // isi schimba afisajul inainte de raspuns; asa revin la ce face de fapt receptorul)
    const buildFullState = () => {
    // fara SLS inca: logo-ul SPI al serviciului curent (sau imaginea implicita)
    const noSls = state.slideshow ? null : require('./serial').serviceImageMsg(state.mode === 'dab' ? state.service : null)
    const cfg = readConfig()   // fallback {} daca lipseste config.json (nu mai crapa)
    const fullState = {
      type: 'fullState',
      ...state,
      slideshow:       state.slideshow || noSls.data,
      slideshowMime:   state.slideshow ? (state.slideshowMime || 'image/jpeg') : noSls.mime,
      slideshowSource: state.slideshow ? 'sls' : (noSls.source || (noSls.isDefault ? 'default' : '')),
      slideshowReceived: state.slideshow ? null : (noSls.received || null),
      hasSlideshow:    !!state.slideshow,
      fmBandscan:      state.fmBandscan || null,
      hdStations:      require('./hdservices').stationList(),
      rdsRegion:       cfg.rds?.region || 'rds',   // din config-ul curent (se poate schimba din setup)
      hdRadioEnabled:  cfg.fm?.hd?.enabled === true, // tab-ul HD Radio din "More Info"
      deemph:          getDeemph(),
      serverTz:        (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch (e) { return 'UTC' } })(), // ceasul din header
      uiTheme:         config.ui?.theme || 'cyan',
      uiSkin:          ({ neon: 'classic', clean: 'modern' })[config.ui?.skin] || config.ui?.skin || 'modern',
      serverName:      cfg.server?.name || 'Si468X Webserver',
      build:           APP_VERSION,
      uiLang:          cfg.ui?.lang || "en",
      shortNames:      cfg.shortNames?.enabled === true,
      scanResults:     getScanResultsCompact(),
      antennaEnabled:  cfg.antenna?.enabled === true && !require('./antenna').byBand(cfg),
      antenna:         cfg.antenna?.current || 0,
      antennaNames:    cfg.antenna?.names || ['ANT 1', 'ANT 2'],
      motDebugEnabled: cfg.motDebug?.enabled === true,
      fmEnabled:       cfg.fm?.enabled !== false,
      dabEnabled:      cfg.dab?.enabled !== false,
      location:        cfg.location || { lat: 0, lon: 0 },
      audioCodec:      cfg.audio?.codec === 'aac' ? 'aac' : 'mp3',
      // encodare duala: /stream da ambele formate (butonul REC poate alege)
      audioDual:       cfg.audio?.dualEncode === true,
      audioBitrates:   { mp3: cfg.audio?.mp3Bitrate || cfg.audio?.bitrate || '320k', aac: cfg.audio?.aacBitrate || cfg.audio?.bitrate || '128k' },
      audioBitrate:    (() => { const dc = cfg.audio?.codec === 'aac' ? 'aac' : 'mp3'; return cfg.audio?.[dc + 'Bitrate'] || cfg.audio?.bitrate || (dc === 'aac' ? '128k' : '320k') })(),
      // FM
      mode:      state.mode    || 'dab',
      fmFreq:    state.fmFreq  || null,
      fmSignal:  state.fmSignal|| null,
      controlLock: require('./lock').isLocked(),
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
      hdDaai:    state.hdDaai ?? null,
      hdPsMode:  state.hdPsMode || 0,
      hdCodec:   state.hdCodec,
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
    return fullState
    }
    const fullState = buildFullState()
    let lastResend = 0, resendTimer = null
    ws.resendFullState = () => {
      if (ws.readyState !== ws.OPEN) return
      // at most one a second; a refusal that falls inside that second is answered at its end, not dropped
      const wait = 1000 - (Date.now() - lastResend)
      if (wait > 0) { if (!resendTimer) resendTimer = setTimeout(() => { resendTimer = null; ws.resendFullState() }, wait); return }
      lastResend = Date.now()
      try { ws.send(JSON.stringify(buildFullState())) } catch (e) {}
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
    if (epgGrabLocked()) {
      ws.send(JSON.stringify({ type: 'epgGrabStatus', status: 'grabbing', ownerIp: epgGrabOwnerIp }))
    }
    if (state.mode === 'dab') ws.send(JSON.stringify(spiStatusMsg()))
    if (state.mode === 'dab') try { ws.send(JSON.stringify(require('./serial').jmlStatusMsg())) } catch (e) {}
    if (state.mode === 'dab') try { ws.send(JSON.stringify(require('./bws').statusMsg())) } catch (e) {}
    if (epgGrabActive()) {
      const p = require('./serial').getEpgProgress()
      ws.send(JSON.stringify({ type: 'epgProgress', active: true, done: p.done, total: p.total, kinds: p.kinds }))
    }

    const onMessage = makeDataHandler({ ws, ip, isAdmin, isOperator, req, clientId })
    // o exceptie intr-o comanda nu are voie sa opreasca serverul (orice vizitator poate trimite orice)
    ws.on('message', raw => { try { onMessage(raw) } catch (e) { warn(`WS message error (${ip}): ${e.message}`) } })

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

// The band scan ended without a result: the server and the pages are released
const FM_BANDSCAN_MAX_MS = 180000
let fmBandscanNo = 0
function endFmBandscan(reason) {
  if (!state.fmBandscanning) return
  state.fmBandscanning = false
  warn(`FM bandscan ended without a result (${reason})`)
  broadcast({ type: 'fmBandscanFail' })
}

module.exports = { endFmBandscan, pluginCommand, onBroadcast, resolveServiceId, retryPendingService, onMuxReset, epgBusy: epgGrabActive, initWebSocket, broadcast, setSerialPort, onServicesListReady, onEpgCarouselEnd, listEpgGrabs, resetEpgGrab, spiStatusMsg, findEpgService, maybeStartAutoEpg, maybeRadioDns, stopFmSeek, broadcastRdsRaw, performModeSwitch, restartDab }
require('./bws').setBroadcast(broadcast)
