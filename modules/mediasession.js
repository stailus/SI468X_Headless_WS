const express = require('express')
const crypto = require('crypto')

// Media Session artwork: clientul (media-session.js) randeaza pe canvas
// artwork-ul pentru lock screen (iOS nu accepta data: URLs ca artwork) si-l
// urca aici ca base64 JPEG. Serverul il tine DOAR IN MEMORIE (fara scrieri pe
// card — important pe Raspberry Pi) si il serveste la /media-session/<nume>.
//
// Fiecare set primeste un hash de continut in nume (aceeasi imagine -> acelasi
// URL; imagine noua -> URL nou, altfel Chrome nu re-improspateaza artwork-ul
// pentru acelasi URL). Se pastreaza ultimele MAX_FILES fisiere (LRU).
const EXT_BY_TYPE = { jpeg: 'jpg', png: 'png', webp: 'webp' }
const MAX_FILES = 60
// Limite (ruta e publica): fara ele oricine putea urca 60 x 4 MB in memorie
const MAX_STORE_BYTES = 24 * 1024 * 1024   // total in memorie
const MAX_IMAGE_B64   = 600 * 1024         // ~450 KB pe imagine (512 px JPEG are ~50-150 KB)
const MAX_IMAGES      = 8                  // clientul trimite 6 marimi (96..512)
const store = new Map()   // nume fisier -> { buf, mime }
let storeBytes = 0

function sanitizeName(name) {
  const clean = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return clean || 'station'
}

function putArtwork(file, buf, mime) {
  const old = store.get(file)
  if (old) { storeBytes -= old.buf.length; store.delete(file) }   // re-inserat = cel mai recent
  store.set(file, { buf, mime })
  storeBytes += buf.length
  while (store.size > MAX_FILES || storeBytes > MAX_STORE_BYTES) {
    const k = store.keys().next().value
    storeBytes -= store.get(k).buf.length
    store.delete(k)
  }
}

function registerMediaSession(app) {
  app.post('/api/media-session-artwork', express.json({ limit: '2mb' }), (req, res) => {
    try {
      const { name, images } = req.body || {}
      if (!Array.isArray(images) || !images.length || images.length > MAX_IMAGES) {
        return res.status(400).json({ error: 'no images' })
      }
      const safeName = sanitizeName(name)
      const decoded = []
      const hash = crypto.createHash('sha1')
      for (const img of images) {
        const size = parseInt(img && img.size, 10)
        const dataUrl = String((img && img.dataUrl) || '')
        if (dataUrl.length > MAX_IMAGE_B64) continue
        const match = dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/)
        if (!size || size < 16 || size > 2048 || !match) continue
        const buf = Buffer.from(match[2], 'base64')
        hash.update(buf)
        decoded.push({ size, ext: EXT_BY_TYPE[match[1]], mime: `image/${match[1]}`, buf })
      }
      if (!decoded.length) return res.status(400).json({ error: 'no valid images' })
      const digest = hash.digest('hex').slice(0, 8)
      const artwork = decoded.map(d => {
        const file = `${safeName}-${digest}-${d.size}.${d.ext}`
        putArtwork(file, d.buf, d.mime)
        return { src: `/media-session/${file}`, sizes: `${d.size}x${d.size}`, type: d.mime }
      })
      res.json({ ok: true, artwork })
    } catch (e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.get('/media-session/:file', (req, res) => {
    const entry = store.get(req.params.file)
    if (!entry) return res.status(404).end()
    putArtwork(req.params.file, entry.buf, entry.mime)   // folosit recent
    res.setHeader('Content-Type', entry.mime)
    res.setHeader('Cache-Control', 'no-cache')
    res.end(entry.buf)
  })
}

module.exports = { registerMediaSession }
