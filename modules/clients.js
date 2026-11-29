const geoip = require('geoip-lite')

const clients = new Map()
let nextClientId = 1

function cleanIp(value) {
  return String(value || '')
    .replace('::ffff:', '')
    .split(',')[0]
    .trim() || 'unknown'
}

// IP-ul real: X-Forwarded-For e luat in seama doar daca vine de la un proxy de
// incredere (security.js); altfel oricine si-ar putea pune ce IP vrea
function ipFromReq(req) {
  if (!req) return 'unknown'
  return cleanIp(require('./security').clientIp(req))
}

function locationForIp(ip) {
  const geo = geoip.lookup(ip)
  if (!geo) return 'Unknown'
  return [geo.city || 'Unknown city', geo.region, geo.country].filter(Boolean).join(', ')
}

function registerClient(type, reqOrIp, meta = {}) {
  const ip = typeof reqOrIp === 'string' ? cleanIp(reqOrIp) : ipFromReq(reqOrIp)
  const id = nextClientId++
  const now = Date.now()
  clients.set(id, {
    id,
    type,
    ip,
    location: locationForIp(ip),
    connectedAt: now,
    lastSeenAt: now,
    userAgent: meta.userAgent || (typeof reqOrIp === 'object' ? reqOrIp?.headers?.['user-agent'] : '') || '',
    codec: meta.codec || null,
  })
  return id
}

function touchClient(id) {
  const client = clients.get(id)
  if (client) client.lastSeenAt = Date.now()
}

function unregisterClient(id) {
  clients.delete(id)
}

function getClientSnapshot() {
  const now = Date.now()
  const rows = Array.from(clients.values())
    .sort((a, b) => a.ip.localeCompare(b.ip) || a.type.localeCompare(b.type))
    .map(client => ({
      ...client,
      connectedSeconds: Math.max(0, Math.round((now - client.connectedAt) / 1000)),
      idleSeconds: Math.max(0, Math.round((now - client.lastSeenAt) / 1000)),
    }))

  const byIp = new Map()
  for (const client of rows) {
    if (!byIp.has(client.ip)) {
      byIp.set(client.ip, {
        ip: client.ip,
        location: client.location,
        total: 0,
        dataWs: 0,
        audioWs: 0,
        stream: 0,
        firstConnectedAt: client.connectedAt,
        userAgents: [],
        audioCodecs: {},
        streamCodecs: {},
      })
    }
    const group = byIp.get(client.ip)
    group.total++
    if (client.type === 'data-ws') group.dataWs++
    if (client.type === 'audio-ws') group.audioWs++
    if (client.type === 'stream') group.stream++
    if (client.codec) {
      const bucket = client.type === 'audio-ws' ? group.audioCodecs : client.type === 'stream' ? group.streamCodecs : null
      if (bucket) bucket[client.codec] = (bucket[client.codec] || 0) + 1
    }
    group.firstConnectedAt = Math.min(group.firstConnectedAt, client.connectedAt)
    if (client.userAgent && !group.userAgents.includes(client.userAgent)) group.userAgents.push(client.userAgent)
  }

  return {
    generatedAt: now,
    total: rows.length,
    groups: Array.from(byIp.values()).map(group => ({
      ...group,
      connectedSeconds: Math.max(0, Math.round((now - group.firstConnectedAt) / 1000)),
    })),
    clients: rows,
  }
}

module.exports = {
  cleanIp,
  ipFromReq,
  locationForIp,
  registerClient,
  touchClient,
  unregisterClient,
  getClientSnapshot,
}
