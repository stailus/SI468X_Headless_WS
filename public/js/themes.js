// themes.js — paleta de teme pentru UI. Fiecare tema seteaza variabilele
// din :root. Folosit de index.html (aplicare timpurie) si setup (selector).

const THEMES = {
  cyan: {
    name: 'Cyan',
    vars: {
      '--accent': '#00d2ff', '--accent-rgb': '0,210,255',
      '--accent2': '#00ff88', '--accent3': '#ff6b35'
    }
  },
  amber: {
    name: 'Amber / Gold',
    vars: {
      '--accent': '#C99536', '--accent-rgb': '201,149,54',
      '--accent2': '#e0b050', '--accent3': '#ff8c42'
    }
  },
  yellow: {
    name: 'CRT Yellow',
    vars: {
      '--accent': '#ffcc00', '--accent-rgb': '255,204,0',
      '--accent2': '#ffe066', '--accent3': '#ff9500'
    }
  },
  phosphor: {
    name: 'Phosphor Green',
    vars: {
      '--accent': '#2ecc71', '--accent-rgb': '46,204,113',
      '--accent2': '#00ff88', '--accent3': '#a3e635'
    }
  },
  crimson: {
    name: 'Red / Crimson',
    vars: {
      '--accent': '#ff3b30', '--accent-rgb': '255,59,48',
      '--accent2': '#ff6b6b', '--accent3': '#ff9500'
    }
  },
  synthwave: {
    name: 'Purple / Synthwave',
    vars: {
      '--accent': '#b14aed', '--accent-rgb': '177,74,237',
      '--accent2': '#e056fd', '--accent3': '#ff6ec7'
    }
  },
  teal: {
    name: 'Teal',
    vars: {
      '--accent': '#14b8c4', '--accent-rgb': '20,184,196',
      '--accent2': '#2dd4bf', '--accent3': '#38bdf8'
    }
  },
  ham: {
    name: 'Orange / HAM',
    vars: {
      '--accent': '#ff7a18', '--accent-rgb': '255,122,24',
      '--accent2': '#ffb347', '--accent3': '#ffd23f'
    }
  },
  mint: {
    name: 'Mint / FM-DX',
    vars: {
      '--accent': '#58dbab', '--accent-rgb': '88,219,171',
      '--accent2': '#7fe3c0', '--accent3': '#ff5776'
    }
  },
  lime: {
    name: 'Lime / Acid',
    vars: {
      '--accent': '#a3e635', '--accent-rgb': '163,230,53',
      '--accent2': '#d9f99d', '--accent3': '#4ade80'
    }
  }
}

// Fontul unei roluri din skin-ul curent (pt. canvas, unde var() nu merge)
function skinFont(varName, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim()
    return v || fallback
  } catch (e) { return fallback }
}

function applyTheme(id) {
  const t = THEMES[id] || THEMES.cyan
  const root = document.documentElement
  Object.entries(t.vars).forEach(([k, v]) => root.style.setProperty(k, v))
  try { localStorage.setItem('ui_theme', id) } catch (e) {}
  // actualizeaza si meta theme-color (bara browser mobil)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', t.vars['--accent'])
  // ping pentru alte tab-uri/pagini (setup -> UI principal)
  try { localStorage.setItem('ui_theme_ping', Date.now() + ':' + id) } catch (e) {}
  // canvas-urile nu mostenesc CSS vars — cere redesenare daca UI-ul o expune
  if (typeof window.redrawThemedCanvases === 'function') window.redrawThemedCanvases()
}

function applyThemeVarsOnly(id) {
  const t = THEMES[id] || THEMES.cyan
  const root = document.documentElement
  Object.entries(t.vars).forEach(([k, v]) => root.style.setProperty(k, v))
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', t.vars['--accent'])
  if (typeof window.redrawThemedCanvases === 'function') window.redrawThemedCanvases()
}

// sincronizare intre tab-uri: cand alta pagina (setup) schimba tema, o aplicam aici
window.addEventListener('storage', (e) => {
  if (e.key === 'ui_theme_ping' && e.newValue) {
    const id = e.newValue.split(':')[1]
    if (id && THEMES[id]) applyThemeVarsOnly(id)
  }
})

