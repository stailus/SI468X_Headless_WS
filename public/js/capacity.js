// capacity.js — harta capacitatii muxului DAB (864 CU): ce sub-canal ocupa fiecare serviciu.
// Date: servicesList[].sub = { start, cu, kbps, prot, mode, comp } din linia firmware $SUB=.
// Link "CU x/864" in cardul Ensemble -> fereastra cu bara si tabelul serviciilor.
// Functii externe: tuneToService, PROTECTION_MAP, activeService, _dabEsc (dab.js)

const CAP_TOTAL = 864
const CAP_MODES = { 0: 'Audio', 1: 'Data stream', 2: 'FIDC', 3: 'Packet data', 4: 'DAB+', 5: 'DAB', 7: 'X-PAD data' }
const CAP_COLORS = ['#7c6cf2', '#22b3a6', '#f0a43a', '#e2577a', '#4f8ff7', '#8cc43f', '#c768d8', '#f08a4b',
                    '#5b7cfa', '#2bb0c9', '#f2c94c', '#e0605e', '#3fa9f5', '#9ccc65', '#ba68c8', '#ff8a65']

;(function capStyle() {
  const st = document.createElement('style')
  st.textContent = `
  #capLink { position:absolute; top:14px; right:16px; font-size:11px; color:var(--text-dim); cursor:pointer;
    border:1px solid var(--border-strong, var(--border)); border-radius:999px; padding:1px 8px; white-space:nowrap; }
  #capLink:hover { color:var(--accent); border-color:var(--accent); }
  #capOverlay { position:fixed; inset:0; display:none; align-items:center; justify-content:center; z-index:9999;
    background:rgba(5,7,10,0.78); backdrop-filter:blur(3px); }
  #capBox { width:min(1300px, 96vw); max-height:92vh; font-family:var(--font-ui); display:flex; flex-direction:column; background:var(--bg2);
    border:1px solid var(--border-strong, var(--border)); border-radius:14px; box-shadow:0 18px 60px rgba(0,0,0,0.55); color:var(--text); }
  .cap-head { display:flex; align-items:center; gap:10px; padding:12px 16px; border-bottom:1px solid var(--border); }
  .cap-head .t { flex:1; font-size:13px; font-weight:700; letter-spacing:.8px; color:var(--text-dim); text-transform:uppercase; }
  .cap-head button { background:transparent; border:none; color:var(--text-dim); font-size:20px; cursor:pointer; width:32px; height:32px; border-radius:50%; }
  .cap-body { padding:16px 22px 22px; overflow:auto; min-height:0; }
  .cap-sum { font-size:14px; color:var(--text-dim); margin-bottom:8px; }
  .cap-sum b { color:var(--text-bright, var(--text)); }
  .cap-bar { position:relative; height:38px; background:rgba(0,0,0,0.35); border-radius:6px; overflow:hidden; }
  .cap-seg { position:absolute; top:0; bottom:0; box-sizing:border-box; border-right:1px solid rgba(0,0,0,0.45);
    font-size:12px; font-weight:700; color:#111; padding:0 5px; line-height:38px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; cursor:pointer; }
  .cap-seg.data { background-image:repeating-linear-gradient(45deg, rgba(255,255,255,.18) 0 4px, transparent 4px 8px); }
  .cap-seg.on { outline:2px solid #fff; outline-offset:-2px; }
  .cap-scale { position:relative; height:18px; font-size:12px; color:var(--text-dim); margin-top:3px; }
  .cap-scale span { position:absolute; transform:translateX(-50%); }
  .cap-scale span:first-child { transform:none; } .cap-scale span:last-child { transform:translateX(-100%); }
  table.cap-tab { width:100%; border-collapse:collapse; margin-top:16px; font-size:14px; }
  .cap-tab th { text-align:left; font-weight:600; color:var(--text-dim); padding:8px 10px; border-bottom:1px solid var(--border); white-space:nowrap; }
  .cap-tab td { padding:8px 10px; border-bottom:1px solid var(--border); white-space:nowrap; }
  .cap-tab th.n, .cap-tab td.n { text-align:right; font-variant-numeric:tabular-nums; }
  .cap-tab tr.audio { cursor:pointer; } .cap-tab tr.audio:hover td { background:rgba(255,255,255,0.03); }
  .cap-tab tr.on td { background:rgba(var(--accent-rgb, 255,255,255), 0.12); }
  .cap-tab .sec { color:var(--text-dim); padding-left:24px; }
  .cap-tab .cap-svc { display:flex; align-items:center; gap:8px; }
  .cap-tab .cap-ic { width:26px; height:26px; flex:0 0 26px; object-fit:contain; display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box; }
  .cap-tab .sec .cap-ic { width:20px; height:20px; flex-basis:20px; font-size:9px; }
  .cap-tab td.x { width:28px; text-align:center; }
  .cap-x { background:transparent; border:none; color:var(--text-dim); cursor:pointer; font-size:14px; width:26px; height:26px; border-radius:50%; }
  .cap-x:hover { color:var(--accent); background:rgba(255,255,255,0.05); }
  .cap-tab tr.cap-det td { background:rgba(0,0,0,0.18); padding:10px 10px 12px 50px; white-space:normal; color:var(--text-dim); font-size:13px; line-height:1.6; }
  .cap-det b { color:var(--text-bright, var(--text)); font-weight:600; }
  .cap-det .m { font-family:var(--font-mono); font-size:12px; }
  .cap-det .ua { display:inline-block; font-size:10px; font-weight:700; padding:0 7px; border-radius:999px; margin-right:6px;
    border:1px solid var(--accent); color:var(--accent); line-height:16px; }
  .cap-det img { height:0.9em; vertical-align:-1px; margin-right:4px; border-radius:2px; }
  .cap-empty { color:var(--text-dim); font-size:14px; padding:20px 0; text-align:center; }`
  document.head.appendChild(st)
})()

