// Demo (plugin): an example for everyone. The server part keeps a small count and answers one
// public route; the page part (client.js) shows a tile and a panel. Copy this folder under
// another name to start a plugin of your own (see plugins/README.md of the webserver).
'use strict'

module.exports = api => {
  let cfg = api.settings()                       // from Setup -> Plugins (plugin.json "settings")
  api.onSettings(s => { cfg = s })               // saved there again: apply at once, no restart

  // every message the webserver sends to the pages passes here; count the changes of station.
  // The same station is announced more than once (when the command leaves and again when the
  // receiver confirms it), so count only when what is tuned really differs from the last one.
  let changes = 0, last = null
  const since = Date.now()
  api.tuner.on(msg => {
    const now = msg.type === 'fmFreq' ? 'fm:' + parseInt(msg.data) : msg.type === 'activeService' ? 'dab:' + msg.ch + ':' + msg.id : null
    if (now === null || now === last) return
    if (last !== null) changes++
    last = now
  })

  // a public route (no api.requireAdmin): the plugin is for everyone, and it only reads
  api.app.get('/plugins/demo/api/now', (req, res) => {
    const t = api.tuner.state()
    res.set('Cache-Control', 'no-store').json({
      greeting: cfg.greeting,
      mode: t.mode,
      station: t.mode === 'fm' ? (t.fmPS || '').trim() : (t.serviceName || ''),
      where: t.mode === 'fm' ? (t.fmFreq ? (t.fmFreq / 1000).toFixed(1) + ' MHz' : '') : (t.ensemble || ''),
      changes: cfg.showCount ? changes : null,
      upMinutes: Math.round((Date.now() - since) / 60000)
    })
  })
  api.info('[demo] ready')
}
