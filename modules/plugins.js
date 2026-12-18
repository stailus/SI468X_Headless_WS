// plugins.js — plugins: a folder plugins/<name>/ next to server.js (a git clone or an unpacked
// archive; the folder is not part of the webserver's repository). Full description for plugin
// authors: plugins/README.md.
//
//   plugins/<name>/plugin.json   title, version, description, settings (optional)
//   plugins/<name>/server.js     module.exports = api => { ... }       (optional)
//   plugins/<name>/client.js     its tile and panel in the page's plugin bar (optional)
//   plugins/<name>/public/       served as /plugins/<name>/...         (optional)
//
// A plugin installs nothing: it uses Node's own modules and the webserver's packages. What it
// has to keep (settings, state) lives in data/, not in its folder, so the folder stays as it
// was downloaded and can be updated by replacing it.
//
//   data/plugins.json            on / off and the settings of each plugin (Setup -> Plugins)
//   data/plugins/<name>/         the plugin's own files (api.store)
'use strict'
const fs = require('fs')
const path = require('path')
const { info, warn } = require('./logger')

const DIR = path.join(__dirname, '..', 'plugins')
const DATA = path.join(__dirname, '..', 'data')
const CFG = path.join(DATA, 'plugins.json')
const NAME_OK = /^[a-z0-9][a-z0-9_-]{0,39}$/i
const TYPES = ['text', 'number', 'password', 'checkbox', 'select']

const plugins = new Map()        // name -> { name, dir, manifest, enabled, loaded, error, client, onSettings }
const taps = new Set()           // tuner.on(): every message that goes to the pages
let clients = []

function readCfg() { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')) || {} } catch (e) { return {} } }
function writeCfg(c) {
  fs.mkdirSync(DATA, { recursive: true })
  const tmp = CFG + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2))
  fs.renameSync(tmp, CFG)
}

function list() {
  let names = []
  try { names = fs.readdirSync(DIR).filter(n => NAME_OK.test(n) && fs.statSync(path.join(DIR, n)).isDirectory()) } catch (e) {}
  return names.sort()
}

// plugin.json: everything optional; what is wrong in it is dropped, not fatal
function readManifest(dir, name) {
  let m = {}
  try { m = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) || {} } catch (e) {}
  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : ''
  const settings = (Array.isArray(m.settings) ? m.settings : []).filter(f => f && NAME_OK.test(String(f.key || '')) && TYPES.includes(f.type || 'text')).slice(0, 40).map(f => ({
    key: String(f.key), type: f.type || 'text', label: str(f.label, 80) || String(f.key), help: str(f.help, 300),
    default: f.default !== undefined ? f.default : (f.type === 'checkbox' ? false : f.type === 'number' ? 0 : ''),
    options: f.type === 'select' && Array.isArray(f.options) ? f.options.slice(0, 40).map(o => typeof o === 'object' && o ? { value: String(o.value), label: str(String(o.label ?? o.value), 80) } : { value: String(o), label: String(o).slice(0, 80) }) : undefined,
    min: typeof f.min === 'number' ? f.min : undefined, max: typeof f.max === 'number' ? f.max : undefined, step: typeof f.step === 'number' ? f.step : undefined
  }))
  return {
    title: str(m.title, 60) || name, version: str(m.version, 20), description: str(m.description, 400), author: str(m.author, 80),
    platforms: Array.isArray(m.platforms) ? m.platforms.map(String) : null,
    restart: m.restart === true,                   // settings apply only after a restart of the webserver
    enabledDefault: m.enabled !== false,           // "enabled": false -> off until switched on in Setup
    access: m.access === 'all' ? 'all' : 'admin',  // who sees it in the page's plugin bar (its routes guard themselves)
    panel: ['wide', 'window'].includes(m.panel) ? m.panel : 'normal',
    settings
  }
}

// the settings of a plugin: what Setup saved over the defaults of plugin.json, by type
function settingsOf(p, saved) {
  const out = {}
  for (const f of p.manifest.settings) {
    let v = saved && saved[f.key] !== undefined ? saved[f.key] : f.default
    if (f.type === 'checkbox') v = v === true || v === 'true'
    else if (f.type === 'number') { v = Number(v); if (!isFinite(v)) v = Number(f.default) || 0; if (f.min !== undefined) v = Math.max(f.min, v); if (f.max !== undefined) v = Math.min(f.max, v) }
    else { v = String(v ?? '').slice(0, 500); if (f.type === 'select' && f.options && !f.options.some(o => o.value === v)) v = String(f.default ?? '') }
    out[f.key] = v
  }
  return out
}

