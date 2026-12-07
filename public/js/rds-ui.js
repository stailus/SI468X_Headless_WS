// rds-ui.js — modalul "More Info" cu tab-uri: RDS (PI/PS/Long PS/PTYN/ECC/DI/CT/AF/RT+/eRT/eRT+)
// si HD Radio (date statie, tipuri program, alerte) - tab-ul HD doar daca HD Radio e activ in setup
// Variabila globala (in main.js): rdsExtra
// Functii externe: getPtyLabel (constants.js)

// Tab activ in modal ('rds' | 'hd') si HD Radio activ in setup (din fullState / hdRadioEnabled)
let infoModalTab = 'rds'
var hdRadioOn = false

const _infoRow = (k, v) => `<div style="display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid var(--border);">
      <span class="mi-k">${k}</span>
      <span class="mi-v">${v}</span></div>`

function buildRdsModalHtml() {
  const e = rdsExtra
  const row = (k, v) => `<div style="display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid var(--border);">
      <span class="mi-k">${k}</span>
      <span class="mi-v">${v}</span></div>`
  const yesno = v => (v === null || v === undefined) ? '-' : (v ? 'Yes' : 'No')
  // tot ce vine din RDS e text de la statie -> escapat (XSS)
  const esc   = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const dash  = v => (v === null || v === undefined || v === '') ? '-' : esc(v)

  let html = ''
  html += row('PI', dash(e.pi))
  html += row('PS', dash(e.ps))
  if (e.lps) html += row('Long PS', dash(e.lps))
  html += row('PTY', e.pty != null && e.pty > 0 ? getPtyLabel(e.pty) : '-')
  html += row('PTYN', dash(e.ptyn))
  html += row('ECC', dash(e.ecc))
  html += row('TP', yesno(e.tp === 1 || e.tp === true))
  html += row('TA', yesno(e.ta))
  html += row('MS', e.ms === null ? '-' : (e.ms === 1 ? 'Music' : 'Speech'))

  if (e.di) {
    const di = e.di, flags = []
    if (di.stereo != null)         flags.push(di.stereo ? 'Stereo' : 'Mono')
    if (di.artificialHead != null) flags.push(di.artificialHead ? 'Artificial Head' : 'Not AH')
    if (di.compressed != null)     flags.push(di.compressed ? 'Compressed' : 'Not Compressed')
    if (di.dynamicPty != null)     flags.push(di.dynamicPty ? 'Dynamic PTY' : 'Static PTY')
    html += row('DI', flags.length ? flags.join(', ') : '-')
  } else html += row('DI', '-')

  if (e.ct) {
    const off = (e.ct.offsetHours >= 0 ? '+' : '') + e.ct.offsetHours + 'h'
    html += row('Clock Time', `${esc(e.ct.utc)} (UTC${esc(off)})`)
  } else html += row('Clock Time', '-')

  html += row('AF', (e.af && e.af.length) ? `${e.af.length}: ${esc(e.af.join(', '))} MHz` : '-')

  html += `<div style="padding:10px 0 4px;">
      <div class="mi-sec" style="margin-bottom:4px;">RADIO TEXT</div>
      <div class="mi-txt">${dash(e.rt)}</div></div>`

  if (e.rtplus && e.rtplus.tags && e.rtplus.tags.length) {
    html += `<div style="padding:10px 0 4px;">
      <div class="mi-sec" style="margin-bottom:6px;">RADIOTEXT+ ${e.rtplus.itemRunning ? '<span style="color:var(--sig-strong);">● running</span>' : ''}</div>`
    for (const t of e.rtplus.tags) {
      html += `<div style="display:flex;justify-content:space-between;gap:16px;padding:4px 0;">
          <span class="mi-tk">${esc(t.label)}</span>
          <span class="mi-tv">${esc(t.text)}</span></div>`
    }
    html += `</div>`
  }

  if (e.ert) {
    html += `<div style="padding:10px 0 4px;">
      <div class="mi-sec" style="margin-bottom:4px;">ENHANCED RADIO TEXT (eRT)</div>
      <div class="mi-txt">${dash(e.ert)}</div></div>`
  }

  if (e.ertplus && e.ertplus.tags && e.ertplus.tags.length) {
    html += `<div style="padding:10px 0 4px;">
      <div class="mi-sec" style="margin-bottom:6px;">eRT+ ${e.ertplus.itemRunning ? '<span style="color:var(--sig-strong);">● running</span>' : ''}</div>`
    for (const t of e.ertplus.tags) {
      html += `<div style="display:flex;justify-content:space-between;gap:16px;padding:4px 0;">
          <span class="mi-tk">${esc(t.label)}</span>
          <span class="mi-tv">${esc(t.text)}</span></div>`
    }
    html += `</div>`
  }
  return html
}