// icoana ca in lista de servicii: logo SPI/RadioDNS dupa SID, altfel initialele
// (componentele secundare si serviciile fara logo -> initiale)
function capIcon(s) {
  const mono = () => {
    const txt = typeof svcMonoText === 'function' ? svcMonoText(s.name) : String(s.name || '?').slice(0, 2).toUpperCase()
    const bg = typeof svcMonoColor === 'function' ? svcMonoColor(s.sid || s.name) : '#555'
    return `<span class="svc-mono cap-ic" style="background:${bg}">${capEsc(txt)}</span>`
  }
  const url = s.parent == null && s.sid && (window.spiLogos || {})[String(s.sid).toUpperCase()]
  if (!url) return mono()
  return `<img class="svc-logo cap-ic" src="${capEsc(url)}" alt="" loading="lazy" onerror="this.outerHTML=this.dataset.mono" data-mono="${mono().replace(/"/g, '&quot;')}">`
}

// ── detaliile unui serviciu (randul care se deschide) ──
const CAP_LANG = ['', 'Albanian', 'Breton', 'Catalan', 'Croatian', 'Welsh', 'Czech', 'Danish', 'German', 'English', 'Spanish',
  'Esperanto', 'Estonian', 'Basque', 'Faroese', 'French', 'Frisian', 'Irish', 'Gaelic', 'Galician', 'Icelandic', 'Italian',
  'Sami', 'Latin', 'Latvian', 'Luxembourgish', 'Lithuanian', 'Hungarian', 'Maltese', 'Dutch', 'Norwegian', 'Occitan',
  'Polish', 'Portuguese', 'Romanian', 'Romansh', 'Serbian', 'Slovak', 'Slovene', 'Finnish', 'Swedish', 'Turkish', 'Flemish', 'Walloon']