// aplicare timpurie din localStorage (preîntâmpina flash-ul de culoare)
;(function () {
  try {
    const saved = localStorage.getItem('ui_theme')
    if (saved && THEMES[saved]) applyTheme(saved)
  } catch (e) {}
})()

// ===== SKIN (aspectul paginii: fonturi, spatieri, stil) =====
// css/base.css = structura (fixa), css/skins/<id>.css = aspectul. Implicitul vine de la
// server (injectat in index.html); fiecare browser poate alege altul (localStorage ui_skin).
function currentSkin() {
  return document.documentElement.getAttribute('data-skin') || 'modern'
}

function applySkin(id, persist) {
  if (!/^[a-z0-9_-]+$/.test(id || '')) return
  const link = document.getElementById('skinCss')
  if (persist) { try { localStorage.setItem('ui_skin', id) } catch (e) {} }
  if (!link || currentSkin() === id) return
  const v = (link.getAttribute('href').split('?')[1] || '')
  link.onload = () => { if (typeof window.redrawThemedCanvases === 'function') window.redrawThemedCanvases() }
  link.setAttribute('href', '/css/skins/' + id + '.css' + (v ? '?' + v : ''))
  document.documentElement.setAttribute('data-skin', id)
}

function resetSkin() {
  try { localStorage.removeItem('ui_skin') } catch (e) {}
  applySkin(window._serverDefaultSkin || document.documentElement.getAttribute('data-server-skin') || 'modern', false)
}

// versiunea CSS-ului de skin: se schimba la fiecare modificare in css/skins/*.css, ca browserele
// (Safari pe telefon mai ales) sa nu foloseasca varianta veche din cache
const SKIN_CSS_V = '20261218-drop'

// Pagina principala (<html data-skin>): scrie <link id="skinCss"> in timpul parsarii, cu skin-ul
// ales local sau implicitul serverului. Fiind scris in <head>, browserul asteapta CSS-ul inainte
// sa afiseze ceva - nu mai apare pagina fara aspect la Ctrl+F5.
;(function () {
  const root = document.documentElement
  if (!root.hasAttribute('data-skin') || document.getElementById('skinCss') || document.readyState !== 'loading') return
  let id = root.getAttribute('data-server-skin') || root.getAttribute('data-skin') || 'modern'
  // skin-uri redenumite (nov 2026): alegerea salvata cu numele vechi se muta pe cel nou
  const RENAMED = { neon: 'classic', clean: 'modern' }
  try {
    let saved = localStorage.getItem('ui_skin')
    if (saved && RENAMED[saved]) { saved = RENAMED[saved]; localStorage.setItem('ui_skin', saved) }
    if (saved && /^[a-z0-9_-]+$/.test(saved)) id = saved
  } catch (e) {}
  root.setAttribute('data-skin', id)
  // daca skin-ul ales local nu mai exista pe server (404), revine la modern. Eroarea poate veni si
  // dintr-un @import esuat (ex. Google Fonts fara internet) -> se verifica intai ca fisierul lipseste.
  document.write('<link rel="stylesheet" id="skinCss" href="/css/skins/' + id + '.css?v=' + SKIN_CSS_V + '"' +
    ' onerror="skinCssMissing(this)">')
})()

function skinCssMissing(link) {
  link.onerror = null
  fetch(link.href, { method: 'HEAD' }).then(r => {
    if (r.ok) return
    link.href = '/css/skins/modern.css'
    document.documentElement.setAttribute('data-skin', 'modern')
  }).catch(() => {})
}

let _skinList = null
function loadSkinList() {
  if (_skinList) return Promise.resolve(_skinList)
  return fetch('/skins.json').then(r => r.json()).then(l => (_skinList = l)).catch(() => [{ id: 'modern', name: 'Modern' }])
}

// ===== SELECTOR TEMA IN UI (per-client, salvat local) =====
// Limbile de pe server (/lang) cu numele lor (_name din fiecare fisier); o singura data
let _langListP = null
function loadLangList() {
  if (!_langListP) _langListP = fetch('/lang').then(r => r.json()).catch(() => ['en'])
    .then(codes => Promise.all(codes.map(c => I18N.loadLang(c).then(d => ({ code: c, name: (d && d._name) || c })))))
    .then(list => list.sort((a, b) => a.name.localeCompare(b.name)))
  return _langListP
}

