// fmtuning.js — reglaje fine FM / HD din setup (proprietati Si468x, AN649), trimise cu PROP=
//
//  fm.blendOffset   (-10..10 dB)  trecerea stereo -> mono: muta pragurile de blend pe RSSI (0x3700,
//                                 implicit 16..32 dBuV) si pe SNR (0x3704, implicit 15..24 dB).
//                                 Pozitiv = trece pe mono mai devreme (mai putin zgomot pe semnal slab).
//  fm.highcutOffset (-10..10 dB)  taierea inaltelor: muta pragurile high-cut pe RSSI (0x3600, implicit
//                                 6..12 dBuV) si pe SNR (0x3604, implicit 3..9 dB). Pozitiv = taie mai devreme.
//  fm.hd.a2dThreshold (44..64)    HD: Cd/No de la care trece din analog pe digital (0x9109, in dB-Hz).
//                                 Firmware-ul pune 50 la pornire; mai jos = HD mai devreme, dar mai instabil.
//
// Lucreaza doar pe calea FM analogica (blend/high-cut); sunetul HD digital nu e afectat.

const DEF = {
  blendRssi:   [16, 32], blendSnr:   [15, 24],
  highcutRssi: [6, 12],  highcutSnr: [3, 9],
  a2d: 50,
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
// XMAX in octetul de sus, XMIN in cel de jos (valori cu semn, cate un octet)
function pair([min, max], off, lo, hi) {
  const a = clamp(min + off, lo, hi), b = clamp(max + off, lo, hi)
  return ((b & 0xFF) << 8) | (a & 0xFF)
}

function blendCmds(off) {
  return [`PROP=3700,${pair(DEF.blendRssi, off, -20, 120)}`, `PROP=3704,${pair(DEF.blendSnr, off, -20, 64)}`]
}
function highcutCmds(off) {
  return [`PROP=3600,${pair(DEF.highcutRssi, off, -20, 120)}`, `PROP=3604,${pair(DEF.highcutSnr, off, -20, 64)}`]
}
function a2dCmds(v) { return [`PROP=9109,${clamp(v, 44, 64)}`] }

// La pornire / trecerea pe FM: doar ce difera de implicit (cipul porneste cu valorile lui)
function fmTuningCommands(cfg, hdOn) {
  const out = []
  const bl = parseInt(cfg.fm?.blendOffset) || 0
  const hc = parseInt(cfg.fm?.highcutOffset) || 0
  const a2d = parseInt(cfg.fm?.hd?.a2dThreshold)
  if (bl) out.push(...blendCmds(bl))
  if (hc) out.push(...highcutCmds(hc))
  if (hdOn && a2d && a2d !== DEF.a2d) out.push(...a2dCmds(a2d))
  return out
}

// DAB: soft mute (bit 0) si comfort noise (bit 1) la semnal slab, DAB_ACF_ENABLE 0xB500.
// Firmware-ul le pune pe 0 la fiecare MODE=dab; implicit in cip ar fi 3 (ambele pornite).
function dabAcfValue(cfg) { return (cfg.dab?.softMute === true ? 1 : 0) | (cfg.dab?.comfortNoise === true ? 2 : 0) }
function dabAcfCmd(cfg) { return `PROP=B500,${dabAcfValue(cfg)}` }

module.exports = { fmTuningCommands, blendCmds, highcutCmds, a2dCmds, DEF, dabAcfValue, dabAcfCmd }
