// loudness.js — loudness meter pe server (ITU-R BS.1770 / EBU R128), din PCM-ul brut
//
// Primeste de la audio.js aceeasi intrare pe care o encodeaza ffmpeg, ca PCM s16le
// 48 kHz stereo (o iesire separata a aceluiasi proces ffmpeg, pe toate platformele),
// deci masoara semnalul original din cip, nu MP3/AAC-ul decodat.
//
//   M  momentary   : ultimele 400 ms (bara)
//   S  short-term  : ultimele 3 s
//   I  integrated  : de la alegerea postului (gating -70 LUFS absolut, -10 LU relativ)
//   peak / max     : varful de esantion in dBFS (ultimele 100 ms / de la alegerea postului)
//
// Blocuri de 100 ms; trimite 'loudness' clientilor la fiecare 200 ms.
// Se reseteaza singur la schimbarea postului / modului / programului HD.

const { state } = require('./state')

const RATE = 48000
const BLOCK = RATE / 10            // 100 ms
// filtrul K pentru 48 kHz (BS.1770-4): raft (capul) + trece-sus RLB; [b0, b1, b2, a1, a2]
const KF = [[1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
            [1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621]]

let z = null                       // starea filtrelor [canal][etaj][2]
let blocks = []                    // puterea medie K a ultimelor 30 blocuri de 100 ms
let sum = 0, n = 0, peak = 0, max = 0
let hist = null, histP = null      // blocuri de 400 ms peste -70 LUFS, pe trepte de 0.1 LU
let rest = null                    // octeti ramasi dintr-un cadru neterminat
let blockNo = 0
let lastKey = ''

function reset() {
  z = [0, 1].map(() => [[0, 0], [0, 0]])
  blocks = []
  sum = 0; n = 0; peak = 0; max = 0
  hist = new Float64Array(750)
  histP = new Float64Array(750)
}
reset()

function stationKey() {
  return state.mode === 'fm'
    ? `fm|${state.fmFreq}|${state.hdCurrentProgram || 0}`
    : `dab|${state.tune}|${state.service}`
}

function integrated() {
  let cnt = 0, p = 0
  for (let i = 0; i < 750; i++) { cnt += hist[i]; p += histP[i] }
  if (!cnt) return null
  const gate = -0.691 + 10 * Math.log10(p / cnt) - 10
  let c2 = 0, p2 = 0
  for (let i = 0; i < 750; i++) if (-70 + i / 10 >= gate) { c2 += hist[i]; p2 += histP[i] }
  return c2 ? -0.691 + 10 * Math.log10(p2 / c2) : null
}

function lufs(k) {
  const b = blocks.slice(-k)
  if (b.length < k) return null
  const ms = b.reduce((x, y) => x + y, 0) / b.length
  return ms > 0 ? -0.691 + 10 * Math.log10(ms) : null
}

const r1 = v => v == null || !isFinite(v) ? null : Math.round(v * 10) / 10
const db = x => x > 0 ? 20 * Math.log10(x) : null

function endBlock() {
  const key = stationKey()
  if (key !== lastKey) { lastKey = key; reset(); return }   // post nou: de la zero
  blocks.push(sum / n)
  if (blocks.length > 30) blocks.shift()
  const m = lufs(4)
  // un bloc de gating la fiecare 100 ms (400 ms, suprapunere 75 %)
  if (m != null && m >= -70) {
    const i = Math.min(749, Math.floor((m + 70) * 10))
    hist[i] += 1
    histP[i] += Math.pow(10, (m + 0.691) / 10)
  }
  const pk = peak
  sum = 0; n = 0; peak = 0
  if (++blockNo % 2) return                       // trimitem la 200 ms
  if (state.scanning) return
  try {
    require('./websocket').broadcast({ type: 'loudness', m: r1(m), s: r1(lufs(30)), i: r1(integrated()),
                                       peak: r1(db(pk)), max: r1(db(max)) })
  } catch (e) {}
}

// PCM s16le stereo intercalat (L R L R ...)
function feed(chunk) {
  let buf = chunk
  if (rest) { buf = Buffer.concat([rest, chunk]); rest = null }
  const frames = Math.floor(buf.length / 4)
  if (buf.length % 4) rest = buf.subarray(frames * 4)
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < 2; c++) {
      let x = buf.readInt16LE(f * 4 + c * 2) / 32768
      const a = x < 0 ? -x : x
      if (a > peak) peak = a
      if (a > max) max = a
      const zc = z[c]
      for (let s = 0; s < 2; s++) {
        const k = KF[s], zz = zc[s]
        const y = k[0] * x + zz[0]
        zz[0] = k[1] * x - k[3] * y + zz[1]
        zz[1] = k[2] * x - k[4] * y
        x = y
      }
      sum += x * x
    }
    if (++n >= BLOCK) endBlock()
  }
}

// iesirea PCM pentru ffmpeg (adaugata dupa iesirile encodate, pe pipe:fd)
function ffmpegArgs(fd) {
  return ['-map', '0:a', '-c:a', 'pcm_s16le', '-ar', String(RATE), '-ac', '2', '-f', 's16le',
          '-flush_packets', '1', `pipe:${fd}`]
}

module.exports = { feed, ffmpegArgs }