function toggleThemePicker(ev) {
  if (ev) ev.stopPropagation()
  let pop = document.getElementById('themePickerPopup')
  if (pop) { pop.remove(); return }

  pop = document.createElement('div')
  pop.id = 'themePickerPopup'
  pop.style.cssText = 'position:absolute;top:48px;right:16px;background:var(--bg2,#0d1620);border:1px solid var(--accent);border-radius:8px;padding:8px;z-index:9999;box-shadow:0 8px 28px rgba(0,0,0,0.5);min-width:180px;'

  // culoarea afisata: alegerea locala, altfel cea a serverului (Setup), altfel cyan
  const localTheme = (() => { try { return localStorage.getItem('ui_theme') } catch (e) { return null } })()
  const current = (localTheme && THEMES[localTheme]) ? localTheme : (window._serverDefaultTheme || 'cyan')

  // Skin (apare doar cand serverul are mai multe skin-uri)
  const skinBox = document.createElement('div')
  pop.appendChild(skinBox)
  loadSkinList().then(list => {
    if (!list || list.length < 2) return
    const head = document.createElement('div')
    head.className = 'theme-pop-head'
    head.textContent = 'Skin'
    skinBox.appendChild(head)
    const localSkin = (() => { try { return localStorage.getItem('ui_skin') } catch (e) { return null } })()
    list.forEach(sk => {
      const row = document.createElement('div')
      const on = sk.id === currentSkin()
      row.className = 'theme-pop-row' + (on ? ' on' : '')
      row.textContent = sk.name + (!localSkin && on ? '  (server)' : '')
      row.onclick = () => { applySkin(sk.id, true); document.getElementById('themePickerPopup')?.remove() }
      skinBox.appendChild(row)
    })
    if (localSkin) {
      const r = document.createElement('div')
      r.className = 'theme-pop-row theme-pop-reset'
      r.textContent = 'Use server skin'
      r.onclick = () => { resetSkin(); document.getElementById('themePickerPopup')?.remove() }
      skinBox.appendChild(r)
    }
    const sep = document.createElement('div')
    sep.className = 'theme-pop-sep'
    skinBox.appendChild(sep)
    const head2 = document.createElement('div')
    head2.className = 'theme-pop-head'
    head2.textContent = 'Color'
    skinBox.appendChild(head2)
  })

  Object.entries(THEMES).forEach(([id, t]) => {
    const row = document.createElement('div')
    row.style.cssText = `display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:5px;cursor:pointer;transition:background .15s;${id === current ? 'background:rgba(var(--accent-rgb),0.12);' : ''}`
    row.onmouseenter = () => { if (id !== current) row.style.background = 'rgba(255,255,255,0.05)' }
    row.onmouseleave = () => { if (id !== current) row.style.background = '' }
    // pastila de culoare
    const dot = document.createElement('span')
    dot.style.cssText = `width:14px;height:14px;border-radius:50%;flex-shrink:0;background:${t.vars['--accent']};box-shadow:0 0 6px ${t.vars['--accent']};`
    const label = document.createElement('span')
    label.textContent = t.name + (!localTheme && id === current ? '  (server)' : '')
    label.style.cssText = 'font-size:12px;color:var(--text,#c9d1d9);'
    row.appendChild(dot); row.appendChild(label)
    row.onclick = () => { applyTheme(id); document.getElementById('themePickerPopup')?.remove() }
    pop.appendChild(row)
  })

  // optiune: revino la tema implicita (sterge alegerea locala)
  const sep = document.createElement('div')
  sep.style.cssText = 'border-top:1px solid var(--border);margin:6px 0;'
  if (localTheme) pop.appendChild(sep)
  const resetRow = document.createElement('div')
  resetRow.style.cssText = 'padding:7px 10px;border-radius:5px;cursor:pointer;font-size:11px;color:var(--muted);text-align:center;'
  resetRow.textContent = 'Use server default'
  resetRow.onmouseenter = () => resetRow.style.background = 'rgba(255,255,255,0.05)'
  resetRow.onmouseleave = () => resetRow.style.background = ''
  resetRow.onclick = () => {
    try { localStorage.removeItem('ui_theme') } catch(e){}
    // re-aplica default-ul server daca exista, altfel cyan
    applyThemeVarsOnly(window._serverDefaultTheme || 'cyan')
    document.getElementById('themePickerPopup')?.remove()
  }
  if (localTheme) pop.appendChild(resetRow)    // doar cand exista o alegere locala

  // Limba: alegerea fiecarui utilizator (localStorage 'ui_lang'), implicit cea din Setup
  if (typeof I18N !== 'undefined') {
    const langSep = document.createElement('div')
    langSep.className = 'theme-pop-sep'
    langSep.style.cssText = 'border-top:1px solid var(--border);margin:6px 0;'
    pop.appendChild(langSep)
    const langHead = document.createElement('div')
    langHead.className = 'theme-pop-head'
    langHead.textContent = 'Language'
    pop.appendChild(langHead)
    const sel = document.createElement('select')
    sel.style.cssText = 'width:calc(100% - 12px);margin:4px 6px 2px;padding:5px 6px;border-radius:5px;background:var(--bg3,#111b26);color:var(--text,#c9d1d9);border:1px solid var(--border);font-size:12px;cursor:pointer;'
    pop.appendChild(sel)
    loadLangList().then(list => {
      const local = (() => { try { return localStorage.getItem('ui_lang') } catch (e) { return null } })()
      const srv = window._serverLang || 'en'
      const srvName = (list.find(l => l.code === srv) || {}).name || srv
      const o0 = document.createElement('option')
      o0.value = ''
      o0.textContent = 'Server default (' + srvName + ')'
      sel.appendChild(o0)
      list.forEach(l => {
        const o = document.createElement('option')
        o.value = l.code
        o.textContent = l.name
        sel.appendChild(o)
      })
      sel.value = local && list.some(l => l.code === local) ? local : ''
    })
    sel.onchange = async () => {
      if (!sel.value) {
        try { localStorage.removeItem('ui_lang') } catch (e) {}
        await I18N.set(window._serverLang || 'en', false)
      } else {
        await I18N.set(sel.value, true)
      }
      document.getElementById('themePickerPopup')?.remove()
    }
  }

  document.body.appendChild(pop)
  // inchidere la click in afara
  setTimeout(() => {
    const closeHandler = (e) => {
      if (!pop.contains(e.target) && e.target.id !== 'themePickerBtn') {
        pop.remove(); document.removeEventListener('click', closeHandler)
      }
    }
    document.addEventListener('click', closeHandler)
  }, 0)
}

