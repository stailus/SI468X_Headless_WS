// hd.js — HD Radio: status, programe (HD1/HD2...), subcanal, PSD title/artist
// Variabile globale (in main.js): hdActiveProgram, hdSigList, hdCurrentTitle,
// hdCurrentArtist, hdLastStatus, hdAudAcq, hdDigital
// Functii externe: wsSend, updateSubchannel

// Textul din caseta RT (FM RDS / HD PSD): un singur rand; daca nu incape, face scroll.
// textContent ramane textul simplu (dublura pentru bucla vine din CSS ::after).
function setFmRtText(text) {
  const el = document.getElementById('fmRT')
  if (!el) return
  text = (text == null || text === '') ? '-' : String(text)
  const span = document.createElement('span')
  span.className = 'rt-line'
  span.textContent = text
  span.dataset.text = text
  el.textContent = ''
  el.appendChild(span)
  _fmRtFit(el)
  if (!el._rtObserver && typeof ResizeObserver !== 'undefined') {
    el._rtObserver = new ResizeObserver(() => _fmRtFit(el))   // re-masoara la redimensionare / afisare
    el._rtObserver.observe(el)
  }
}

function _fmRtFit(el) {
  const span = el.firstElementChild
  if (!span) return
  span.classList.remove('rt-marquee')
  const w = span.scrollWidth, box = el.clientWidth
  if (box > 0 && w > box + 1) {
    const shift = w + 40   // 40px = padding-left din .rt-marquee::after
    span.style.setProperty('--shift', shift + 'px')
    span.style.animationDuration = Math.max(8, shift / 50).toFixed(1) + 's'
    span.classList.add('rt-marquee')
  }
}

function updateHDStatus(hd) {
  const hdImg = document.getElementById('hdRadioImg')
  const programs = document.getElementById('hdPrograms')
  if (!programs) return

  const isDigital = hd.digital //&& hd.audAcq
  renderHdInfoGrid()
  if (typeof hdMapSetDigital === 'function') hdMapSetDigital(!!isDigital)   // MAP / harta doar cu HD prins

  // cand se pierde semnalul digital, titlul mare revine la PS analogic;
  // daca PS nu a venit inca (ex. imediat dupa tune), punem '-' ca sa nu
  // ramana "HDn" de pe frecventa anterioara
  if (!isDigital) {
    const titleEl = document.getElementById('fmStationTitle')
    // PS-ul curent e in rdsExtra.ps (nu exista element #fmPS in pagina)
    if (titleEl) {
      const cur = String((typeof rdsExtra !== 'undefined' && rdsExtra && rdsExtra.ps) || '').trim()
      const ps = cur && cur !== '-' ? cur : '-'
      if (titleEl.textContent !== ps) {
        titleEl.textContent = ps
        if (typeof setFmFallbackArtwork === 'function') setFmFallbackArtwork()
      }
    }
  }

  if (hdImg) {
    hdImg.style.filter = isDigital ? 'grayscale(0) opacity(1)' : 'grayscale(1) opacity(0.3)'
  }

  if (!isDigital || hd.subs === 0) {
    //if (hd.subs === 0) programs.innerHTML = ''
	if (programs.innerHTML) programs.innerHTML = ''
    programs._html = ''
    return
  }

  // Construieste butoanele HD1, HD2, HD3...
  const btns = []
  for (let i = 0; i < 8; i++) {
    if (hd.subs & (1 << i)) {
      const label = `${i + 1}`
      const tip = [hdSigList[i + 1], hdPtyName(i + 1)].filter(Boolean).join(' \u00b7 ').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
      btns.push(`<button class="btn${hdActiveProgram === i ? ' active' : ''}" title="${tip}"
        style="font-size:9px; padding:4px 8px;" 
        onclick="selectHDProgram(${i})">${label}</button>`)
    }
  }
  // reconstruim butoanele doar cand s-a schimbat ceva: starea HD vine des, iar refacerea la fiecare
  // mesaj pierdea hover-ul (palpaia) si click-ul daca butonul era inlocuit intre apasare si eliberare
  const html = btns.join('')
  if (programs._html !== html) { programs._html = html; programs.innerHTML = html }
}

