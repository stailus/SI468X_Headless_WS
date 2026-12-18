const express = require('express')
const { SerialPort } = require('serialport')
const { exec } = require('child_process')
const fs = require('fs')
const path = require('path')

// Calea catre ffmpeg: ffmpeg-static daca e instalat, altfel 'ffmpeg' din PATH.
// Folosit pentru enumerarea placilor de sunet pe Windows (dshow).
let FFMPEG_BIN = 'ffmpeg'
try {
  const ffStatic = require('ffmpeg-static')
  if (ffStatic && typeof ffStatic === 'string') FFMPEG_BIN = ffStatic
} catch (e) {}

const crypto = require('crypto')
const { getClientSnapshot } = require('./clients')
const security = require('./security')

const CONFIG_PATH = path.join(__dirname, '../config.json')

const APP_VERSION = require('../package.json').version
const APP_BUILD_DATE = require('../package.json').buildDate || ''
const REPO_URL = 'https://github.com/stailus/SI468X_Headless_WS'
const FOOTER_HTML = `<span>Created by stailus &amp; antonioag95</span>
  <a class="gh-link" href="${REPO_URL}" target="_blank" rel="noopener" title="GitHub — SI468X_Headless_WS" aria-label="GitHub repository">
    <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.18-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.54 1.1.21 1.92.18 2.12.51.56.82 1.27.82 2.15 0 3.06-1.86 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.012 8.012 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>
  </a>
  <span>Build v${APP_VERSION}${APP_BUILD_DATE ? ' [' + APP_BUILD_DATE + ']' : ''}</span>`

function broadcast(msg) {
  try { require('./websocket').broadcast(msg) } catch(e) {}
}

// ===== AUTH =====
const activeSessions = new Map()
const SESSION_TTL = 4 * 60 * 60 * 1000 // 4 ore

function generateToken() {
  return crypto.randomBytes(32).toString('hex')
}

function isValidSession(req) {
  const cookie = req.headers.cookie || ''
  const match = cookie.match(/setup_session=([a-f0-9]+)/)
  if (!match) return false
  const token = match[1]
  const ts = activeSessions.get(token)
  if (!ts) return false
  if (Date.now() - ts > SESSION_TTL) { activeSessions.delete(token); return false }
  activeSessions.set(token, Date.now())
  return true
}

// Numele serverului din config (escapat) pentru titlul paginilor de setup / login
function srvNameHtml() {
  const n = String(readConfig().server?.name || '').trim() || 'Si468X Webserver'
  return n.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

function requireAuth(req, res, next) {
  const cfg = readConfig()
  if (!security.hasPassword(cfg)) return res.redirect('/setup/first-run')
  if (!isValidSession(req)) {
    // dupa login revenim pe pagina ceruta (ex. /setup/dabscan din perdeaua de pe pagina principala)
    const back = req.method === 'GET' && req.originalUrl !== '/setup' ? safeNext(req.originalUrl) : ''
    return res.redirect('/setup/login' + (back ? '?next=' + encodeURIComponent(back) : ''))
  }
  next()
}

// Doar pagini din /setup (fara redirect catre alte site-uri)
function safeNext(u) {
  u = String(u || '')
  return /^\/setup(\/[A-Za-z0-9_\-\/.]*)?(\?[^#]*)?$/.test(u) && !u.startsWith('/setup/login') && !u.includes('//') && !u.includes('..') ? u : ''
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
  } catch(e) {
    return {}
  }
}

function saveConfig(newConfig) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(newConfig, null, 2))
}

async function getSerialPorts() {
  try {
    const ports = await SerialPort.list()
    return ports.map(p => ({
      path: p.path,
      manufacturer: p.manufacturer || '',
      productName: p.friendlyName || p.productName || '',
      pnpId: p.pnpId || '',
      vendorId: p.vendorId || '',
      productId: p.productId || ''
    }))
  } catch(e) {
    return []
  }
}
	function getAudioDevices() {
	  return new Promise((resolve) => {
		if (process.platform === 'win32') {
		  // Windows - ffmpeg dshow enumeration
		  const { spawn } = require('child_process')
		  const ffmpeg = spawn(FFMPEG_BIN, ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { windowsHide: true })
		  let output = ''
		  ffmpeg.stderr.on('data', d => output += d.toString())
        	ffmpeg.on('close', () => {
			const devices = []
			const lines = output.split('\n')
			for (const line of lines) {
			const match = line.match(/"([^"]+)"\s+\(audio\)/)
		if (match) {
		  devices.push({ id: match[1], name: match[1] })
		}
	  }
	  resolve(devices)
	})
    } else if (process.platform === 'darwin') {
      // macOS - sox coreaudio enumeration
      // Format output: sox INFO coreaudio: Found Audio Device "Nume"
      // Pe macOS sox foloseste NUMELE device-ului ca identificator (nu index).
      const { exec } = require('child_process')
      exec('sox -V6 -n -t coreaudio dummy 2>&1', (err, stdout, stderr) => {
        const output = (stdout || '') + (stderr || '')
        const devices = []
        const seen = new Set()
        const lines = output.split('\n')
        for (const line of lines) {
          const match = line.match(/Found Audio Device "([^"]+)"/)
          if (match) {
            const name = match[1]
            // doar intrari: excludem device-urile de Output
            if (/output/i.test(name)) continue
            if (seen.has(name)) continue
            seen.add(name)
            // id/name = numele real (folosit de sox la captura, nu-l schimbam).
            // label = text afisat mai descriptiv (Line In) doar pe macOS.
            devices.push({ id: name, name: name, label: name + ' (Line In)' })
          }
        }
        resolve(devices)
      })
    } else {
      // Linux - arecord
    exec('arecord -l 2>/dev/null', (err, stdout) => {
	  if (err) return resolve([])
	  const devices = []
	  const lines = stdout.split('\n')
	  for (const line of lines) {
		const match = line.match(/^card \d+:\s+(\S+)\s+\[([^\]]+)\].*device (\d+):[^\[]+\[([^\]]+)\]/)
		if (match) {
		  const cardId = match[1]      // ex: sndrpihifiberry
		  const cardName = match[2]    // ex: sndrpihifiberry
		  const deviceNum = match[3]
		  const deviceName = match[4]
		  devices.push({
			id: `plughw:${cardId}`,
			idPlug: `plughw:${cardId}`,
			name: `${cardName} - ${deviceName} (plughw:${cardId})`
		  })
		}
	  }
	  resolve(devices)
	})
    }
  })
}

const setupHTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>__SRV_NAME__ — Setup</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script src="/js/themes.js"></script>
  <script src="/js/i18n.js"></script>
  <script>
    // the colour theme of the server (Setup -> UI Theme) when this browser has not chosen one of its own,
    // as on the main page; themes.js above has already applied the browser's own, if any
    (function () { var t = null; try { t = localStorage.getItem('ui_theme') } catch (e) {}
      if (!(t && THEMES[t])) applyThemeVarsOnly('__UI_THEME__') })()
  </script>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700&family=Syne:wght@400;600;800&display=swap');

    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg: #080e14;
      --surface: #0d1821;
      --surface2: #111c27;
      --border: #1a2d42;
      --accent: #00d2ff;
      --accent2: #0077aa;
      --text: #c8dce8;
      --muted: #4a6478;
      --success: #00e676;
      --error: #ff5252;
      --warn: #ffab40;
    }

    .toggle-wrap { display:flex; align-items:center; gap:12px; }
    .toggle-wrap span { font-size:13px; color:var(--text); }
    .toggle { position:relative; width:48px; height:26px; flex-shrink:0; }
    .toggle input { opacity:0; width:0; height:0; }
    .toggle-slider { position:absolute; cursor:pointer; top:0; left:0; right:0; bottom:0; background:var(--border); border-radius:26px; transition:.3s; }
    .toggle-slider:before { position:absolute; content:""; height:18px; width:18px; left:4px; bottom:4px; background:var(--muted); border-radius:50%; transition:.3s; }
    .toggle input:checked + .toggle-slider {  }
    .toggle input:checked + .toggle-slider:before { transform:translateX(22px); background:var(--accent); }

    body {
      background: var(--bg);
      color: var(--text);
      font-family: 'JetBrains Mono', monospace;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 40px 20px;
      padding-left: max(20px, env(safe-area-inset-left));
      padding-right: max(20px, env(safe-area-inset-right));
      -webkit-font-smoothing: antialiased;
      overflow-x: hidden;
    }

    body::before {
      content: '';
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: 
        radial-gradient(ellipse 600px 400px at 20% 10%, rgba(0,120,180,0.07) 0%, transparent 70%),
        radial-gradient(ellipse 400px 300px at 80% 80%, rgba(0,210,255,0.05) 0%, transparent 70%);
      pointer-events: none;
      z-index: 0;
    }

    .wrap {
      position: relative;
      z-index: 1;
      width: 100%;
      max-width: 1100px;
    }
    .cards-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-bottom: 16px;
    }
    .card-full {
      grid-column: 1 / -1;
    }
    @media (max-width: 700px) {
      .cards-grid { grid-template-columns: 1fr; }
    }

    header {
      margin-bottom: 40px;
      border-left: 3px solid var(--accent);
      padding-left: 16px;
    }

    header h1 {
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      font-size: 26px;
      font-weight: 700;
      color: #fff;
      letter-spacing: 0;
    }

    header h1 span { color: var(--accent); }

    header p {
      color: var(--muted);
      font-size: 12px;
      margin-top: 6px;
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 24px;
      margin-bottom: 20px;
      min-width: 0;
    }

    .cards-grid .card { margin-bottom: 0; }

    .card-title {
      font-family: 'Syne', sans-serif;
      font-size: 13px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 2px;
      color: var(--accent);
      margin-bottom: 18px;
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .card-title::after {
      content: '';
      flex: 1;
      height: 1px;
      background: var(--border);
    }

    label {
      display: block;
      font-size: 11px;
      color: var(--muted);
      margin-bottom: 6px;
      text-transform: uppercase;
      letter-spacing: 1px;
    }

    select, input {
      width: 100%;
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 6px;
      color: var(--text);
      font-family: 'JetBrains Mono', monospace;
      font-size: 13px;
      padding: 10px 14px;
      outline: none;
      transition: border-color 0.2s;
      margin-bottom: 16px;
      appearance: none;
      -webkit-appearance: none;
      min-height: 44px;
    }

    select {
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'%3E%3Cpath fill='%234a6478' d='M1 1l5 5 5-5'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 14px center;
      padding-right: 36px;
    }

    select:focus, input:focus {
    }

    .row2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }

    .features-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 20px;
      align-items: start;
    }

    .feature-stack {
      min-width: 0;
    }

    .ant-name-grid {
      display: flex;
      gap: 8px;
    }

    .ant-name-grid > div {
      flex: 1;
      min-width: 0;
    }

    .btn {
      background: var(--accent);
      color: #080e14;
      border: none;
      border-radius: 6px;
      padding: 12px 28px;
      font-family: 'Syne', sans-serif;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 1px;
      text-transform: uppercase;
      cursor: pointer;
      transition: opacity 0.2s, transform 0.1s;
      width: 100%;
      margin-top: 8px;
    }

    .feature-sep {
      margin: 18px 0 12px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
      font-size: 10px;
      letter-spacing: 1.5px;
      text-transform: uppercase;
      color: var(--muted);
    }

    .btn:hover { opacity: 0.85; }
    .btn:active { transform: scale(0.98); }
    .btn:disabled { opacity: 0.4; cursor: not-allowed; }

    .tunepw-row { display: flex; gap: 10px; align-items: stretch; flex-wrap: wrap; }
    .tunepw-row input { flex: 1 1 260px; min-width: 0; margin: 0; }
    .tunepw-row .btn { flex: 0 0 110px; width: 110px; margin: 0; padding: 8px 0; text-align: center; }
    .btn-secondary {
      background: transparent;
      border: 1px solid var(--border);
      color: var(--text);
      margin-top: 0;
      width: auto;
      padding: 8px 16px;
      font-size: 11px;
      min-height: 38px;
    }

    .btn-danger {
      background: transparent;
      border: 1px solid rgba(255,171,64,0.45);
      color: var(--warn);
    }

    .action-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 12px;
      align-items: center;
    }

    .current-config {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 14px;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 16px;
      line-height: 1.75;
      overflow-wrap: anywhere;
    }

    .current-config span { color: var(--accent); }

    .toast {
      position: fixed;
      bottom: max(30px, env(safe-area-inset-bottom));
      right: max(30px, env(safe-area-inset-right));
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px 20px;
      font-size: 13px;
      display: none;
      align-items: center;
      gap: 10px;
      z-index: 100;
      box-shadow: 0 8px 32px rgba(0,0,0,0.4);
    }

    .toast.show { display: flex; }
    .toast.success { border-color: var(--success); color: var(--success); }
    .toast.error { border-color: var(--error); color: var(--error); }

    .refresh-btn {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }

    .badge {
      display: inline-block;
      background: rgba(0,210,255,0.1);
      border: 1px solid rgba(0,210,255,0.2);
      color: var(--accent);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 10px;
      letter-spacing: 1px;
    }

    .current-val {
      font-size: 11px;
      color: var(--muted);
      margin-top: -12px;
      margin-bottom: 16px;
    }

    .current-val span { color: var(--accent); }

    .client-toolbar {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }

    .client-status {
      font-size: 11px;
      color: var(--muted);
    }

    .client-list {
      display: grid;
      gap: 10px;
    }

    .client-empty {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface2);
      color: var(--muted);
      font-size: 12px;
      padding: 14px;
    }

    .client-row {
      display: grid;
      grid-template-columns: minmax(140px, 1.1fr) minmax(120px, 1fr) auto;
      gap: 14px;
      align-items: center;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface2);
      padding: 12px 14px;
      min-width: 0;
    }

    .client-ip {
      color: #fff;
      font-weight: 700;
      font-size: 13px;
      overflow-wrap: anywhere;
    }

    .client-location {
      color: var(--muted);
      font-size: 11px;
      margin-top: 4px;
      overflow-wrap: anywhere;
    }

    .client-meta {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .client-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: 1px solid rgba(0,210,255,0.2);
      background: rgba(0,210,255,0.08);
      color: var(--accent);
      border-radius: 4px;
      padding: 3px 7px;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: .6px;
    }

    .client-pill.audio {
      border-color: rgba(0,230,118,0.25);
      background: rgba(0,230,118,0.08);
      color: var(--success);
    }

    .client-pill.stream {
      border-color: rgba(255,171,64,0.25);
      background: rgba(255,171,64,0.08);
      color: var(--warn);
    }

    .client-time {
      color: var(--muted);
      font-size: 11px;
      text-align: right;
      white-space: nowrap;
    }

    .setup-footer {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      margin-top: 28px;
      font-size: 11px;
      color: var(--muted);
      letter-spacing: 0.5px;
      flex-wrap: wrap;
    }

    .setup-footer .gh-link {
      display: inline-flex;
      align-items: center;
      color: var(--muted);
      transition: color 0.2s;
    }

    .setup-footer .gh-link:hover { color: var(--accent); }

    @media (max-width: 700px) {
      body {
        align-items: stretch;
        padding: 18px 12px 28px;
        padding-left: max(12px, env(safe-area-inset-left));
        padding-right: max(12px, env(safe-area-inset-right));
        padding-bottom: max(28px, env(safe-area-inset-bottom));
      }

      .wrap { max-width: none; }

      header {
        margin-bottom: 18px;
        padding-left: 12px;
      }

      header h1 {
        font-size: 23px;
        letter-spacing: 0;
      }

      header p {
        font-size: 11px;
        line-height: 1.45;
      }

      .card {
        padding: 16px;
        border-radius: 7px;
        margin-bottom: 14px;
      }

      .card-title {
        font-size: 12px;
        letter-spacing: 1.4px;
        margin-bottom: 14px;
      }

      .card-title::after { min-width: 24px; }

      .row2,
      .features-grid {
        grid-template-columns: 1fr;
        gap: 12px;
      }

      .ant-name-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
      }

      .toggle-wrap {
        min-height: 44px;
        align-items: center;
      }

      .toggle-wrap span {
        line-height: 1.3;
      }

      .refresh-btn {
        display: grid;
        grid-template-columns: auto 1fr;
        align-items: center;
      }

      .refresh-btn .btn-secondary {
        width: auto;
        min-width: 118px;
      }

      .current-config {
        font-size: 11px;
        padding: 12px;
        margin-bottom: 0;
      }

      .client-toolbar {
        display: grid;
        grid-template-columns: auto 1fr;
      }

      .client-toolbar .btn-secondary {
        width: auto;
        min-width: 118px;
      }

      .client-row { grid-template-columns: 1fr; gap: 10px; }
      .client-time { text-align: left; }

      .toast {
        left: 12px;
        right: 12px;
        bottom: max(14px, env(safe-area-inset-bottom));
        justify-content: center;
      }

      .action-row {
        grid-template-columns: 1fr;
      }
    }

    @media (max-width: 380px) {
      body {
        padding-left: 10px;
        padding-right: 10px;
      }

      .card { padding: 14px; }

      .ant-name-grid {
        grid-template-columns: 1fr;
      }

      .refresh-btn,
      .client-toolbar {
        grid-template-columns: 1fr;
      }

      .refresh-btn .btn-secondary,
      .client-toolbar .btn-secondary {
        width: 100%;
      }
    }
    /* until the saved settings are in the page (like the main page's Connecting…) */
    #setupBoot { position:fixed; inset:0; z-index:100000; background:var(--bg); display:flex; flex-direction:column;
      align-items:center; justify-content:center; gap:14px; transition:opacity .35s ease; }
    #setupBoot.hide { opacity:0; pointer-events:none; }
    #setupBoot img { width:72px; height:72px; opacity:.9; }
    #setupBoot div { font-size:13px; letter-spacing:.8px; color:var(--accent); animation:setupPulse 1.4s ease-in-out infinite; }
    @keyframes setupPulse { 0%,100% { opacity:.35 } 50% { opacity:1 } }
  </style>
