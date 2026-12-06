// mobile.js — telefon (skin Modern, <= 760px), ca o aplicatie:
//  - file jos; fiecare arata doar cardurile ei (ce card apare in ce fila: modern.css, body.m-b.m-tab-*)
//      DAB: Player, Services, Signal, Ensemble
//      FM:  Player, Stations (frecventa, favorite, AF), Signal (grafic, RDS / SNR, band scan)
//  - pe celelalte file, deasupra filelor, un mini-player: imaginea, postul, ⏮ play ⏭
//    (DAB: serviciul audio anterior / urmator din mux; FM: seek)
//  - in Player DAB, "Service info" se pliaza (randul de deasupra grilei cu detalii)
// Fila aleasa (separat pe DAB si FM) si Service info deschis / inchis raman tinute in browser.
// Pe desktop si in Classic nu schimba nimic (body.m-b se pune doar cand se aplica).

const M_TABS = ['player', 'services', 'signal', 'ensemble']
const M_ICONS = {
  player:   '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z" fill="currentColor"/></svg>',
  services: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  signal:   '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 19v-3M10 19v-7M15 19v-11M20 19V4"/></svg>',
  ensemble: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>'
}
const M_LABEL_KEYS = { player: 'm_tab_player', services: 'services', signal: 'm_tab_signal', ensemble: 'ensemble' }
const M_LABEL_KEYS_FM = { services: 'm_tab_stations' }
const M_TABS_FM = ['player', 'services', 'signal']   // pe FM nu exista Ensemble

const mGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v } catch (e) { return d } }
const mSet = (k, v) => { try { localStorage.setItem(k, v) } catch (e) {} }
const mTr = (k, d) => { try { const s = t(k); return s && s !== k ? s : d } catch (e) { return d } }

const mIsFm = () => !!document.querySelector('.layout')?.classList.contains('fm-mode')
const mTabKey = () => mIsFm() ? 'm_tab_fm' : 'm_tab'
let mTab = 'player'
function mLoadTab() {
  const tabs = mIsFm() ? M_TABS_FM : M_TABS
  const v = mGet(mTabKey(), 'player')
  mTab = tabs.includes(v) ? v : 'player'
}

// e telefon + Modern? -> body.m-b (+ body.m-fm pe FM)
function mActive() {
  return window.matchMedia('(max-width: 760px)').matches &&
    document.documentElement.getAttribute('data-skin') === 'modern' && !!document.querySelector('.layout')
}
let mLastFm = null
function mApply() {
  const on = mActive()
  const fm = mIsFm()
  if (fm !== mLastFm) { mLastFm = fm; mLoadTab(); mLabels() }   // DAB <-> FM: fila tinuta pe fiecare mod
  const b = document.body
  b.classList.toggle('m-b', !!on)
  b.classList.toggle('m-fm', !!on && fm)
  for (const k of M_TABS) b.classList.toggle('m-tab-' + k, on && mTab === k)
  b.classList.toggle('m-open-info', mGet('m_info', '0') === '1')
  document.querySelectorAll('#mTabBar .m-tab').forEach(el => el.classList.toggle('active', el.dataset.tab === mTab))
  if (on) mSyncMini()
  // graficul de semnal a fost ascuns: canvas-ul isi ia din nou dimensiunea
  if (on && mTab === 'signal' && typeof resizeCanvas === 'function') requestAnimationFrame(() => resizeCanvas())
}
function mShowTab(k) {
  if (!M_TABS.includes(k)) return
  if (mIsFm() && !M_TABS_FM.includes(k)) return
  mTab = k
  mSet(mTabKey(), k)
  mApply()
  window.scrollTo(0, 0)
}

// ── mini-player (pe Services / Signal / Ensemble) ───────────────────────────
function mSyncMini() {
  const mini = document.getElementById('mMini')
  if (!mini) return
  const fm = mIsFm()
  // FM: coperta HD daca e afisata; altfel fara imagine
  let src = ''
  if (fm) { const a = document.getElementById('hdArtImg'); if (a && a.style.display !== 'none') src = a.getAttribute('src') || '' }
  else src = document.getElementById('slideshow')?.getAttribute('src') || ''
  const th = mini.querySelector('.m-mini-img')
  if (th.getAttribute('src') !== src) th.setAttribute('src', src)
  mini.classList.toggle('m-mini-noimg', !src)
  let name = (document.getElementById(fm ? 'fmStationTitle' : 'pcStationTitle')?.textContent || '').trim()
  if (fm && (!name || name === '-')) name = (document.getElementById('fmFreqDisplay')?.textContent || '').replace(/\s+/g, ' ').trim()
  mini.querySelector('.m-mini-name').textContent = name || '—'
  mini.querySelector('.m-mini-sub').textContent = (document.getElementById(fm ? 'fmRT' : 'pcRtText')?.textContent || '').trim()
  const pb = document.querySelector(fm ? '.col-center.fm-only .play-btn' : '.col-center.dab-only .play-btn')
  const mp = mini.querySelector('.m-mini-play')
  if (pb && mp.innerHTML !== pb.innerHTML) mp.innerHTML = pb.innerHTML
  // play / pauza: iconitele se schimba prin clasa pc-playing-state (audio.js o pune pe player)
  mini.classList.toggle('pc-playing-state', typeof isPlaying !== 'undefined' && !!isPlaying)
}