const CAP_UA = { '002': 'SLS', '003': 'BWS', '004': 'TPEG', '005': 'DGPS', '006': 'TMC', '007': 'SPI', '008': 'DMB', '44A': 'JML' }
const CAP_ASCTY = { 0: 'MPEG Audio Layer II', 63: 'MPEG-4 HE-AAC v2 (DAB+)' }
const CAP_DSCTY = { 5: 'TDC', 24: 'MPEG-2 TS', 59: 'Embedded IP', 60: 'MOT', 61: 'Proprietary' }
// rata de cod a protectiei EEP (EN 300 401, tabelele 8 si 9)
const CAP_RATE = { 6: '1/4', 7: '3/8', 8: '1/2', 9: '3/4', 10: '4/9', 11: '4/7', 12: '4/6', 13: '4/5' }
const capOpenRows = new Set()
function capToggle(key, ev) { if (ev) ev.stopPropagation(); capOpenRows.has(key) ? capOpenRows.delete(key) : capOpenRows.add(key); renderCapModal() }
const capHex = (v, n) => '0x' + Number(v).toString(16).toUpperCase().padStart(n, '0')

function capDetails(s, subch) {
  const comp = parseInt(s.sub.comp || '0', 16)
  const tmid = (comp >> 14) & 3
  const info = (comp >>> 16) & 0xFF                  // ASCTy/DSCTy[7:2], P/S[1], CA[0]
  const cty = info >> 2, primary = (info >> 1) & 1
  const ext = s.ext || {}
  const out = []
  // tara + PTY + limba
  const ensEcc = window._lastEnsemble?.ecc || ''
  const sidS = String(s.sid || '')
  // SID de date pe 32 biti = ECC + tara + referinta; la audio (16 biti) ECC vine din 0xC0 sau al muxului
  const ecc = sidS.length === 8 ? sidS.slice(0, 2) : (ext.ecc && ext.ecc !== '00' ? ext.ecc : ensEcc)
  const cc = ecc && sidS && typeof getEnsembleCountry === 'function' ? getEnsembleCountry(sidS.length === 8 ? sidS.slice(2) : sidS, ecc) : ''
  const top = []
  if (ecc) top.push(`ECC <b>${capEsc(ecc.toUpperCase())}${cc ? ` <img src="https://flagcdn.com/${cc}.svg" alt="">${cc.toUpperCase()}` : ''}</b>`)
  if (ext.pty) top.push(`Programme type <b>${capEsc(typeof getPtyLabel === 'function' ? getPtyLabel(String(ext.pty)) : ext.pty)}</b>`)
  if (ext.lang && CAP_LANG[ext.lang]) top.push(`Language <b>${CAP_LANG[ext.lang]}</b>`)
  if (top.length) out.push(top.join(' &nbsp;·&nbsp; '))
  // componenta
  const kind = tmid === 0 ? 'Audio' : tmid === 3 ? 'Packet data' : tmid === 1 ? 'Data stream' : 'FIDC'
  const typeTxt = tmid === 0 ? `ASCTy ${capHex(cty, 2)} ${CAP_ASCTY[cty] ? '(' + CAP_ASCTY[cty] + ')' : ''}`
                             : `DSCTy ${capHex(cty, 2)} ${CAP_DSCTY[cty] ? '(' + CAP_DSCTY[cty] + ')' : ''}`
  out.push(`<b>${kind}</b> ${primary ? 'primary' : 'secondary'}${tmid === 3 ? `, SCId ${comp & 0xFFF}` : ''} &nbsp;·&nbsp; <span class="m">${typeTxt}</span>`)
  const rate = CAP_RATE[s.sub.prot] ? ` ${CAP_RATE[s.sub.prot]}` : ''
  out.push(`<span class="m">${subch !== '-' ? `Sub-channel ${subch}: ` : ''}CU ${s.sub.start}-${s.sub.start + s.sub.cu - 1}, ` +
           `${capEsc(PROTECTION_MAP[s.sub.prot] || s.sub.prot)}${rate}, ${s.sub.kbps} kbps</span>`)
  // aplicatii (FIG 0/13); la audio UADATA = X-PAD AppTy + DSCTy
  ;(s.ua || []).forEach((ua, i) => {
    const d = ext.uad && ext.uad[i] ? parseInt(ext.uad[i], 16) : 0
    const xpad = tmid === 0 && d ? `, X-PAD ${(d >> 8) & 0x1F}, DSCTy ${capHex(d & 0x3F, 2)}` : ''
    out.push(`<span class="ua">${CAP_UA[ua] || ua}</span><span class="m">UAType 0x${ua}${xpad}${d ? `, ${capHex(d, 4).slice(2)}` : ''}</span>`)
  })
  return out.join('<br>')
}

