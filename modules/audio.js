const { spawn } = require('child_process')
const { EventEmitter } = require('events')
let config = { serial: {}, audio: {}, server: {}, scan: {}, leds: {}, antenna: {}, motDebug: {}, dab: {}, fm: { hd: {}, seek: {} }, rds: {}, ui: {}, location: {}, auth: {}, lastState: {} }
try { config = require('../config.json') } catch (e) {}
const { info, warn, error } = require('./logger')

// Calea catre binarul ffmpeg: foloseste ffmpeg-static daca e instalat (binar
// inclus, fara dependente de sistem), altfel cade pe 'ffmpeg' din PATH.
let FFMPEG_BIN = 'ffmpeg'
try {
  const ffStatic = require('ffmpeg-static')
  if (ffStatic && typeof ffStatic === 'string') {
    FFMPEG_BIN = ffStatic
    info(`Using bundled ffmpeg-static: ${ffStatic}`)
  }
} catch (e) {
  // ffmpeg-static neinstalat — folosim ffmpeg din PATH
}

// Un singur proces ffmpeg encodeaza AMBELE formate simultan (doua iesiri pe
// file descriptori separati), deci capture-ul dshow/coreaudio/alsa este deschis
// o singura data. Clientii negociaza formatul la conectare si primesc fluxul
// corespunzator, fara restart cand se schimba codecul implicit din setup.
const emitters = {
  mp3: new EventEmitter(),
  aac: new EventEmitter()
}
emitters.mp3.setMaxListeners(50)
emitters.aac.setMaxListeners(50)
// sunetul necodat (s16le, 48 kHz, stereo), acelasi care merge la masuratorul de loudness:
// pentru pluginuri (modules/plugins.js, api.audio.onPcm)
const pcmTap = new EventEmitter()
pcmTap.setMaxListeners(20)

function codecOf(codec) {
  return codec === 'aac' ? 'aac' : 'mp3'
}

function defaultCodec() {
  return codecOf(config.audio?.codec)
}

// Un client poate primi un format doar daca e encodat: in mod dual ambele, altfel
// doar codecul implicit. Cererile indisponibile cad pe codecul implicit.
function resolveRequestedCodec(requested) {
  const want = codecOf(requested)
  const dual = config.audio?.dualEncode === true
  return (want === defaultCodec() || dual) ? want : defaultCodec()
}

function getEncodingInfo(codec) {
  const c = codecOf(codec)
  const bitrate = config.audio?.[c === 'aac' ? 'aacBitrate' : 'mp3Bitrate'] ||
    config.audio?.bitrate || (c === 'aac' ? '128k' : '320k')
  const ffmpegArgs = c === 'aac'
    ? ['-c:a', 'aac', '-b:a', bitrate, '-ac', String(config.audio?.channels || 2), '-f', 'adts']
    : ['-c:a', 'libmp3lame', '-b:a', bitrate, '-ac', String(config.audio?.channels || 2),
       '-reservoir', '0', '-f', 'mp3', '-write_xing', '0', '-id3v2_version', '0']
  return {
    codec: c,
    bitrate,
    contentType: c === 'aac' ? 'audio/aac' : 'audio/mpeg',
    ffmpegArgs
  }
}

function outputArgs(codec, fd) {
  return ['-map', '0:a', ...getEncodingInfo(codec).ffmpegArgs,
          '-flush_packets', '1', `pipe:${fd}`]
}

let audioRunning = false