// serviciul audio anterior / urmator din muxul curent (ordinea din lista)
function mStepService(dir) {
  if (mIsFm()) { if (typeof fmSeek === 'function') fmSeek(dir); return }
  const list = (window._liveServices || []).filter(s => s.parent == null && s.name &&
    (typeof AUDIO_MODES === 'undefined' || AUDIO_MODES.includes(String(s.type))))
  if (list.length < 2) return
  const cur = list.findIndex(s => String(s.id) === String(typeof activeService !== 'undefined' ? activeService : ''))
  const next = list[(cur + dir + list.length) % list.length]
  const ch = parseInt(document.getElementById('tuneSelect')?.value)
  if (typeof tuneToService === 'function' && !isNaN(ch)) tuneToService(ch, next.id, next)
}

function mBuild() {
  if (document.getElementById('mTabBar')) return
  const bar = document.createElement('nav')
  bar.id = 'mTabBar'
  bar.innerHTML = M_TABS.map(k => `<button type="button" class="m-tab" data-tab="${k}">${M_ICONS[k]}<span class="m-tab-label"></span></button>`).join('')
  bar.addEventListener('click', e => { const b = e.target.closest('.m-tab'); if (b) mShowTab(b.dataset.tab) })
  document.body.appendChild(bar)

  const mini = document.createElement('div')
  mini.id = 'mMini'
  mini.innerHTML = `<img class="m-mini-img" alt="">
    <div class="m-mini-text"><div class="m-mini-name"></div><div class="m-mini-sub"></div></div>
    <button type="button" class="m-mini-btn m-mini-prev" aria-label="Previous service"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg></button>
    <button type="button" class="m-mini-btn m-mini-play" aria-label="Play / pause"></button>
    <button type="button" class="m-mini-btn m-mini-next" aria-label="Next service"><svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg></button>`
  mini.addEventListener('click', e => {
    if (e.target.closest('.m-mini-prev')) return mStepService(-1)
    if (e.target.closest('.m-mini-next')) return mStepService(1)
    if (e.target.closest('.m-mini-play')) { if (typeof togglePlay === 'function') togglePlay(); mSyncMini(); return }
    mShowTab('player')
  })
  document.body.appendChild(mini)
  mLabels()
}
function mLabels() {
  document.querySelectorAll('#mTabBar .m-tab').forEach(b => {
    const k = b.dataset.tab
    const fmKey = mIsFm() && M_LABEL_KEYS_FM[k]
    b.querySelector('.m-tab-label').textContent = fmKey ? mTr(fmKey, 'Stations') : mTr(M_LABEL_KEYS[k], k[0].toUpperCase() + k.slice(1))
  })
}

function mInit() {
  mBuild()
  // "Service info" deasupra grilei cu detaliile serviciului (pliabil, doar pe telefon)
  const grid = document.querySelector('.col-center.dab-only .svc-info-grid')
  if (grid && !document.getElementById('mInfoToggle')) {
    const b = document.createElement('div')
    b.id = 'mInfoToggle'
    b.className = 'm-toggle'
    b.textContent = 'Service info'
    b.onclick = () => { mSet('m_info', mGet('m_info', '0') === '1' ? '0' : '1'); mApply() }
    grid.before(b)
  }
  // randul de semnal din Player duce la fila Signal
  // DAB / FM, skin, latimea ecranului
  const layout = document.querySelector('.layout')
  if (layout) new MutationObserver(mApply).observe(layout, { attributes: true, attributeFilter: ['class'] })
  new MutationObserver(mApply).observe(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] })
  window.matchMedia('(max-width: 760px)').addEventListener?.('change', mApply)
  setInterval(() => { if (document.body.classList.contains('m-b') && mTab !== 'player') mSyncMini() }, 1000)
  document.addEventListener('i18n:applied', mLabels)
  mApply()
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mInit)
else mInit()
