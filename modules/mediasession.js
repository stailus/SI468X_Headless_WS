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
const store = new Map()   // nume fisier -> { buf, mime }

function sanitizeName(name) {
  const clean = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return clean || 'station'
}

function putArtwork(file, buf, mime) {
  store.delete(file)              // re-inserat = cel mai recent
  store.set(file, { buf, mime })
  while (store.size > MAX_FILES) store.delete(store.keys().next().value)
}

function registerMediaSession(app) {
  app.post('/api/media-session-artwork', express.json({ limit: '4mb' }), (req, res) => {
    try {
      const { name, images } = req.body || {}
      if (!Array.isArray(images) || !images.length) {
        return res.status(400).json({ error: 'no images' })
      }
      const safeName = sanitizeName(name)
      const decoded = []
      const hash = crypto.createHash('sha1')
      for (const img of images) {
        const size = parseInt(img && img.size, 10)
        const dataUrl = String((img && img.dataUrl) || '')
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