function selectHDProgram(prog) {
  hdActiveProgram = prog
  hdCurrentTitle = ''
  hdCurrentArtist = ''
  wsSend({ type: 'setHDProgram', program: prog })
  // update imediat randul 2 cu noul program
  const subEl = document.getElementById('hdSubchannelName')
  if (subEl) {
    const progNum = prog + 1
    const stationName = hdSigList[progNum] || ''
    subEl.textContent = hdSubLine(progNum)
  }
  setFmRtText('-')
  updateHDStationTitle()
  document.querySelectorAll('#hdPrograms .btn').forEach((btn, i) => {
    btn.classList.toggle('active', parseInt(btn.textContent) - 1 === prog)
  })
}

function updateHDActiveProgram(prog) {
  hdActiveProgram = prog
  hdCurrentTitle = ''
  hdCurrentArtist = ''
  updateSubchannel()
  if (hdLastStatus) updateHDStatus(hdLastStatus)
  if (hdDigital) setFmRtText('-')
}

// Randul 2 din caseta HD: "HD2 – Air1 · Top 40"
// Randul 2 din caseta de text: numele canalului (HDn e in titlu, genul in grila)
function hdSubLine(progNum) {
  return hdSigList[progNum] || '-'
}

// AUDIO ERRORS in grila HD (rata calculata de server din contoarele FW, vezi $S)
function hdGridErrUpdate() {
  const el = document.getElementById('hdGridErr')
  if (!el) return
  const q = (typeof hdSigQ !== 'undefined') ? hdSigQ : null
  let v = '-'
  if (q && q.aerrs !== null && q.aerrs !== undefined) {
    const sum = (parseFloat(q.aerrs) || 0) + (parseFloat(q.eerrs) || 0)
    v = (sum === 0 ? '0' : sum.toFixed(1)) + ' /s'
  }
  if (el.textContent !== v) { el.textContent = v; el.style.color = (v !== '-' && v !== '0 /s') ? '#f39c12' : '' }
}

// Indicativul statiei: din SIS (numele scurt HD), altfel din PI-ul RBDS
function hdCallsign() {
  let c = String((hdStationInfo && hdStationInfo.callsign) || '').trim().toUpperCase()
  c = c.replace(/[-\s]?(FM|HD\d?)$/, '')
  if (/^[KW][A-Z]{2,3}$/.test(c)) return c
  if (typeof RDS_REGION !== 'undefined' && RDS_REGION === 'rbds' && typeof rbdsCallsign === 'function') {
    const pi = (typeof rdsExtra !== 'undefined' && rdsExtra && rdsExtra.pi) || ''
    const r = rbdsCallsign(pi)
    if (r) return r
  }
  return ''
}

