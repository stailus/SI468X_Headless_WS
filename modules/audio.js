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

function outputArgs(codec) {
  return ['-map', '0:a', ...getEncodingInfo(codec).ffmpegArgs,
          '-flush_packets', '1', `pipe:${codec === 'aac' ? 4 : 3}`]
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
  for (const c of active) outputs.push(...outputArgs(c))
  // fd-ul unui pipe:N corespunde indexului din stdio; folosim mereu fd3 pentru
  // prima iesire activa si fd4 pentru a doua (doar in mod dual).
  const fdToCodec = {}
  active.forEach((c, i) => { fdToCodec[i + 3] = c })
  const stdio = ['pipe', 'ignore', 'pipe', 'pipe']
  if (dual) stdio.push('pipe')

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
      '-t', 'coreaudio', config.audio.device,
      '-t', 'raw',
      '-r', String(config.audio.sampleRate),
      '-e', 'signed-integer',
      '-b', '16',
      '-c', String(config.audio.channels),
      '-'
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

    arecord.stdout.pipe(ffmpeg.stdin)
    arecord.on('close', () => cleanup('arecord closed'))
    arecord.on('error', e => cleanup(`arecord error: ${e.message}`))
  }

  for (const fdStr of Object.keys(fdToCodec)) {
    const fd = Number(fdStr)
    const codecName = fdToCodec[fd]
    if (ffmpeg.stdio[fd]) ffmpeg.stdio[fd].on('data', chunk => emitters[codecName].emit('chunk', chunk))
  }
  ffmpeg.stderr.on('data', () => {})

  function cleanup(reason) {
    if (!audioRunning) return
    audioRunning = false
    warn(`Audio stopped (${reason}), restarting in 2s...`)
    try { if (arecord) arecord.kill('SIGKILL') } catch(e) {}
    try { ffmpeg.kill('SIGKILL') } catch(e) {}
    setTimeout(startAudio, 2000)
  }

  ffmpeg.on('close', () => cleanup('ffmpeg closed'))
  ffmpeg.on('error', e => cleanup(`ffmpeg error: ${e.message}`))
}

module.exports = { encoders: emitters, startAudio, getEncodingInfo, resolveRequestedCodec }
