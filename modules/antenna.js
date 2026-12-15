// Antenna switch of the board: which input goes with a band.
// Setup -> "Antenna by mode": DAB on one input, FM / HD Radio on the other, switched by the
// server with the mode; the selector in the main page is then hidden and its command ignored.
'use strict'

// the switch is on and the inputs are tied to the bands
function byBand(cfg) {
  if (!(cfg?.antenna?.enabled === true && cfg.antenna.byBand?.enabled === true)) return false
  try { if (require('./receiver').isManaged(cfg)) return false } catch (e) {}   // a USB stick (vtuner) has no antenna switch
  return true
}

// input (0 / 1) for a mode ('dab' / 'fm'); null = no switch
function inputFor(cfg, mode) {
  const a = cfg?.antenna
  if (!a || a.enabled !== true) return null
  if (a.byBand?.enabled === true) return (mode === 'fm' ? (a.byBand.fm ?? 1) : (a.byBand.dab ?? 0)) === 1 ? 1 : 0
  return a.current === 1 ? 1 : 0
}

module.exports = { byBand, inputFor }
