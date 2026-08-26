// hd.js — HD Radio: status, programe (HD1/HD2...), subcanal, PSD title/artist
// Variabile globale (in main.js): hdActiveProgram, hdSigList, hdCurrentTitle,
// hdCurrentArtist, hdLastStatus, hdAudAcq, hdDigital
// Functii externe: wsSend, updateSubchannel

function updateHDStatus(hd) {
  const hdImg = document.getElementById('hdRadioImg')
  const programs = document.getElementById('hdPrograms')
  if (!programs) return

  const isDigital = hd.digital //&& hd.audAcq

  // cand se pierde semnalul digital, titlul mare revine la PS analogic
  if (!isDigital) {
    const titleEl = document.getElementById('fmStationTitle')
    const psEl = document.getElementById('fmPS')
    if (titleEl && psEl && psEl.textContent && psEl.textContent !== '-') {
      titleEl.textContent = psEl.textContent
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
      btns.push(`<button class="btn${hdActiveProgram === i ? ' active' : ''}" 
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
    subEl.textContent = 'HD' + progNum + (stationName ? ' \u2013 ' + stationName : '')
  }
  const rtEl = document.getElementById('fmRT')
  if (rtEl) rtEl.textContent = '-'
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
  const rtEl = document.getElementById('fmRT')
  if (rtEl && hdDigital) rtEl.textContent = '-'
}

function updateSubchannel() {
  const el = document.getElementById('hdSubchannelName')
  if (!el) return
  const progNum = hdActiveProgram + 1
  const name = hdSigList[progNum]
  if (name) {
    el.textContent = 'HD' + progNum + ' \u2013 ' + name
  } else {
    el.textContent = '-'
  }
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
  const rtEl    = document.getElementById('fmRT')
  if (isHD) {
    if (labelEl) labelEl.textContent = 'HD Radio Text'
    if (subEl) {
      const progNum = hdActiveProgram + 1
      const stationName = hdSigList[progNum] || ''
      subEl.textContent = 'HD' + progNum + (stationName ? ' \u2013 ' + stationName : '')
      subEl.style.display = 'block'
    }
    if (rtEl) rtEl.textContent = hdCurrentTitle || hdCurrentArtist ? (hdCurrentArtist && hdCurrentTitle ? hdCurrentArtist + ' \u2013 ' + hdCurrentTitle : hdCurrentTitle || hdCurrentArtist) : '-'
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
  const el = document.getElementById('fmRT')
  if (!el) return
  if (title && artist) {
    el.textContent = artist + ' \u2013 ' + title
  } else if (title) {
    el.textContent = title
  } else if (artist) {
    el.textContent = artist
  } else {
    el.textContent = '-'
  }
}
