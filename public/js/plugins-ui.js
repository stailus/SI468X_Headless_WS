// The plugin bar of the main page: one button next to the gear opens a side panel with a tile
// for each plugin the visitor may see (plugins for everyone; plus the admin ones when logged in
// to Setup). A click on a tile opens that plugin's panel in the same side panel (or wider, or
// in a window: "panel" in its plugin.json). Loaded only when the server has plugins with a
// client.js (modules/plugins.js). For plugin authors: plugins/README.md.
//
//   Si468xPlugins.register('<name>', { icon, status(), mount(el, ctx), unmount() })
(function () {
  'use strict'
  const reg = new Map(), loaded = new Set()
  let list = [], btn = null, back = null, side = null, win = null, openState = false, current = null, statT = null

  const css = `
  #plgBtn { display:inline-flex; align-items:center; justify-content:center; margin-left:10px; padding:4px 8px; cursor:pointer;
    border:1px solid var(--border-strong, rgba(255,255,255,.12)); border-radius:8px; background:transparent; color:var(--text-dim, #9aa3ad); line-height:1; }
  #plgBtn:hover, #plgBtn.open { border-color:rgba(var(--accent-rgb, 88,219,171), .6); color:var(--accent, #58dbab); }
  #plgBtn svg { width:18px; height:18px; display:block; }
  #plgBack { position:fixed; inset:0; z-index:9998; background:rgba(0,0,0,.45); backdrop-filter:blur(3px); -webkit-backdrop-filter:blur(3px);
    opacity:0; pointer-events:none; transition:opacity .2s; }
  #plgBack.open { opacity:1; pointer-events:auto; }
  #plgSide { position:fixed; top:0; right:0; bottom:0; z-index:9999; width:300px; max-width:92vw; box-sizing:border-box; padding:28px 20px 20px;
    overflow-y:auto; background:var(--bg2, #1b2129); border-left:1px solid var(--border, #2a3a4c); box-shadow:-10px 0 30px rgba(0,0,0,.45);
    transform:translateX(100%); transition:transform .22s ease, width .18s ease; color:var(--text, #d5d9de); font:13px var(--font-ui, system-ui, sans-serif); }
  #plgSide.open { transform:translateX(0); }
  #plgSide.wide { width:520px; }
  #plgSide h2 { margin:0 0 16px; font-size:22px; font-weight:600; color:var(--accent, #58dbab); text-align:center; }
  #plgSide .p-x, #plgWin .p-x { position:absolute; top:10px; right:12px; border:0; background:none; color:var(--text-dim, #9aa3ad); font-size:22px; line-height:1; cursor:pointer; padding:2px 6px; }
  #plgSide .p-back { position:absolute; top:12px; left:12px; border:0; background:none; color:var(--text-dim, #9aa3ad); cursor:pointer; padding:2px 6px;
    font:600 12px var(--font-ui, system-ui, sans-serif); display:none; }
  #plgSide.in .p-back { display:block; }
  #plgSide .p-x:hover, #plgSide .p-back:hover, #plgWin .p-x:hover { color:var(--text-bright, #fff); }
  #plgGrid { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:10px; }
  #plgSide.in #plgGrid { display:none; }
  .plg-tile { aspect-ratio:1/1; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px; padding:4px; cursor:pointer;
    border:1px solid var(--border-strong, rgba(255,255,255,.12)); border-radius:12px; background:rgba(255,255,255,.03); color:var(--text, #d5d9de);
    font:600 11px var(--font-ui, system-ui, sans-serif); min-width:0; }
  .plg-tile:hover { border-color:rgba(var(--accent-rgb, 88,219,171), .6); background:rgba(var(--accent-rgb, 88,219,171), .08); }
  .plg-tile .i { color:var(--accent, #58dbab); height:26px; display:flex; align-items:center; }
  .plg-tile .i svg { width:26px; height:26px; display:block; }
  .plg-tile .n { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .plg-tile .s { font-weight:500; font-size:10px; color:var(--text-dim, #9aa3ad); min-height:12px; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .plg-tile.live .s { color:var(--accent, #58dbab); }
  #plgBody { display:none; }
  #plgSide.in #plgBody { display:block; }
  #plgWin { position:fixed; inset:0; z-index:10000; display:none; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.6); }
  #plgWin.open { display:flex; }
  #plgWin .w { position:relative; width:100%; max-width:900px; max-height:92vh; overflow:auto; box-sizing:border-box; padding:26px 22px 20px;
    background:var(--bg2, #1b2129); border:1px solid var(--border-strong, rgba(255,255,255,.12)); border-radius:14px; box-shadow:0 18px 50px rgba(0,0,0,.6);
    color:var(--text, #d5d9de); font:13px var(--font-ui, system-ui, sans-serif); }
  #plgWin h2 { margin:0 0 14px; font-size:18px; font-weight:600; color:var(--accent, #58dbab); }
  @media (max-width: 600px) { #plgSide, #plgSide.wide { width:100vw; max-width:100vw; } }`

  const PUZZLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M4 7h3a1 1 0 0 0 1-1V5a2 2 0 0 1 4 0v1a1 1 0 0 0 1 1h3a1 1 0 0 1 1 1v3a1 1 0 0 0 1 1h1a2 2 0 0 1 0 4h-1a1 1 0 0 0-1 1v3a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-1a2 2 0 0 0-4 0v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a2 2 0 0 0 0-4H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1"/></svg>'
  const BOX = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="16" rx="3"/></svg>'
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

  const visible = () => list.filter(p => reg.has(p.name))

  function build() {
    if (side) return
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st)
    back = document.createElement('div'); back.id = 'plgBack'; back.onclick = () => toggle(false)
    side = document.createElement('aside'); side.id = 'plgSide'
    side.innerHTML = '<button type="button" class="p-back">&#8592; Plugins</button><button type="button" class="p-x" aria-label="Close">&times;</button>' +
      '<h2>Plugins</h2><div id="plgGrid"></div><div id="plgBody"></div>'
    win = document.createElement('div'); win.id = 'plgWin'
    win.innerHTML = '<div class="w"><button type="button" class="p-x" aria-label="Close">&times;</button><h2></h2><div class="b"></div></div>'
    document.body.append(back, side, win)
    side.querySelector('.p-x').onclick = () => toggle(false)
    side.querySelector('.p-back').onclick = () => closePanel()
    win.querySelector('.p-x').onclick = () => closePanel()
    win.onclick = e => { if (e.target === win) closePanel() }
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return
      if (current) closePanel(); else if (openState) toggle(false)
    })
  }

  function updateButton() {
    const any = visible().length > 0
    if (any && !btn) {
      build()
      btn = document.createElement('button')
      btn.id = 'plgBtn'; btn.type = 'button'; btn.title = 'Plugins'; btn.innerHTML = PUZZLE
      btn.onclick = () => toggle()
      const gear = document.getElementById('setupGearBtn')
      if (gear) gear.parentNode.insertBefore(btn, gear)
      else (document.querySelector('.header-status') || document.body).appendChild(btn)
    } else if (!any && btn) {
      toggle(false); btn.remove(); btn = null
    }
    if (openState) renderGrid()
  }

  function toggle(v) {
    if (!side) return
    openState = v === undefined ? !openState : v
    if (!openState && current) closePanel()
    side.classList.toggle('open', openState); back.classList.toggle('open', openState)
    if (btn) btn.classList.toggle('open', openState)
    clearInterval(statT); statT = null
    if (openState) { renderGrid(); statT = setInterval(refreshStatus, 3000) }
  }

  function renderGrid() {
    const grid = side.querySelector('#plgGrid')
    grid.innerHTML = ''
    for (const p of visible()) {
      const def = reg.get(p.name)
      const t = document.createElement('button')
      t.type = 'button'; t.className = 'plg-tile'; t.dataset.name = p.name; t.title = p.title
      t.innerHTML = '<span class="i">' + (def.icon || BOX) + '</span><span class="n">' + esc(def.label || p.title) + '</span><span class="s"></span>'
      t.onclick = () => openPanel(p)
      grid.appendChild(t)
    }
    refreshStatus()
  }

  // the line under the name: what the plugin says about itself ('30°', 'playing'); { text, live } marks it as active
  function refreshStatus() {
    if (!side || current) return
    side.querySelectorAll('.plg-tile').forEach(t => {
      const def = reg.get(t.dataset.name)
      if (!def || typeof def.status !== 'function') return
      Promise.resolve().then(() => def.status()).then(s => {
        const o = s && typeof s === 'object' ? s : { text: s }
        t.querySelector('.s').textContent = o.text == null ? '' : String(o.text).slice(0, 24)
        t.classList.toggle('live', !!o.live)
      }).catch(() => {})
    })
  }

  function openPanel(p) {
    const def = reg.get(p.name)
    if (!def || typeof def.mount !== 'function') return
    if (current) closePanel()
    current = p
    const ctx = { close: () => closePanel(), panel: p.panel }
    let body
    if (p.panel === 'window') {
      win.querySelector('h2').textContent = p.title
      body = win.querySelector('.b'); body.innerHTML = ''
      win.classList.add('open')
    } else {
      side.querySelector('h2').textContent = p.title
      side.classList.add('in'); side.classList.toggle('wide', p.panel === 'wide')
      body = side.querySelector('#plgBody'); body.innerHTML = ''
      side.scrollTop = 0
    }
    try { def.mount(body, ctx) } catch (e) { body.textContent = 'This plugin could not open its panel: ' + e.message }
  }
  function closePanel() {
    if (!current) return
    const def = reg.get(current.name)
    try { if (def && def.unmount) def.unmount() } catch (e) {}
    current = null
    win.classList.remove('open'); win.querySelector('.b').innerHTML = ''
    side.classList.remove('in', 'wide'); side.querySelector('#plgBody').innerHTML = ''
    side.querySelector('h2').textContent = 'Plugins'
    if (openState) refreshStatus()
  }

  async function load() {
    let j = null
    try { j = await (await fetch('/plugins/list', { cache: 'no-store', credentials: 'same-origin' })).json() } catch (e) {}
    list = (j && j.plugins) || []
    if (current && !list.some(p => p.name === current.name)) closePanel()
    for (const p of list) {
      if (loaded.has(p.name)) continue
      loaded.add(p.name)
      const s = document.createElement('script')
      s.src = '/plugins/' + p.name + '/client.js' + (p.v ? '?v=' + encodeURIComponent(p.v) : '')   // new address when the plugin changes: no stale copy from a cache
      s.onerror = () => loaded.delete(p.name)
      document.body.appendChild(s)
    }
    updateButton()
  }

  window.Si468xPlugins = {
    register(name, def) { if (name && def) { reg.set(String(name), def); updateButton() } },
    refresh: () => refreshStatus(),
    isOpen: name => !!current && current.name === name
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load()
  document.addEventListener('admin:change', load)      // logged in / out from the settings panel
})()
