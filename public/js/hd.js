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
	programs.innerHTML = ''
    return
  }

  // Construieste butoanele HD1, HD2, HD3...
  const btns = []
  for (let i = 0; i < 8; i++) {
    if (hd.subs & (1 << i)) {
      const label = `${i + 1}`
      const tip = [hdSigList[i + 1], hdPtyName(i + 1)].filter(Boolean).join(' \u00b7 ').replace(/"/g, '&quot;')
      btns.push(`<button class="btn${hdActiveProgram === i ? ' active' : ''}" title="${tip}"
        style="font-size:9px; padding:4px 8px;" 
        onclick="selectHDProgram(${i})">${label}</button>`)
    }
  }
  programs.innerHTML = btns.join('')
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
function hdSubLine(progNum) {
  const name = hdSigList[progNum] || ''
  const pty  = (typeof hdPtyName === 'function') ? hdPtyName(progNum) : ''
  return 'HD' + progNum + (name ? ' \u2013 ' + name : '') + (pty ? ' \u00b7 ' + pty : '')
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
    const name = hdSigList[progNum]
    titleEl.textContent = name ? ('HD' + progNum + ' \u2013 ' + name) : ('HD' + progNum)
  }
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
    if (labelEl) labelEl.textContent = 'Radio Text'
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