</head>
<body>
<div id="setupBoot"><img src="/icon.svg" alt=""><div>Loading…</div></div>
<div class="wrap">
  <header>
    <h1 id="setupH1">__SRV_NAME__ <span>Setup</span></h1>
    <p id="setupSubtitle">Configure serial port and audio device — saved to config.json</p>
  </header>

  <div class="card card-full">
    <div class="card-title">Current Config</div>
    <div class="current-config" id="currentConfig">Loading...</div>
  </div>

  <div class="cards-grid">
    <div class="card">
      <div class="card-title">Serial Port / HTTP Port</div>
      <div class="refresh-btn">
        <button class="btn btn-secondary" onclick="loadPorts()">↻ Refresh</button>
        <span id="portsStatus" style="font-size:11px; color:var(--muted); margin-left:8px;"></span>
      </div>
      <label>Serial Port</label>
      <select id="serialPort"></select>
      <div class="current-val">Current: <span id="currentPort">-</span></div>
      <label>Server Name</label>
      <input type="text" id="serverName" value="Si468X Webserver" maxlength="40" placeholder="e.g. My DAB Receiver">
      <div class="current-val">Shown top-left in the UI</div>
      <label style="margin-top:8px;">HTTP Port</label>
      <input type="number" id="serverPort" value="3000">
    </div>

    <div class="card">
      <div class="card-title" data-i18n="audio_device">Audio Device</div>
      <div class="refresh-btn">
        <button class="btn btn-secondary" onclick="loadAudio()">↻ Refresh</button>
        <span id="audioStatus" style="font-size:11px; color:var(--muted); margin-left:8px;"></span>
      </div>
      <label data-i18n="select_device">Select Device</label>
      <select id="audioDevice"></select>
      <div class="current-val">Current: <span id="currentAudio">-</span></div>
      <div class="row2">
        <div>
          <label data-i18n="sample_rate">Sample Rate</label>
          <input type="number" id="sampleRate" value="48000">
        </div>
        <div>
          <label data-i18n="channels">Channels</label>
          <input type="number" id="channels" value="2" min="1" max="2">
        </div>
      </div>
      <div class="row2">
        <div>
          <label data-i18n="mp3_bitrate">MP3 Bitrate</label>
          <input type="text" id="bitrateMp3" value="320k">
        </div>
        <div>
          <label data-i18n="aac_bitrate">AAC Bitrate</label>
          <input type="text" id="bitrateAac" value="128k">
        </div>
      </div>
      <label data-i18n="default_codec">Default Codec</label>
      <select id="audioCodec">
        <option value="mp3" data-i18n="codec_mp3">MP3 (3LAS)</option>
        <option value="aac" data-i18n="codec_aac">AAC (MSE)</option>
      </select>
      <div class="toggle-wrap" style="margin-top:12px;">
        <label class="toggle">
          <input type="checkbox" id="dualEncode">
          <span class="toggle-slider"></span>
        </label>
        <span data-i18n="dual_encode">Dual encode (MP3 + AAC simultaneously)</span>
      </div>
      <p style="font-size:11px; color:var(--muted); margin-top:8px;" data-i18n="dual_encode_hint">Enable dual encode to maintain compatibility with legacy browsers that cannot play the default codec. The default codec applies immediately to new connections. Toggling dual encode requires a server restart.</p>
    </div>

    <div class="card card-full">
      <div class="card-title">Features</div>
      <div class="features-grid">
        <!-- stanga: general + comutator antena -->
        <div class="feature-stack">
          <div class="toggle-wrap" style="margin-bottom:20px;">
            <label class="toggle">
              <input type="checkbox" id="ledsEnabled">
              <span class="toggle-slider"></span>
            </label>
            <span>LED indicators</span>
          </div>
          <div class="toggle-wrap" style="margin-bottom:12px;">
            <label class="toggle">
              <input type="checkbox" id="antennaEnabled">
              <span class="toggle-slider"></span>
            </label>
            <span>Antenna switch</span>
          </div>
          <div class="ant-name-grid">
            <div>
              <label>ANT 1</label>
              <input type="text" id="antName0" value="ANT 1" maxlength="16">
            </div>
            <div>
              <label>ANT 2</label>
              <input type="text" id="antName1" value="ANT 2" maxlength="16">
            </div>
          </div>
          <div class="toggle-wrap" id="antBandWrap" style="margin:12px 0 8px;" title="Each mode on its own antenna: the server switches the antenna with the mode and the selector in the main page is hidden.">
            <label class="toggle">
              <input type="checkbox" id="antByBand">
              <span class="toggle-slider"></span>
            </label>
            <span>Antenna by mode</span>
          </div>
          <div class="ant-name-grid" id="antBandGrid">
            <div>
              <label>DAB</label>
              <select id="antBandDab"><option value="0">ANT 1</option><option value="1">ANT 2</option></select>
            </div>
            <div>
              <label>FM / HD Radio</label>
              <select id="antBandFm"><option value="0">ANT 1</option><option value="1">ANT 2</option></select>
            </div>
          </div>
        </div>
        <!-- mijloc: DAB (optiunile apar doar cu DAB activ; depanarea separata, jos) -->
        <div class="feature-stack">
          <div class="toggle-wrap">
            <label class="toggle">
              <input type="checkbox" id="dabEnabled">
              <span class="toggle-slider"></span>
            </label>
            <span>DAB receiver</span>
          </div>
          <div id="dabSubWrap" style="margin-top:12px;">
            <div class="toggle-wrap">
              <label class="toggle">
                <input type="checkbox" id="autoScanEnabled">
                <span class="toggle-slider"></span>
              </label>
              <span>DAB Autoscan on Start</span>
            </div>
            <div class="toggle-wrap" style="margin-top:12px;">
              <label class="toggle">
                <input type="checkbox" id="epgAutoEnabled">
                <span class="toggle-slider"></span>
              </label>
              <span>Auto EPG download</span>
            </div>
            <div class="toggle-wrap" style="margin-top:12px;">
              <label class="toggle">
                <input type="checkbox" id="radiodnsEnabled">
                <span class="toggle-slider"></span>
              </label>
              <span>Logos from internet (RadioDNS), only for stations without SPI logo</span>
            </div>
            <div class="toggle-wrap" style="margin-top:12px;" title="Si468x DAB_ACF_ENABLE (0xB500) bit 0. When the sub-channel error rate rises, the audio is faded down instead of playing with errors. Applying it restarts DAB reception for a moment (not during a scan or EPG download).">
              <label class="toggle">
                <input type="checkbox" id="dabSoftMute">
                <span class="toggle-slider"></span>
              </label>
              <span>Soft mute on weak signal</span>
            </div>
            <div class="toggle-wrap" style="margin-top:12px;" title="Si468x DAB_ACF_ENABLE (0xB500) bit 1. When the sub-channel error rate rises, a low background hiss is added instead of abrupt gaps. Applying it restarts DAB reception for a moment (not during a scan or EPG download).">
              <label class="toggle">
                <input type="checkbox" id="dabComfortNoise">
                <span class="toggle-slider"></span>
              </label>
              <span>Comfort noise on weak signal</span>
            </div>
            <a class="btn" href="/setup/dabscan" style="display:flex; align-items:center; justify-content:center; box-sizing:border-box; margin-top:14px; text-decoration:none;" title="Opens the DAB continuous scan page: scans a range of channels again and again, shows a waterfall of signal levels and a list of every ensemble seen (first/last time, how often, max signal and CNR), with CSV export. Can alternate antennas A/B on each sweep. Audio stops while it runs. Useful for finding weak or intermittent multiplexes and comparing antennas.">Band scan &rarr;</a>
          </div>
        </div>
        <!-- dreapta: FM (+ HD Radio pe acelasi rand); setarile apar doar cu FM activ -->
        <div class="feature-stack">
          <div style="display:flex; gap:24px; flex-wrap:wrap; align-items:center;">
            <div class="toggle-wrap">
              <label class="toggle">
                <input type="checkbox" id="fmEnabled">
                <span class="toggle-slider"></span>
              </label>
              <span>FM receiver</span>
            </div>
            <div id="hdWrap" style="display:none;">
              <div class="toggle-wrap">
              <label class="toggle">
                <input type="checkbox" id="hdEnabled">
                <span class="toggle-slider"></span>
              </label>
              <span>HD Radio</span>
            </div>
            </div>
          </div>
          <div id="fmSubWrap" style="margin-top:12px;">
            <div class="ant-name-grid">
              <div>
                <label>Seek RSSI thr</label>
                <input type="number" id="fmSeekRssi" value="17" min="0" max="127">
              </div>
              <div>
                <label>Seek SNR thr</label>
                <input type="number" id="fmSeekSnr" value="3" min="0" max="127">
              </div>
            </div>
            <label style="margin-top:10px;" title="Si468x AGC_RF_THRESHOLD. Lower = the AGC attenuates earlier (helps near strong transmitters). Higher = full gain for longer (helps weak stations). Applied immediately in FM mode.">FM AGC threshold: <span id="fmAgcThrVal">0 dB</span></label>
            <style>
              .setup-range { -webkit-appearance:none; appearance:none; width:100%; height:28px; padding:0; border:0; background:transparent; box-shadow:none; }
              .setup-range::-webkit-slider-runnable-track { height:4px; background:var(--border); border-radius:2px; }
              .setup-range::-webkit-slider-thumb { -webkit-appearance:none; width:16px; height:16px; margin-top:-6px; border-radius:50%; background:var(--accent); }
              .setup-range::-moz-range-track { height:4px; background:var(--border); border-radius:2px; }
              .setup-range::-moz-range-thumb { width:16px; height:16px; border:0; border-radius:50%; background:var(--accent); }
            </style>
            <input type="range" class="setup-range" id="fmAgcThr" min="-12" max="12" step="1" value="0">
            <label style="margin-top:10px;" title="Stereo blend (FM_BLEND_RSSI/SNR_LIMITS). Higher = switches to mono earlier on weak signals (less hiss). Lower = keeps stereo on weaker signals. Applied immediately in FM mode.">Stereo &rarr; mono: <span id="fmBlendVal">0 dB</span></label>
            <input type="range" class="setup-range" id="fmBlend" min="-10" max="10" step="1" value="0">
            <label style="margin-top:10px;" title="High cut (FM_HIGHCUT_RSSI/SNR_LIMITS). Higher = cuts treble earlier on weak signals (less hiss, duller sound). Lower = keeps full treble longer. Applied immediately in FM mode.">High cut: <span id="fmHighcutVal">0 dB</span></label>
            <input type="range" class="setup-range" id="fmHighcut" min="-10" max="10" step="1" value="0">
            <label style="margin-top:10px;">RDS region</label>
            <select id="rdsRegion">
              <option value="rds">RDS (Europe / rest of world)</option>
              <option value="rbds">RBDS (North America)</option>
            </select>
            <!-- doar cu HD Radio activ -->
            <div id="hdSubWrap" style="display:none; flex-direction:column; gap:12px; margin-top:14px;">
              <div>
                <label title="HD_BLEND_DECISION_ANA_TO_DIG_THRESHOLD: digital Cd/No needed before switching from analog to HD. Lower = HD sooner on weak signals but may drop out more often. Higher = HD only when stable. Applied immediately in FM mode.">HD analog &rarr; digital: <span id="hdA2dVal">50 dB-Hz</span></label>
                <input type="range" class="setup-range" id="hdA2d" min="44" max="64" step="1" value="50">
              </div>
              <div class="toggle-wrap">
              <label class="toggle">
                <input type="checkbox" id="hdMapEnabled">
                <span class="toggle-slider"></span>
              </label>
              <span>HD traffic &amp; weather maps</span>
            </div>
              <div id="hdMapRawWrap" style="display:none;">
                <div class="toggle-wrap">
                  <label class="toggle">
                    <input type="checkbox" id="hdMapRaw">
                    <span class="toggle-slider"></span>
                  </label>
                  <span title="data/hd-maps/raw">Save raw map files</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- depanare: jurnalul serial mereu; restul dupa ce e pornit (DAB / HD Radio) -->
    <div class="card card-full">
      <div class="card-title">Debug</div>
      <div class="features-grid">
        <div class="feature-stack">
          <div class="toggle-wrap" title="Every line from the receiver is written to serial.log as it arrives (for debugging). Off: nothing is written. Above 20 MB the file is moved to serial.log.old.">
            <label class="toggle">
              <input type="checkbox" id="serialLogEnabled">
              <span class="toggle-slider"></span>
            </label>
            <span>Serial log (serial.log)</span>
          </div>
        </div>
        <div class="feature-stack" id="dbgDabWrap">
          <div class="toggle-wrap">
            <label class="toggle">
              <input type="checkbox" id="motDebugEnabled">
              <span class="toggle-slider"></span>
            </label>
            <span>MOT slideshow debug</span>
          </div>
          <div class="toggle-wrap" style="margin-top:12px;">
            <label class="toggle">
              <input type="checkbox" id="epgRawEnabled">
              <span class="toggle-slider"></span>
            </label>
            <span>Save raw EPG (data/epg/raw)</span>
          </div>
        </div>
        <div class="feature-stack" id="dbgHdWrap" style="display:none;">
          <div class="toggle-wrap">
          <label class="toggle">
            <input type="checkbox" id="hdDiagEnabled">
            <span class="toggle-slider"></span>
          </label>
          <span>HD Radio diagnostic (LOT/PSD in serial.log)</span>
        </div>
          <select id="hdDiagMode" style="max-width:100%; margin-top:12px;">
            <option value="1">1 – complet</option>
            <option value="2">2 – usor (doar $LOT)</option>
            <option value="3">3 – complet, fara liste servicii</option>
            <option value="4">4 – tacut, doar liste servicii</option>
          </select>
        </div>
      </div>
    </div>

    <div class="card card-full">
      <div class="card-title">UI Theme</div>
      <label>Color theme</label>
      <label>Skin</label>
      <select id="uiSkin"></select>
      <div class="current-val">Look of the main page (fonts, layout style). Each browser can still pick its own from the palette button.</div>
      <label style="margin-top:12px;">Color theme</label>
      <select id="uiTheme" onchange="previewTheme()"></select>
      <div class="current-val">Theme applies immediately as preview; press Save Config to keep it.</div>
      <label style="margin-top:12px;">Language</label>
      <select id="uiLang"></select>
      <div class="current-val">UI language (translations in /public/lang/*.json)</div>
    </div>

    <div class="card card-full" id="dabMuxCard">
      <div class="card-title">Saved DAB Muxes</div>
      <div class="current-val">Muxes stored from scanning. Delete removes a saved ensemble; a re-scan or tuning re-adds it.<br>SPI = EPG / station logos downloaded automatically from the mux data service (once per 24 h). Re-download clears that record; on the current mux it starts right away, otherwise the next time you tune to it.</div>
      <div id="dabMuxList" style="margin-top:12px;">Loading…</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
        <button type="button" id="dabMuxClearAll" class="btn" style="width:auto;background:transparent;border:1px solid var(--error);color:var(--error);">Delete all saved muxes</button>
        <button type="button" id="spiResetAll" class="btn" style="width:auto;background:transparent;border:1px solid var(--accent);color:var(--accent);">Re-download all SPI</button>
      </div>
    </div>

    <div class="card card-full">
      <div class="card-title">Location</div>
      <div class="row2">
        <div>
          <label>Latitude</label>
          <input type="text" id="locLat" value="" onchange="locFieldsChanged()">
        </div>
        <div>
          <label>Longitude</label>
          <input type="text" id="locLon" value="" onchange="locFieldsChanged()">
        </div>
      </div>
      <div id="locMap" style="height:320px; border:1px solid var(--border); border-radius:8px; margin-top:4px;"></div>
      <div class="current-val">Click pe harta sau trage marker-ul pentru a seta pozitia receiverului. Se poate scrie si manual in campuri.</div>
    </div>

    <div class="card card-full">
      <div class="card-title">Tune password</div>
      <div class="current-val" style="margin:0 0 12px;">A second password, for people who may control the receiver while it is locked (log in under Settings on the main page). It does not open Setup and cannot turn the lock off. <span id="tunePwState"></span></div>
      <form class="tunepw-row" onsubmit="saveTunePw(event)" autocomplete="off">
        <input type="password" id="tunePwNew" placeholder="New tune password (at least 6 characters)" autocomplete="new-password">
        <button type="submit" class="btn btn-secondary">Save</button>
        <button type="button" class="btn btn-secondary" id="tunePwRemove" onclick="removeTunePw()">Remove</button>
      </form>
    </div>

    <div class="card card-full">
      <div class="card-title">Connected Clients</div>
      <div class="client-toolbar">
        <button class="btn btn-secondary" onclick="loadClients()">↻ Refresh</button>
        <span id="clientsStatus" class="client-status">Loading...</span>
      </div>
      <div id="clientsList" class="client-list">
        <div class="client-empty">Loading clients...</div>
      </div>
    </div>
  </div>

  <div class="action-row">
    <button class="btn" onclick="saveConfig()">Save Config</button>
  </div>

  <div class="setup-footer">${FOOTER_HTML}</div>
</div>

<div class="toast" id="toast"></div>

<script>
let currentConfig = {}

async function init() {
  setTimeout(() => document.getElementById('setupBoot')?.classList.add('hide'), 8000)   // never stuck
  // the screen goes when the page is complete: the settings, the serial ports and the audio devices
  try {
    await loadCurrentConfig()
    await Promise.allSettled([loadPorts(), loadAudio()])
  } finally {
    const b = document.getElementById('setupBoot')
    if (b) { b.classList.add('hide'); setTimeout(() => b.remove(), 400) }
  }
  await loadClients()
  setInterval(loadClients, 5000)
}

function formatDuration(seconds) {
  seconds = Math.max(0, Number(seconds) || 0)
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h) return \`\${h}h \${String(m).padStart(2, '0')}m\`
  if (m) return \`\${m}m \${String(s).padStart(2, '0')}s\`
  return \`\${s}s\`
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]))
}

async function loadClients() {
  const status = document.getElementById('clientsStatus')
  const list = document.getElementById('clientsList')
  try {
    const res = await fetch('/setup/clients', { cache: 'no-store' })
    const snapshot = await res.json()
    status.textContent = \`\${snapshot.groups.length} IP(s), \${snapshot.total} connection(s)\`
    if (!snapshot.groups.length) {
      list.innerHTML = '<div class="client-empty">No active clients</div>'
      return
    }
    list.innerHTML = snapshot.groups.map(group => {
      const pills = []
      if (group.dataWs) pills.push(\`<span class="client-pill">UI \${group.dataWs}</span>\`)
      const codecTip = (m) => Object.entries(m || {}).map(([c, n]) => \`\${c.toUpperCase()} \${n}\`).join(', ')
      if (group.audioWs) pills.push(\`<span class="client-pill audio" title="\${escapeHtml(codecTip(group.audioCodecs))}">Audio \${group.audioWs}</span>\`)
      if (group.stream) pills.push(\`<span class="client-pill stream" title="\${escapeHtml(codecTip(group.streamCodecs))}">Stream \${group.stream}</span>\`)
      return \`
        <div class="client-row">
          <div>
            <div class="client-ip">\${escapeHtml(group.ip)}</div>
            <div class="client-location">\${escapeHtml(group.location || 'Unknown')}</div>
          </div>
          <div class="client-meta">\${pills.join('')}</div>
          <div class="client-time">connected \${formatDuration(group.connectedSeconds)}</div>
        </div>\`
    }).join('')
  } catch (err) {
    status.textContent = 'Failed to load clients'
    list.innerHTML = '<div class="client-empty">Client list unavailable</div>'
  }
}

async function loadCurrentConfig() {
  const res = await fetch('/setup/config')
  currentConfig = await res.json()
  
  if (typeof I18N !== 'undefined') await I18N.init(currentConfig.ui?.lang || 'en')
  document.getElementById('currentConfig').innerHTML = 
    \`<div>Serial: <span>\${currentConfig.serial?.port || '-'}</span> @ <span>\${currentConfig.serial?.baudRate || '-'}</span> baud</div>
     <div>Audio: <span>\${currentConfig.audio?.device || '-'}</span> · <span>\${currentConfig.audio?.codec === 'aac' ? 'AAC' : 'MP3'}</span> <span>\${currentConfig.audio?.codec === 'aac' ? (currentConfig.audio?.aacBitrate || currentConfig.audio?.bitrate || '128k') : (currentConfig.audio?.mp3Bitrate || currentConfig.audio?.bitrate || '320k')}</span></div>\`

  document.getElementById('currentPort').textContent = currentConfig.serial?.port || '-'
  document.getElementById('currentAudio').textContent = currentConfig.audio?.device || '-'
  document.getElementById('sampleRate').value = currentConfig.audio?.sampleRate || 48000
  document.getElementById('channels').value = currentConfig.audio?.channels || 2
  document.getElementById('bitrateMp3').value = currentConfig.audio?.mp3Bitrate || currentConfig.audio?.bitrate || '320k'
  document.getElementById('bitrateAac').value = currentConfig.audio?.aacBitrate || currentConfig.audio?.bitrate || '128k'
  document.getElementById('audioCodec').value = currentConfig.audio?.codec === 'aac' ? 'aac' : 'mp3'
  document.getElementById('dualEncode').checked = currentConfig.audio?.dualEncode === true
  document.getElementById('locLat').value = (currentConfig.location?.lat ?? '')
  document.getElementById('locLon').value = (currentConfig.location?.lon ?? '')
  initLocMap()
  locFieldsChanged()
  document.getElementById('serverPort').value = currentConfig.server?.port || 3000
  document.getElementById('serverName').value = currentConfig.server?.name || 'Si468X Webserver'
  const ledsEl = document.getElementById('ledsEnabled')
  ledsEl.checked = currentConfig.leds?.enabled === true
  const fmEl = document.getElementById('fmEnabled')
  document.getElementById('autoScanEnabled').checked = currentConfig.scan?.autoScanOnStart === true
  if (currentConfig.chipType) {
    const fw = currentConfig.chipFw || {}
    const fwTxt = (fw.dab ? ' · DAB FW ' + fw.dab : '') + (fw.fm ? ' · FM/HD FW ' + fw.fm : '')
    document.getElementById('setupSubtitle').textContent = 'Your device uses a Si' + currentConfig.chipType + ' chip' + fwTxt + ' — settings saved to config.json'
  }
  document.getElementById('fmSeekRssi').value = currentConfig.fm?.seek?.rssiThreshold ?? 17
  document.getElementById('fmSeekSnr').value = currentConfig.fm?.seek?.snrThreshold ?? 3
  {
    // prag AGC FM: -12..12 (pasi de 0,5 dB); cu HD Radio activ chip-ul accepta doar pana la +6 (= +3 dB)
    const thr = document.getElementById('fmAgcThr')
    const hdOn = (currentConfig.chipType === 4688 || currentConfig.chipType === 4689) && currentConfig.fm?.hd?.enabled === true
    thr.max = hdOn ? 6 : 12
    thr.value = Math.max(-12, Math.min(parseInt(thr.max), parseInt(currentConfig.fm?.agcThreshold) || 0))
    fmAgcLabel()
    document.getElementById('fmBlend').value = parseInt(currentConfig.fm?.blendOffset) || 0
    document.getElementById('fmHighcut').value = parseInt(currentConfig.fm?.highcutOffset) || 0
    document.getElementById('hdA2d').value = parseInt(currentConfig.fm?.hd?.a2dThreshold) || 50
    tuneLabels()
  }
  document.getElementById('rdsRegion').value = currentConfig.rds?.region === 'rbds' ? 'rbds' : 'rds'
  // populeaza limbile disponibile (descopera /lang/*.json) si selecteaza-o pe cea din config
  const langSel = document.getElementById('uiLang')
  if (langSel && !langSel.options.length) {
    let codes = []
    try { codes = await (await fetch('/lang')).json() } catch {}
    for (const code of codes) {
      try {
        const r = await fetch('/lang/' + code + '.json', { cache: 'no-store' })
        if (!r.ok) continue
        const j = await r.json()
        const o = document.createElement('option')
        o.value = code; o.textContent = j._name || code
        langSel.appendChild(o)
      } catch {}
    }
    langSel.value = currentConfig.ui?.lang || 'en'
    langSel.addEventListener('change', () => { if (typeof I18N !== 'undefined') I18N.set(langSel.value, false) })
  }
  // populeaza temele si selecteaza-o pe cea din config
  const themeSel = document.getElementById('uiTheme')
  if (themeSel && typeof THEMES !== 'undefined' && !themeSel.options.length) {
    Object.entries(THEMES).forEach(([id, t]) => {
      const o = document.createElement('option'); o.value = id; o.textContent = t.name; themeSel.appendChild(o)
    })
  }
  if (themeSel) themeSel.value = currentConfig.ui?.theme || localStorage.getItem('ui_theme') || 'cyan'
  const skinSel = document.getElementById('uiSkin')
  if (skinSel && !skinSel.options.length) {
    fetch('/skins.json').then(r => r.json()).then(list => {
      list.forEach(s => { const o = document.createElement('option'); o.value = s.id; o.textContent = s.name; skinSel.appendChild(o) })
      skinSel.value = currentConfig.ui?.skin || 'modern'
    }).catch(() => { const o = document.createElement('option'); o.value = 'modern'; o.textContent = 'Modern'; skinSel.appendChild(o) })
  } else if (skinSel) skinSel.value = currentConfig.ui?.skin || 'modern'
  fmEl.checked = currentConfig.fm?.enabled !== false
  const dabEl = document.getElementById('dabEnabled')
  if (dabEl) dabEl.checked = currentConfig.dab?.enabled !== false
  const dabMuxCard = document.getElementById('dabMuxCard')
  const syncDabMuxCard = () => { if (dabMuxCard) dabMuxCard.style.display = (dabEl && !dabEl.checked) ? 'none' : '' }
  syncDabMuxCard()
  const hdWrap = document.getElementById('hdWrap')
  const hdEl = document.getElementById('hdEnabled')
  hdEl.checked = currentConfig.fm?.hd?.enabled === true
  const hdCapable = currentConfig.chipType === 4688 || currentConfig.chipType === 4689
  const fmSubWrap = document.getElementById('fmSubWrap')
  const dabSubWrap = document.getElementById('dabSubWrap')
  const hdSubWrap = document.getElementById('hdSubWrap')
  // cardul Debug: estompat si inactiv fara serial.log (toate optiunile) sau cu DAB oprit (coloana DAB)
  window.syncDebugDim = () => {
    const sl = document.getElementById('serialLogEnabled')
    const logOn = !!(sl && sl.checked)
    for (const id of ['dbgDabWrap', 'dbgHdWrap']) {
      const w = document.getElementById(id)
      if (!w) continue
      const on = logOn && w.dataset.off !== '1'
      w.style.opacity = on ? '' : '0.4'
      w.style.pointerEvents = on ? '' : 'none'
      w.querySelectorAll('input, select').forEach(e => { e.disabled = !on })
    }
  }
  // optiunile HD Radio apar doar cand HD e pornit; cele DAB isi pastreaza locul si cu DAB oprit
  // (altfel coloana HD s-ar muta in locul lor), dar devin inactive
  window.syncDebugCard = () => {
    const dd = document.getElementById('dbgDabWrap'), dh = document.getElementById('dbgHdWrap')
    if (dd && dabSubWrap) dd.dataset.off = dabSubWrap.style.display === 'none' ? '1' : ''
    if (dh) dh.style.display = hdSubWrap.style.display === 'none' ? 'none' : ''
    window.syncDebugDim()
  }
  const syncFmCol = () => {
    fmSubWrap.style.display = fmEl.checked ? '' : 'none'
    if (dabSubWrap) dabSubWrap.style.display = (dabEl && dabEl.checked) ? '' : 'none'
    hdWrap.style.display = (fmEl.checked && hdCapable) ? '' : 'none'
    hdSubWrap.style.display = (fmEl.checked && hdCapable && hdEl.checked) ? 'flex' : 'none'
    syncDebugCard()
  }
  syncFmCol()

  fmEl.addEventListener('change', async function() {
    // nu lasa ambele moduri dezactivate
    if (!this.checked && dabEl && !dabEl.checked) {
      this.checked = true
      alert('At least one receiver (DAB or FM) must stay enabled.')
      return
    }
    syncFmCol()
    await fetch('/setup/fm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  if (dabEl) dabEl.addEventListener('change', async function() {
    // nu lasa ambele moduri dezactivate
    if (!this.checked && !fmEl.checked) {
      this.checked = true
      alert('At least one receiver (DAB or FM) must stay enabled.')
      return
    }
    syncDabMuxCard()
    syncFmCol()
    await fetch('/setup/dab', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  hdEl.addEventListener('change', async function() {
    syncFmCol()
    await fetch('/setup/fmhd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  const debugEl = document.getElementById('motDebugEnabled')
  debugEl.checked = currentConfig.motDebug?.enabled === true
  debugEl.addEventListener('change', async function() {
    await fetch('/setup/motdebug', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  // DAB: soft mute / comfort noise la semnal slab (DAB_ACF_ENABLE), aplicate imediat pe DAB
  ;[['dabSoftMute', 'softMute'], ['dabComfortNoise', 'comfortNoise']].forEach(([id, key]) => {
    const el = document.getElementById(id)
    el.checked = currentConfig.dab?.[key] === true
    el.addEventListener('change', async function() {
      try {
        const r = await fetch('/setup/dab-acf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, enabled: this.checked }) })
        const j = await r.json()
        if (r.ok) { currentConfig.dab = { ...(currentConfig.dab || {}), [key]: this.checked }; showToast(j.applied ? 'Applied (DAB restarted)' : 'Saved (applies at next DAB start)', 'success') }
        else showToast(j.error || 'Error', 'error')
      } catch (e) { showToast('Error', 'error') }
    })
  })

  const epgRawEl = document.getElementById('epgRawEnabled')
  epgRawEl.checked = currentConfig.epgRaw?.enabled === true
  epgRawEl.addEventListener('change', async function() {
    await fetch('/setup/epgraw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  const serialLogEl = document.getElementById('serialLogEnabled')
  serialLogEl.checked = currentConfig.serialLog?.enabled === true
  // fara serial.log, celelalte optiuni de depanare raman vizibile, dar estompate si inactive
  window.syncDebugDim()
  serialLogEl.addEventListener('change', async function() {
    window.syncDebugDim()
    await fetch('/setup/seriallog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  const epgAutoEl = document.getElementById('epgAutoEnabled')
  epgAutoEl.checked = currentConfig.epgAuto?.enabled !== false   // implicit pornit
  epgAutoEl.addEventListener('change', async function() {
    await fetch('/setup/epgauto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  const radiodnsEl = document.getElementById('radiodnsEnabled')
  radiodnsEl.checked = currentConfig.radiodns?.enabled !== false   // implicit pornit
  radiodnsEl.addEventListener('change', async function() {
    await fetch('/setup/radiodns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  const hdDiagEl = document.getElementById('hdDiagEnabled')
  hdDiagEl.checked = currentConfig.hdDiag?.enabled === true
  const hdDiagModeEl = document.getElementById('hdDiagMode')
  hdDiagModeEl.value = String(currentConfig.hdDiag?.mode || 1)
  const sendHdDiag = async () => {
    await fetch('/setup/hddiag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: hdDiagEl.checked, mode: parseInt(hdDiagModeEl.value) || 1 })
    })
  }
  const syncHdDiagMode = () => { hdDiagModeEl.style.display = hdDiagEl.checked ? '' : 'none' }
  syncHdDiagMode()
  hdDiagEl.addEventListener('change', () => { syncHdDiagMode(); sendHdDiag() })
  hdDiagModeEl.addEventListener('change', sendHdDiag)

  const hdMapEl = document.getElementById('hdMapEnabled')
  hdMapEl.checked = currentConfig.hdMap?.enabled === true
  const hdMapRawEl = document.getElementById('hdMapRaw')
  const hdMapRawWrap = document.getElementById('hdMapRawWrap')
  hdMapRawEl.checked = currentConfig.hdMap?.saveRaw === true
  const syncHdMapRaw = () => { hdMapRawWrap.style.display = hdMapEl.checked ? '' : 'none' }
  syncHdMapRaw()
  const sendHdMap = async () => {
    await fetch('/setup/hdmap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: hdMapEl.checked, saveRaw: hdMapRawEl.checked })
    })
  }
  hdMapEl.addEventListener('change', () => { syncHdMapRaw(); sendHdMap() })
  hdMapRawEl.addEventListener('change', sendHdMap)

  const antEl = document.getElementById('antennaEnabled')
  antEl.checked = currentConfig.antenna?.enabled === true
  document.getElementById('antName0').value = currentConfig.antenna?.names?.[0] || 'ANT 1'
  document.getElementById('antName1').value = currentConfig.antenna?.names?.[1] || 'ANT 2'
  const antBandEl = document.getElementById('antByBand')
  antBandEl.checked = currentConfig.antenna?.byBand?.enabled === true
  document.getElementById('antBandDab').value = String(currentConfig.antenna?.byBand?.dab === 1 ? 1 : 0)
  document.getElementById('antBandFm').value = String(currentConfig.antenna?.byBand?.fm === 0 ? 0 : 1)
  const syncAntBand = () => {
    document.getElementById('antBandWrap').style.display = antEl.checked ? '' : 'none'
    document.getElementById('antBandGrid').style.display = antEl.checked && antBandEl.checked ? '' : 'none'
  }
  // the two lists show the names given above, as they are typed
  const syncAntNames = () => {
    const n = [document.getElementById('antName0').value.trim() || 'ANT 1', document.getElementById('antName1').value.trim() || 'ANT 2']
    for (const id of ['antBandDab', 'antBandFm']) [...document.getElementById(id).options].forEach((o, i) => { o.textContent = n[i] })
  }
  syncAntNames()
  document.getElementById('antName0').addEventListener('input', syncAntNames)
  document.getElementById('antName1').addEventListener('input', syncAntNames)
  syncAntBand()
  antEl.addEventListener('change', syncAntBand)
  antBandEl.addEventListener('change', syncAntBand)
  antEl.addEventListener('change', async function() {
    await fetch('/setup/antenna', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  ledsEl.addEventListener('change', async function() {
    await fetch('/setup/leds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: this.checked })
    })
  })

  loadDabMuxes()
  const clearAllBtn = document.getElementById('dabMuxClearAll')
  if (clearAllBtn) clearAllBtn.addEventListener('click', async function() {
    if (!confirm('Delete ALL saved DAB muxes?')) return
    await fetch('/setup/dab-mux-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true })
    })
    loadDabMuxes()
  })
  const spiAllBtn = document.getElementById('spiResetAll')
  if (spiAllBtn) spiAllBtn.addEventListener('click', async function() {
    if (!confirm('Re-download SPI (EPG / logos) for ALL muxes?')) return
    await fetch('/setup/spi-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true })
    })
    loadDabMuxes()
  })
}

// SPI descarcat: data + continutul caruselului (din jurnalul descarcarilor)
function spiInfoText(spi) {
  if (!spi) return ''
  const d = new Date(spi.ts)
  const when = d.toLocaleString(undefined, { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' })
  const k = spi.kinds || {}
  const part = (lbl, c) => c && c.total ? lbl + ' ' + c.total : ''
  const what = [part('Programme', k.pi), part('Service info', k.si), part('Groups', k.gi), part('Logos', k.img), part('Other', k.other)].filter(Boolean).join(' · ')
  return 'SPI: ' + when + (what ? ' · ' + what : '')
}

async function loadDabMuxes() {
  const box = document.getElementById('dabMuxList')
  if (!box) return
  try {
    const r = await fetch('/setup/dab-mux-list')
    const data = await r.json()
    const muxes = data.muxes || []
    if (muxes.length === 0) {
      box.innerHTML = '<div class="current-val">No saved muxes.</div>'
      return
    }
    box.innerHTML = muxes.map(m =>
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.08);">' +
        '<span><strong>' + escapeHtmlSetup(m.channel) + '</strong> — ' + escapeHtmlSetup(m.ensembleName) +
        ' <span style="opacity:0.6;">(' + m.serviceCount + ' services)</span>' +
        (m.spi ? '<br><span style="opacity:0.6;font-size:0.9em;">' + escapeHtmlSetup(spiInfoText(m.spi)) + '</span>' : '') + '</span>' +
        '<span style="display:flex;gap:8px;flex-shrink:0;">' +
        (m.spi ? '<button type="button" data-eid="' + escapeHtmlSetup(m.ensembleId) + '" class="btn spi-reset" style="width:auto;background:transparent;border:1px solid var(--accent);color:var(--accent);padding:4px 12px;min-height:auto;">Re-download SPI</button>' : '') +
        '<button type="button" data-ch="' + m.ch + '" class="btn dab-mux-del" style="width:auto;background:transparent;border:1px solid var(--error);color:var(--error);padding:4px 12px;min-height:auto;">Delete</button>' +
        '</span>' +
      '</div>'
    ).join('')
    box.querySelectorAll('.spi-reset').forEach(btn => {
      btn.addEventListener('click', async function() {
        await fetch('/setup/spi-reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ensembleId: this.dataset.eid })
        })
        loadDabMuxes()
      })
    })
    box.querySelectorAll('.dab-mux-del').forEach(btn => {
      btn.addEventListener('click', async function() {
        const ch = parseInt(this.dataset.ch)
        await fetch('/setup/dab-mux-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ch })
        })
        loadDabMuxes()
      })
    })
  } catch(e) {
    box.innerHTML = '<div class="current-val">Error loading muxes.</div>'
  }
}

function escapeHtmlSetup(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
}

async function loadPorts() {
  document.getElementById('portsStatus').textContent = 'Detecting...'
  const res = await fetch('/setup/ports')
  const ports = await res.json()
  const sel = document.getElementById('serialPort')
  sel.innerHTML = ''
  
  if (ports.length === 0) {
    sel.innerHTML = '<option value="">No ports found</option>'
    document.getElementById('portsStatus').textContent = 'No ports detected'
    return
  }

  ports.forEach(p => {
    const opt = document.createElement('option')
    opt.value = p.path
    // Text afisat mai prietenos: "Producator Produs (path)" daca avem info,
    // altfel doar path-ul. Valoarea ramane path-ul real (folosit de server).
    let label = p.path
    // macOS nu expune productName prin serialport, doar VID/PID. Recunoastem
    // device-ul nostru dupa VID 1209 + PID 468x (Si468X) si afisam nume frumos.
    const vid = (p.vendorId || '').toLowerCase()
    const pid = (p.productId || '').toLowerCase()
    if (vid === '1209' && pid.startsWith('468')) {
      label = 'Si468X Headless (' + p.path + ')'
    } else if (p.productName && p.productName.trim()) {
      label = p.productName.trim() + ' (' + p.path + ')'
    }
    opt.textContent = label
    if (p.path === currentConfig.serial?.port) opt.selected = true
    sel.appendChild(opt)
  })
  document.getElementById('portsStatus').textContent = \`\${ports.length} port(s) found\`
}

async function loadAudio() {
  document.getElementById('audioStatus').textContent = 'Detecting...'
  const res = await fetch('/setup/audio')
  const devices = await res.json()
  const sel = document.getElementById('audioDevice')
  sel.innerHTML = ''

  if (devices.length === 0) {
    sel.innerHTML = '<option value="">No devices found</option>'
    document.getElementById('audioStatus').textContent = 'No devices detected'
    return
  }

  devices.forEach(d => {
    const opt = document.createElement('option')
    opt.value = d.id
    opt.textContent = d.label || d.name
    if (d.id === currentConfig.audio?.device || d.idPlug === currentConfig.audio?.device) opt.selected = true
    sel.appendChild(opt)
  })
  document.getElementById('audioStatus').textContent = \`\${devices.length} device(s) found\`
}

async function saveConfig() {
  const config = {
    serial: {
      port: document.getElementById('serialPort').value,
      baudRate: currentConfig.serial?.baudRate || 1000000
    },
    audio: {
      device: document.getElementById('audioDevice').value,
      sampleRate: parseInt(document.getElementById('sampleRate').value),
      channels: parseInt(document.getElementById('channels').value),
      mp3Bitrate: document.getElementById('bitrateMp3').value || '320k',
      aacBitrate: document.getElementById('bitrateAac').value || '128k',
      bitrate: (document.getElementById('audioCodec').value === 'aac' ? document.getElementById('bitrateAac') : document.getElementById('bitrateMp3')).value,
      codec: document.getElementById('audioCodec').value === 'aac' ? 'aac' : 'mp3',
      dualEncode: document.getElementById('dualEncode').checked
    },
    server: {
      name: document.getElementById('serverName').value.trim() || 'Si468X Webserver',
      port: parseInt(document.getElementById('serverPort').value)
    },
    scan: { autoScanOnStart: document.getElementById('autoScanEnabled').checked },
    leds: { enabled: document.getElementById('ledsEnabled').checked },
    antenna: { enabled: document.getElementById('antennaEnabled').checked, names: [document.getElementById('antName0').value || 'ANT 1', document.getElementById('antName1').value || 'ANT 2'],
      byBand: { enabled: document.getElementById('antByBand').checked, dab: parseInt(document.getElementById('antBandDab').value) || 0, fm: parseInt(document.getElementById('antBandFm').value) || 0 } },
    motDebug: { enabled: document.getElementById('motDebugEnabled').checked }, epgRaw: { enabled: document.getElementById('epgRawEnabled').checked }, serialLog: { enabled: document.getElementById('serialLogEnabled').checked }, epgAuto: { enabled: document.getElementById('epgAutoEnabled').checked }, radiodns: { enabled: document.getElementById('radiodnsEnabled').checked }, hdDiag: { enabled: document.getElementById('hdDiagEnabled').checked, mode: parseInt(document.getElementById('hdDiagMode').value) || 1 }, hdMap: { enabled: document.getElementById('hdMapEnabled').checked, saveRaw: document.getElementById('hdMapRaw').checked },\n    dab: { enabled: document.getElementById('dabEnabled').checked, softMute: document.getElementById('dabSoftMute').checked, comfortNoise: document.getElementById('dabComfortNoise').checked },\n    fm: { enabled: document.getElementById('fmEnabled').checked, hd: { enabled: document.getElementById('hdEnabled').checked, a2dThreshold: parseInt(document.getElementById('hdA2d').value) || 50 }, seek: { rssiThreshold: parseInt(document.getElementById('fmSeekRssi').value) || 17, snrThreshold: parseInt(document.getElementById('fmSeekSnr').value) || 3 }, agcThreshold: parseInt(document.getElementById('fmAgcThr').value) || 0, blendOffset: parseInt(document.getElementById('fmBlend').value) || 0, highcutOffset: parseInt(document.getElementById('fmHighcut').value) || 0 },\n    rds: { region: document.getElementById('rdsRegion').value === 'rbds' ? 'rbds' : 'rds' },\n    ui: { theme: document.getElementById('uiTheme').value, skin: (document.getElementById('uiSkin')?.value || 'modern'), lang: document.getElementById('uiLang').value },
	location:  { lat: parseFloat(document.getElementById('locLat').value) || 0, lon: parseFloat(document.getElementById('locLon').value) || 0 },
    auth:      currentConfig.auth      || {},
    lastState: currentConfig.lastState || {},
    chipType:  currentConfig.chipType,
  }

  const res = await fetch('/setup/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(config)
  })

  if (res.ok) {
    // titlul paginii urmeaza numele serverului
    const h1 = document.getElementById('setupH1')
    if (h1) h1.firstChild.textContent = config.server.name + ' '
    document.title = config.server.name + ' — Setup'
    showToast('Config saved. Restart the service to apply audio changes.', 'success')
  } else {
    showToast('Error saving config!', 'error')
  }
}

function fmAgcLabel() {
  const v = parseInt(document.getElementById('fmAgcThr').value) || 0
  document.getElementById('fmAgcThrVal').textContent = (v > 0 ? '+' : '') + (v / 2).toFixed(1) + ' dB' + (v === 0 ? ' (default)' : '')
}
document.getElementById('fmAgcThr').addEventListener('input', fmAgcLabel)
document.getElementById('fmAgcThr').addEventListener('change', async () => {
  const v = parseInt(document.getElementById('fmAgcThr').value) || 0
  try {
    const r = await fetch('/setup/fm-agc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ val: v }) })
    const j = await r.json()
    if (r.ok) { currentConfig.fm = { ...(currentConfig.fm || {}), agcThreshold: v }; showToast(j.applied ? 'AGC threshold applied' : 'AGC threshold saved (applies in FM mode)', 'success') }
    else showToast(j.error || 'Error', 'error')
  } catch (e) { showToast('Error', 'error') }
})

// Reglaje fine FM/HD: eticheta la miscare, aplicare (si salvare) la eliberarea glisorului
function tuneLabels() {
  const sg = v => (v > 0 ? '+' : '') + v
  const b = parseInt(document.getElementById('fmBlend').value) || 0
  const h = parseInt(document.getElementById('fmHighcut').value) || 0
  const a = parseInt(document.getElementById('hdA2d').value) || 50
  document.getElementById('fmBlendVal').textContent = sg(b) + ' dB' + (b === 0 ? ' (default)' : b > 0 ? ' (mono earlier)' : ' (stereo longer)')
  document.getElementById('fmHighcutVal').textContent = sg(h) + ' dB' + (h === 0 ? ' (default)' : h > 0 ? ' (cut earlier)' : ' (cut later)')
  document.getElementById('hdA2dVal').textContent = a + ' dB-Hz' + (a === 50 ? ' (default)' : '')
}
;[['fmBlend', 'blend'], ['fmHighcut', 'highcut'], ['hdA2d', 'a2d']].forEach(([id, key]) => {
  const el = document.getElementById(id)
  el.addEventListener('input', tuneLabels)
  el.addEventListener('change', async () => {
    const v = parseInt(el.value)
    try {
      const r = await fetch('/setup/fm-tuning', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, val: v }) })
      const j = await r.json()
      if (r.ok) showToast(j.applied ? 'Applied' : 'Saved (applies in FM mode)', 'success')
      else showToast(j.error || 'Error', 'error')
    } catch (e) { showToast('Error', 'error') }
  })
})

let locMap = null
let locMarker = null

function initLocMap() {
  if (locMap || typeof L === 'undefined' || !document.getElementById('locMap')) return
  const lat = parseFloat(document.getElementById('locLat').value)
  const lon = parseFloat(document.getElementById('locLon').value)
  const startLat = isFinite(lat) && lat !== 0 ? lat : 45.75
  const startLon = isFinite(lon) && lon !== 0 ? lon : 21.23
  locMap = L.map('locMap').setView([startLat, startLon], 13)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap'
  }).addTo(locMap)
  locMarker = L.marker([startLat, startLon], { draggable: true }).addTo(locMap)
  locMarker.on('dragend', () => {
    const p = locMarker.getLatLng()
    setLocFields(p.lat, p.lng)
  })
  locMap.on('click', (e) => {
    locMarker.setLatLng(e.latlng)
    setLocFields(e.latlng.lat, e.latlng.lng)
  })
  setTimeout(() => locMap.invalidateSize(), 200)
}

function setLocFields(lat, lon) {
  document.getElementById('locLat').value = lat.toFixed(6)
  document.getElementById('locLon').value = lon.toFixed(6)
}

function locFieldsChanged() {
  if (!locMap || !locMarker) return
  const lat = parseFloat(document.getElementById('locLat').value)
  const lon = parseFloat(document.getElementById('locLon').value)
  if (isFinite(lat) && isFinite(lon)) {
    locMarker.setLatLng([lat, lon])
    locMap.setView([lat, lon], locMap.getZoom())
  }
}

function previewTheme() {
  const id = document.getElementById('uiTheme').value
  if (typeof applyTheme === 'function') applyTheme(id)
}

// Tune password: a second password that passes the control lock (modules/operator.js)
async function loadTunePw() {
  try {
    const j = await (await fetch('/setup/tune-password', { cache: 'no-store' })).json()
    document.getElementById('tunePwState').textContent = j.set ? 'Now: set.' : 'Now: not set.'
    document.getElementById('tunePwRemove').disabled = !j.set
  } catch (e) {}
}
async function postTunePw(password) {
  try {
    const r = await fetch('/setup/tune-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { showToast(j.error || ('Error ' + r.status), 'error'); return false }
    document.getElementById('tunePwNew').value = ''
    showToast(password ? 'Tune password saved' : 'Tune password removed', 'success')
    loadTunePw()
    return true
  } catch (e) { showToast(e.message, 'error'); return false }
}
function saveTunePw(ev) {
  ev.preventDefault()
  const v = document.getElementById('tunePwNew').value
  if (!v) { showToast('Type the new tune password first', 'error'); return }
  postTunePw(v)
}
function removeTunePw() { postTunePw('') }

function showToast(msg, type) {
  const t = document.getElementById('toast')
  t.textContent = msg
  t.className = 'toast show ' + type
  setTimeout(() => t.className = 'toast', 3000)
}

init()
loadTunePw()
</script>
</body>
</html>`


const loginHTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>__SRV_NAME__ — Login</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { --bg:#080e14; --surface:#0d1821; --border:#1a2d42; --accent:#00d2ff; --text:#c8dce8; --muted:#4a6478; --error:#ff5252; }
    body { background:var(--bg); color:var(--text); font-family:'JetBrains Mono',monospace; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; padding-left:max(20px,env(safe-area-inset-left)); padding-right:max(20px,env(safe-area-inset-right)); padding-bottom:max(20px,env(safe-area-inset-bottom)); -webkit-font-smoothing:antialiased; }
    .card { background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:32px; width:100%; max-width:380px; }
    h1 { font-size:20px; font-weight:700; color:#fff; margin-bottom:6px; }
    h1 span { color:var(--accent); }
    p { color:var(--muted); font-size:12px; margin-bottom:24px; }
    label { display:block; font-size:11px; color:var(--muted); margin-bottom:6px; text-transform:uppercase; letter-spacing:1px; }
    input { width:100%; background:#111c27; border:1px solid var(--border); border-radius:6px; color:var(--text); font-family:'JetBrains Mono',monospace; font-size:13px; padding:10px 14px; min-height:44px; outline:none; margin-bottom:16px; }
    input:focus { border-color:var(--accent); }
    button { width:100%; background:var(--accent); color:#080e14; border:none; border-radius:6px; padding:12px; min-height:44px; font-size:13px; font-weight:700; cursor:pointer; text-transform:uppercase; letter-spacing:1px; }
    @media (max-width:420px) { .card { padding:24px; } h1 { font-size:19px; } p { line-height:1.45; } }
    .err { color:var(--error); font-size:12px; margin-bottom:14px; display:none; }
    .setup-footer { display:flex; align-items:center; justify-content:center; gap:8px; margin-top:18px; font-size:10px; color:var(--muted); letter-spacing:0.5px; flex-wrap:wrap; }
    .setup-footer .gh-link { display:inline-flex; align-items:center; color:var(--muted); transition:color 0.2s; }
    .setup-footer .gh-link:hover { color:var(--accent); }
  </style>
  <script src="/js/themes.js"></script>
  <script>
    let _t = null
    try { _t = localStorage.getItem('ui_theme') } catch (e) {}
    applyThemeVarsOnly(_t || '__UI_THEME__')
  </script>
</head>
<body>
<div class="card">
  <h1>__SRV_NAME__ <span>Setup</span></h1>
  <p>Enter password to access setup</p>
  <div class="err" id="err">Incorrect password</div>
  <label>Password</label>
  <input type="password" id="pw" onkeydown="if(event.key==='Enter')login()">
  <button onclick="login()">Login</button>
  <div class="setup-footer">${FOOTER_HTML}</div>
</div>
<script>
async function login() {
  const pw = document.getElementById('pw').value
  const res = await fetch('/setup/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password:pw}) })
  if (res.ok) {
    // pagina de unde am venit (?next=/setup/...), altfel setup
    const nx = new URLSearchParams(location.search).get('next') || ''
    const ok = nx.indexOf('/setup/') === 0 && nx.indexOf('/setup/login') !== 0 && nx.indexOf('//') < 0 && nx.indexOf('..') < 0
    window.location.href = ok ? nx : '/setup'
    return
  }
  const err = document.getElementById('err')
  let msg = 'Incorrect password'
  if (res.status === 429) {
    msg = 'Too many attempts'
    try { msg = (await res.json()).error || msg } catch (e) {}
  }
  err.textContent = msg
  err.style.display = 'block'
}
</script>
</body>
</html>`

const firstRunHTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SI468X Webserver — First Run</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    :root { --bg:#080e14; --surface:#0d1821; --border:#1a2d42; --accent:#00d2ff; --text:#c8dce8; --muted:#4a6478; --error:#ff5252; --success:#00e676; }
    body { background:var(--bg); color:var(--text); font-family:'JetBrains Mono',monospace; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; padding-left:max(20px,env(safe-area-inset-left)); padding-right:max(20px,env(safe-area-inset-right)); padding-bottom:max(20px,env(safe-area-inset-bottom)); -webkit-font-smoothing:antialiased; }
    .card { background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:32px; width:100%; max-width:400px; }
    h1 { font-size:20px; font-weight:700; color:#fff; margin-bottom:6px; }
    h1 span { color:var(--accent); }
    .badge { display:inline-block; background:rgba(0,230,118,0.1); border:1px solid rgba(0,230,118,0.3); color:var(--success); border-radius:4px; padding:2px 8px; font-size:10px; letter-spacing:1px; margin-bottom:16px; }
    p { color:var(--muted); font-size:12px; margin-bottom:24px; line-height:1.6; }
    label { display:block; font-size:11px; color:var(--muted); margin-bottom:6px; text-transform:uppercase; letter-spacing:1px; }
    input { width:100%; background:#111c27; border:1px solid var(--border); border-radius:6px; color:var(--text); font-family:'JetBrains Mono',monospace; font-size:13px; padding:10px 14px; min-height:44px; outline:none; margin-bottom:16px; }
    input:focus { border-color:var(--accent); }
    button { width:100%; background:var(--accent); color:#080e14; border:none; border-radius:6px; padding:12px; min-height:44px; font-size:13px; font-weight:700; cursor:pointer; text-transform:uppercase; letter-spacing:1px; }
    @media (max-width:420px) { .card { padding:24px; } h1 { font-size:19px; } p { line-height:1.45; } }
    .err { color:var(--error); font-size:12px; margin-bottom:14px; display:none; }
    .setup-footer { display:flex; align-items:center; justify-content:center; gap:8px; margin-top:18px; font-size:10px; color:var(--muted); letter-spacing:0.5px; flex-wrap:wrap; }
    .setup-footer .gh-link { display:inline-flex; align-items:center; color:var(--muted); transition:color 0.2s; }
    .setup-footer .gh-link:hover { color:var(--accent); }
  </style>
  <script src="/js/themes.js"></script>
  <script>
    let _t = null
    try { _t = localStorage.getItem('ui_theme') } catch (e) {}
    applyThemeVarsOnly(_t || '__UI_THEME__')
  </script>
</head>
<body>
<div class="card">
  <div class="badge">FIRST RUN</div>
  <h1>Si468X <span>Setup</span></h1>
  <p>No password set. Create a password to secure access to the setup page.</p>
  <div class="err" id="err">Passwords do not match</div>
  <label>Password</label>
  <input type="password" id="pw1" placeholder="Enter password">
  <label>Confirm Password</label>
  <input type="password" id="pw2" placeholder="Confirm password" onkeydown="if(event.key==='Enter')setPassword()">
  <button onclick="setPassword()">Set Password & Continue</button>
  <div class="setup-footer">${FOOTER_HTML}</div>
</div>
<script>
async function setPassword() {
  const pw1 = document.getElementById('pw1').value
  const pw2 = document.getElementById('pw2').value
  const err = document.getElementById('err')
  if (!pw1 || pw1 !== pw2) { err.textContent = 'Passwords do not match'; err.style.display='block'; return }
  if (pw1.length < 6) { err.textContent = 'Password must have at least 6 characters'; err.style.display='block'; return }
  const res = await fetch('/setup/first-run', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password:pw1}) })
  if (res.ok) { window.location.href = '/setup'; return }
  try { err.textContent = (await res.json()).error || 'Error' } catch (e) { err.textContent = 'Error' }
  err.style.display = 'block'
}
</script>
</body>
</html>`

function registerSetup(app) {
  app.get('/lang', (req, res) => {
    try {
      const dir = path.join(__dirname, '../public/lang')
      const codes = fs.readdirSync(dir)
        .filter(f => f.endsWith('.json') && !f.startsWith('_'))
        .map(f => f.replace(/\.json$/, ''))
      res.json(codes)
    } catch { res.json(['en']) }
  })
  // First-run
  app.get('/setup/first-run', (req, res) => {
    if (security.hasPassword(readConfig())) return res.redirect('/setup/login')
    res.send(firstRunHTML.replace('__UI_THEME__', readConfig().ui?.theme || 'cyan'))
  })
  app.post('/setup/first-run', express.json(), (req, res) => {
    const cfg = readConfig()
    // Doar la prima pornire! Altfel oricine ar putea suprascrie parola existenta
    if (security.hasPassword(cfg)) return res.status(403).json({ error: 'Password already set' })
    const { password } = req.body || {}
    if (typeof password !== 'string' || password.length < 6)
      return res.status(400).json({ error: 'Password must have at least 6 characters' })
    cfg.auth = { passwordHash: security.hashPassword(password) }
    saveConfig(cfg)
    const token = generateToken()
    activeSessions.set(token, Date.now())
    res.setHeader('Set-Cookie', security.sessionCookie(req, token, SESSION_TTL / 1000))
    res.json({ ok: true })
  })

  // EPG brut: se aplica la urmatorul grab (serial.js citeste config-ul la oprire), fara restart
  app.post('/setup/epgraw', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.epgRaw = { enabled: !!req.body.enabled }
      saveConfig(cfg)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // serial.log: pornit / oprit imediat, fara restart
  app.post('/setup/seriallog', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.serialLog = { enabled: !!req.body.enabled }
      saveConfig(cfg)
      require('./serial').setSerialLog(!!req.body.enabled)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // RadioDNS: logo-uri prin internet pentru posturile fara logo SPI (de la urmatorul mux)
  app.post('/setup/radiodns', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.radiodns = { enabled: !!req.body.enabled }
      saveConfig(cfg)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // EPG automat: se aplica la urmatorul mux (grab-ul in curs nu se opreste)
  app.post('/setup/epgauto', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.epgAuto = { enabled: !!req.body.enabled }
      saveConfig(cfg)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // Login
  app.post('/setup/motdebug', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.motDebug = { enabled: !!req.body.enabled }
      saveConfig(cfg)
      broadcast({ type: 'motDebugEnabled', data: !!req.body.enabled })
      const { getPort } = require('./serial')
      const p = getPort()
      if (p && p.isOpen) p.write(`DEBUG=${req.body.enabled ? 1 : 0}\n`)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // Diagnostic HD Radio in firmware ($PSDRAW, $LOT, $M=HDEXTRA) — aplicat imediat
  app.post('/setup/hddiag', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      const mode = Math.min(4, Math.max(1, parseInt(req.body.mode) || 1))
      cfg.hdDiag = { enabled: !!req.body.enabled, mode }
      saveConfig(cfg)
      const { getPort } = require('./serial')
      const p = getPort()
      if (p && p.isOpen) p.write(`HDDIAG=${req.body.enabled ? mode : 0}\n`)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // Harti TTN din HD Radio (FW: HDMAP=1 -> $HDRAW=) — aplicat imediat
  app.post('/setup/hdmap', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.hdMap = { ...(cfg.hdMap || {}), enabled: !!req.body.enabled }
      if (typeof req.body.saveRaw === 'boolean') cfg.hdMap.saveRaw = req.body.saveRaw
      saveConfig(cfg)
      const { getPort } = require('./serial')
      const p = getPort()
      if (p && p.isOpen) p.write(`HDMAP=${req.body.enabled ? 1 : 0}\n`)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.post('/setup/antenna', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.antenna = { ...(cfg.antenna || {}), enabled: !!req.body.enabled, current: cfg.antenna?.current || 0, names: cfg.antenna?.names || ['ANT 1', 'ANT 2'] }
      saveConfig(cfg)
      broadcast({ type: 'antennaEnabled', data: !!req.body.enabled && !require('./antenna').byBand(cfg) })
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.post('/setup/dab', requireAuth, express.json(), (req, res) => {
    try {
      const enabled = !!req.body.enabled
      const cfg = readConfig()
      cfg.dab = { ...cfg.dab, enabled }
      saveConfig(cfg)
      broadcast({ type: 'dabEnabled', data: enabled })
      // Daca dezactivez DAB si device-ul e pe DAB -> comuta pe FM on-the-fly
      if (!enabled && cfg.fm?.enabled !== false) {
        try {
          const { performModeSwitch } = require('./websocket')
          performModeSwitch('fm')
        } catch(e) {}
      }
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // Sterge un mux DAB salvat (dupa index de canal) sau toate (all=true)
  app.post('/setup/dab-mux-delete', requireAuth, express.json(), (req, res) => {
    try {
      const { state, saveScanResults, getScanResultsCompact, DAB_CHANNELS } = require('./state')
      // Sterge datele mux-ului (ensemble + servicii) dar PASTREAZA bara de semnal
      // din band scan (semnalul e o proprietate a frecventei masurate, nu a mux-ului).
      const clearMux = (ch) => {
        const r = state.scanResults[ch]
        if (r && (r.signal || r.lock)) {
          // pastram doar semnalul/lock; golim ensemble + servicii
          state.scanResults[ch] = {
            ch,
            name: DAB_CHANNELS?.[ch]?.name || String(ch),
            freq: DAB_CHANNELS?.[ch]?.freq,
            signal: r.signal || 0,
            lock: r.lock || false,
            ensemble: null,
            ensembleId: null,
            services: []
          }
        } else {
          state.scanResults[ch] = null
        }
      }
      if (req.body.all === true) {
        for (let i = 0; i < state.scanResults.length; i++) clearMux(i)
      } else {
        const ch = parseInt(req.body.ch)
        if (isNaN(ch) || ch < 0 || ch >= state.scanResults.length)
          return res.status(400).json({ error: 'invalid channel index' })
        clearMux(ch)
      }
      saveScanResults()
      broadcast({ type: 'scanResultsUpdated', data: getScanResultsCompact() })
      res.json({ ok: true, scanResults: getScanResultsCompact() })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // SPI: sterge inregistrarea descarcarii (un mux sau toate) -> se descarca din nou
  app.post('/setup/spi-reset', requireAuth, express.json(), (req, res) => {
    try {
      const all = req.body.all === true
      const eid = all ? null : String(req.body.ensembleId || '').trim()
      if (!all && !/^[0-9A-Fa-f]{1,4}$/.test(eid)) return res.status(400).json({ error: 'invalid ensemble id' })
      require('./websocket').resetEpgGrab(eid)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  // Lista muxurilor DAB salvate (pt UI de management)
  app.get('/setup/dab-mux-list', requireAuth, (req, res) => {
    try {
      const { getScanResultsCompact, DAB_CHANNELS } = require('./state')
      const results = getScanResultsCompact()
      // jurnalul descarcarilor SPI (cheia = ensemble ID, fara diferenta de majuscule)
      const spiLog = {}
      try { for (const [k, v] of Object.entries(require('./websocket').listEpgGrabs())) spiLog[k.toUpperCase()] = v } catch (e) {}
      const list = results.map((r, ch) => r ? {
        ch,
        channel: DAB_CHANNELS?.[ch]?.name || String(ch),
        ensembleName: r.ensemble || r.ensembleName || '(unknown)',
        ensembleId: r.ensembleId || '',
        serviceCount: (r.services || []).length,
        spi: (() => { const e = spiLog[String(r.ensembleId || '').toUpperCase()]; return e ? { ts: e.ts, kinds: e.kinds || null } : null })()
      } : null).filter(m => m && m.serviceCount > 0)
      res.json({ ok: true, muxes: list })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.post('/setup/fm', requireAuth, express.json(), (req, res) => {
    try {
      const enabled = !!req.body.enabled
      const cfg = readConfig()
      cfg.fm = { ...cfg.fm, enabled }
      saveConfig(cfg)
      broadcast({ type: 'fmEnabled', data: enabled })
      // Daca dezactivez FM si device-ul e pe FM -> comuta pe DAB on-the-fly
      if (!enabled && cfg.dab?.enabled !== false) {
        try {
          const { performModeSwitch } = require('./websocket')
          performModeSwitch('dab')
        } catch(e) {}
      }
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.post('/setup/fmhd', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.fm = { ...cfg.fm, hd: { enabled: !!req.body.enabled } }
      saveConfig(cfg)
      const { getPort } = require('./serial')
      const p = getPort()
      if (p && p.isOpen) p.write(`HDENABLE=${req.body.enabled ? 1 : 0}\n`)
      broadcast({ type: 'hdRadioEnabled', data: !!req.body.enabled })
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.post('/setup/leds', requireAuth, express.json(), (req, res) => {
    try {
      const cfg = readConfig()
      cfg.leds = { enabled: !!req.body.enabled }
      saveConfig(cfg)
      const { getPort } = require('./serial')
      const p = getPort()
      if (p && p.isOpen) p.write(`LEDS=${req.body.enabled ? 1 : 0}\n`)
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.get('/setup/login', (req, res) => {
    if (!security.hasPassword(readConfig())) return res.redirect('/setup/first-run')
    if (isValidSession(req)) return res.redirect(safeNext(req.query.next) || '/setup')
    res.send(loginHTML.replace('__UI_THEME__', readConfig().ui?.theme || 'cyan').split('__SRV_NAME__').join(srvNameHtml()))
  })
  app.post('/setup/login', express.json(), async (req, res) => {
    const ip = security.clientIp(req)
    const wait = security.loginBlocked(ip)
    if (wait) {
      return res.status(429).json({ error: `Too many attempts, try again in ${Math.ceil(wait / 60)} min` })
    }
    const cfg = readConfig()
    const { password } = req.body || {}
    if (!security.hasPassword(cfg) || !(await security.checkPassword(cfg, password, saveConfig))) {
      // the box in the main page's Settings panel (scope "page") also takes the tune password: an
      // operator session, which passes the control lock and is NOT an admin session (modules/operator.js).
      // Setup's own login page sends no scope, so the tune password is simply wrong there.
      if (req.body && req.body.scope === 'page' && await security.checkTunePassword(cfg, password)) {
        security.loginSucceeded(ip)
        res.setHeader('Set-Cookie', require('./operator').open(req))
        return res.json({ ok: true, role: 'operator' })
      }
      security.loginFailed(ip)
      require('./logger').warn(`[SETUP] failed login from ${ip}`)
      return res.status(401).json({ error: 'Wrong password' })
    }
    security.loginSucceeded(ip)
    const token = generateToken()
    activeSessions.set(token, Date.now())
    res.setHeader('Set-Cookie', security.sessionCookie(req, token, SESSION_TTL / 1000))
    res.json({ ok: true, role: 'admin' })
  })

  // Tune password (modules/operator.js): set, changed or removed by the admin
  app.get('/setup/tune-password', requireAuth, (req, res) => res.set('Cache-Control', 'no-store').json({ set: require('./operator').isSet(readConfig()) }))
  app.post('/setup/tune-password', requireAuth, express.json(), async (req, res) => {
    const cfg = readConfig()
    const password = req.body ? req.body.password : undefined
    if (typeof password !== 'string') return res.status(400).json({ error: 'No password given' })
    cfg.auth = cfg.auth || {}
    if (password === '') {
      delete cfg.auth.tunePasswordHash
    } else {
      if (password.length < 6) return res.status(400).json({ error: 'The tune password must have at least 6 characters' })
      if (await security.checkPassword(cfg, password, saveConfig)) return res.status(400).json({ error: 'The tune password must differ from the admin password' })
      cfg.auth.tunePasswordHash = security.hashPassword(password)
    }
    saveConfig(cfg)
    require('./operator').dropAll()          // whoever was logged in with the old one logs in again
    require('./logger').info(`[SETUP] tune password ${password === '' ? 'removed' : 'set'} (${security.clientIp(req)})`)
    res.json({ ok: true, set: password !== '' })
  })

  // Scanare continua DAB: /setup/dabscan
  require('./dabwatch').registerDabWatch(app, requireAuth, express)

  // Prag AGC FM (AGC_RF_THRESHOLD 0x170C, -12..12 = pasi de 0,5 dB): salvat in config si,
  // daca receptorul e pe FM, trimis imediat (cipul il aplica fara reacordare)
  app.post('/setup/fm-agc', requireAuth, express.json(), (req, res) => {
    const v = parseInt(req.body?.val)
    if (isNaN(v) || v < -12 || v > 12) return res.status(400).json({ error: 'Value must be -12..12' })
    const cfg = readConfig()
    saveConfig({ ...cfg, fm: { ...(cfg.fm || {}), agcThreshold: v } })
    let applied = false
    try {
      const { getPort } = require('./serial')
      const { state } = require('./state')
      const p = getPort()
      if (p && p.isOpen && state.mode === 'fm') {
        p.write(`PROP=170C,${v}\n`)
        // cipul aplica pragul nou sigur doar la acord: reacordam aceeasi frecventa (~0,1 s)
        if (state.fmFreq && !state.fmBandscanning && !state.scanning)
          setTimeout(() => { try { p.write(`TUNE=${state.fmFreq}\n`) } catch (e) {} }, 150)
        applied = true
      }
    } catch (e) {}
    res.json({ ok: true, applied })
  })

  // DAB soft mute / comfort noise (DAB_ACF_ENABLE 0xB500): salvate in config si, pe DAB, trimise imediat
  app.post('/setup/dab-acf', requireAuth, express.json(), (req, res) => {
    const key = String(req.body?.key || '')
    if (key !== 'softMute' && key !== 'comfortNoise') return res.status(400).json({ error: 'Invalid key' })
    const cfg = readConfig()
    const dab = { ...(cfg.dab || {}), [key]: req.body?.enabled === true }
    saveConfig({ ...cfg, dab })
    let applied = false
    try {
      const { getPort } = require('./serial')
      const { state } = require('./state')
      const p = getPort()
      // cipul ia DAB_ACF_ENABLE doar la pornirea DAB (testat: din mers nu are efect)
      // -> repornim DAB pe loc; startDab() trimite PROP=B500 dupa MODE=dab
      if (p && p.isOpen && state.mode === 'dab') applied = require('./websocket').restartDab()
    } catch (e) {}
    res.json({ ok: true, applied })
  })

  // Reglaje fine FM/HD (modules/fmtuning.js): salvate in config si, pe FM, trimise imediat
  app.post('/setup/fm-tuning', requireAuth, express.json(), (req, res) => {
    const key = String(req.body?.key || '')
    const v = parseInt(req.body?.val)
    const lim = { blend: [-10, 10], highcut: [-10, 10], a2d: [44, 64] }[key]
    if (!lim || isNaN(v) || v < lim[0] || v > lim[1]) return res.status(400).json({ error: 'Invalid value' })
    const cfg = readConfig()
    const fm = { ...(cfg.fm || {}) }
    if (key === 'blend') fm.blendOffset = v
    if (key === 'highcut') fm.highcutOffset = v
    if (key === 'a2d') fm.hd = { ...(fm.hd || {}), a2dThreshold: v }
    saveConfig({ ...cfg, fm })
    let applied = false
    try {
      const t = require('./fmtuning')
      const { getPort } = require('./serial')
      const { state } = require('./state')
      const p = getPort()
      const hdOn = (cfg.chipType === 4688 || cfg.chipType === 4689) && fm.hd?.enabled === true
      if (p && p.isOpen && state.mode === 'fm' && (key !== 'a2d' || hdOn)) {
        const cmds = key === 'blend' ? t.blendCmds(v) : key === 'highcut' ? t.highcutCmds(v) : t.a2dCmds(v)
        cmds.forEach((c, i) => setTimeout(() => { try { p.write(c + '\n') } catch (e) {} }, i * 60))
        applied = true
      }
    } catch (e) {}
    res.json({ ok: true, applied })
  })

  // the main page's settings panel: logged in as admin? (log in there with POST /setup/login)
  app.get('/setup/whoami', (req, res) => {
    const admin = isValidSession(req)
    res.set('Cache-Control', 'no-store').json({ admin, operator: !admin && require('./operator').isValidSession(req) })
  })
  require('./lock').register(app, express, isValidSession, security.clientIp)   // control lock (modules/lock.js)
  app.post('/setup/logout', (req, res) => {
    const m = (req.headers.cookie || '').match(/setup_session=([a-f0-9]+)/)
    if (m) activeSessions.delete(m[1])
    res.setHeader('Set-Cookie', [security.sessionCookie(req, '', 0), require('./operator').close(req)])
    res.json({ ok: true })
  })

  // Setup page - protejat
  app.get('/setup', requireAuth, (req, res) => {
    const uiTheme = String(readConfig().ui?.theme || 'cyan').replace(/[^a-z0-9_-]/gi, '') || 'cyan'
    res.send(require('./plugins').injectSetup(setupHTML.replace('__UI_THEME__', uiTheme).split('__SRV_NAME__').join(srvNameHtml())))
  })

  // Get current config
  app.get('/setup/config', requireAuth, (req, res) => {
    // fara parola / hash: pagina nu are nevoie de ele
    const { auth, ...cfg } = readConfig()
    res.json(cfg)
  })

  // List serial ports
  app.get('/setup/ports', requireAuth, async (req, res) => {
    const ports = await getSerialPorts()
    res.json(ports)
  })

  // List audio devices
  app.get('/setup/audio', requireAuth, async (req, res) => {
    const devices = await getAudioDevices()
    res.json(devices)
  })

  // Active web/audio clients
  app.get('/setup/clients', requireAuth, (req, res) => {
    res.json(getClientSnapshot())
  })

  // Save config
  app.post('/setup/save', requireAuth, express.json(), (req, res) => {
    try {
      const existing = readConfig()
      // setari care nu apar in pagina (ex. hdMap.saveRaw) raman cum erau
      const hdMap = { ...(existing.hdMap || {}), ...(req.body.hdMap || {}) }
      // antena curenta nu e in pagina de setup: o pastram (altfel revenea pe A la fiecare Save)
      const antenna = { ...(req.body.antenna || {}), current: existing.antenna?.current || 0 }
      saveConfig({ ...req.body, hdMap, antenna, auth: existing.auth, chipFw: existing.chipFw })
      // Regiune RDS schimbata -> de-emfaza trece pe implicitul noii regiuni
      // (RBDS = 75us, RDS = 50us); utilizatorul o poate schimba apoi din pagina
      const oldRegion = existing.rds?.region === 'rbds' ? 'rbds' : 'rds'
      const newRegion = req.body.rds?.region === 'rbds' ? 'rbds' : 'rds'
      if (oldRegion !== newRegion) {
        try {
          const { saveLastState } = require('./laststate')
          const de = newRegion === 'rbds' ? 75 : 50
          saveLastState({ deemph: de })
          const { getPort } = require('./serial')
          const { state } = require('./state')
          const p = getPort()
          if (p && p.isOpen && state.mode === 'fm') p.write(`DEEMPH=${de}\n`)
          require('./websocket').broadcast({ type: 'deemph', data: de })
        } catch(e) {}
      }
      // Antenna by mode: the antenna of the current mode at once; the selector of the main page shows / hides
      try {
        const A = require('./antenna'), cfgA = readConfig()
        const { state } = require('./state')
        const { broadcast } = require('./websocket')
        if (A.byBand(cfgA)) {
          const ant = A.inputFor(cfgA, state.mode === 'fm' ? 'fm' : 'dab')
          const p = require('./serial').getPort()
          if (p && p.isOpen && !state.scanning && !state.dabWatch?.running) { p.write(`Z=${ant}\n`); state.antenna = ant; broadcast({ type: 'antenna', data: ant }) }
        }
        broadcast({ type: 'antennaEnabled', data: cfgA.antenna?.enabled === true && !A.byBand(cfgA) })
      } catch(e) {}
      // Aplica LEDS imediat fara restart
      try {
        const { getPort } = require('./serial')
        const p = getPort()
        if (p && p.isOpen) p.write(`LEDS=${req.body.leds?.enabled ? 1 : 0}\n`)
      } catch(e) {}
      // Propaga tema si regiunea RDS catre toti clientii fara restart
      try {
        const { broadcast } = require('./websocket')
        broadcast({ type: 'uiSettings', uiTheme: req.body.ui?.theme || 'cyan', uiSkin: req.body.ui?.skin || 'modern', rdsRegion: req.body.rds?.region || 'rds' })
      } catch(e) {}
      res.json({ ok: true })
    } catch(e) {
      res.status(500).json({ error: e.message })
    }
  })

}

module.exports = { registerSetup, isValidSession }