if (typeof module !== 'undefined' && module.exports) module.exports = { THEMES, applyTheme, applySkin }

// ===== PANOU SETARI (rotita din header, ca la FM-DX) =====
// Alegerile fiecarui browser: skin, culoare, limba (salvate local). Jos: Setup (admin) si versiunea.
function closeSettingsPanel() {
  document.getElementById('settingsPanel')?.classList.remove('open')
  document.getElementById('settingsBackdrop')?.classList.remove('open')
}

function toggleSettingsPanel(ev) {
  if (ev) { ev.preventDefault(); ev.stopPropagation() }
  let panel = document.getElementById('settingsPanel')
  if (panel && panel.classList.contains('open')) { closeSettingsPanel(); return }
  if (!panel) {
    const bd = document.createElement('div')
    bd.id = 'settingsBackdrop'
    bd.onclick = closeSettingsPanel
    document.body.appendChild(bd)
    panel = document.createElement('aside')
    panel.id = 'settingsPanel'
    document.body.appendChild(panel)
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSettingsPanel() })
    document.addEventListener('i18n:applied', () => { if (panel.classList.contains('open')) buildSettingsPanel(panel) })
  }
  buildSettingsPanel(panel)
  // reflow, apoi animatia de intrare
  void panel.offsetWidth
  panel.classList.add('open')
  document.getElementById('settingsBackdrop').classList.add('open')
}