// tipul afisat: la audio dupa ASCTy din compID (chipul da SERVICE_MODE 0 = "audio stream"
// si pentru DAB clasic, MPEG-1 Layer II), altfel dupa SERVICE_MODE
function capType(s) {
  const comp = parseInt(s.sub.comp || '0', 16)
  if (((comp >> 14) & 3) === 0 && (s.sub.mode === 0 || s.sub.mode === 4 || s.sub.mode === 5)) {
    const cty = ((comp >>> 16) & 0xFF) >> 2
    if (cty === 63) return 'DAB+'
    if (cty === 0) return 'DAB (MP2)'
  }
  return CAP_MODES[s.sub.mode] || String(s.sub.mode)
}

function capEsc(s) { return typeof _dabEsc === 'function' ? _dabEsc(s) : String(s ?? '').replace(/[&<>"']/g, '') }

// sub-canalele unice (mai multe servicii pot imparti acelasi sub-canal: date pe pachete, componente secundare)
function capGroups(list) {
  const map = new Map()
  for (const s of list || []) {
    if (!s.sub || !(s.sub.cu > 0)) continue
    const key = s.sub.start + ':' + s.sub.cu
    if (!map.has(key)) map.set(key, { ...s.sub, services: [] })
    map.get(key).services.push(s)
  }
  const groups = [...map.values()].sort((a, b) => a.start - b.start)
  groups.forEach((g, i) => { g.color = CAP_COLORS[i % CAP_COLORS.length]; g.audio = g.mode === 4 || g.mode === 5 || g.mode === 0 })
  return groups
}

function capStats(groups) {
  let used = 0, audio = 0
  for (const g of groups) { used += g.cu; if (g.audio) audio += g.cu }
  return { used, audio, data: used - audio, free: Math.max(0, CAP_TOTAL - used) }
}

function capOnList() {
  const list = window._liveServices || []
  const groups = capGroups(list)
  let link = document.getElementById('capLink')
  if (!link) {
    const ens = document.getElementById('ensemble')?.closest('.panel')
    if (!ens) return
    ens.style.position = 'relative'
    link = document.createElement('span')
    link.id = 'capLink'
    link.onclick = openCapModal
    ens.appendChild(link)
  }
  if (!groups.length) { link.style.display = 'none'; return }
  const st = capStats(groups)
  link.style.display = ''
  link.textContent = t('ensemble_map')
  link.title = `Sub-channels of the ensemble: ${st.used} of ${CAP_TOTAL} CU used`
  if (document.getElementById('capOverlay')?.style.display === 'flex') renderCapModal()
}

// serviciul activ s-a schimbat (apelat din markActiveServiceInList) -> redeseneaza daca e deschisa
function capRefresh() {
  if (document.getElementById('capOverlay')?.style.display === 'flex') renderCapModal()
}

function openCapModal() {
  let ov = document.getElementById('capOverlay')
  if (!ov) {
    ov = document.createElement('div')
    ov.id = 'capOverlay'
    ov.onclick = ev => { if (ev.target === ov) ov.style.display = 'none' }
    ov.innerHTML = `<div id="capBox"><div class="cap-head"><div class="t" id="capTitle">Capacity</div>
      <button onclick="document.getElementById('capOverlay').style.display='none'">✕</button></div>
      <div class="cap-body" id="capBody"></div></div>`
    document.body.appendChild(ov)
  }
  ov.style.display = 'flex'
  renderCapModal()
}

function renderCapModal() {
  const body = document.getElementById('capBody')
  if (!body) return
  const list = window._liveServices || []
  const groups = capGroups(list)
  const ens = document.getElementById('ensemble')?.textContent || ''
  document.getElementById('capTitle').textContent = `Capacity${ens && ens !== '-' ? ' · ' + ens : ''}`
  if (!groups.length) { body.innerHTML = '<div class="cap-empty">No sub-channel data yet</div>'; return }
  const st = capStats(groups)
  const act = String(typeof activeService !== 'undefined' ? activeService : '')
  const actSid = window._activeSid ? String(window._activeSid).toUpperCase() : null
  const isAct = s => actSid && s.sid ? String(s.sid).toUpperCase() === actSid : String(s.id) === act
  const pct = v => (v / CAP_TOTAL * 100)

  let html = `<div class="cap-sum">Used <b>${st.used} CU</b> (${pct(st.used).toFixed(1)}%) · audio ${st.audio} · data ${st.data} · free ${st.free}</div>
    <div class="cap-bar">`
  for (const g of groups) {
    const names = g.services.filter(s => s.parent == null).map(s => s.name)
    const label = (names.length ? names : g.services.map(s => s.name)).join(' / ')
    const on = g.services.some(isAct)
    const audioSvc = g.services.find(s => g.audio && s.parent == null) || null
    html += `<div class="cap-seg${g.audio ? '' : ' data'}${on ? ' on' : ''}" style="left:${pct(g.start)}%;width:${pct(g.cu)}%;background-color:${g.color}"
      title="${capEsc(label)}\nCU ${g.start}-${g.start + g.cu - 1} (${g.cu} CU) · ${g.kbps} kbps · ${capEsc(PROTECTION_MAP[g.prot] || g.prot)}"
      ${audioSvc ? `onclick="capTune('${capEsc(audioSvc.id)}')"` : ''}>${capEsc(label)}</div>`
  }
  html += `</div><div class="cap-scale">${[0, 216, 432, 648, 864].map(v => `<span style="left:${pct(v)}%">${v}</span>`).join('')}</div>`

  html += `<table class="cap-tab"><thead><tr><th>Service</th><th>SId</th><th>Sub-ch</th><th>CU</th><th class="n">Size</th>
    <th class="n">kbps</th><th>Protection</th><th>Type</th><th></th></tr></thead><tbody>`
  const rows = list.filter(s => s.sub && s.sub.cu > 0).sort((a, b) => a.sub.start - b.sub.start || (a.parent != null) - (b.parent != null))
  for (const s of rows) {
    const g = groups.find(x => x.start === s.sub.start && x.cu === s.sub.cu)
    const audio = g && g.audio
    const comp = parseInt(s.sub.comp || '0', 16)
    const subch = audio && ((comp >> 14) & 3) === 0 ? (comp & 0x3F) : '-'
    html += `<tr class="${audio ? 'audio' : ''}${isAct(s) ? ' on' : ''}" ${audio ? `onclick="capTune('${capEsc(s.id)}')"` : ''}>
      <td class="${s.parent != null ? 'sec' : ''}"><span class="cap-svc">${capIcon(s)}${capEsc(s.name)}</span></td>
      <td>${capEsc(s.sid || '')}</td><td>${subch}</td>
      <td>${s.sub.start}-${s.sub.start + s.sub.cu - 1}</td><td class="n">${s.sub.cu} (${pct(s.sub.cu).toFixed(1)}%)</td>
      <td class="n">${s.sub.kbps}</td><td>${capEsc(PROTECTION_MAP[s.sub.prot] || s.sub.prot)}</td>
      <td>${capEsc(capType(s))}</td>
      <td class="x"><button class="cap-x" title="Details" onclick="capToggle('${capEsc(s.id)}:${capEsc(s.sid || '')}', event)">${capOpenRows.has(s.id + ':' + (s.sid || '')) ? '▾' : '▸'}</button></td></tr>`
    if (capOpenRows.has(s.id + ':' + (s.sid || ''))) html += `<tr class="cap-det"><td colspan="9">${capDetails(s, subch)}</td></tr>`
  }
  body.innerHTML = html + '</tbody></table>'
}

function capTune(id) {
  const ch = parseInt(document.getElementById('tuneSelect')?.value)
  const svc = (window._liveServices || []).find(s => String(s.id) === String(id))
  if (typeof tuneToService === 'function' && !isNaN(ch)) tuneToService(ch, id, svc)
}

document.addEventListener('i18n:applied', () => {
  const link = document.getElementById('capLink')
  if (link) link.textContent = t('ensemble_map')
})
