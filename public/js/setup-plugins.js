// Setup -> Plugins: one row for each plugins/<name>/ folder (name, state, on / off, Settings);
// the settings a plugin declares in its plugin.json open in a window (modules/plugins.js).
// Loaded only by the Setup page.
(function () {
  'use strict'
  const box = document.getElementById('pluginsList')
  if (!box) return
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  let list = []

  const css = `
  #pluginsList .plg { display:flex; align-items:center; gap:12px; padding:9px 0; border-top:1px solid rgba(255,255,255,.07); }
  #pluginsList .plg:first-child { border-top:0; }
  #pluginsList .plg-name { flex:1; min-width:0; }
  #pluginsList .plg-name b { font-weight:600; }
  #pluginsList .plg-name .v { color:var(--text-dim); margin-left:4px; }
  #pluginsList .plg-st { font-size:12px; margin-left:8px; white-space:nowrap; }
  #pluginsList .plg-err { font-size:12px; color:var(--error); margin-top:2px; }
  #pluginsList .plg .toggle { flex:none; }
  #pluginsList .plg-cfg { width:auto; flex:none; margin:0; padding:6px 14px; }
  #pluginsList .plg-cfg[disabled] { visibility:hidden; }
  #plgModal { position:fixed; inset:0; z-index:5000; display:flex; align-items:center; justify-content:center; padding:16px;
    background:rgba(0,0,0,.6); }
  #plgModal .m { width:100%; max-width:460px; max-height:90vh; overflow-y:auto; box-sizing:border-box; padding:22px 24px;
    background:var(--panel, var(--bg)); border:1px solid rgba(255,255,255,.12); border-radius:12px; box-shadow:0 18px 50px rgba(0,0,0,.6); }
  #plgModal .m-title { font-size:16px; font-weight:600; color:var(--accent); }
  #plgModal .m-desc { font-size:12px; color:var(--text-dim); margin:6px 0 4px; line-height:1.45; }
  #plgModal .m-foot { display:flex; align-items:center; gap:10px; margin-top:18px; }
  #plgModal .m-foot .btn { width:auto; height:36px !important; min-height:0 !important; margin:0 !important; padding:0 18px !important; box-sizing:border-box !important; display:inline-flex; align-items:center;
    justify-content:center; font:inherit; font-size:12px; font-weight:600; letter-spacing:1px; line-height:1; border-width:1px; border-style:solid; }
  #plgModal .m-foot .m-save { border-color:transparent; }
  #plgModal .m-msg { flex:1; font-size:12px; color:var(--text-dim); }`
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style)

  function field(p, f) {
    const id = 'plg_' + p.name + '_' + f.key
    const help = f.help ? '<div class="current-val">' + esc(f.help) + '</div>' : ''
    if (f.type === 'checkbox') {
      return '<div class="toggle-wrap" style="margin-top:12px"><label class="toggle"><input type="checkbox" id="' + id + '" data-key="' + esc(f.key) + '"' +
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
    return '<label style="margin-top:10px">' + esc(f.label) + '</label>' + inp + help
  }

  const stateOf = p => !p.enabled ? ['off', 'var(--text-dim)'] : p.error ? ['error', 'var(--error)'] : p.running ? ['running', 'var(--accent)'] : ['starts after a restart', 'var(--warn, #ffab40)']

  function render() {
    if (!list.length) {
      box.innerHTML = 'No plugins installed. A plugin is a folder in <code>plugins/</code> next to the server (see <code>plugins/README.md</code>).'
      return
    }
    box.style.color = ''
    box.innerHTML = list.map(p => {
      const [txt, col] = stateOf(p)
      const note = p.enabled && !p.error && p.restart ? 'restart the server to apply' : p.enabled === false && p.running ? 'stops after a restart' : ''
      return '<div class="plg" data-name="' + esc(p.name) + '" title="' + esc(p.description) + '">' +
        '<div class="plg-name"><b>' + esc(p.title) + '</b>' + (p.version ? '<span class="v">' + esc(p.version) + '</span>' : '') +
        '<span class="plg-st" style="color:' + (note ? 'var(--warn, #ffab40)' : col) + '">· ' + esc(note || txt) + '</span>' +
        (p.error && p.enabled ? '<div class="plg-err">' + esc(p.error) + '</div>' : '') + '</div>' +
        '<label class="toggle" title="On / off"><input type="checkbox" class="plg-on"' + (p.enabled ? ' checked' : '') + '><span class="toggle-slider"></span></label>' +
        '<button type="button" class="btn btn-secondary plg-cfg"' + (p.settings.length ? '' : ' disabled') + '>Settings</button></div>'
    }).join('')
    box.querySelectorAll('.plg').forEach(el => {
      const p = list.find(x => x.name === el.dataset.name)
      el.querySelector('.plg-on').onchange = e => toggle(p, e.target)
      el.querySelector('.plg-cfg').onclick = () => openSettings(p)
    })
  }

  async function post(body) {
    const r = await fetch('/setup/plugins/save', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || 'error ' + r.status)
    return j
  }

  async function toggle(p, inp) {
    inp.disabled = true
    try {
      const j = await post({ name: p.name, enabled: inp.checked })
      p.enabled = inp.checked; p.restart = !!j.restart
    } catch (e) { inp.checked = p.enabled; alert(e.message) }
    render()
  }

  function closeModal() { const m = document.getElementById('plgModal'); if (m) m.remove(); document.removeEventListener('keydown', onEsc) }
  function onEsc(e) { if (e.key === 'Escape') closeModal() }
  function openSettings(p) {
    closeModal()
    const m = document.createElement('div'); m.id = 'plgModal'
    m.innerHTML = '<div class="m"><div class="m-title">' + esc(p.title) + (p.version ? ' <span style="color:var(--text-dim); font-weight:400; font-size:13px">' + esc(p.version) + '</span>' : '') + '</div>' +
      (p.description ? '<div class="m-desc">' + esc(p.description) + (p.author ? ' (' + esc(p.author) + ')' : '') + '</div>' : '') +
      p.settings.map(f => field(p, f)).join('') +
      '<div class="m-foot"><span class="m-msg"></span><button type="button" class="btn btn-secondary m-cancel">Close</button><button type="button" class="btn m-save">Save</button></div></div>'
    m.onclick = e => { if (e.target === m) closeModal() }
    document.body.appendChild(m)
    document.addEventListener('keydown', onEsc)
    m.querySelector('.m-cancel').onclick = closeModal
    m.querySelector('.m-save').onclick = async () => {
      const msg = m.querySelector('.m-msg'), settings = {}
      m.querySelectorAll('[data-key]').forEach(i => { settings[i.dataset.key] = i.type === 'checkbox' ? i.checked : i.value })
      msg.style.color = ''; msg.textContent = 'Saving...'
      try {
        const j = await post({ name: p.name, settings })
        await load()
        const np = list.find(x => x.name === p.name)
        if (np) { np.restart = !!j.restart || !!p.restart; render() }
        if (j.restart) { msg.style.color = 'var(--warn, #ffab40)'; msg.textContent = 'Saved. Restart the server to apply.' }
        else closeModal()
      } catch (e) { msg.style.color = 'var(--error)'; msg.textContent = e.message }
    }
    const first = m.querySelector('[data-key]'); if (first) first.focus()
  }

  async function load() {
    const keep = {}
    list.forEach(p => { keep[p.name] = p.restart })
    const j = await (await fetch('/setup/plugins', { cache: 'no-store', credentials: 'same-origin' })).json()
    list = (j.plugins || []).map(p => ({ ...p, restart: !!keep[p.name] }))
  }
  load().then(render).catch(() => { box.textContent = 'The list of plugins could not be read.' })
})()