function makeApi(p, app, express, requireAdmin, isValidSession) {
  const sdir = path.join(DATA, 'plugins', p.name)
  const fileOf = f => { const n = String(f || 'state').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'state'; return path.join(sdir, n + '.json') }
  return {
    name: p.name, dir: p.dir, platform: process.platform,
    app, express, requireAdmin, isAdmin: isValidSession,
    info, warn,
    broadcast: msg => { try { require('./websocket').broadcast(msg) } catch (e) {} },
    // settings from Setup -> Plugins (plugin.json "settings"); onSettings: called after a save
    settings: () => settingsOf(p, (readCfg()[p.name] || {}).settings),
    onSettings: fn => { if (typeof fn === 'function') p.onSettings = fn },
    // the plugin's own JSON files, in data/plugins/<name>/
    store: {
      dir: sdir,
      read(file, def) { try { return JSON.parse(fs.readFileSync(fileOf(file), 'utf8')) } catch (e) { return def } },
      write(file, obj) { fs.mkdirSync(sdir, { recursive: true }); const f = fileOf(file); fs.writeFileSync(f + '.tmp', JSON.stringify(obj, null, 2)); fs.renameSync(f + '.tmp', f) }
    },
    tuner: {
      // a snapshot of what is tuned
      state() {
        const { state } = require('./state')
        const svc = (state.servicesList || []).find(s => String(s.id) === String(state.service))
        return { mode: state.mode, enabled: !!state.enabled, scanning: !!state.scanning,
          fmFreq: state.fmFreq != null ? parseInt(state.fmFreq) : null, fmPS: state.fmPS || null, fmPI: state.fmPI || null,
          hdProgram: state.hdCurrentProgram ?? null,
          channel: state.tune ?? null, ensemble: state.ensembleName || null, service: state.service ?? null,
          serviceName: svc ? svc.name : null,
          services: (state.servicesList || []).map(s => ({ id: s.id, name: s.name })) }
      },
      // the admin locked the receiver (modules/lock.js): a plugin open to everyone should not tune then
      locked() { return require('./lock').isLocked() },
      // what the last DAB scan found: the multiplexes with their services, as the page lists them (also those without signal now)
      scan() {
        const { state } = require('./state')
        return (state.scanResults || []).filter(r => r && (r.services || []).length).map(r => ({
          ch: r.ch, channel: r.name || '', ensemble: r.ensemble || '', ensembleId: r.ensembleId || '',
          services: (r.services || []).filter(s => s && s.name).map(s => ({ id: String(s.id), sid: s.sid || null, name: s.name })) }))
      },
      // the same commands a page sends ({ type: 'setFmFreq', freq: 99800 } ...), with the same checks
      command: msg => { try { return require('./websocket').pluginCommand(msg) } catch (e) { warn(`[${p.name}] command: ${e.message}`); return false } },
      // every message the webserver sends to the pages (fmFreq, mode, activeService, ...); returns "off"
      on(fn) { if (typeof fn !== 'function') return () => {}; const t = m => { try { fn(m) } catch (e) { warn(`[${p.name}] ${e.message}`) } }; taps.add(t); return () => taps.delete(t) }
    },
    audio: {
      format: { rate: 48000, channels: 2, bits: 16, encoding: 's16le' },
      // the decoded sound as it goes to the encoders; returns "off"
      onPcm(fn) { const a = require('./audio').pcmTap; a.on('chunk', fn); return () => a.off('chunk', fn) }
    }
  }
}

