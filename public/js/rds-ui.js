// rds-ui.js — modalul "More Info" cu tab-uri: RDS (PI/PS/Long PS/PTYN/ECC/DI/CT/AF/RT+/eRT/eRT+)
// si HD Radio (date statie, tipuri program, alerte) - tab-ul HD doar daca HD Radio e activ in setup
// Variabila globala (in main.js): rdsExtra
// Functii externe: getPtyLabel (constants.js)

// Tab activ in modal ('rds' | 'hd') si HD Radio activ in setup (din fullState / hdRadioEnabled)
let infoModalTab = 'rds'
var hdRadioOn = false

const _infoRow = (k, v) => `<div style="display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid var(--border);">
      <span style="color:var(--accent);font-family:'Orbitron',monospace;font-size:10px;letter-spacing:1px;">${k}</span>
      <span style="color:var(--muted);text-align:right;word-break:break-word;">${v}</span></div>`

function buildRdsModalHtml() {
  const e = rdsExtra
  const row = (k, v) => `<div style="display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid var(--border);">
      <span style="color:var(--accent);font-family:'Orbitron',monospace;font-size:10px;letter-spacing:1px;">${k}</span>
      <span style="color:var(--muted);text-align:right;word-break:break-word;">${v}</span></div>`
  const yesno = v => (v === null || v === undefined) ? '-' : (v ? 'Yes' : 'No')
  const dash  = v => (v === null || v === undefined || v === '') ? '-' : v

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
    html += row('Clock Time', `${e.ct.utc} (UTC${off})`)
  } else html += row('Clock Time', '-')

  html += row('AF', (e.af && e.af.length) ? `${e.af.length}: ${e.af.join(', ')} MHz` : '-')

  html += `<div style="padding:10px 0 4px;">
      <div style="color:var(--accent);font-family:'Orbitron',monospace;font-size:10px;letter-spacing:1px;margin-bottom:4px;">RADIO TEXT</div>
      <div style="color:var(--muted);line-height:1.4;">${dash(e.rt)}</div></div>`

  if (e.rtplus && e.rtplus.tags && e.rtplus.tags.length) {
    html += `<div style="padding:10px 0 4px;">
      <div style="color:var(--accent);font-family:'Orbitron',monospace;font-size:10px;letter-spacing:1px;margin-bottom:6px;">RADIOTEXT+ ${e.rtplus.itemRunning ? '<span style="color:var(--sig-strong);">● running</span>' : ''}</div>`
    for (const t of e.rtplus.tags) {
      html += `<div style="display:flex;justify-content:space-between;gap:16px;padding:4px 0;">
          <span style="color:var(--accent);font-size:11px;">${t.label}</span>
          <span style="color:var(--muted);text-align:right;">${t.text}</span></div>`
    }
    html += `</div>`
  }

  if (e.ert) {
    html += `<div style="padding:10px 0 4px;">
      <div style="color:var(--accent);font-family:'Orbitron',monospace;font-size:10px;letter-spacing:1px;margin-bottom:4px;">ENHANCED RADIO TEXT (eRT)</div>
      <div style="color:var(--muted);line-height:1.4;">${dash(e.ert)}</div></div>`
  }

  if (e.ertplus && e.ertplus.tags && e.ertplus.tags.length) {
    html += `<div style="padding:10px 0 4px;">
      <div style="color:var(--accent);font-family:'Orbitron',monospace;font-size:10px;letter-spacing:1px;margin-bottom:6px;">eRT+ ${e.ertplus.itemRunning ? '<span style="color:var(--sig-strong);">● running</span>' : ''}</div>`
    for (const t of e.ertplus.tags) {
      html += `<div style="display:flex;justify-content:space-between;gap:16px;padding:4px 0;">
          <span style="color:var(--accent);font-size:11px;">${t.label}</span>
          <span style="color:var(--muted);text-align:right;">${t.text}</span></div>`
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

  if (!st && !al && !pty) {
    return `<div style="padding:18px 0;color:var(--muted);text-align:center;">No HD Radio data on this frequency</div>`
  }
  let html = ''
  html += row('Call sign',  hv(st && st.callsign))
  html += row('Name',       hv(st && st.name))
  html += row('Long name',  hv(st && st.longName))
  html += row('FCC ID',     hv(st && st.facilityId ? `${st.facilityId}${st.country ? ' (' + st.country + ')' : ''}` : ''))
  html += row('Slogan',     hv(st && st.slogan))
  html += row('Message',    hv(st && st.message))
  if (pty) {
    const progs = Object.keys(pty).sort((a, b) => a - b)
      .map(n => `HD${n}${(typeof hdSigList !== 'undefined' && hdSigList[n]) ? ' ' + esc(hdSigList[n]) : ''}: ${esc(hdPtyName(+n))}`)
    html += row('Program types', progs.join('<br>'))
  } else html += row('Program types', '-')
  html += row('Alert', (al && al.text)
    ? `${hv(al.text)}<br><span style="opacity:.6;font-size:11px;">${new Date(al.at).toLocaleString()}</span>`
    : '-')
  return html
}

function _renderInfoTabs() {
  const tabs = document.getElementById('infoModalTabs')
  if (!tabs) return
  if (!hdRadioOn && infoModalTab === 'hd') infoModalTab = 'rds'
  const btn = (id, label) => {
    const on = infoModalTab === id
    return `<button onclick="setInfoModalTab('${id}')" style="flex:1;padding:8px 10px;cursor:pointer;
      font-family:'Orbitron',monospace;font-size:10px;letter-spacing:2px;border-radius:4px;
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
  refreshRdsModal()
}

function refreshRdsModal() {
  _renderInfoTabs()
  const body = document.getElementById('rdsModalBody')
  if (body) body.innerHTML = (infoModalTab === 'hd') ? buildHdModalHtml() : buildRdsModalHtml()
}

function openRdsModal() {
  let overlay = document.getElementById('rdsModalOverlay')
  if (overlay) { overlay.style.display = 'flex'; refreshRdsModal(); return }
  overlay = document.createElement('div')
  overlay.id = 'rdsModalOverlay'
  overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;z-index:9999;'
  overlay.onclick = (ev) => { if (ev.target === overlay) overlay.style.display = 'none' }

  const box = document.createElement('div')
  // Dimensiune fixa (nu mai sare dupa cantitatea de informatii); titlul si tab-urile
  // raman pe loc, doar continutul are bara de derulare
  box.style.cssText = 'background:var(--panel,#0d1722);border:1px solid var(--accent);border-radius:8px;width:min(520px,92vw);height:min(680px,82vh);display:flex;flex-direction:column;padding:22px 24px;box-sizing:border-box;box-shadow:0 0 40px rgba(var(--accent-rgb),0.15);'
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-shrink:0;">
      <div class="panel-title" style="margin:0;">More Info</div>
      <button onclick="document.getElementById('rdsModalOverlay').style.display='none'"
        style="background:transparent;border:1px solid var(--border);color:var(--muted);border-radius:4px;cursor:pointer;padding:4px 10px;font-size:14px;">✕</button>
    </div>
    <div id="infoModalTabs" style="display:none;gap:8px;margin-bottom:10px;flex-shrink:0;"></div>
    <div id="rdsModalBody" style="flex:1;min-height:0;overflow-y:auto;padding-right:6px;"></div>`
  overlay.appendChild(box)
  document.body.appendChild(overlay)
  refreshRdsModal()
}
