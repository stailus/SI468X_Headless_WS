// themes.js — paleta de teme pentru UI. Fiecare tema seteaza variabilele
// din :root. Folosit de index.html (aplicare timpurie) si setup (selector).

const THEMES = {
  cyan: {
    name: 'Cyan (default)',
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
  lime: {
    name: 'Lime / Acid',
    vars: {
      '--accent': '#a3e635', '--accent-rgb': '163,230,53',
      '--accent2': '#d9f99d', '--accent3': '#4ade80'
    }
  }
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

// ===== SELECTOR TEMA IN UI (per-client, salvat local) =====
function toggleThemePicker(ev) {
  if (ev) ev.stopPropagation()
  let pop = document.getElementById('themePickerPopup')
  if (pop) { pop.remove(); return }

  pop = document.createElement('div')
  pop.id = 'themePickerPopup'
  pop.style.cssText = 'position:absolute;top:48px;right:16px;background:var(--bg2,#0d1620);border:1px solid var(--accent);border-radius:8px;padding:8px;z-index:9999;box-shadow:0 8px 28px rgba(0,0,0,0.5);min-width:180px;'

  const current = (() => { try { return localStorage.getItem('ui_theme') || 'cyan' } catch(e){ return 'cyan' } })()

  Object.entries(THEMES).forEach(([id, t]) => {
    const row = document.createElement('div')
    row.style.cssText = `display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:5px;cursor:pointer;transition:background .15s;${id === current ? 'background:rgba(var(--accent-rgb),0.12);' : ''}`
    row.onmouseenter = () => { if (id !== current) row.style.background = 'rgba(255,255,255,0.05)' }
    row.onmouseleave = () => { if (id !== current) row.style.background = '' }
    // pastila de culoare
    const dot = document.createElement('span')
    dot.style.cssText = `width:14px;height:14px;border-radius:50%;flex-shrink:0;background:${t.vars['--accent']};box-shadow:0 0 6px ${t.vars['--accent']};`
    const label = document.createElement('span')
    label.textContent = t.name
    label.style.cssText = 'font-size:12px;color:var(--text,#c9d1d9);'
    row.appendChild(dot); row.appendChild(label)
    row.onclick = () => { applyTheme(id); document.getElementById('themePickerPopup')?.remove() }
    pop.appendChild(row)
  })

  // optiune: revino la tema implicita (sterge alegerea locala)
  const sep = document.createElement('div')
  sep.style.cssText = 'border-top:1px solid var(--border);margin:6px 0;'
  pop.appendChild(sep)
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
  pop.appendChild(resetRow)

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

if (typeof module !== 'undefined' && module.exports) module.exports = { THEMES, applyTheme }
