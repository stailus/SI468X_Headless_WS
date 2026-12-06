// datafile.js — calea unui fisier de stare in data/ (config.json ramane in radacina)
//
// dataFile('fm-bandscan.json') -> <proiect>/data/fm-bandscan.json. Daca fisierul exista inca
// in radacina (versiuni vechi), e mutat o data in data/. Optional: nume vechi de migrat.

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const DATA = path.join(ROOT, 'data')

function dataFile(name, ...oldNames) {
  const dst = path.join(DATA, name)
  try {
    fs.mkdirSync(DATA, { recursive: true })
    if (!fs.existsSync(dst)) {
      for (const n of [name, ...oldNames]) {
        const src = path.join(ROOT, n)
        if (!fs.existsSync(src)) continue
        fs.renameSync(src, dst)
        try { require('./logger').info(`${n} moved to data/${name}`) } catch (e) {}
        break
      }
    }
  } catch (e) {}
  return dst
}

// scriere in data/ (creeaza directorul daca lipseste)
function writeDataFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

module.exports = { dataFile, writeDataFile }
