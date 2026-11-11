const fs   = require('fs')
const path = require('path')

const CFG_PATH = path.join(__dirname, '../config.json')

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')) } catch(e) { return {} }
}

function saveConfig(cfg) {
  try { fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2)) } catch(e) {}
}

function getLastState() {
  const cfg = loadConfig()
  return cfg.lastState || { mode: 'dab', dabTune: null, dabService: null, fmFreq: 100700 }
}

function saveLastState(patch) {
  const cfg = loadConfig()
  cfg.lastState = Object.assign(getLastState(), patch)
  saveConfig(cfg)
}

// De-emfaza implicita dupa regiunea RDS: RBDS (America de Nord) = 75us, altfel 50us
function defaultDeemph(cfg) {
  return (cfg || loadConfig()).rds?.region === 'rbds' ? 75 : 50
}

// De-emfaza efectiva: alegerea salvata (inclusiv 0 = OFF) sau implicitul regiunii
function getDeemph() {
  const cfg = loadConfig()
  const v = cfg.lastState?.deemph
  return [0, 50, 75].includes(v) ? v : defaultDeemph(cfg)
}

module.exports = { getLastState, saveLastState, getDeemph, defaultDeemph }
