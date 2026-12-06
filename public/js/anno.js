// anno.js — anunturi DAB (EN 300 401 FIG 0/18 si 0/19, tipuri din ETSI TS 101 756 tabelul 14)
//  - harta multiplexului: ce anunturi suporta fiecare serviciu (ext.asu din $SVX)
//  - chip-ul ANNO langa SLS/DLS: apare cat timp ruleaza un anunt pe muxul curent
//    (tooltip: tipul, postul, clusterul si daca e pe postul ascultat sau in clusterul lui)

const ANNO_TYPES = ['Alarm', 'Road traffic flash', 'Transport flash', 'Warning / service', 'News flash',
  'Area weather flash', 'Event announcement', 'Special event', 'Programme information',
  'Sport report', 'Financial report']

function annoTypeNames(bits) {
  const out = []
  for (let i = 0; i < ANNO_TYPES.length; i++) if (bits & (1 << i)) out.push(ANNO_TYPES[i])
  return out
}

let _annoActive = []

function _annoServiceName(a) {
  if (a.src !== 0) return a.src === 2 ? 'FM PI ' + a.id1 : 'EId ' + a.id1
  const s = (window._liveServices || []).find(x => String(x.sid || '').toUpperCase().replace(/^0+/, '') === a.id1.replace(/^0+/, ''))
  return s ? s.name : 'SId ' + a.id1
}

const _annoHex2 = n => Number(n).toString(16).toUpperCase().padStart(2, '0')
const _annoSid = v => String(v || '').toUpperCase().replace(/^0+/, '')

// postul ascultat si clusterele lui (ext.cl live, altfel din cache-ul muxului)
function _annoCurrent() {
  const sid = _annoSid(window._lastSvcInfo && window._lastSvcInfo.SID)
  const s = sid ? (window._liveServices || []).find(x => _annoSid(x.sid) === sid) : null
  const cl = s ? ((s.ext && s.ext.cl && s.ext.cl.length) ? s.ext.cl : ((s.cache && s.cache.cl) || [])) : []
  return { sid, cl }
}

function _annoLine(a, cur) {
  let t = annoTypeNames(a.asw).join(', ') + ' · ' + _annoServiceName(a) + ' · cluster ' + _annoHex2(a.cluster)
  if (a.src === 0 && cur.sid && _annoSid(a.id1) === cur.sid) t += ' (this programme)'
  else if (cur.cl.includes(a.cluster)) t += ' (your cluster)'
  return t
}

function updateAnnouncements(list) {
  _annoActive = Array.isArray(list) ? list : []
  const chip = document.getElementById('chipAnno')
  if (!chip) return
  if (!_annoActive.length) { chip.style.display = 'none'; return }
  const cur = _annoCurrent()
  chip.title = _annoActive.map(a => _annoLine(a, cur)).join('\n')
  chip.style.display = ''
}
