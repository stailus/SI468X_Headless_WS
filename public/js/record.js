// record.js — inregistrarea a ce se asculta, salvata pe dispozitivul utilizatorului
//
// Deschide o conexiune separata la /stream (acelasi flux MP3/AAC pe care il primeste
// VLC), strange octetii exact cum vin, fara re-encodare, si la Stop ii descarca intr-un
// fisier .mp3 / .aac. Merge si fara ca playerul sa fie pornit. Postul inregistrat e
// cel acordat pe server (oricine l-ar schimba). La schimbarea de post / mod / program HD
// fisierul curent se salveaza si incepe automat altul, cu numele noului post.

const REC_SPLIT_WAIT_SVC = 10000 // DAB: dupa schimbarea canalului / modului asteptam serviciul (max 10 s)
const REC_SPLIT_DELAY = 500    // grupeaza mesajele unei schimbari (canal + serviciu); 2,5 s prindea postul nou in fisierul vechi

const REC_MAX_BYTES = 1024 * 1024 * 1024   // 1 GB: oprim si salvam (memoria browserului)

let rec = null   // { ctrl, chunks, bytes, start, ext, timer }

// Ce encodeaza serverul (din fullState). Cu encodare duala se poate alege formatul.
let recSrv = { codec: 'mp3', dual: false, br: { mp3: '', aac: '' } }
function recLoadPick() { try { return localStorage.getItem('rec_codec') } catch (e) { return null } }
function recSavePick(c) { try { localStorage.setItem('rec_codec', c) } catch (e) {} }
function recCodec() {
  const pick = recLoadPick()
  return recSrv.dual && (pick === 'mp3' || pick === 'aac') ? pick : recSrv.codec
}
function recSetServerAudio(codec, dual, bitrates) {
  recSrv = { codec: codec === 'aac' ? 'aac' : 'mp3', dual: !!dual, br: bitrates || { mp3: '', aac: '' } }
  recUpdateUi()
}
function recFmtLabel(c) { return c.toUpperCase() + (recSrv.br?.[c] ? ' ' + recSrv.br[c] : '') }

// Ce e acordat pe server (din mesajele WebSocket, apelat din main.js)
let recRadio = { mode: 'dab', svc: '', fm: '', hd: 0 }
let recSplitTimer = null
function recKey() {
  return recRadio.mode === 'fm' ? `fm|${recRadio.fm}|${recRadio.hd}` : `dab|${recRadio.svc}`
}
function recOnRadioEvent(msg) {
  if (!msg || !msg.type) return
  const r = recRadio
  switch (msg.type) {
    case 'fullState':
      if (msg.mode) r.mode = msg.mode
      if (msg.service != null) r.svc = String(msg.service)
      if (msg.fmFreq != null) r.fm = String(msg.fmFreq)
      break
    case 'mode':          r.mode = msg.data; if (r.mode === 'dab') r.svc = ''; break   // serviciul vine dupa
    case 'service':
    case 'activeService': r.svc = String(msg.id); break
    case 'tune':          r.svc = ''; break          // canal DAB nou; serviciul vine dupa
    case 'fmFreq':        r.fm = String(msg.data); r.hd = 0; break
    case 'hdProgram':     r.hd = msg.data; break
    default: return
  }
  if (!rec || !rec.key || recKey() === rec.key) return
  // s-a schimbat postul: despartim dupa ce se linisteste (mai multe mesaje la rand = o schimbare)
  clearTimeout(recSplitTimer)
  // DAB fara serviciu inca (canal / mod nou): nu facem un fisier pentru starea intermediara,
  // asteptam serviciul; daca nu vine deloc, despartim oricum dupa REC_SPLIT_WAIT_SVC
  const waiting = r.mode === 'dab' && !r.svc
  recSplitTimer = setTimeout(recSplit, waiting ? REC_SPLIT_WAIT_SVC : REC_SPLIT_DELAY)
}
function recSplit() {
  recSplitTimer = null
  if (!rec || recKey() === rec.key) return
  const part = (rec.part || 1) + 1
  finishRecording()
  startRecording(part)
}

function recStationName() {
  const fm = recRadio.mode === 'fm'
  const el = document.getElementById(fm ? 'fmStationTitle' : 'pcStationTitle')
  let name = (el?.textContent || '').trim()
  if (name === '-') name = ''
  if (fm) {
    const f = parseInt(recRadio.fm)
    const mhz = f ? 'FM_' + (f / 1000).toFixed(1) : 'FM'
    // HD prins macar o data in fisier: FM_97.1_HD2_WQHT (programul fix, nu depinde de blend)
    if (rec?.hdSeen) {
      const prog = 'HD' + ((parseInt(recRadio.hd) || 0) + 1)
      let call = ''
      try { call = typeof hdCallsign === 'function' ? hdCallsign() : '' } catch (e) {}
      return mhz + '_' + prog + (call ? '_' + call : '')
    }
    return name && name !== (f / 1000).toFixed(1) ? mhz + '_' + name : mhz
  }
  // DAB_<canal>_<post>_<bitrate emis>k, ex. DAB_11B_Radio_S1_96k
  const parts = ['DAB']
  const ch = (document.getElementById('tuneChannel')?.textContent || '').trim()
  if (/^\d{1,2}[A-N]$/.test(ch)) parts.push(ch)
  if (name) parts.push(name)
  const br = parseInt(window._lastSvcInfo?.BITRATE)
  if (br > 0) parts.push(br + 'k')
  return parts.join('_')
}