// Tab-ul HD Radio: informatii statie (SIS), tipuri de program, ultima alerta
function buildHdModalHtml() {
  const row = _infoRow
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const hv = v => (v ? esc(v) : '-')
  const st = (typeof hdStationInfo !== 'undefined') ? hdStationInfo : null
  const al = (typeof hdAlertInfo !== 'undefined') ? hdAlertInfo : null
  const pty = (typeof hdPty !== 'undefined' && hdPty && Object.keys(hdPty).length) ? hdPty : null

  // slotul pentru harta de trafic/radar (hdmap-ui.js) — apare doar daca exista cadre
  const mapSlot = `<div id="hdMapSlot"></div>`
  // Receptie HD: valorile se actualizeaza pe loc (hdQualityUpdate), fara re-randare
  const q = (id, title) => `<span id="${id}" title="${title}">-</span>`
  const levelRow = row((typeof t === 'function' && t('hd_level') !== 'hd_level' ? t('hd_level') : 'HD presence'), q('hdqLevel', 'HD presence confidence, both sidebands (0-100, >20 = HD likely)'))
  const recep = levelRow
    + row('Digital C/N',   q('hdqCdnr',  'Digital carrier-to-noise (Cd/No). ~54 = lock threshold, 58+ = stable'))
    + row('Audio quality', q('hdqDaai',  'DAAI for the selected program, in % of the maximum'))
    + row('Audio errors',  q('hdqErr',   'Audio frames received with errors per second (core / enhanced)'))
  if (!st && !al && !pty) {
    // fara date HD: doar HD presence (restul ar fi doar liniute)
    return levelRow + `<div class="mi-empty" style="padding:18px 0;">No HD Radio station data on this frequency</div>` + mapSlot
  }
  let html = recep
  html += row('Call sign',  hv(st && st.callsign))
  html += row('Name',       hv(st && st.name))
  html += row('Long name',  hv(st && st.longName))
  html += row('FCC ID',     hv(st && st.facilityId ? `${st.facilityId}${st.country ? ' (' + st.country + ')' : ''}` : ''))
  html += row('Slogan',     hv(st && st.slogan))
  html += row('Message',    hv(st && st.message))
  // only the programs with a genre (0 = undefined: vtuner sends it, the board does not)
  const progs = Object.keys(pty || {}).filter(n => pty[n]).sort((a, b) => a - b)
      .map(n => `HD${n}${(typeof hdSigList !== 'undefined' && hdSigList[n]) ? ' ' + esc(hdSigList[n]) : ''}: ${esc(hdPtyName(+n))}`)
  if (progs.length) {
    // eticheta pe randul ei, programele dedesubt pe toata latimea (numele lungi nu mai rup randul)
    html += `<div style="padding:7px 0;border-bottom:1px solid var(--border);">
      <span class="mi-k" style="display:block;white-space:nowrap;">Program types</span>
      <span class="mi-v" style="display:block;text-align:right;margin-top:4px;">${progs.join('<br>')}</span></div>`
  } else html += row('Program types', '-')
  html += row('Alert', (al && al.text)
    ? `${hv(al.text)}<br><span style="opacity:.6;font-size:11px;">${new Date(al.at).toLocaleString()}</span>`
    : '-')
  return html + mapSlot
}

function _renderInfoTabs() {
  const tabs = document.getElementById('infoModalTabs')
  if (!tabs) return
  if (!hdRadioOn && infoModalTab === 'hd') infoModalTab = 'rds'
  const btn = (id, label) => {
    const on = infoModalTab === id
    return `<button onclick="setInfoModalTab('${id}')" style="flex:1;padding:8px 10px;cursor:pointer;
      font-family:var(--font-display);font-size:10px;letter-spacing:2px;border-radius:4px;
      border:1px solid ${on ? 'var(--accent)' : 'var(--border)'};
      background:${on ? 'rgba(var(--accent-rgb),0.15)' : 'transparent'};
      color:${on ? 'var(--accent)' : 'var(--muted)'};">${label}</button>`
  }
  tabs.style.display = hdRadioOn ? 'flex' : 'none'   // un singur tab -> fara bara de tab-uri
  tabs.innerHTML = btn('rds', 'RDS') + btn('hd', 'HD RADIO')
}

function setInfoModalTab(tab) {
  infoModalTab = (tab === 'hd' && hdRadioOn) ? 'hd' : 'rds'
  refreshRdsModal()
}

// HD Radio activat/dezactivat din setup
function setHdRadioOn(on) {
  hdRadioOn = !!on
  // sigla HD de langa "FM": doar cand HD Radio e activ (cip 4688/4689 si pornit din setup)
  const badge = document.getElementById('hdBadge')
  if (badge) badge.style.display = hdRadioOn ? '' : 'none'
  refreshRdsModal()
}

function refreshRdsModal() {
  _renderInfoTabs()
  const body = document.getElementById('rdsModalBody')
  if (body) body.innerHTML = (infoModalTab === 'hd') ? buildHdModalHtml() : buildRdsModalHtml()
  if (typeof hdMapAttach === 'function') hdMapAttach()
  if (typeof hdQualityUpdate === 'function') hdQualityUpdate()
}