// Grila de jos: cu HD prins aratam informatiile HD in locul celor RDS analogice
function renderHdInfoGrid() {
  const rdsG = document.getElementById('rdsInfoGrid')
  const hdG  = document.getElementById('hdInfoGrid')
  if (!rdsG || !hdG) return
  rdsG.style.display = hdDigital ? 'none' : ''
  hdG.style.display  = hdDigital ? '' : 'none'
  if (!hdDigital) return
  const progNum = hdActiveProgram + 1
  const set = (id, v) => { const el = document.getElementById(id); if (el && el.textContent !== v) { el.textContent = v; el.title = v } }
  set('hdGridGenre',   hdPtyName(progNum) || '-')
  const st = hdLastStatus || {}
  set('hdGridCdnr',  st.cdnr ? st.cdnr + ' dB-Hz' : '-')
  // mod de serviciu (MP1/MP3...) + canalul programului ascultat (AN649 CODEC_MODE)
  const ch = { 0: 'P1', 10: 'SPS', 13: 'P3', 1: 'All-digital', 3: 'All-digital' }[st.codec]
  // Primary service mode, by its code (the Si468x PS_MODE, nrsc5 psmi), as in NRSC-5-E, HD Radio Air
  // Interface Layer 1 FM (SY_IDD_1011s rev. H): Table 6-2 the codes, Table 4-1 the waveform each
  // mode is used with. MP5, MP6 and MP6OV serve both the extended hybrid and the all digital
  // waveform; the other codes are reserved. Said in words: "MP3" alone reads as the audio format.
  const EH = 'extended hybrid', EHD = 'extended hybrid / all digital'
  const PSM = { 1: ['MP1', 'hybrid'], 2: ['MP2', EH], 3: ['MP3', EH], 11: ['MP11', EH], 5: ['MP5', EHD], 6: ['MP6', EHD],
                14: ['MP6OV', EHD], 20: ['MP1X', EH], 25: ['MP1XOV', EH] }[st.psMode]
  const mode = PSM ? PSM[0] + ' (' + PSM[1] + ')' : st.psMode ? 'MP' + st.psMode : ''
  set('hdGridMode', [mode, ch || ''].filter(Boolean).join(' · ') || '-')
  hdGridErrUpdate()
  // DAAI (FW nou): 0..15.75 (brut 0..63) -> procent, afisat ca bara in degrade
  const bar = document.getElementById('hdAudioBar')
  if (bar) {
    const pct = (typeof st.daai === 'number') ? Math.round(st.daai * 4 / 63 * 100) : null
    const m = bar.querySelector('.hd-level-mask'), t = bar.querySelector('.hd-level-val')
    if (m) m.style.width = (pct === null ? 100 : 100 - pct) + '%'
    const txt = pct === null ? '-' : pct + '%'
    if (t && t.textContent !== txt) t.textContent = txt
  }
}

function updateSubchannel() {
  const el = document.getElementById('hdSubchannelName')
  if (!el) return
  const progNum = hdActiveProgram + 1
  el.textContent = hdSigList[progNum] || hdPtyName(progNum) ? hdSubLine(progNum) : '-'
  updateHDStationTitle()
}

// In HD digital mode, the main title becomes "HD1 - Service Name" instead of analog PS
function updateHDStationTitle() {
  const titleEl = document.getElementById('fmStationTitle')
  if (!titleEl) return
  if (hdDigital) {
    const progNum = hdActiveProgram + 1
    // stil american: "WQHT-HD3"; numele canalului apare in caseta de text
    const call = hdCallsign()
    titleEl.textContent = call ? (call + '-HD' + progNum) : ('HD' + progNum)
  }
  renderHdInfoGrid()
  // daca nu e digital, titlul ramane PS-ul setat din handleMessage (fmPS)
}

function setHDTextBox(isHD) {
  const labelEl = document.getElementById('rtBoxLabel')
  const subEl   = document.getElementById('hdSubchannelName')
  if (isHD) {
    if (labelEl) labelEl.textContent = 'HD Radio Text'
    if (subEl) {
      const progNum = hdActiveProgram + 1
      subEl.textContent = hdSubLine(progNum)
      subEl.style.display = 'block'
    }
    setFmRtText(hdCurrentTitle || hdCurrentArtist ? (hdCurrentArtist && hdCurrentTitle ? hdCurrentArtist + ' \u2013 ' + hdCurrentTitle : hdCurrentTitle || hdCurrentArtist) : '-')
  } else {
    if (labelEl) labelEl.textContent = t('radio_text')
    if (subEl) { subEl.textContent = '-'; subEl.style.display = 'none' }
    hdCurrentTitle = ''
    hdCurrentArtist = ''
    hdActiveProgram = 0
    hdLastStatus = null
    const artImg = document.getElementById('hdArtImg')
    const placeholder = document.getElementById('hdArtPlaceholder')
    if (artImg) { artImg.dataset.liveArt = 'false'; artImg.style.display = 'none'; artImg.src = '' }
    if (placeholder) placeholder.style.display = 'block'
    setFmFallbackArtwork()
  }
}

