// fmlogo-db.js — firul separat al bazei de emitatoare FM (vezi fmlogo.js). Raspunsul de la
// maps.fmdx.org si fisierul vechi sunt JSON-uri mari: citirea lor ar tine serverul pe loc cateva
// secunde pe o masina lenta, asa ca se face aici. Scrie fisierul cu o statie pe linie:
//   {"v":4,"lat":..,"lon":..,"ts":..,"n":N}
//   {"f":..,"pi":..,...}
'use strict'
const fs = require('fs')
const { parentPort, workerData: w } = require('worker_threads')

function haversine(lat1, lon1, lat2, lon2) {
  const r = 6371, rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}
function write(lat, lon, ts, list) {
  fs.mkdirSync(w.dir, { recursive: true })
  const tmp = w.file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ v: w.ver, lat, lon, ts, n: list.length }) + '\n' + list.map(s => JSON.stringify(s)).join('\n') + '\n')
  fs.renameSync(tmp, w.file)
  return list.length
}

;(async () => {
  if (w.mode === 'convert') {
    const j = JSON.parse(fs.readFileSync(w.file, 'utf8'))
    // versiunea 3 are aceleasi campuri: isi pastreaza varsta; mai veche: se redescarca (ts 0)
    return write(j.lat, j.lon, j.v === 3 ? (j.ts || 0) : 0, j.stations || [])
  }
  const res = await fetch(w.url, { signal: AbortSignal.timeout(90000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const j = await res.json()
  const out = []
  for (const [locId, loc] of Object.entries(j.locations || {})) {
    if (!loc || !loc.itu || loc.lat == null || loc.lon == null) continue
    if (haversine(w.lat, w.lon, loc.lat, loc.lon) > w.maxKm) continue
    for (const s of loc.stations || []) {
      if (!s || s.inactive) continue
      const f = Number(s.freq)
      if (!(f >= 87.5 && f <= 108)) continue
      const pi = String(s.pi || '').toUpperCase().trim()   // poate lipsi (ex. intrari -HD)
      out.push({ f, pi, ps: s.ps || '', e: Number(s.erp) || 0, n: s.station || '', i: loc.itu, la: loc.lat, lo: loc.lon,
                 l: loc.name || loc.location || loc.city || '', s: locId, p: s.pol || '' })
    }
  }
  return write(w.lat, w.lon, Date.now(), out)
})().then(n => parentPort.postMessage({ n }), e => parentPort.postMessage({ error: e.message }))