function openRdsModal() {
  let overlay = document.getElementById('rdsModalOverlay')
  if (overlay) { overlay.style.display = 'flex'; refreshRdsModal(); return }
  overlay = document.createElement('div')
  overlay.id = 'rdsModalOverlay'
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;z-index:9999;'
  overlay.onclick = (ev) => { if (ev.target === overlay) { overlay.style.display = 'none'; if (typeof hdMapPause === 'function') hdMapPause() } }

  const box = document.createElement('div')
  // Dimensiune fixa (nu mai sare dupa cantitatea de informatii); titlul si tab-urile
  // raman pe loc, doar continutul are bara de derulare
  box.style.cssText = 'background:var(--panel,#0d1722);border:1px solid var(--accent);border-radius:8px;width:min(520px,92vw);height:min(680px,82vh);display:flex;flex-direction:column;padding:22px 24px;box-sizing:border-box;box-shadow:0 0 40px rgba(var(--accent-rgb),0.15);'
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-shrink:0;">
      <div class="panel-title" style="margin:0;">More Info</div>
      <button onclick="document.getElementById('rdsModalOverlay').style.display='none'; if (typeof hdMapPause === 'function') hdMapPause()"
        style="background:transparent;border:1px solid var(--border);color:var(--muted);border-radius:4px;cursor:pointer;padding:4px 10px;font-size:14px;">✕</button>
    </div>
    <div id="infoModalTabs" style="display:none;gap:8px;margin-bottom:10px;flex-shrink:0;"></div>
    <div id="rdsModalBody" style="flex:1;min-height:0;overflow-y:auto;padding-right:6px;"></div>`
  overlay.appendChild(box)
  document.body.appendChild(overlay)
  refreshRdsModal()
}

// ── Receptie HD in More Info → HD RADIO (actualizat la fiecare $S / $H) ──────
let hdSigQ = { level: null, aerrs: null, eerrs: null }
function hdQualityUpdate() {
  const set = (id, v) => { const el = document.getElementById(id); if (el && el.textContent !== v) el.textContent = v }
  if (!document.getElementById('hdqLevel')) return
  const st = (typeof hdLastStatus !== 'undefined' && hdLastStatus) || {}
  const dig = (typeof hdDigital !== 'undefined') && hdDigital
  set('hdqLevel', hdSigQ.level !== null ? hdSigQ.level + '%' : '-')
  set('hdqCdnr',  dig && st.cdnr ? st.cdnr + ' dB-Hz' : '-')
  set('hdqDaai',  dig && typeof st.daai === 'number' ? Math.round(st.daai * 4 / 63 * 100) + '%' : '-')
  set('hdqErr',   dig && hdSigQ.aerrs !== null ? `${hdSigQ.aerrs} / ${hdSigQ.eerrs} per s` : '-')
}
// HD presence (antetul graficului de semnal pe FM): apare de la 20% (pragul cipului pentru "HD probabil prezent")
// si dispare dupa 5 s sub 15%, ca sa nu clipeasca la limita. Sub 20% valoarea e zgomot:
// un post analogic puternic da cateva procente doar din energia proprie pe benzile laterale.
// La schimbarea frecventei se ascunde imediat.
let hdPre = { shown: false, below: 0, freq: null }
function hdPreVisible(v) {
  const f = (typeof fmFreqKHz !== 'undefined') ? fmFreqKHz : null
  if (f !== hdPre.freq) { hdPre = { shown: false, below: 0, freq: f } }
  const now = Date.now()
  if (v >= 20) { hdPre.shown = true; hdPre.below = 0 }
  else if (v < 15 && hdPre.shown) {
    if (!hdPre.below) hdPre.below = now
    else if (now - hdPre.below > 5000) { hdPre.shown = false; hdPre.below = 0 }
  } else hdPre.below = 0
  return hdPre.shown
}

function hdQualityOnSignal(d) {
  if (!d || d.HDLEVEL === undefined) return          // FW vechi
  hdSigQ.level = parseInt(d.HDLEVEL)
  // bara din grila RDS (inainte de prinderea HD; cu HD prins grila e inlocuita de cea HD)
  // bara apare in ambele grile (RDS inainte de prindere, HD dupa)
  const on = (typeof hdRadioOn === 'undefined' || hdRadioOn) && !isNaN(hdSigQ.level)
  const v = Math.max(0, Math.min(100, hdSigQ.level || 0))
  const pre = hdPreVisible(v)
  document.querySelectorAll('.hd-level-row').forEach(row => {
    // HD prins: mereu; altfel doar cand cipul crede ca exista HD (de la 20%).
    // RBDS (America de Nord, unde exista HD): mereu, ca inainte.
    const rbds = document.documentElement.classList.contains('rbds')
    const show = on && ((typeof hdDigital !== 'undefined' && hdDigital) || rbds || pre)
    row.style.display = show ? '' : 'none'
    if (!show) return
    const m = row.querySelector('.hd-level-mask'); if (m) m.style.width = (100 - v) + '%'
    const t = row.querySelector('.hd-level-val');  if (t && t.textContent !== v + '%') t.textContent = v + '%'
  })
  if (d.AERRS !== undefined) { hdSigQ.aerrs = d.AERRS; hdSigQ.eerrs = d.EERRS }
  if (typeof hdGridErrUpdate === 'function') hdGridErrUpdate()
  hdQualityUpdate()
}
