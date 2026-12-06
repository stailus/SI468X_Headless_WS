// epgnow.js — "acum / urmeaza" din EPG (SPI) pentru postul ascultat, sub numele postului
//
// Datele vin din /api/epg (programul de azi al muxului, salvat de descarcarea SPI). Se cer o
// data pe mux si se reiau la 10 minute sau cand se termina o descarcare SPI; "acum" se
// recalculeaza in fiecare minut din ce e deja incarcat. Click -> fereastra EPG.
// Functii externe: epgDataAvailable (main.js), EPG.open (epg.js), window._activeSid

const EPGNOW_REFETCH_MS = 10 * 60 * 1000
let epgNowCache = null   // { eid, t, services: { SID: [programmes] } }
let epgNowLoading = false

function epgNowSid(s) { return String(s || '').toUpperCase().replace(/^0+(?=.)/, '') }
function epgNowFmt(ms) {
  const d = new Date(ms)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

async function epgNowFetch() {
  if (epgNowLoading) return
  epgNowLoading = true
  try {
    const r = await fetch('/api/epg', { cache: 'no-store' })
    const j = await r.json()
    const services = {}
    for (const s of j.services || []) services[epgNowSid(s.sid)] = s.programmes || []
    epgNowCache = { eid: String(j.ensemble || '').toUpperCase(), t: Date.now(), services }
  } catch (e) { /* fara EPG: linia ramane ascunsa */ }
  epgNowLoading = false
  epgNowRender()
}

function epgNowRender() {
  const el = document.getElementById('pcEpgNow')
  if (!el) return
  // locul liniei ramane rezervat (visibility), ca panoul sa nu-si schimbe inaltimea cand apare EPG-ul
  const hide = () => { el.style.visibility = 'hidden'; el.innerHTML = '&nbsp;'; el.title = '' }
  const eid = String(window._lastEnsemble?.ensemble || '').toUpperCase()
  if (!epgNowCache || !eid || epgNowCache.eid !== eid) return hide()
  // SID-ul postului activ: din ultimul mesaj de serviciu sau (la intrarea pe pagina) din lista live
  const sid = window._activeSid || (window._liveServices || []).find(s => String(s.id) === String(typeof activeService !== 'undefined' ? activeService : ''))?.sid
  const progs = epgNowCache.services[epgNowSid(sid)]
  if (!progs || !progs.length) return hide()
  const now = Date.now()
  const iNow = progs.findIndex(p => new Date(p.startTime).getTime() <= now && new Date(p.endTime).getTime() > now)
  const cur = iNow >= 0 ? progs[iNow] : null
  const next = progs.find(p => new Date(p.startTime).getTime() > now)
  if (!cur && !next) return hide()
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const part = (lbl, p) => p ? `<span class="epg-now-lbl">${lbl}</span> <span class="epg-now-time">${epgNowFmt(new Date(p.startTime).getTime())}</span> ${esc(p.name || '')}` : ''
  el.innerHTML = `<span class="epg-now-tag">EPG</span> ` + [part(t('epg_now'), cur), part(t('epg_next'), next)].filter(Boolean).join('<span class="epg-now-sep"> · </span>')
  el.title = el.textContent.trim() + (cur && cur.shortDesc ? '\n' + cur.shortDesc : '')
  el.style.visibility = ''
}

// apelat la schimbarea serviciului / starii SPI / muxului
function epgNowUpdate(force) {
  const eid = String(window._lastEnsemble?.ensemble || '').toUpperCase()
  const have = typeof epgDataAvailable !== 'undefined' && epgDataAvailable
  if (!have || !eid) { epgNowCache = epgNowCache && epgNowCache.eid === eid ? epgNowCache : null; return epgNowRender() }
  if (force || !epgNowCache || epgNowCache.eid !== eid || Date.now() - epgNowCache.t > EPGNOW_REFETCH_MS) epgNowFetch()
  else epgNowRender()
}

setInterval(() => epgNowUpdate(false), 60000)
document.addEventListener('i18n:applied', epgNowRender)