function recFileName(name, ext) {
  const d = new Date(), p = n => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`
  const safe = (name || 'radio').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, '_').slice(0, 60) || 'radio'
  return `${safe}_${stamp}.${ext}`
}

function recUpdateUi() {
  const on = !!rec
  let label = recSrv.dual ? 'REC ' + recCodec().toUpperCase() : 'REC'
  if (on) {
    const s = Math.floor((Date.now() - rec.start) / 1000)
    const mm = String(Math.floor(s / 60)).padStart(2, '0'), ss = String(s % 60).padStart(2, '0')
    label = (rec.part > 1 ? '#' + rec.part + ' ' : '') + `${mm}:${ss} · ${(rec.bytes / 1048576).toFixed(1)} MB`
    // numele se actualizeaza cat timp e acelasi post (RDS PS / numele DAB apar cu intarziere)
    if (rec.key === recKey() && !recSplitTimer) {
      if (recRadio.mode === 'fm' && typeof hdDigital !== 'undefined' && hdDigital) rec.hdSeen = true
      rec.name = recStationName()
    }
  }
  document.querySelectorAll('.rec-btn').forEach(b => {
    b.classList.toggle('recording', on)
    b.querySelector('.rec-label').textContent = label
    b.title = t(on ? 'rec_stop_title' : 'rec_title')
    // alegerea formatului: doar cu encodare duala si cat nu inregistreaza
    const pick = recEnsurePicker(b)
    pick.style.display = recSrv.dual && !on ? '' : 'none'
    if (on || !recSrv.dual) pick.nextSibling.style.display = 'none'
  })
}

async function startRecording(part) {
  if (rec) return
  const ctrl = new AbortController()
  rec = { ctrl, chunks: [], bytes: 0, start: Date.now(), ext: 'mp3', name: recStationName(), timer: null,
          key: recKey(), part: part || 1 }
  rec.timer = setInterval(recUpdateUi, 1000)
  recUpdateUi()
  const cur = rec
  try {
    const codec = recCodec()
    const res = await fetch(`/stream?codec=${codec}`, { signal: ctrl.signal, cache: 'no-store' })
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status)
    // codecul real (serverul poate cadea pe cel implicit)
    cur.ext = /aac/i.test(res.headers.get('Content-Type') || '') ? 'aac' : 'mp3'
    const reader = res.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      cur.chunks.push(value)
      cur.bytes += value.length
      if (cur.bytes >= REC_MAX_BYTES) break
    }
  } catch (e) {
    if (e.name !== 'AbortError') console.warn('record:', e.message)
  }
  // fluxul s-a terminat (Stop, limita, server oprit) -> salvam ce avem
  if (rec === cur) finishRecording()
}

function finishRecording() {
  const cur = rec
  if (!cur) return
  rec = null
  clearInterval(cur.timer)
  clearTimeout(recSplitTimer); recSplitTimer = null
  try { cur.ctrl.abort() } catch (e) {}
  recUpdateUi()
  if (!cur.bytes) return
  const blob = new Blob(cur.chunks, { type: cur.ext === 'aac' ? 'audio/aac' : 'audio/mpeg' })
  const fname = recFileName(cur.name, cur.ext)
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fname
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

function toggleRecording() {
  if (rec) finishRecording()
  else startRecording()
}

// Sageata ▾ de langa REC + meniul MP3 / AAC (create o singura data, langa fiecare buton)
function recEnsurePicker(btn) {
  if (btn._pick) return btn._pick
  const pick = document.createElement('button')
  pick.type = 'button'
  pick.className = 'rec-pick'
  pick.textContent = '\u25BE'
  const menu = document.createElement('div')
  menu.className = 'rec-menu'
  menu.style.display = 'none'
  btn.after(pick)
  pick.after(menu)
  pick.onclick = e => {
    e.stopPropagation()
    const open = menu.style.display === 'none'
    document.querySelectorAll('.rec-menu').forEach(m => m.style.display = 'none')
    if (!open) return
    const cur = recCodec()
    menu.innerHTML = ''
    for (const c of ['mp3', 'aac']) {
      const it = document.createElement('div')
      it.className = 'rec-menu-item' + (c === cur ? ' sel' : '')
      it.textContent = recFmtLabel(c)
      it.onclick = ev => { ev.stopPropagation(); recSavePick(c); menu.style.display = 'none'; recUpdateUi() }
      menu.appendChild(it)
    }
    menu.style.display = ''
    // meniul se deschide deasupra sagetii (nu la capatul randului)
    menu.style.right = 'auto'
    menu.style.left = Math.max(0, pick.offsetLeft + pick.offsetWidth - menu.offsetWidth) + 'px'
  }
  btn._pick = pick
  return pick
}
document.addEventListener('click', () => document.querySelectorAll('.rec-menu').forEach(m => m.style.display = 'none'))

// inchiderea paginii cu inregistrarea pornita ar pierde-o
window.addEventListener('beforeunload', e => {
  if (rec && rec.bytes) { e.preventDefault(); e.returnValue = '' }
})
document.addEventListener('i18n:applied', recUpdateUi)
document.addEventListener('DOMContentLoaded', recUpdateUi)