function load(app, express) {
  const { isValidSession } = require('./setup')
  const requireAdmin = (req, res, next) => isValidSession(req) ? next() : res.status(403).json({ error: 'not logged in' })
  const cfg = readCfg()
  clients = []
  for (const name of list()) {
    const dir = path.join(DIR, name)
    const p = { name, dir, manifest: readManifest(dir, name), enabled: false, loaded: false, error: '', client: false, onSettings: null }
    p.enabled = cfg[name]?.enabled ?? p.manifest.enabledDefault
    plugins.set(name, p)
    if (!p.enabled) { info(`[plugins] ${name}: off`); continue }
    if (p.manifest.platforms && !p.manifest.platforms.includes(process.platform)) {
      p.error = `not for this system (${process.platform}); works on: ${p.manifest.platforms.join(', ')}`
      warn(`[plugins] ${name}: ${p.error}`)
      continue
    }
    const srv = path.join(dir, 'server.js')
    if (fs.existsSync(srv)) {
      try {
        const init = require(srv)
        if (typeof init === 'function') init(makeApi(p, app, express, requireAdmin, isValidSession))
      } catch (e) {
        p.error = e.message
        warn(`[plugins] ${name}: ${e.message}`)
        continue
      }
    }
    p.loaded = true
    info(`[plugins] ${name}${p.manifest.version ? ' ' + p.manifest.version : ''}: loaded`)
    const cli = path.join(dir, 'client.js')
    if (fs.existsSync(cli)) {
      const guard = p.manifest.access === 'all' ? (req, res, next) => next() : requireAdmin
      app.get(`/plugins/${name}/client.js`, guard, (req, res) => res.set('Cache-Control', 'no-cache').type('application/javascript').sendFile(cli))
      clients.push(name); p.client = true
    }
    const pub = path.join(dir, 'public')
    if (fs.existsSync(pub)) app.use(`/plugins/${name}`, express.static(pub, { dotfiles: 'deny' }))
  }
  if (plugins.size) { try { require('./websocket').onBroadcast(m => { for (const t of taps) t(m) }) } catch (e) {} }

  // the page's plugin bar (public/js/plugins-ui.js): the plugins this visitor may see
  app.get('/plugins/list', (req, res) => {
    const admin = isValidSession(req)
    res.set('Cache-Control', 'no-store').json({ admin, plugins: [...plugins.values()].filter(p => p.loaded && p.client && (admin || p.manifest.access === 'all'))
      // v: the version and the time of the file, put in the address of client.js by the page. A proxy
      // in front (Cloudflare keeps .js in the browser for hours, whatever Cache-Control says) would
      // otherwise go on serving the old client.js after a plugin is updated.
      .map(p => {
        let v = String(p.manifest.version || '')
        try { v += '-' + Math.round(fs.statSync(path.join(p.dir, 'client.js')).mtimeMs / 1000).toString(36) } catch (e) {}
        return { name: p.name, title: p.manifest.title, access: p.manifest.access, panel: p.manifest.panel, v }
      }) })
  })

  // Setup -> Plugins
  app.get('/setup/plugins', requireAdmin, (req, res) => {
    const c = readCfg()
    res.set('Cache-Control', 'no-store').json({ plugins: [...plugins.values()].map(p => {
      const vals = settingsOf(p, (c[p.name] || {}).settings)
      return { name: p.name, title: p.manifest.title, version: p.manifest.version, description: p.manifest.description, author: p.manifest.author,
        enabled: c[p.name]?.enabled ?? p.manifest.enabledDefault, running: p.loaded, error: p.error,
        // a password is not sent back: "set" says there is one, an empty field on save keeps it
        settings: p.manifest.settings.map(f => ({ ...f, value: f.type === 'password' ? '' : vals[f.key], set: f.type === 'password' ? !!vals[f.key] : undefined })) }
    }) })
  })
  app.post('/setup/plugins/save', requireAdmin, express.json({ limit: '64kb' }), (req, res) => {
    const p = plugins.get(String(req.body?.name || ''))
    if (!p) return res.status(404).json({ error: 'no such plugin' })
    const c = readCfg()
    const cur = c[p.name] || {}
    const before = settingsOf(p, cur.settings)
    const inp = req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : {}
    const next = { ...before }
    for (const f of p.manifest.settings) {
      if (inp[f.key] === undefined) continue
      if (f.type === 'password' && inp[f.key] === '') continue          // empty: keep the one saved
      next[f.key] = inp[f.key]
    }
    const enabled = req.body?.enabled === undefined ? (cur.enabled ?? p.manifest.enabledDefault) : req.body.enabled !== false
    c[p.name] = { enabled, settings: settingsOf(p, next) }
    try { writeCfg(c) } catch (e) { return res.status(500).json({ error: e.message }) }
    const changed = JSON.stringify(before) !== JSON.stringify(c[p.name].settings)
    // on / off needs a restart (a plugin cannot be unloaded); settings: when the plugin says so or does not listen
    let restart = enabled !== p.enabled                 // differs from what was loaded at start
    if (changed && p.loaded) {
      if (p.manifest.restart || !p.onSettings) restart = true
      else { try { p.onSettings(c[p.name].settings) } catch (e) { warn(`[plugins] ${p.name}: ${e.message}`) } }
    }
    info(`[plugins] ${p.name}: saved from Setup (${enabled ? 'on' : 'off'}${changed ? ', settings changed' : ''})`)
    res.json({ ok: true, restart })
  })
}

// the main page: the plugin bar, which loads the client.js of the plugins the visitor may see
function inject(html) {
  if (!clients.length) return html
  return html.replace('</body>', '<script src="/js/plugins-ui.js?v=20261216-stamp"></script>\n</body>')
}

// the Setup page: the Plugins card (filled by public/js/setup-plugins.js), before "Connected Clients"
const SETUP_MARK = '    <div class="card card-full">\n      <div class="card-title">Connected Clients</div>'
function injectSetup(html) {
  const card = '    <div class="card card-full" id="pluginsCard">\n      <div class="card-title">Plugins</div>\n' +
    '      <div id="pluginsList" style="color:var(--text-dim)">Loading...</div>\n    </div>\n\n'
  const nl = html.includes('\r\n') ? '\r\n' : '\n'
  const mark = SETUP_MARK.replace(/\n/g, nl)
  if (!html.includes(mark)) return html
  return html.replace(mark, card.replace(/\n/g, nl) + mark).replace('</body>', '<script src="/js/setup-plugins.js?v=20261213d"></script>' + nl + '</body>')
}

module.exports = { load, inject, injectSetup }