function updateHDPSD(title, artist) {
  if (title && artist) setFmRtText(artist + ' \u2013 ' + title)
  else setFmRtText(title || artist || '-')
}


// ── Informatii statie HD (SIS) si alerte de urgenta ──────────────────────────
let hdStationInfo = null   // { name, slogan, message, callsign, longName }
let hdAlertInfo   = null   // { id, text, freq, at }

function setHdStationInfo(data) {
  hdStationInfo = data || null
  updateHDStationTitle()               // indicativul poate veni din SIS
  if (typeof refreshRdsModal === 'function') refreshRdsModal()
}

function _hdAlertKey(a) { return a ? `${a.freq}:${a.id}:${(a.text || '').length}` : '' }

function showHdAlert(alert) {
  hdAlertInfo = alert || null
  if (typeof refreshRdsModal === 'function') refreshRdsModal()
  const el = document.getElementById('hdAlertBanner')
  if (!el) return
  if (!alert || !alert.text) { el.style.display = 'none'; return }
  let dismissed = ''
  try { dismissed = sessionStorage.getItem('hdAlertDismissed') || '' } catch {}
  if (dismissed === _hdAlertKey(alert)) { el.style.display = 'none'; return }
  el.querySelector('.hd-alert-text').textContent = alert.text
  el.style.display = 'flex'
}

function dismissHdAlert() {
  try { sessionStorage.setItem('hdAlertDismissed', _hdAlertKey(hdAlertInfo)) } catch {}
  const el = document.getElementById('hdAlertBanner')
  if (el) el.style.display = 'none'
}


// ── Tipul programelor HD ($HDPTY) — coduri NRSC (lista din nrsc5) ─────────────
const HD_PTY_NAMES = {
  1: 'News', 2: 'Information', 3: 'Sports', 4: 'Talk', 5: 'Rock', 6: 'Classic Rock',
  7: 'Adult Hits', 8: 'Soft Rock', 9: 'Top 40', 10: 'Country', 11: 'Oldies', 12: 'Soft',
  13: 'Nostalgia', 14: 'Jazz', 15: 'Classical', 16: 'Rhythm and Blues', 17: 'Soft Rhythm and Blues',
  18: 'Foreign Language', 19: 'Religious Music', 20: 'Religious Talk', 21: 'Personality',
  22: 'Public', 23: 'College', 24: 'Spanish Talk', 25: 'Spanish Music', 26: 'Hip Hop',
  29: 'Weather', 30: 'Emergency Test', 31: 'Emergency', 65: 'Traffic', 76: 'Special Reading Services'
}
let hdPty = {}   // { progNum(1-based): cod }

function hdPtyName(progNum) {
  const c = hdPty && hdPty[progNum]
  if (!c) return ''
  return HD_PTY_NAMES[c] || ('Type ' + c)
}

function setHdPty(data) {
  hdPty = data || {}
  updateSubchannel()
  if (hdLastStatus) updateHDStatus(hdLastStatus)   // tooltip pe butoane
  if (typeof refreshRdsModal === 'function') refreshRdsModal()
}

// HD Radio logo / cover (square, 200x200) in the 4:3 box: the bands left and right take a blurred
// copy of the image instead of the box's dark background. FM logos and the drawn placeholder stay
// as they were (only images marked liveArt, set by the hdArt / hdLogo messages).
(function () {
  const img = document.getElementById('hdArtImg')
  const box = img && img.closest('.hd-art-box')
  if (!img || !box || typeof MutationObserver === 'undefined') return
  const sync = () => {
    const on = img.dataset.liveArt === 'true' && img.style.display !== 'none' && !!img.getAttribute('src')
    box.classList.toggle('hd-live', on)
    if (on) box.style.setProperty('--hd-art', `url("${img.getAttribute('src')}")`)
    else box.style.removeProperty('--hd-art')
  }
  new MutationObserver(sync).observe(img, { attributes: true, attributeFilter: ['src', 'style', 'data-live-art'] })
  sync()
})()
