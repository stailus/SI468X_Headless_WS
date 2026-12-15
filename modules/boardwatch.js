// Watchdog of the Si468x board on the serial port.
//
// Seen in the field: the board kept sending data and audio but no longer took any command
// (firmware, USB receive side), for hours, until the USB link was made again; restarting the
// server did not help. The server could not tell, so nothing was logged.
//
//  - every command is answered by the firmware with a status line ("#0", "#1", "#2"). No status
//    line for a minute -> a harmless "VER=1" is sent; three of those unanswered -> the board is
//    taken as not listening: a warning is logged and the board is asked to restart.
//  - restart request: the port is set to 4680 baud for a moment (a rate nothing else uses). Firmware from 15/12/2026 on
//    restarts on that (it arrives on the USB control path, which still works in this state).
//    Older firmware ignores it: the board stays silent and the next warning says to unplug it.
//  - the port is opened again by itself when it closes (board restarted, cable pulled) or when
//    it was not there at start; the normal start sequence then runs again.
'use strict'

const TICK_MS  = 60 * 1000      // how often the board is checked
const MISSES   = 3              // unanswered checks before the board is taken as not listening
const RETRY_MS = 60 * 60 * 1000 // a failed restart request is repeated this often
const REOPEN_MS = 3000
const RESTART_BAUD = 4680     // the firmware restarts the board when the port is set to this rate

function attach(port, { info, warn, baudRate }) {
  if (!port || typeof port.update !== 'function' || typeof port.open !== 'function') return { onLine() {} }   // not a real serial port

  let lastAck = Date.now(), probeSent = false, misses = 0, dead = false, nextTry = 0, lines = 0
  let reopenTimer = null, reopenLogged = false, askedAt = 0

  // ── the port opens again by itself ──
  function reopen() {
    if (reopenTimer) return
    reopenLogged = false
    reopenTimer = setInterval(() => {
      if (port.isOpen) { clearInterval(reopenTimer); reopenTimer = null; return }
      if (port.opening) return
      if (port.settings) port.settings.baudRate = baudRate   // not the rate of a restart request: the board would restart again
      port.open(err => {
        if (!err) return
        if (!reopenLogged) { reopenLogged = true; warn(`[SERIAL] ${port.path} cannot be opened (${err.message}); trying again every ${REOPEN_MS / 1000} s`) }
      })
    }, REOPEN_MS)
    reopenTimer.unref?.()
  }
  port.on('open', () => { lastAck = Date.now(); probeSent = false; misses = 0; dead = false; if (reopenTimer) { clearInterval(reopenTimer); reopenTimer = null } })
  port.on('close', reopen)
  port.on('error', () => { if (!port.isOpen) reopen() })

  // ── the board is asked to restart ──
  // The port is closed right after the request: a port still held open while the board comes
  // back makes the system give it another name (ttyACM1), and the server would not find it.
  // It opens again by itself (reopen); whether the restart helped shows in the answers after.
  function restartBoard() {
    nextTry = Date.now() + RETRY_MS
    askedAt = Date.now()
    info('[SERIAL] asking the board to restart')
    port.update({ baudRate: RESTART_BAUD }, err => {
      if (err) warn(`[SERIAL] restart request failed (${err.message})`)
      if (port.isOpen) port.close(() => {})
    })
  }

  const timer = setInterval(() => {
    const got = lines; lines = 0
    if (!port.isOpen) { probeSent = false; misses = 0; return }
    if (Date.now() - lastAck < TICK_MS) { probeSent = false; misses = 0; return }
    if (probeSent) misses++
    if (misses >= MISSES) {
      const mins = Math.round((Date.now() - lastAck) / 60000)
      if (!dead) {
        dead = true
        warn(`[SERIAL] the board has not answered any command for ${mins} min${got ? ` (it still sends data: ${got} lines in the last minute)` : ' and sends nothing'}`)
        if (askedAt && Date.now() - askedAt < RETRY_MS) warn('[SERIAL] the restart request did not help (firmware before 15/12/2026?): unplug the board\'s USB cable and plug it back')
      }
      if (Date.now() >= nextTry) { restartBoard(); return }
    }
    try { port.write('VER=1\n'); probeSent = true } catch (e) {}   // also while it does not listen: an answer ends the alarm
  }, TICK_MS)
  timer.unref?.()

  return {
    // every line received from the board
    onLine(line) {
      lines++
      if (line.charCodeAt(0) !== 35 /* # */) return
      lastAck = Date.now(); probeSent = false; misses = 0
      if (dead || askedAt) { dead = false; nextTry = 0; askedAt = 0; info('[SERIAL] the board answers commands again') }
    }
  }
}

module.exports = { attach }
