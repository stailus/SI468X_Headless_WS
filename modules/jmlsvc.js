// jmlsvc.js — Journaline ca serviciu de date al muxului (packet mode, UA 0x44A, ex. hr journaline
// pe 7B, in acelasi sub-canal cu hr EPG si hr TPEG). Pornit cu EPGSTART=<index>; firmware-ul trimite
// pachetele ca $JML=<SId>,... (ca la X-PAD), decodate in journaline.js.
//
// Firmware-ul tine un singur serviciu de date pornit, deci ordinea e: SPI, apoi BWS, apoi JML.
// JML porneste automat cand pe muxul curent nu ruleaza (si nu urmeaza) SPI / BWS si ramane pornit
// cat stam pe mux. SPI / BWS il opresc (yieldSlot) inainte de EPGSTART; dupa ei JML reporneste.
'use strict'
const { state } = require('./state')
const { info } = require('./logger')

const START_DELAY_MS = 15000   // dupa acord: lasam intai SPI / BWS sa porneasca (timerele lor: 5-6 s)
const IDLE_MS = 10000          // dupa SPI / BWS: pauza (intre SPI si BWS sunt ~6 s)
const TICK_MS = 3000

let port = null
let timer = null
let running = null             // { key, sid, name } serviciul JML pornit in firmware
let seenKey = null, seenAt = 0 // muxul curent (tune|ensemble) si de cand
let lastBusy = 0               // ultima data cand SPI / BWS foloseau calea

function setPort(p) {
  port = p
  if (!timer) timer = setInterval(tick, TICK_MS)
}

function findService() {
  return (state.servicesList || []).find(s => String(s.type) === '3' && s.sid &&
    Array.isArray(s.ua) && s.ua.includes('44A')) || null
}

function tick() {
  if (!port || !port.isOpen) { running = null; return }
  if (state.mode !== 'dab' || state.scanning || !state.ensemble) { running = null; seenKey = null; return }
  const key = `${state.tune}|${state.ensemble}`
  if (seenKey !== key) { seenKey = key; seenAt = Date.now(); running = null }   // acord nou: firmware-ul a oprit serviciul
  if (running) return
  const ws = require('./websocket'), bws = require('./bws')
  if ((ws.epgBusy && ws.epgBusy()) || bws.active()) { lastBusy = Date.now(); return }
  const now = Date.now()
  if (now - seenAt < START_DELAY_MS || now - lastBusy < IDLE_MS) return
  const svc = findService()
  if (!svc) return
  const idx = state.servicesList.indexOf(svc)
  if (idx < 0) return
  port.write(`EPGSTART=${idx}\n`)
  running = { key, sid: svc.sid, name: svc.name }
  info(`JML: data service started — ${svc.name} (SID ${svc.sid}) idx=${idx} mux ${state.ensemble}`)
}

// SPI / BWS vor calea din firmware: oprim JML (reporneste dupa ei)
function yieldSlot() {
  lastBusy = Date.now()
  if (!running) return
  if (port && port.isOpen) port.write('EPGSTOP=0\n')
  info(`JML: data service paused for SPI/BWS — ${running.name}`)
  running = null
}

function active() { return !!running }

module.exports = { setPort, yieldSlot, active }