// ── Control lock (modules/lock.js) ──
// The admin keeps the receiver on what he listens to: visitors hear and see everything but cannot
// change the reception. A padlock in the header shows it to everyone; the switch is in the Admin box.
// the page's data connection was opened before the login: tell it with a one-time token (logout: none)
async function adminTellServer(admin) {
  if (typeof wsSend !== 'function') return
  let token = null
  if (admin) { try { token = (await (await fetch('/setup/ws-token', { cache: 'no-store' })).json()).token || null } catch (e) {} }
  wsSend({ type: 'auth', token })
}
// True, with the notice shown, when the receiver is locked and this page may not control it: the
// buttons then do nothing at all, instead of starting and being taken back when the server refuses.
// (Until the page knows who it is, it lets the server decide.)
function lockBlocks() {
  if (!(window.controlLocked && window.roleKnown && !window.isAdmin && !window.isOperator)) return false
  setControlLock(true, 'page')
  return true
}
// who this page is, asked once at load (the Access box asks again when it is opened or used)
;(async () => {
  try {
    const w = await (await fetch('/setup/whoami', { cache: 'no-store' })).json()
    if (!window.roleKnown) { window.isAdmin = !!w.admin; window.isOperator = !w.admin && !!w.operator; window.roleKnown = true }
  } catch (e) {}
})()
let _lockToastAt = 0
function setControlLock(on, refused) {
  window.controlLocked = !!on
  let b = document.getElementById('lockBadge')
  if (!b) {
    const gear = document.getElementById('setupGearBtn')
    if (gear && gear.parentNode) {
      b = document.createElement('span')
      b.id = 'lockBadge'
      b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>'
      gear.parentNode.insertBefore(b, gear)
    }
  }
  if (b) {
    b.style.display = on ? '' : 'none'
    b.title = (typeof t === 'function' && t('lock_badge') !== 'lock_badge') ? t('lock_badge') : 'Locked by the administrator'
  }
  if (refused && Date.now() - _lockToastAt > 4000 && typeof showToast === 'function') {
    _lockToastAt = Date.now()
    showToast((typeof t === 'function' && t('lock_refused') !== 'lock_refused') ? t('lock_refused') : 'Locked by the administrator. Log in under Settings to control the receiver.', 'warn')
  }
  document.dispatchEvent(new CustomEvent('lock:change', { detail: { locked: !!on } }))
}

