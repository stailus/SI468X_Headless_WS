// security.js — functii comune de securitate
//  - IP-ul real al clientului (X-Forwarded-For acceptat DOAR de la proxy-uri de incredere)
//  - parola de setup: hash scrypt (nu mai stam parola in clar in config.json)
//  - limitarea incercarilor de login (brute force)
//  - headere HTTP de protectie

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const proxyaddr = require('proxy-addr')

const CONFIG_PATH = path.join(__dirname, '../config.json')
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) } catch (e) { return {} }
}

// ── Proxy de incredere ───────────────────────────────────────────────────────
// Implicit: doar proxy-uri locale (cloudflared / Caddy / nginx pe aceeasi masina sau
// in LAN). Daca serverul e expus direct, X-Forwarded-For trimis de oricine e ignorat.
// Altceva: config.server.trustProxy (ex. true, "loopback", lista de IP-uri / CIDR).
const DEFAULT_TRUST = 'loopback, linklocal, uniquelocal'
function trustSetting() {
  const v = readConfig().server?.trustProxy
  return (v === undefined || v === null || v === '') ? DEFAULT_TRUST : v
}
let _trustFn = null
function trustFn() {
  if (!_trustFn) {
    const t = trustSetting()
    // ca in Express: un sir "a, b, c" e o lista; un numar = cate hop-uri de proxy
    const list = typeof t === 'string' ? t.split(',').map(x => x.trim()).filter(Boolean) : t
    _trustFn = (t === true) ? () => true
      : (t === false) ? () => false
      : (typeof t === 'number') ? (addr, i) => i < t
      : proxyaddr.compile(list)
  }
  return _trustFn
}

// IP-ul clientului pentru orice cerere (HTTP sau upgrade WebSocket)
function clientIp(req) {
  try {
    if (!req.connection && req.socket) req.connection = req.socket
    return String(proxyaddr(req, trustFn()) || 'unknown').replace('::ffff:', '')
  } catch (e) {
    return String(req?.socket?.remoteAddress || 'unknown').replace('::ffff:', '')
  }
}

// ── Parola: scrypt ───────────────────────────────────────────────────────────
// format: "scrypt$<N>$<r>$<p>$<salt hex>$<hash hex>"
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 }

function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 })
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${hash.toString('hex')}`
}

// Not scryptSync: on a slow board it holds the whole server for up to a second (the audio stops for that long)
async function verifyHash(password, stored) {
  const parts = String(stored || '').split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, N, r, p, saltHex, hashHex] = parts
  const expected = Buffer.from(hashHex, 'hex')
  let got
  try {
    got = await new Promise((res, rej) => crypto.scrypt(String(password), Buffer.from(saltHex, 'hex'), expected.length,
      { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? rej(e) : res(k)))
  } catch (e) { return false }
  return got.length === expected.length && crypto.timingSafeEqual(got, expected)
}

// comparatie in timp constant pentru parola veche, in clar
function safeEqualStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

// the tune password (modules/operator.js) lives next to the admin one and survives its conversion
function keepTune(auth) { return auth && auth.tunePasswordHash ? { tunePasswordHash: auth.tunePasswordHash } : {} }
async function checkTunePassword(cfg, password) {
  if (typeof password !== 'string' || !password || !cfg?.auth?.tunePasswordHash) return false
  return verifyHash(password, cfg.auth.tunePasswordHash)
}

function hasPassword(cfg) {
  return !!(cfg?.auth?.passwordHash || cfg?.auth?.password)
}

// Verifica parola; o parola veche, in clar, e convertita pe loc in hash (o singura data)
async function checkPassword(cfg, password, saveConfig) {
  if (typeof password !== 'string' || !password) return false
  if (cfg.auth?.passwordHash) return verifyHash(password, cfg.auth.passwordHash)
  if (cfg.auth?.password && safeEqualStr(password, cfg.auth.password)) {
    try {
      cfg.auth = { passwordHash: hashPassword(password), ...keepTune(cfg.auth) }
      saveConfig(cfg)
    } catch (e) { /* ramane in clar; merge in continuare */ }
    return true
  }
  return false
}

// La pornire: daca exista parola in clar, o convertim imediat in hash
function migratePlaintextPassword(saveConfig) {
  const cfg = readConfig()
  if (cfg.auth?.password && !cfg.auth?.passwordHash) {
    cfg.auth = { passwordHash: hashPassword(cfg.auth.password), ...keepTune(cfg.auth) }
    saveConfig(cfg)
    return true
  }
  return false
}

// ── Limitare login ───────────────────────────────────────────────────────────
// Pe IP: 5 greseli in 15 min -> blocat 15 min. Global: 30 greseli in 15 min ->
// toate incercarile blocate 15 min (IP-urile se pot schimba / falsifica).
const WINDOW_MS = 15 * 60 * 1000
const PER_IP_MAX = 5
const GLOBAL_MAX = 30
const failsByIp = new Map()   // ip -> [timestamps]
let globalFails = []
let globalLockUntil = 0

function _prune(arr, now) { return arr.filter(t => now - t < WINDOW_MS) }

// null daca e voie, altfel secundele ramase
function loginBlocked(ip) {
  const now = Date.now()
  if (globalLockUntil > now) return Math.ceil((globalLockUntil - now) / 1000)
  const arr = _prune(failsByIp.get(ip) || [], now)
  if (arr.length >= PER_IP_MAX) return Math.ceil((arr[0] + WINDOW_MS - now) / 1000)
  return null
}

function loginFailed(ip) {
  const now = Date.now()
  const arr = _prune(failsByIp.get(ip) || [], now)
  arr.push(now)
  failsByIp.set(ip, arr)
  globalFails = _prune(globalFails, now)
  globalFails.push(now)
  if (globalFails.length >= GLOBAL_MAX) globalLockUntil = now + WINDOW_MS
  if (failsByIp.size > 5000) for (const [k, v] of failsByIp) if (!_prune(v, now).length) failsByIp.delete(k)
}

function loginSucceeded(ip) { failsByIp.delete(ip) }

// ── Headere HTTP ─────────────────────────────────────────────────────────────
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'")
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  next()
}

// Cookie de sesiune: HttpOnly, SameSite=Strict, Secure cand pagina e pe HTTPS
function sessionCookie(req, token, maxAgeSec) {
  const secure = req.secure ? '; Secure' : ''
  return `setup_session=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`
}

module.exports = {
  trustSetting, clientIp,
  hashPassword, hasPassword, checkPassword, checkTunePassword, migratePlaintextPassword,
  loginBlocked, loginFailed, loginSucceeded,
  securityHeaders, sessionCookie,
}
