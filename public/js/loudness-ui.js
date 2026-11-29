// loudness-ui.js — afisarea loudness meter-ului calculat pe server (modules/loudness.js)
// Mesaj 'loudness' la 200 ms: { m, s, i, peak, max } in LUFS / dBFS (null = inca nimic).

let loudLast = 0

function loudFmt(v) { return v == null ? '—' : v.toFixed(1) }

function updateLoudness(msg) {
  loudLast = Date.now()
  document.querySelectorAll('.loud-row').forEach(row => {
    // bara: momentary, -36..0 LUFS; semnul alb = I (integrat)
    const pos = v => Math.max(0, Math.min(100, (v + 36) / 36 * 100))
    const w = msg.m == null ? 0 : pos(msg.m)
    row.querySelector('.loud-fill').style.clipPath = `inset(0 ${100 - w}% 0 0)`
    const mark = row.querySelector('.loud-mark')
    if (mark) {
      mark.style.display = msg.i == null ? 'none' : 'block'
      if (msg.i != null) mark.style.left = pos(msg.i) + '%'
    }
    row.querySelector('.loud-i').textContent = loudFmt(msg.i)
    row.querySelector('.loud-s').textContent = loudFmt(msg.s)
    const mx = row.querySelector('.loud-max')
    mx.textContent = loudFmt(msg.max)
    mx.classList.toggle('hot', msg.max != null && msg.max > -1)
  })
}

// fara date (server vechi, audio oprit): golim dupa 3 s
setInterval(() => {
  if (!loudLast || Date.now() - loudLast < 3000) return
  loudLast = 0
  updateLoudness({ m: null, s: null, i: null, max: null })
  loudLast = 0   // updateLoudness l-a pus pe acum
}, 1000)

function loudApplyTitle() {
  document.querySelectorAll('.loud-row').forEach(r => { r.title = t('loud_title') })
}
document.addEventListener('i18n:applied', loudApplyTitle)
document.addEventListener('DOMContentLoaded', loudApplyTitle)