// admin login in the settings panel: the Setup session (cookie), without leaving the page
// role: 'admin', 'operator' (logged in with the tune password: may control the receiver while it is
// locked, nothing more) or null (logged out). Only an admin is announced as one to the page.
function adminChanged(role) {
  role = role === true ? 'admin' : (role || null)
  window.isAdmin = role === 'admin'
  window.isOperator = role === 'operator'
  window.roleKnown = true
  adminTellServer(!!role)
  document.dispatchEvent(new CustomEvent('admin:change', { detail: { admin: role === 'admin' } }))
}
// the buttons of the Admin box are icons of one size (the texts had different widths in every language);
// what a button does is in its tooltip and aria-label
const ADMIN_ICONS = {
  login:  '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  locked: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  open:   '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.6-1.8"/>'
}
function adminIcon(btn, icon, label) {
  btn.classList.add('sp-admin-ibtn')
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ADMIN_ICONS[icon]}</svg>`
  btn.title = label
  btn.setAttribute('aria-label', label)
}

async function buildAdminBox(box, tt) {
  let admin = false, operator = false
  try { const w = await (await fetch('/setup/whoami', { cache: 'no-store' })).json(); admin = !!w.admin; operator = !admin && !!w.operator } catch (e) {}
  window.isOperator = operator
  window.isAdmin = admin
  window.roleKnown = true
  box.innerHTML = ''
  const title = document.createElement('span')
  title.className = 'sp-admin-title'
  title.textContent = tt('set_admin', 'Access')
  box.appendChild(title)
  if (admin) {
    const row = document.createElement('div')
    row.className = 'sp-admin-row'
    const who = document.createElement('div')
    who.className = 'sp-admin-ok'
    who.textContent = '\u2713 ' + tt('set_admin_in', 'Logged in as admin')
    const out = document.createElement('button')
    out.type = 'button'
    out.className = 'sp-admin-btn'
    adminIcon(out, 'logout', tt('set_logout', 'Log out'))
    out.onclick = async () => {
      try { await fetch('/setup/logout', { method: 'POST' }) } catch (e) {}
      adminChanged(false)
      buildAdminBox(box, tt)
    }
    row.appendChild(who); row.appendChild(out)
    box.appendChild(row)
    // control lock: on / off
    const lrow = document.createElement('div')
    lrow.className = 'sp-admin-row'
    const ltxt = document.createElement('div')
    ltxt.className = 'sp-admin-lock'
    const lbtn = document.createElement('button')
    lbtn.type = 'button'
    lbtn.className = 'sp-admin-btn'
    const paint = () => {
      const on = !!window.controlLocked
      ltxt.textContent = on ? tt('set_lock_on', 'Locked: visitors cannot change the reception') : tt('set_lock_off', 'Visitors can control the receiver')
      ltxt.classList.toggle('on', on)
      adminIcon(lbtn, on ? 'locked' : 'open', on ? tt('set_unlock', 'Unlock') : tt('set_lock', 'Lock'))
      lbtn.classList.toggle('on', on)
    }
    lbtn.onclick = async () => {
      lbtn.disabled = true
      try {
        const r = await fetch('/setup/lock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locked: !window.controlLocked }) })
        if (r.ok) setControlLock(!!(await r.json()).locked)
      } catch (e) {}
      lbtn.disabled = false
    }
    if (window._lockPaint) document.removeEventListener('lock:change', window._lockPaint)
    window._lockPaint = paint
    document.addEventListener('lock:change', paint)
    paint()
    lrow.appendChild(ltxt); lrow.appendChild(lbtn)
    box.appendChild(lrow)
    return
  }
  if (operator) {
    const row = document.createElement('div')
    row.className = 'sp-admin-row'
    const who = document.createElement('div')
    who.className = 'sp-admin-ok'
    who.textContent = '\u2713 ' + tt('set_operator_in', 'Logged in: you can control the receiver')
    const out = document.createElement('button')
    out.type = 'button'
    out.className = 'sp-admin-btn'
    adminIcon(out, 'logout', tt('set_logout', 'Log out'))
    out.onclick = async () => {
      try { await fetch('/setup/logout', { method: 'POST' }) } catch (e) {}
      adminChanged(null)
      buildAdminBox(box, tt)
    }
    row.appendChild(who); row.appendChild(out)
    box.appendChild(row)
    return
  }
  const form = document.createElement('form')
  form.className = 'sp-admin-row'
  const pw = document.createElement('input')
  pw.type = 'password'
  pw.autocomplete = 'current-password'
  pw.placeholder = tt('set_password', 'Password')
  const go = document.createElement('button')
  go.type = 'submit'
  go.className = 'sp-admin-btn'
  adminIcon(go, 'login', tt('set_login', 'Log in'))
  const err = document.createElement('div')
  err.className = 'sp-admin-err'
  form.appendChild(pw); form.appendChild(go)
  box.appendChild(form); box.appendChild(err)
  form.onsubmit = async ev => {
    ev.preventDefault()
    if (!pw.value) return
    err.textContent = ''
    go.disabled = true
    try {
      const r = await fetch('/setup/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value, scope: 'page' }) })
      const j = await r.json().catch(() => ({}))
      if (r.ok) { adminChanged(j.role === 'operator' ? 'operator' : 'admin'); buildAdminBox(box, tt); return }
      err.textContent = j.error || ('Error ' + r.status)
    } catch (e) { err.textContent = e.message }
    go.disabled = false
    pw.select()
  }
}

function buildSettingsPanel(panel) {
  const tt = (k, def) => { const v = (typeof t === 'function') ? t(k) : k; return v && v !== k ? v : def }
  const ls = k => { try { return localStorage.getItem(k) } catch (e) { return null } }
  const def = tt('set_server_default', 'Server default')
  panel.innerHTML = ''

  const close = document.createElement('button')
  close.className = 'sp-close'
  close.setAttribute('aria-label', 'Close')
  close.innerHTML = '&times;'
  close.onclick = closeSettingsPanel
  panel.appendChild(close)

  const h = document.createElement('h2')
  h.textContent = tt('settings_title', 'Settings')
  panel.appendChild(h)

  const field = (label) => {
    const wrap = document.createElement('label')
    wrap.className = 'sp-field'
    const s = document.createElement('span')
    s.textContent = label
    const sel = document.createElement('select')
    wrap.appendChild(s); wrap.appendChild(sel)
    panel.appendChild(wrap)
    return { wrap, sel }
  }
  const opt = (sel, value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; sel.appendChild(o) }

  // Skin (doar daca serverul are mai multe)
  const skin = field(tt('set_skin', 'Skin'))
  skin.wrap.style.display = 'none'
  loadSkinList().then(list => {
    if (!list || list.length < 2) return
    const srvId = window._serverDefaultSkin || document.documentElement.getAttribute('data-server-skin') || 'modern'
    const srvName = (list.find(s => s.id === srvId) || {}).name || srvId
    opt(skin.sel, '', def + ' (' + srvName + ')')
    list.forEach(s => opt(skin.sel, s.id, s.name))
    const local = ls('ui_skin')
    skin.sel.value = local && list.some(s => s.id === local) ? local : ''
    skin.wrap.style.display = ''
  })
  skin.sel.onchange = () => { if (skin.sel.value) applySkin(skin.sel.value, true); else resetSkin() }

  // Culoare
  const col = field(tt('set_color', 'Color'))
  const srvTheme = window._serverDefaultTheme || 'cyan'
  opt(col.sel, '', def + ' (' + (THEMES[srvTheme] || THEMES.cyan).name + ')')
  Object.entries(THEMES).forEach(([id, th]) => opt(col.sel, id, th.name))
  const lt = ls('ui_theme')
  col.sel.value = lt && THEMES[lt] ? lt : ''
  col.sel.onchange = () => {
    if (col.sel.value) applyTheme(col.sel.value)
    else { try { localStorage.removeItem('ui_theme') } catch (e) {} applyThemeVarsOnly(srvTheme) }
  }

  // Limba
  if (typeof I18N !== 'undefined') {
    const lang = field(tt('set_language', 'Language'))
    loadLangList().then(list => {
      const srv = window._serverLang || 'en'
      opt(lang.sel, '', def + ' (' + ((list.find(l => l.code === srv) || {}).name || srv) + ')')
      list.forEach(l => opt(lang.sel, l.code, l.name))
      const local = ls('ui_lang')
      lang.sel.value = local && list.some(l => l.code === local) ? local : ''
    })
    lang.sel.onchange = async () => {
      if (!lang.sel.value) { try { localStorage.removeItem('ui_lang') } catch (e) {} await I18N.set(window._serverLang || 'en', false) }
      else await I18N.set(lang.sel.value, true)
    }
  }

  // Format audio, doar pentru acest browser: Automat (ca serverul / ce suporta browserul), AAC sau MP3
  // (ex. Safari pe un Mac la care AAC sughite: MP3)
  if (typeof setAudioFormatPref === 'function') {
    const af = field(tt('set_audio_format', 'Audio format'))
    opt(af.sel, '', tt('set_audio_auto', 'Automatic'))
    opt(af.sel, 'aac', 'AAC')
    opt(af.sel, 'mp3', 'MP3')
    const cur = audioFormatPref()
    af.sel.value = cur === 'auto' ? '' : cur
    af.sel.onchange = () => setAudioFormatPref(af.sel.value)
  }

  // Admin: log in here (the Setup password) and what is for the admin shows on the page
  // (plugins listen to "admin:change"); Setup itself below
  const adm = document.createElement('div')
  adm.className = 'sp-admin'
  panel.appendChild(adm)
  buildAdminBox(adm, tt)

  // Setup (admin) + versiune
  const foot = document.createElement('div')
  foot.className = 'sp-foot'
  const a = document.createElement('a')
  a.href = '/setup'
  a.target = '_blank'
  a.className = 'sp-setup'
  a.textContent = tt('set_open_setup', 'Setup (admin)') + ' →'
  foot.appendChild(a)
  const ver = (document.getElementById('buildBadge')?.textContent || '').trim()
  const v = document.createElement('div')
  v.className = 'sp-ver'
  v.textContent = 'Si468X Webserver' + (ver ? ' ' + ver : '')
  foot.appendChild(v)
  panel.appendChild(foot)
}
