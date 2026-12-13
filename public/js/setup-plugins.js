// Setup -> Plugins: the list of plugins/<name>/ folders, on / off and the settings each one
// declares in its plugin.json (modules/plugins.js). Loaded only by the Setup page.
(function () {
  'use strict'
  const box = document.getElementById('pluginsList')
  if (!box) return
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  function field(p, f) {
    const id = 'plg_' + p.name + '_' + f.key
    const help = f.help ? '<div class="current-val">' + esc(f.help) + '</div>' : ''
    if (f.type === 'checkbox') {
      return '<div class="toggle-wrap" style="margin-top:10px"><label class="toggle"><input type="checkbox" id="' + id + '" data-key="' + esc(f.key) + '"' +
        (f.value ? ' checked' : '') + '><span class="toggle-slider"></span></label><span>' + esc(f.label) + '</span></div>' + help
    }
    let inp
    if (f.type === 'select') {
      inp = '<select id="' + id + '" data-key="' + esc(f.key) + '">' + (f.options || []).map(o =>
        '<option value="' + esc(o.value) + '"' + (String(o.value) === String(f.value) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('') + '</select>'
    } else {
      const num = f.type === 'number'
      inp = '<input type="' + (f.type === 'password' ? 'password' : num ? 'number' : 'text') + '" id="' + id + '" data-key="' + esc(f.key) + '" value="' + esc(f.value) + '"' +
        (num && f.min !== undefined ? ' min="' + f.min + '"' : '') + (num && f.max !== undefined ? ' max="' + f.max + '"' : '') + (num && f.step !== undefined ? ' step="' + f.step + '"' : '') +
        (f.type === 'password' ? ' autocomplete="new-password" placeholder="' + (f.set ? 'saved (empty: keep it)' : '') + '"' : '') + '>'
    }
    return '<label style="margin-top:8px">' + esc(f.label) + '</label>' + inp + help
  }

  function render(list) {
    if (!list.length) {
      box.innerHTML = 'No plugins installed. A plugin is a folder in <code>plugins/</code> next to the server (see <code>plugins/README.md</code>).'
      return
    }
    box.style.color = ''
    box.innerHTML = list.map(p => {
      const state = !p.enabled ? 'off' : p.error ? 'error' : p.running ? 'running' : 'starts after a restart'
      const col = p.error && p.enabled ? 'var(--error)' : p.running && p.enabled ? 'var(--accent)' : 'var(--text-dim)'
      return '<div class="plg" data-name="' + esc(p.name) + '" style="padding:12px 0; border-top:1px solid rgba(255,255,255,.07)">' +
        '<div class="toggle-wrap"><label class="toggle"><input type="checkbox" class="plg-on"' + (p.enabled ? ' checked' : '') + '><span class="toggle-slider"></span></label>' +
        '<span><b>' + esc(p.title) + '</b>' + (p.version ? ' <span style="color:var(--text-dim)">' + esc(p.version) + '</span>' : '') +
        ' <span style="color:' + col + '; font-size:12px">· ' + esc(state) + '</span></span></div>' +
        (p.description ? '<div class="current-val" style="margin-top:4px">' + esc(p.description) + (p.author ? ' (' + esc(p.author) + ')' : '') + '</div>' : '') +
        (p.error && p.enabled ? '<div class="current-val" style="color:var(--error)">' + esc(p.error) + '</div>' : '') +
        (p.settings.length ? '<div class="plg-set" style="max-width:420px">' + p.settings.map(f => field(p, f)).join('') + '</div>' : '') +
        '<div style="margin-top:10px; display:flex; align-items:center; gap:12px"><button type="button" class="btn btn-secondary plg-save" style="width:auto">Save</button>' +
        '<span class="plg-msg" style="font-size:12px; color:var(--text-dim)"></span></div></div>'
    }).join('')
    box.querySelectorAll('.plg').forEach(el => {
      el.querySelector('.plg-save').onclick = () => save(el)
    })
  }

  async function save(el) {
    const msg = el.querySelector('.plg-msg')
    const settings = {}
    el.querySelectorAll('[data-key]').forEach(i => { settings[i.dataset.key] = i.type === 'checkbox' ? i.checked : i.value })
    msg.style.color = ''; msg.textContent = 'Saving...'
    try {
      const r = await fetch('/setup/plugins/save', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: el.dataset.name, enabled: el.querySelector('.plg-on').checked, settings }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'error ' + r.status)
      msg.style.color = j.restart ? 'var(--warn, #ffab40)' : 'var(--accent)'
      msg.textContent = j.restart ? 'Saved. Restart the server to apply.' : 'Saved and applied.'
      el.querySelectorAll('input[type=password]').forEach(i => { if (i.value) { i.value = ''; i.placeholder = 'saved (empty: keep it)' } })
    } catch (e) {
      msg.style.color = 'var(--error)'; msg.textContent = e.message
    }
  }

  fetch('/setup/plugins', { cache: 'no-store', credentials: 'same-origin' }).then(r => r.json()).then(j => render(j.plugins || []))
    .catch(() => { box.textContent = 'The list of plugins could not be read.' })
})()
