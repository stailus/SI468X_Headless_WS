const { spawn } = require('child_process')
const { EventEmitter } = require('events')
const config = require('../config.json')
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

const audioEmitter = new EventEmitter()
audioEmitter.setMaxListeners(50)

let audioRunning = false

function getAudioEncoding() {
  const codec = config.audio?.codec === 'aac' ? 'aac' : 'mp3'
  const bitrate = config.audio?.bitrate || (codec === 'aac' ? '128k' : '320k')
  if (codec === 'aac') {
    return {
      codec,
      bitrate,
      ffmpegArgs: [
        '-c:a', 'aac',
        '-b:a', bitrate,
        '-ac', String(config.audio.channels),
        '-f', 'adts'
      ]
    }
  }
  return {
    codec,
    bitrate,
    ffmpegArgs: [
      '-c:a', 'libmp3lame',
      '-b:a', bitrate,
      '-ac', String(config.audio.channels),
      '-reservoir', '0',
      '-f', 'mp3',
      '-write_xing', '0',
      '-id3v2_version', '0'
    ]
  }
}

function startAudio() {
  if (!config.audio.device) {
    warn('Audio device not configured, skipping. Use /setup to configure.')
    return
  }
  if (audioRunning) return
  audioRunning = true
  const encoding = getAudioEncoding()
  info(`Audio encoding: ${encoding.codec.toUpperCase()} ${encoding.bitrate}`)

  let arecord = null
  let ffmpeg = null

  if (process.platform === 'win32') {
    ffmpeg = spawn(FFMPEG_BIN, [
      '-fflags', '+nobuffer+flush_packets',
      '-flags', 'low_delay',
      '-rtbufsize', '131072',
      '-probesize', '4096',
      '-f', 'dshow',
      '-audio_buffer_size', '200',
      '-i', `audio=${config.audio.device}`,
      ...encoding.ffmpegArgs,
      '-fflags', '+nobuffer',
      '-flush_packets', '1',
      'pipe:1'
    ])

    ffmpeg.stdout.on('data', chunk => audioEmitter.emit('chunk', chunk))
    ffmpeg.stderr.on('data', () => {})

    function cleanup(reason) {
      if (!audioRunning) return
      audioRunning = false
      warn(`Audio stopped (${reason}), restarting in 2s...`)
      try { ffmpeg.kill('SIGKILL') } catch(e) {}
      setTimeout(startAudio, 2000)
    }

    ffmpeg.on('close', () => cleanup('ffmpeg closed'))
    ffmpeg.on('error', e => cleanup(`ffmpeg error: ${e.message}`))

  } else if (process.platform === 'darwin') {
    // macOS - sox (coreaudio) capture -> pipe -> ffmpeg encode
    // sox foloseste NUMELE device-ului ca identificator (-t coreaudio "Nume")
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
      ...encoding.ffmpegArgs,
      '-fflags', '+nobuffer',
      '-flush_packets', '1',
      'pipe:1'
    ])

    arecord.stdout.pipe(ffmpeg.stdin)
    ffmpeg.stdout.on('data', chunk => audioEmitter.emit('chunk', chunk))
    ffmpeg.stderr.on('data', () => {})
    arecord.stderr.on('data', () => {})

    function cleanup(reason) {
      if (!audioRunning) return
      audioRunning = false
      warn(`Audio stopped (${reason}), restarting in 2s...`)
      try { arecord.kill('SIGKILL') } catch(e) {}
      try { ffmpeg.kill('SIGKILL') } catch(e) {}
      setTimeout(startAudio, 2000)
    }

    arecord.on('close', () => cleanup('sox closed'))
    ffmpeg.on('close', () => cleanup('ffmpeg closed'))
    arecord.on('error', e => cleanup(`sox error: ${e.message}`))
    ffmpeg.on('error', e => cleanup(`ffmpeg error: ${e.message}`))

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
      ...encoding.ffmpegArgs,
      '-fflags', '+nobuffer',
      '-flush_packets', '1',
      'pipe:1'
    ])

    arecord.stdout.pipe(ffmpeg.stdin)
    ffmpeg.stdout.on('data', chunk => audioEmitter.emit('chunk', chunk))
    ffmpeg.stderr.on('data', () => {})

    function cleanup(reason) {
      if (!audioRunning) return
      audioRunning = false
      warn(`Audio stopped (${reason}), restarting in 2s...`)
      try { arecord.kill('SIGKILL') } catch(e) {}
      try { ffmpeg.kill('SIGKILL') } catch(e) {}
      setTimeout(startAudio, 2000)
    }

    arecord.on('close', () => cleanup('arecord closed'))
    ffmpeg.on('close', () => cleanup('ffmpeg closed'))
    arecord.on('error', e => cleanup(`arecord error: ${e.message}`))
    ffmpeg.on('error', e => cleanup(`ffmpeg error: ${e.message}`))
  }
}

module.exports = { audioEmitter, startAudio, getAudioEncoding }
