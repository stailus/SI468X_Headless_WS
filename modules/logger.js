const fs = require('fs')
const path = require('path')

const colors = {
  reset:  '\x1b[0m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m'
}

// Fisierul de log (in cwd-ul proiectului, langa config.json).
// Util cand serverul ruleaza ca serviciu (systemd) si nu ai consola in fata.
const LOG_FILE = path.join(process.cwd(), 'server.log')
const MAX_LOG_BYTES = 5 * 1024 * 1024  // 5 MB; peste asta, roteste (.old)

// ── Buffer in RAM + flush periodic ───────────────────────────────────────────
// Pe Raspberry (card SD), scrierea linie-cu-linie uzeaza cardul (flash wear).
// Acumulam liniile in memorie si le scriem grupat o data la FLUSH_INTERVAL,
// sau mai devreme daca bufferul atinge FLUSH_MAX_LINES.
const FLUSH_INTERVAL_MS = 5 * 60 * 1000 // 5 minute
const FLUSH_MAX_LINES   = 500           // flush si daca s-au strans multe linii
let logBuffer = []

function getTimestamp() {
  const now = new Date()
  const pad = n => n.toString().padStart(2, '0')
  return `[${pad(now.getDate())}/${pad(now.getMonth()+1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}]`
}

// Scrie tot bufferul pe disc dintr-o singura operatie, apoi il goleste.
function flushLog() {
  if (logBuffer.length === 0) return
  const data = logBuffer.join('\n') + '\n'
  logBuffer = []
  try {
    // rotatie: daca fisierul depaseste limita, il mutam in server.log.old
    try {
      const st = fs.statSync(LOG_FILE)
      if (st.size > MAX_LOG_BYTES) fs.renameSync(LOG_FILE, LOG_FILE + '.old')
    } catch (e) { /* fisierul nu exista inca — normal */ }
    fs.appendFileSync(LOG_FILE, data)
  } catch (e) {
    // daca scrierea esueaza, nu blocam serverul (consola ramane sursa principala)
  }
}

// Adauga o linie in buffer; flush imediat doar daca s-au adunat prea multe.
function bufferLine(line) {
  logBuffer.push(line)
  if (logBuffer.length >= FLUSH_MAX_LINES) flushLog()
}

// Flush periodic la fiecare 5 minute. unref() ca timerul sa nu tina procesul viu.
const flushTimer = setInterval(flushLog, FLUSH_INTERVAL_MS)
if (flushTimer.unref) flushTimer.unref()

// La inchiderea procesului, scrie ce-a ramas in buffer (sa nu pierzi ultimele linii).
function flushOnExit() { try { flushLog() } catch (e) {} }
process.on('exit', flushOnExit)
process.on('SIGINT',  () => { flushOnExit(); process.exit(0) })
process.on('SIGTERM', () => { flushOnExit(); process.exit(0) })

function info(msg) {
  const ts = getTimestamp()
  console.log(`${ts} ${colors.green}[INFO]${colors.reset} ${msg}`)
  bufferLine(`${ts} [INFO] ${msg}`)
}
function warn(msg) {
  const ts = getTimestamp()
  console.log(`${ts} ${colors.yellow}[WARN]${colors.reset} ${msg}`)
  bufferLine(`${ts} [WARN] ${msg}`)
}
function error(msg) {
  const ts = getTimestamp()
  console.log(`${ts} ${colors.red}[ERROR]${colors.reset} ${msg}`)
  bufferLine(`${ts} [ERROR] ${msg}`)
}

module.exports = { info, warn, error, getTimestamp, colors, flushLog }
