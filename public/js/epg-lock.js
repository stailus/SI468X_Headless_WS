// epg-lock.js — blocarea UI in timpul EPG grab + vizibilitatea butonului EPG
// Variabila globala (in main.js): epgGrabbing, currentMode, hasDataService, epgDataAvailable
// Se apeleaza din: handleMessage (epgGrabStatus), setMode, scan handlers

function applyEpgLockUI() {
  const fmBtn  = document.getElementById('fmBandscanBtn')
  const dabBtn = document.getElementById('scanBtn')
  const epgBtn = document.getElementById('epgBtn')
  if (fmBtn) {
    fmBtn.disabled = epgGrabbing
    if (epgGrabbing) { fmBtn.textContent = t('epg_grab_in_progress'); fmBtn.dataset.epgLock = '1' }
    else if (fmBtn.dataset.epgLock) { fmBtn.textContent = t('scan'); delete fmBtn.dataset.epgLock }
  }
  if (dabBtn) {
    dabBtn.disabled = epgGrabbing
    if (epgGrabbing) { dabBtn.textContent = t('epg_grab_in_progress'); dabBtn.dataset.epgLock = '1' }
    else if (dabBtn.dataset.epgLock) { dabBtn.textContent = t('scan'); delete dabBtn.dataset.epgLock }
  }
  if (epgBtn) epgBtn.disabled = epgGrabbing
  // butoanele de tune DAB (sageti + dropdown) — blocate vizual in timpul grab
  document.querySelectorAll('.tune-arrow').forEach(b => { b.disabled = epgGrabbing })
  const tuneSel = document.getElementById('tuneSelect')
  if (tuneSel) tuneSel.disabled = epgGrabbing
  // butoanele MODE (DAB/FM) — blocate in timpul grab (doar serviciul pe mux se poate schimba)
  const bd = document.getElementById('btnModeDab'); if (bd) bd.disabled = epgGrabbing
  const bf = document.getElementById('btnModeFm');  if (bf) bf.disabled = epgGrabbing
  // selectorul de antene — blocat in timpul grab
  const antSel = document.getElementById('antennaSelect'); if (antSel) antSel.disabled = epgGrabbing
  // serviciile din alt mux decat cel curent — estompate in timpul grab
  const curCh = document.getElementById('tuneSelect')?.value
  document.querySelectorAll('.svc-scan-item').forEach(el => {
    const otherMux = epgGrabbing && el.dataset.ch !== curCh
    el.style.opacity = otherMux ? '0.3' : ''
    el.style.pointerEvents = otherMux ? 'none' : ''
  })
}

// Blocheaza controalele FM in timpul bandscan-ului FM (tune/seek/mode).
function applyFmScanLockUI(locked) {
  // butoanele FM tune (sageti) + seek + input frecventa
  document.querySelectorAll('.tune-arrow, .tune-seek').forEach(b => { b.disabled = locked })
  const fmFreqInp = document.getElementById('fmFreqInput'); if (fmFreqInp) fmFreqInp.disabled = locked
  const bd = document.getElementById('btnModeDab'); if (bd) bd.disabled = locked
  const bf = document.getElementById('btnModeFm');  if (bf) bf.disabled = locked
  const antSel = document.getElementById('antennaSelect'); if (antSel) antSel.disabled = locked
  // selectorul de-emphasis + butonul More RDS Info
  const deemph = document.getElementById('deemphSelect'); if (deemph) deemph.disabled = locked
  const moreRds = document.getElementById('moreRdsBtn')
  if (moreRds && locked) moreRds.disabled = true
  else if (moreRds && !locked) moreRds.disabled = !(typeof rdsExtra !== 'undefined' && rdsExtra.pi) // reactiveaza doar daca avem PI valid
  // cursorul pe spectrul FM: sageata in timpul scanarii
  const fmSpec = document.getElementById('fmSpectrum')
  if (fmSpec) fmSpec.style.cursor = locked ? 'default' : 'crosshair'
  // lista AF (click-to-tune, clasa svc-scan-item in panoul FM) — blocata
  document.querySelectorAll('#fmAFList .svc-scan-item').forEach(el => {
    el.style.opacity = locked ? '0.4' : ''
    el.style.pointerEvents = locked ? 'none' : ''
  })
}

function updateEpgBtn() {
  const epgBtn = document.getElementById('epgBtn')
  if (!epgBtn) return
  // doar daca muxul are si program EPG descarcat (XML); un serviciu doar cu logo-uri nu ajunge
  const visible = currentMode === 'dab' && hasDataService && (typeof epgDataAvailable === 'undefined' || epgDataAvailable)
  epgBtn.style.display = visible ? '' : 'none'
  if (epgGrabbing) epgBtn.disabled = true // nu reactiva in timpul grab-ului
}

// Blocheaza controalele care misca chip-ul in timpul scanarii DAB.
// Previne muxuri-fantoma cauzate de tune manual in paralel cu scanul.
function applyScanLockUI(locked) {
  document.querySelectorAll('.tune-arrow').forEach(b => { b.disabled = locked })
  const tuneSel = document.getElementById('tuneSelect'); if (tuneSel) tuneSel.disabled = locked
  const bd = document.getElementById('btnModeDab'); if (bd) bd.disabled = locked
  const bf = document.getElementById('btnModeFm');  if (bf) bf.disabled = locked
  const epgBtn = document.getElementById('epgBtn'); if (epgBtn) epgBtn.disabled = locked
  const fmBtn = document.getElementById('fmBandscanBtn'); if (fmBtn) fmBtn.disabled = locked
  const antSel = document.getElementById('antennaSelect'); if (antSel) antSel.disabled = locked
  // cursorul pe graficul de scan: sageata in timpul scanarii (click-to-tune dezactivat)
  const scanCv = document.getElementById('scanCanvas')
  if (scanCv) scanCv.style.cursor = locked ? 'default' : 'pointer'
  // serviciile din lista (click-to-tune) — blocate in timpul scanului
  document.querySelectorAll('.svc-scan-item').forEach(el => {
    el.style.opacity = locked ? '0.4' : ''
    el.style.pointerEvents = locked ? 'none' : ''
  })
}
