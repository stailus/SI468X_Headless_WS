const express = require('express')
const http = require('http')
const fs = require('fs')
const path = require('path')

// First run: creeaza config.json din config.example.json daca lipseste
const CONFIG_FILE = path.join(__dirname, 'config.json')
const CONFIG_EXAMPLE = path.join(__dirname, 'config.example.json')
if (!fs.existsSync(CONFIG_FILE) && fs.existsSync(CONFIG_EXAMPLE)) {
  fs.copyFileSync(CONFIG_EXAMPLE, CONFIG_FILE)
  require('./modules/logger').info('config.json created from config.example.json')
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
const { registerHdMaps } = require('./modules/hdmaps')
const security = require('./modules/security')

// Parola veche, in clar, in config.json -> hash (o singura data, la pornire)
try {
  if (security.migratePlaintextPassword(c => fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2))))
    console.log('[INFO] setup password converted to a hash')
} catch (e) { console.log('[WARN] password migration failed: ' + e.message) }

const app = express()
const server = http.createServer(app)

// Proxy de incredere: implicit doar local (cloudflared/Caddy pe aceeasi masina sau LAN);
// altfel X-Forwarded-For trimis de oricine ar putea falsifica IP-ul (vezi security.js)
app.set('trust proxy', security.trustSetting())
app.disable('x-powered-by')
app.use(security.securityHeaders)

// Redirect la first-run daca nu e setata parola
app.use((req, res, next) => {
  if (req.path.startsWith('/setup') || req.path === '/icon.svg') return next()   // iconita si pe first-run
  const cfg = (() => { try { return JSON.parse(fs.readFileSync('./config.json', 'utf8')) } catch(e) { return {} } })()
  if (!security.hasPassword(cfg)) return res.redirect('/setup/first-run')
  next()
})

registerSetup(app)
registerEpg(app)
registerMediaSession(app)
registerFmLogo(app)
registerHdMaps(app)
// plugins: plugins/<name>/ (not in git; see plugins/README.md)
const plugins = require('./modules/plugins')
plugins.load(app, express)

// ── PWA / iconita (inainte erau 404 in consola) ──
// manifest generat din config (numele serverului apare la "Add to home screen")
app.get('/manifest.json', (req, res) => {
  let name = 'Si468X Webserver'
  try { name = String(JSON.parse(fs.readFileSync('./config.json', 'utf8')).server?.name || '').trim() || name } catch (e) {}
  res.type('application/manifest+json').send(JSON.stringify({
    name, short_name: name.length > 12 ? name.split(/\s+/)[0].slice(0, 12) : name,
    start_url: '/', display: 'standalone', background_color: '#0b1118', theme_color: '#00d2ff',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  }))
})
app.get('/favicon.ico', (req, res) => res.redirect(301, '/icon.svg'))
// pagina principala cu numele serverului deja in <title> si in titlul pentru iPhone
// ("Add to Home Screen" il citeste din HTML, inainte sa ruleze JavaScript-ul)
// Skin-uri UI: fisierele din public/css/skins; numele din comentariul "@skin-name:" din antet
function listSkins() {
  const dir = path.join(__dirname, 'public', 'css', 'skins')
  let files = []
  try { files = fs.readdirSync(dir).filter(f => /^[a-z0-9_-]+\.css$/.test(f)) } catch (e) {}
  return files.map(f => {
    const id = f.replace(/\.css$/, '')
    let name = id
    try { const m = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 400).match(/@skin-name:\s*([^\n*]+)/); if (m) name = m[1].trim() } catch (e) {}
    return { id, name }
  }).sort((a, b) => (a.id === 'modern' ? -1 : b.id === 'modern' ? 1 : a.name.localeCompare(b.name)))
}
// skin-uri redenumite (nov 2026): config-urile / browserele cu numele vechi merg mai departe
const SKIN_RENAMED = { neon: 'classic', clean: 'modern' }
app.get('/skins.json', (req, res) => res.set('Cache-Control', 'no-cache').json(listSkins()))

