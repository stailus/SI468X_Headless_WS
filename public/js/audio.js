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
  if (!msg) return
  if (msg.type === 'gap') {
    liveAudioPlayer?.HandleStreamGap?.()
    return
  }
  if (msg.type === 'fallback' && msg.data && msg.data !== window._expectedAudioCodec) {
    console.warn('Server granted codec', msg.data, 'but client expected', window._expectedAudioCodec)
    switchAudioTo(msg.data)
  }
}

function switchAudioTo(codec) {
  const sock = audioWs ? audioWs.Socket : null
  audioWs = null
  liveAudioPlayer = null
  if (sock) { try { sock.close() } catch(e) {} }
  if (!isPlaying) return
  if (codec === 'aac' && typeof AacMsePlayer !== 'undefined' && AacMsePlayer.isSupported()) {
    connectMseAudioStream()
    return
  }
  if (codec === 'mp3') {
    connect3lasAudioStream()
    return
  }
  if (!switchAudioTo._warned) {
    switchAudioTo._warned = true
    alert('The server streams AAC but this browser cannot play it.')
  }
}

// Formatul ales de ascultator in Settings (salvat doar in acest browser): 'auto' | 'aac' | 'mp3'.
// 'auto' = formatul serverului (AAC unde browserul il poate reda, altfel MP3), ca inainte.
function audioFormatPref() {
  try {
    const v = localStorage.getItem('audio_format')
    return v === 'aac' || v === 'mp3' ? v : 'auto'
  } catch (e) { return 'auto' }
}

function setAudioFormatPref(v) {
  try {
    if (v === 'aac' || v === 'mp3') localStorage.setItem('audio_format', v)
    else localStorage.removeItem('audio_format')
  } catch (e) {}
  if (!isPlaying) return
  // reda acum: trece imediat pe noul format (playerul vechi oprit, socketul lui inchis)
  const sock = audioWs ? audioWs.Socket : null
  audioWs = null
  try { liveAudioPlayer?.Stop?.() } catch (e) {}
  closeStaleAudio()
  liveAudioPlayer = null
  if (sock) { try { sock.close() } catch (e) {} }
  connectAudioWs()
}

function connectAudioWs() {
  const mseAvailable = typeof AacMsePlayer !== 'undefined' && AacMsePlayer.isSupported()
  const pref = audioFormatPref()
  const want = pref === 'auto' ? audioCodec : pref
  // AAC cerut dar browserul nu-l poate reda: MP3 (daca serverul n-are formatul cerut, trimite 'fallback')
  if (want === 'aac' && mseAvailable) {
    connectMseAudioStream()
    return
  }
  connect3lasAudioStream()
}

// The server is not there (it restarts, the network dropped): a connection that never opened
// gets no "disconnected", so nothing tried again and the page stayed silent with Play on,
// until a reload. Keep trying every 2 s while Play is on.
let audioRetryTimer = null
function audioConnectFailed(e, connect) {
  if (!/Could not connect/i.test(String(e)) || !isPlaying) return
  try { liveAudioPlayer?.Stop?.() } catch (err) {}
  clearTimeout(audioRetryTimer)
  audioRetryTimer = setTimeout(() => { audioRetryTimer = null; if (isPlaying) connect() }, 2000)
}

function connect3lasAudioStream() {
  window._expectedAudioCodec = 'mp3'
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsUrl = `${proto}//${location.host}/audio-ws?codec=mp3`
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
      (e) => { console.log('ws error', e); audioConnectFailed(e, connect3lasAudioStream) },
      () => {
        liveAudioPlayer.Init(wsClient)
        if (liveAudioPlayer?.Audio?.state === 'suspended') {
          liveAudioPlayer.Audio.resume().catch(() => {})
        }
        // Aplica volumul curent imediat ce playerul e initializat
        const applyVol = () => {
          if (liveAudioPlayer?.Player) applyCurrentVolume()
          else setTimeout(applyVol, 50)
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
      () => {
        // a socket replaced on purpose (format switch, codec fallback): its close must not stop
        // the new player or start yet another one (two players: choppy, repeating sound)
        if (audioWs !== wsClient) return
        liveAudioPlayer?.Stop?.()
        if (isPlaying && !liveAudioPlayer) return
        if (isPlaying) setTimeout(connect3lasAudioStream, 1000)
      }
    )

    audioWs = wsClient
  } catch(e) {
    alert('Error: ' + e.message)
  }
}

function connectMseAudioStream() {
  window._expectedAudioCodec = 'aac'
  try {
    const logger = { Log: (msg) => { console.log('AAC-MSE:', msg) } }
    liveAudioPlayer = new AacMsePlayer(logger)
    applyCurrentVolume()          // playerul AAC porneste cu volum 1.0 (100%) -> volumul de pe glisor

    liveAudioPlayer.onPlaying = () => { mseAudioFailures = 0 }
    liveAudioPlayer.onFatal = () => {
      if (audioWs) { try { audioWs.Socket.close() } catch(e) {} audioWs = null }
      liveAudioPlayer = null
      if (++mseAudioFailures >= 3) {
        console.warn('AAC-MSE: repeated failures, falling back to MP3 player')
        mseAudioFailures = 0
        if (isPlaying) connect3lasAudioStream()
        return
      }
      if (isPlaying) setTimeout(connectMseAudioStream, 500)
    }

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${proto}//${location.host}/audio-ws?codec=aac`
    const wsClient = new WebSocketClient(
      logger,
      wsUrl,
      (e) => { console.log('ws error', e); audioConnectFailed(e, connectMseAudioStream) },
      () => {
        liveAudioPlayer?.Init()
      },
      (data) => {
        if (!(data instanceof ArrayBuffer)) {
          handleAudioControlMessage(data)
          return
        }
        liveAudioPlayer?.OnSocketDataReady?.(data)
      },
      () => {
        if (audioWs !== wsClient) return          // replaced on purpose (see above)
        liveAudioPlayer?.Stop?.()
        if (isPlaying && !liveAudioPlayer) return
        if (isPlaying) setTimeout(connectMseAudioStream, 1000)
      }
    )

    audioWs = wsClient
  } catch(e) {
    alert('Error: ' + e.message)
  }
}

let mseAudioFailures = 0

function togglePlay() {
  isPlaying = !isPlaying
  if (isPlaying) {
    pcControls.classList.add('pc-playing-state')
	document.querySelector('.col-center.fm-only .player-panel')?.classList.add('pc-playing-state')
    const isAppleiOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream
    if (isAppleiOS && 'audioSession' in navigator) {
      navigator.audioSession.type = "playback"
    }
    // Consume the user gesture now so Safari allows later play() from setInterval.
    if (isAppleiOS) {
      try {
        audio.muted = false
        const kick = audio.play()
        if (kick && kick.catch) kick.catch(() => {})
      } catch (e) {}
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

// Volumul de pe glisor (sau 0 pe mute) aplicat playerului curent (MP3 / 3LAS sau AAC / MSE).
// Apelat de fiecare data cand se creeaza un player: altfel porneste la 100%.
function applyCurrentVolume() {
  if (!liveAudioPlayer?.Player) return
  const val = parseInt(document.getElementById('pcVolValue')?.textContent)
  liveAudioPlayer.Player.Volume = isMuted ? 0 : (Number.isFinite(val) ? val : 100) / 100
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
  // both speakers (DAB and FM player): red and struck through while muted
  document.querySelectorAll('.vol-icon').forEach(el => el.classList.toggle('muted', isMuted))
}
