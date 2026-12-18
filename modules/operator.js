// operator.js — the tune password: a second password, for people who may control the receiver while
// it is locked (modules/lock.js) but must not reach Setup.
//
// Someone logged in with it is an "operator": his commands pass the control lock, and that is all.
// He is NOT an admin: Setup, the plugins' admin parts and the lock switch itself all ask for the admin
// session (setup.js isValidSession), which this module never creates or touches. The operator has a
// session of his own, in a cookie of his own (tune_session), kept in a list of its own.
//
// The password is kept as a hash in config.json (auth.tunePasswordHash) and set in Setup. Changing or
// removing it ends every operator session.
'use strict'
const crypto = require('crypto')

const sessions = new Map()                     // token -> time of last use
const TTL = 7 * 24 * 60 * 60 * 1000            // 7 days without use (a restart of the server ends them too)

function isSet(cfg) { return !!(cfg && cfg.auth && cfg.auth.tunePasswordHash) }

function tokenOf(req) {
  const m = ((req.headers && req.headers.cookie) || '').match(/(?:^|;\s*)tune_session=([a-f0-9]{64})(?:;|$)/)
  return m ? m[1] : null
}
function isValidSession(req) {
  const t = tokenOf(req)
  if (!t) return false
  const ts = sessions.get(t)
  if (!ts) return false
  if (Date.now() - ts > TTL) { sessions.delete(t); return false }
  sessions.set(t, Date.now())
  return true
}
function cookie(req, token, maxAgeSec) {
  return `tune_session=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAgeSec}${req.secure ? '; Secure' : ''}`
}
// a new session; returns the Set-Cookie value
function open(req) {
  const now = Date.now()
  for (const [t, ts] of sessions) if (now - ts > TTL) sessions.delete(t)
  const token = crypto.randomBytes(32).toString('hex')
  sessions.set(token, now)
  return cookie(req, token, Math.floor(TTL / 1000))
}
// logout: returns the Set-Cookie value that clears the cookie
function close(req) {
  const t = tokenOf(req)
  if (t) sessions.delete(t)
  return cookie(req, '', 0)
}
// The tune password was changed or removed: every session ends, and so does the right of the pages
// already connected (their data connection remembers being an operator: it compares this number).
let epoch = 0
function dropAll() { sessions.clear(); epoch++ }
function currentEpoch() { return epoch }

module.exports = { isSet, isValidSession, open, close, dropAll, currentEpoch }