app.get(['/', '/index.html'], (req, res, next) => {
  let html
  try { html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8') } catch (e) { return next() }
  let name = '', skin = 'modern'   // implicit la o instalare noua (config fara ui.skin)
  try {
    const c = JSON.parse(fs.readFileSync('./config.json', 'utf8'))
    name = String(c.server?.name || '').trim()
    const cs = SKIN_RENAMED[c.ui?.skin] || c.ui?.skin
    if (cs && listSkins().some(s => s.id === cs)) skin = cs
  } catch (e) {}
  // skin-ul implicit al serverului (fiecare browser il poate schimba local din paleta)
  html = html.replace('<html data-skin="modern">', `<html data-skin="${skin}" data-server-skin="${skin}">`)
  if (name) {
    const esc = name.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
    html = html.replace('<title>Si468X Webserver</title>', `<title>${esc}</title>`)
               .replace('<meta name="apple-mobile-web-app-title" content="DAB Radio">', `<meta name="apple-mobile-web-app-title" content="${esc}">`)
  }
  html = plugins.inject(html)
  res.set('Cache-Control', 'no-cache').type('html').send(html)
})

app.use(express.static('public', {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache')
    }
  }
}))
app.use('/epg/logos', express.static('./data/epg/logos'))

// Harta SID -> logo 32x32 (logo-urile SPI descarcate), pentru lista de servicii DAB din pagina
app.get('/spi/logos.json', (req, res) => {
  const out = {}
  // ?size=128 (aplicatia Android / Android Auto): logo-ul cel mai potrivit pentru o iconita mare,
  // 128x128 (extra/) > 320x240 > 32x32, cu ?v=<data fisierului> ca aplicatia sa stie cand s-a schimbat
  if (req.query.size === '128') {
    const pref = { '128x128': 3, '320x240': 2, '32x32': 1 }
    const best = {}
    for (const [dir, url] of [['./data/epg/logos', '/epg/logos/'], ['./data/epg/logos/extra', '/epg/logos/extra/']]) {
      let files = []
      try { files = fs.readdirSync(dir) } catch (e) {}
      for (const f of files) {
        const m = f.match(/^[0-9a-f]+_([0-9a-f]+)_(\d+x\d+)\.png$/i)
        if (!m || !pref[m[2]]) continue
        const sid = m[1].toUpperCase()
        if (best[sid] && best[sid].p >= pref[m[2]]) continue
        let v = 0
        try { v = Math.floor(fs.statSync(dir + '/' + f).mtimeMs) } catch (e) {}
        best[sid] = { p: pref[m[2]], u: url + f + '?v=' + v }
      }
    }
    for (const [sid, b] of Object.entries(best)) out[sid] = b.u
    res.setHeader('Cache-Control', 'no-cache')
    return res.json(out)
  }
  try {
    for (const f of fs.readdirSync('./data/epg/logos')) {
      const m = f.match(/^[0-9a-f]+_([0-9a-f]+)_32x32\.png$/i)
      if (m) out[m[1].toUpperCase()] = '/epg/logos/' + f
    }
  } catch (e) {}
  res.setHeader('Cache-Control', 'no-cache')
  res.json(out)
})

// BWS (Broadcast Website): site-urile descarcate din eter, fara scripturi
app.use('/bws', (req, res, next) => {
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; script-src 'none'; object-src 'none'")
  res.setHeader('Cache-Control', 'no-cache')
  next()
}, express.static('./data/bws', { index: false, dotfiles: 'deny' }))

// Journaline (stiri text din X-PAD): toate obiectele unui serviciu, dupa SID
app.get('/jml/:sid.json', (req, res) => {
  if (!/^[0-9a-f]{1,8}$/i.test(req.params.sid)) return res.status(400).json({})
  res.setHeader('Cache-Control', 'no-cache')
  res.json(require('./modules/journaline').dump(req.params.sid))
})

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
  info(`Server running on http://localhost:${PORT}`)
})
