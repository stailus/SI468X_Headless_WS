// Demo (plugin): the page part. It registers a tile in the plugin bar; a click opens the panel.
(function () {
  'use strict'
  let timer = null, box = null
  const now = () => fetch('/plugins/demo/api/now', { cache: 'no-store' }).then(r => r.json())
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  async function draw() {
    if (!box) return
    const j = await now().catch(() => null)
    if (!box) return
    if (!j) { box.textContent = 'No answer from the server.'; return }
    const row = (k, v) => '<div style="display:flex; justify-content:space-between; gap:12px; padding:7px 0; border-top:1px solid rgba(255,255,255,.07)">' +
      '<span style="color:var(--text-dim, #9aa3ad)">' + k + '</span><b style="text-align:right">' + esc(v || '-') + '</b></div>'
    box.innerHTML = '<p style="margin:0 0 12px; font-size:15px; color:var(--text-bright, #fff)">' + esc(j.greeting) + '</p>' +
      row('Mode', String(j.mode || '').toUpperCase()) + row('Station', j.station) + row(j.mode === 'fm' ? 'Frequency' : 'Ensemble', j.where) +
      (j.changes == null ? '' : row('Station changes', String(j.changes))) + row('Plugin running for', j.upMinutes + ' min')
  }

  window.Si468xPlugins.register('demo', {
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.3l6.1-.7z"/></svg>',
    label: 'Demo',
    // the small line under the name of the tile
    status: async () => { const j = await now(); return j.station || j.where || '' },
    // a click on the tile: el is empty and ours until unmount()
    mount(el) { box = document.createElement('div'); el.appendChild(box); draw(); timer = setInterval(draw, 3000) },
    unmount() { clearInterval(timer); timer = null; box = null }
  })
})()