function startAudio() {
  if (!config.audio?.device) {
    warn('Audio device not configured, skipping. Use /setup to configure.')
    return
  }
  if (audioRunning) return
  audioRunning = true
  const dual = config.audio?.dualEncode === true
  const active = dual ? ['mp3', 'aac'] : [defaultCodec()]
  const infos = active.map(c => `${c.toUpperCase()} ${getEncodingInfo(c).bitrate}`)
  info(`Audio encoding: ${infos.join(' + ')}${dual ? ' (dual)' : ''}`)

  let arecord = null
  let ffmpeg = null

  const outputs = []
  // fd-ul unui pipe:N corespunde indexului din stdio: fd3 este mereu PRIMA
  // iesire activa, fd4 a doua (doar in mod dual). Maparea e pozitionala, nu
  // pe codec — altfel AAC-only scria pe pipe:4 inexistent si ffmpeg iesea
  // instant (loop de restart). Aceeasi mapare e folosita mai jos la citire.
  const fdToCodec = {}
  active.forEach((c, i) => {
    outputs.push(...outputArgs(c, i + 3))
    fdToCodec[i + 3] = c
  })
  // + PCM brut pentru loudness meter (modules/loudness.js), ultimul pipe; citit mereu
  const pcmFd = active.length + 3
  outputs.push(...require('./loudness').ffmpegArgs(pcmFd))
  const stdio = ['pipe', 'ignore', 'pipe', ...active.map(() => 'pipe'), 'pipe']

  if (process.platform === 'win32') {
    ffmpeg = spawn(FFMPEG_BIN, [
      '-fflags', '+nobuffer+flush_packets',
      '-flags', 'low_delay',
      '-rtbufsize', '131072',
      '-probesize', '4096',
      '-f', 'dshow',
      '-audio_buffer_size', '100',
      '-i', `audio=${config.audio.device}`,
      ...outputs
    ], { stdio })

  } else if (process.platform === 'darwin') {
    arecord = spawn('sox', [
      '-q', '-V1',
      '-t', 'coreaudio', config.audio.device,
      '-t', 'raw',
      '-r', String(config.audio.sampleRate),
      '-e', 'signed-integer',
      '-b', '16',
      '-c', String(config.audio.channels),
      '-'
    ])
    // Svuota stderr di sox: se nessuno lo legge, il buffer si riempie e sox
    // si blocca senza uscire (audio fermo, nessun errore nel log).
    let soxErrTail = ''
    arecord.stderr.on('data', d => { soxErrTail = (soxErrTail + d.toString()).slice(-400) })

    ffmpeg = spawn(FFMPEG_BIN, [
      '-fflags', '+nobuffer+flush_packets',
      '-flags', 'low_delay',
      '-rtbufsize', '131072',
      '-probesize', '4096',
      '-f', 's16le',
      '-ar', String(config.audio.sampleRate),
      '-ac', String(config.audio.channels),
      '-i', 'pipe:0',
      ...outputs
    ], { stdio })

    arecord.stdout.pipe(ffmpeg.stdin)
    arecord.on('close', () => cleanup('sox closed'))
    arecord.on('error', e => cleanup(`sox error: ${e.message}`))

  } else {
    arecord = spawn('arecord', [
      '-D', config.audio.device,
      '-f', 'S16_LE',
      '-r', String(config.audio.sampleRate),
      '-c', String(config.audio.channels),
      '-t', 'raw'
    ])

    ffmpeg = spawn(FFMPEG_BIN, [
      '-fflags', '+nobuffer+flush_packets',
      '-flags', 'low_delay',
      '-rtbufsize', '131072',
      '-probesize', '4096',
      '-f', 's16le',
      '-ar', String(config.audio.sampleRate),
      '-ac', String(config.audio.channels),
      '-i', 'pipe:0',
      ...outputs
    ], { stdio })

    // Svuota stderr di arecord (es. avvisi "overrun!!!"): se nessuno lo legge,
    // il buffer si riempie e arecord si blocca senza uscire.
    let arecErrTail = ''
    arecord.stderr.on('data', d => { arecErrTail = (arecErrTail + d.toString()).slice(-400) })

    arecord.stdout.pipe(ffmpeg.stdin)
    arecord.on('close', () => cleanup('arecord closed'))
    arecord.on('error', e => cleanup(`arecord error: ${e.message}`))
  }

  for (const fdStr of Object.keys(fdToCodec)) {
    const fd = Number(fdStr)
    const codecName = fdToCodec[fd]
    if (ffmpeg.stdio[fd]) ffmpeg.stdio[fd].on('data', chunk => emitters[codecName].emit('chunk', chunk))
  }
  if (ffmpeg.stdio[pcmFd]) {
    const loud = require('./loudness')
    ffmpeg.stdio[pcmFd].on('data', chunk => { try { loud.feed(chunk) } catch (e) {} pcmTap.emit('chunk', chunk) })
  }
  // Draineaza stderr (altfel ffmpeg se blocheaza la buffer plin) dar pastraza
  // coada ca sa arate cauza reala in warn-ul de restart in loc de un simplu
  // "ffmpeg closed".
  let stderrTail = ''
  ffmpeg.stderr.on('data', d => {
    stderrTail = (stderrTail + d.toString()).slice(-400)
  })

  function cleanup(reason) {
    if (!audioRunning) return
    audioRunning = false
    const detail = stderrTail.trim().split('\n').pop()
    warn(`Audio stopped (${reason}${detail ? `: ${detail}` : ''}), restarting in 2s...`)
    try { if (arecord) arecord.kill('SIGKILL') } catch(e) {}
    try { ffmpeg.kill('SIGKILL') } catch(e) {}
    setTimeout(startAudio, 2000)
  }

  ffmpeg.on('close', () => cleanup('ffmpeg closed'))
  ffmpeg.on('error', e => cleanup(`ffmpeg error: ${e.message}`))
}

module.exports = { pcmTap, encoders: emitters, startAudio, getEncodingInfo, resolveRequestedCodec }
