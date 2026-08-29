const express = require('express')
const fs = require('fs')
const path = require('path')

// Media Session artwork: clientul (media-session.js) randeaza pe canvas
// artwork-ul pentru lock screen (iOS nu accepta data: URLs ca artwork) si-l
// urca aici ca base64 JPEG. Serverul salveaza fisierele in data/media-session
// (runtime, ignorat de git) si le serveste la /media-session/<nume>-<size>.<ext>
const ARTWORK_DIR = path.join(__dirname, '../data/media-session')
const EXT_BY_TYPE = { jpeg: 'jpg', png: 'png', webp: 'webp' }

function sanitizeName(name) {
  const clean = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return clean || 'station'
}

function registerMediaSession(app) {
  app.post('/api/media-session-artwork', express.json({ limit: '4mb' }), (req, res) => {
    try {
      const { name, images } = req.body || {}
      if (!Array.isArray(images) || !images.length) {
        return res.status(400).json({ error: 'no images' })
      }
      const safeName = sanitizeName(name)
      fs.mkdirSync(ARTWORK_DIR, { recursive: true })
      const artwork = []
      for (const img of images) {
        const size = parseInt(img && img.size, 10)
        const dataUrl = String((img && img.dataUrl) || '')
        const match = dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/)
        if (!size || size < 16 || size > 2048 || !match) continue
        const ext = EXT_BY_TYPE[match[1]]
        const file = `${safeName}-${size}.${ext}`
        fs.writeFileSync(path.join(ARTWORK_DIR, file), Buffer.from(match[2], 'base64'))
        artwork.push({ src: `/media-session/${file}`, sizes: `${size}x${size}`, type: `image/${match[1]}` })
      }
      if (!artwork.length) return res.status(400).json({ error: 'no valid images' })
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
