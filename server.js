const express = require('express')
const http = require('http')
const fs = require('fs')
const path = require('path')

// First run: creeaza config.json din config.example.json daca lipseste
const CONFIG_FILE = path.join(__dirname, 'config.json')
const CONFIG_EXAMPLE = path.join(__dirname, 'config.example.json')
if (!fs.existsSync(CONFIG_FILE) && fs.existsSync(CONFIG_EXAMPLE)) {
  fs.copyFileSync(CONFIG_EXAMPLE, CONFIG_FILE)
  console.log('[INFO] config.json created from config.example.json')
}

const CONFIG_DEFAULTS = { serial: {}, audio: {}, server: {}, scan: {}, leds: {}, antenna: {}, motDebug: {}, dab: {}, fm: { hd: {}, seek: {} }, rds: {}, ui: {}, location: {}, auth: {}, lastState: {} }
const config = (() => { try { return require('./config.json') } catch(e) { return CONFIG_DEFAULTS } })()
const { registerSetup } = require('./modules/setup')
const registerStream = require('./modules/stream')
const { initWebSocket } = require('./modules/websocket')
const { initSerial } = require('./modules/serial')
const { startAudio } = require('./modules/audio')
const { info, warn } = require('./modules/logger')
const { registerEpg } = require('./modules/epg')
const { registerMediaSession } = require('./modules/mediasession')
const { registerFmLogo } = require('./modules/fmlogo')

const app = express()
const server = http.createServer(app)

// Redirect la first-run daca nu e setata parola
app.set('trust proxy', true)
app.use((req, res, next) => {
  if (req.path.startsWith('/setup')) return next()
  const cfg = (() => { try { return JSON.parse(fs.readFileSync('./config.json', 'utf8')) } catch(e) { return {} } })()
  if (!cfg.auth?.password) return res.redirect('/setup/first-run')
  next()
})

registerSetup(app)
registerEpg(app)
registerMediaSession(app)
registerFmLogo(app)
app.use(express.static('public', {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache')
    }
  }
}))
app.use('/epg/logos', express.static('./data/epg/logos'))

// Lookup logo dupa SID - returneaza URL-ul logo-ului 32x32
app.get('/epg/logo/:sid', (req, res) => {
  const sid = req.params.sid.toLowerCase().replace(/^0x/, '')
  const logoDir = './data/epg/logos'
  try {
    const files = fs.readdirSync(logoDir)
    // Cauta _SID_32x32.png sau _SID_32x32.png in extra/
    const match = files.find(f => f.toLowerCase().includes(`_${sid}_32x32`))
    if (match) return res.json({ url: `/epg/logos/${match}` })
    // Cauta in extra/
    const extraFiles = fs.readdirSync(logoDir + '/extra').catch?.() || (() => { try { return fs.readdirSync(logoDir + '/extra') } catch(e) { return [] } })()
    const matchExtra = extraFiles.find(f => f.toLowerCase().includes(`_${sid}_128x128`))
    if (matchExtra) return res.json({ url: `/epg/logos/extra/${matchExtra}` })
    res.json({ url: null })
  } catch(e) { res.json({ url: null }) }
})

initWebSocket(server)
initSerial()
startAudio()
registerStream(app)


const PORT = config.server?.port || 3000
server.listen(PORT, () => {
  info(`[INFO] Server running on http://localhost:${PORT}`)
})
