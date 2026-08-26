// audio.js — streaming audio si controale player (volum, mute, play/pause)
// Variabile globale folosite (declarate in main.js): audio, audioWs,
// liveAudioPlayer, audioCodec, isPlaying, isMuted, pcControls
// Functii externe folosite: (niciuna critica)

// Browserele limiteaza numarul de AudioContext-uri (~6). Fara asta, fiecare
// reconectare ar lasa in urma un context neinchis si playerul ar degrada in timp.
function closeStaleAudio() {
  const ctx = liveAudioPlayer?.Audio
  if (ctx && typeof ctx.close === 'function' && ctx.state !== 'closed') {
    ctx.close().catch(() => {})
  }
}

function handleAudioControlMessage(data) {
  if (typeof data !== 'string') return
  let msg = null
  try { msg = JSON.parse(data) } catch (e) { return }
  if (msg && msg.type === 'gap') {
    liveAudioPlayer?.HandleStreamGap?.()
  }
}

function connectAudioWs() {
  if (audioCodec === 'aac') {
    connectNativeAudioStream()
    return
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsUrl = `${proto}//${location.host}/audio-ws`
  try {
    closeStaleAudio()
    const logger = { Log: (msg) => { console.log('3LAS:', msg) } }
    const settings = new Fallback_Settings()
    settings.InitialBufferLength = 0.6
    settings.AutoCorrectSpeed = true

    liveAudioPlayer = new Fallback(logger, settings)

    const wsClient = new WebSocketClient(
      logger,
      wsUrl,
      (e) => { console.log('ws error', e) },
      () => {
        liveAudioPlayer.Init(wsClient)
        if (liveAudioPlayer?.Audio?.state === 'suspended') {
          liveAudioPlayer.Audio.resume().catch(() => {})
        }
        // Aplica volumul curent imediat ce playerul e initializat
        const applyVol = () => {
          if (liveAudioPlayer?.Player) {
            const vol = parseInt(document.getElementById('pcVolValue').textContent) / 100
            liveAudioPlayer.Player.Volume = vol
          } else {
            setTimeout(applyVol, 50)
          }
        }
        setTimeout(applyVol, 50)
      },
      (data) => {
        if (!(data instanceof ArrayBuffer)) {
          handleAudioControlMessage(data)
          return
        }
        liveAudioPlayer?.OnSocketDataReady?.(data)
      },
      () => { if (isPlaying) setTimeout(connectAudioWs, 1000) }
    )

    audioWs = wsClient
  } catch(e) {
    alert('Error: ' + e.message)
  }
}

function connectNativeAudioStream() {
  try {
    audio.pause()
    audio.src = `/stream?t=${Date.now()}`
    audio.preload = 'none'
    audio.volume = parseInt(document.getElementById('pcVolValue').textContent) / 100
    audio.muted = isMuted
    audio.play().catch(err => console.warn('native audio play failed', err))
  } catch(e) {
    alert('Audio error AAC: ' + e.message)
  }
}

function togglePlay() {
  isPlaying = !isPlaying
  if (isPlaying) {
    pcControls.classList.add('pc-playing-state')
	document.querySelector('.col-center.fm-only .player-panel')?.classList.add('pc-playing-state')
    const isAppleiOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream
    if (isAppleiOS && 'audioSession' in navigator) {
      navigator.audioSession.type = "playback"
    }
    connectAudioWs()
  } else {
    pcControls.classList.remove('pc-playing-state')
	document.querySelector('.col-center.fm-only .player-panel')?.classList.remove('pc-playing-state')
    const isAppleiOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream
    if (isAppleiOS && 'audioSession' in navigator) {
      navigator.audioSession.type = "none"
    }
    if (audioWs) { audioWs.Socket.close(); audioWs = null }
    closeStaleAudio()
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    liveAudioPlayer = null
  }
}

function updateVolume(val) {
  document.getElementById('pcVolValue').textContent = val
  const pcSlider = document.getElementById('pcVolSlider')
  if (pcSlider) { pcSlider.value = val; pcSlider.style.setProperty('--vol', val + '%') }
  const fmSlider = document.getElementById('fmVolSlider')
  if (fmSlider) { fmSlider.value = val; fmSlider.style.setProperty('--vol', val + '%') }
  const fmVal = document.getElementById('fmVolValue')
  if (fmVal) fmVal.textContent = val
  if (liveAudioPlayer?.Player) {
    liveAudioPlayer.Player.Volume = val / 100
  }
  localStorage.setItem('dabVolume', val)
}

function toggleMute() {
  isMuted = !isMuted
  if (liveAudioPlayer?.Player) {
    liveAudioPlayer.Player.Volume = isMuted ? 0 : (parseInt(document.getElementById('pcVolValue').textContent) / 100)
  }
  audio.muted = isMuted
  document.getElementById('pcVolIcon').style.color = isMuted ? '#e53935' : ''
}
