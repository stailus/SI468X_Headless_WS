const express = require('express')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// Media Session artwork: clientul (media-session.js) randeaza pe canvas
// artwork-ul pentru lock screen (iOS nu accepta data: URLs ca artwork) si-l
// urca aici ca base64 JPEG. Serverul salveaza fisierele in data/media-session
// (runtime, ignorat de git) si le serveste la /media-session/<nume>-<size>.<ext>
//
// Fiecare set primeste un hash de continut in nume (aceeasi imagine -> acelasi
// URL cache-abil; imagine noua -> URL nou, altfel Chrome nu re-improspateaza
// artwork-ul pentru acelasi URL). Fisierele vechi sunt taiate la MAX_FILES.
const ARTWORK_DIR = path.join(__dirname, '../data/media-session')
const EXT_BY_TYPE = { jpeg: 'jpg', png: 'png', webp: 'webp' }
const MAX_FILES = 60

function sanitizeName(name) {
  const clean = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return clean || 'station'
}

function pruneArtworkDir() {
  try {
    const files = fs.readdirSync(ARTWORK_DIR).map(f => {
      const p = path.join(ARTWORK_DIR, f)
      return { p, mtime: fs.statSync(p).mtimeMs }
    }).sort((a, b) => b.mtime - a.mtime)
    for (const entry of files.slice(MAX_FILES)) {
      try { fs.unlinkSync(entry.p) } catch (e) {}
    }
  } catch (e) {}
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
      fs.mkdirSync(ARTWORK_DIR, { recursive: true })
      const artwork = decoded.map(d => {
        const file = `${safeName}-${digest}-${d.size}.${d.ext}`
        fs.writeFileSync(path.join(ARTWORK_DIR, file), d.buf)
        return { src: `/media-session/${file}`, sizes: `${d.size}x${d.size}`, type: d.mime }
      })
      pruneArtworkDir()
      res.json({ ok: true, artwork })
    } catch (e) {
      res.status(500).json({ error: e.message })
    }
  })

  app.use('/media-session', express.static(ARTWORK_DIR, {
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache')
  }))
}

module.exports = { registerMediaSession }
