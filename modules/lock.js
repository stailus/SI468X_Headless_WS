// lock.js — control lock: the admin keeps the receiver on what he is listening to.
// While it is on, visitors still hear and see everything, but nothing that changes the reception
// (mode, channel, frequency, service, HD program, seek, scan, antenna, EPG download) is taken from
// them; only a logged-in admin can control the receiver. It stays on, also over a restart, until an
// admin turns it off (data/lock.json).
//
// A page tells the server it is an admin's over its data connection with a one-time token: the
// connection was opened before the login, so it does not carry the session cookie. The page gets the
// token from /setup/ws-token (which does need the cookie) and sends { type: 'auth', token }.
// The token carries the role: admin, or operator (tune password), who passes the lock and nothing else.
'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { info, warn } = require('./logger')

const FILE = path.resolve('./data/lock.json')
let locked = false
try { locked = !!JSON.parse(fs.readFileSync(FILE, 'utf8')).locked } catch (e) {}

function isLocked() { return locked }

function set(on, who) {
  on = !!on
  if (on === locked) return locked
  locked = on
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ locked, since: new Date().toISOString() })) }
  catch (e) { warn(`Control lock: could not save (${e.message})`) }
  info(`Control lock ${locked ? 'ON' : 'off'} (admin ${who || '-'})`)
  try { require('./websocket').broadcast({ type: 'controlLock', data: locked }) } catch (e) {}
  return locked
}

// one-time tokens, good for 30 s
const tokens = new Map()
// role: 'admin', or 'operator' (logged in with the tune password, modules/operator.js)
function newToken(role) {
  const now = Date.now()
  for (const [t, e] of tokens) if (e.exp < now) tokens.delete(t)
  const t = crypto.randomBytes(16).toString('hex')
  tokens.set(t, { exp: now + 30000, role: role === 'admin' ? 'admin' : 'operator' })
  return t
}
// the role the token was given for, or null (unknown, used or expired)
function takeToken(t) {
  const e = tokens.get(t)
  tokens.delete(t)
  return e && e.exp >= Date.now() ? e.role : null
}

function register(app, express, isValidSession, clientIp) {
  const admin = (req, res) => { if (isValidSession(req)) return true; res.status(401).json({ error: 'not logged in' }); return false }
  app.get('/setup/ws-token', (req, res) => {
    const role = isValidSession(req) ? 'admin' : require('./operator').isValidSession(req) ? 'operator' : null
    if (!role) return res.status(401).json({ error: 'not logged in' })
    res.set('Cache-Control', 'no-store').json({ token: newToken(role) })
  })
  app.get('/setup/lock', (req, res) => res.set('Cache-Control', 'no-store').json({ locked }))
  app.post('/setup/lock', express.json(), (req, res) => {
    if (!admin(req, res)) return
    res.json({ locked: set(!!(req.body && req.body.locked), clientIp ? clientIp(req) : '') })
  })
}

module.exports = { isLocked, set, newToken, takeToken, register }
