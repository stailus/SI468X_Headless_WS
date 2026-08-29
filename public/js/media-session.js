(function(window, document) {
  const mediaSession = navigator.mediaSession;
  const supportsMediaSession = !!(mediaSession && window.MediaMetadata);
  const artworkSizes = [96, 128, 192, 256, 384, 512];
  let initialized = false;
  let lastMetadataKey = '';
  let lastArtworkKey = '';
  let currentArtwork = null;
  let artworkBuildInProgress = false;
  let artworkFailureDelay = 0;
  let updateTimer = null;

  function cleanText(value) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  }

  function usefulText(value) {
    const text = cleanText(value);
    return text && text !== '-' && text !== '?' ? text : '';
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function isAppleMobile() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  }

  function currentMode() {
    return document.querySelector('.layout')?.classList.contains('fm-mode') ? 'fm' : 'dab';
  }

  function setActionHandler(action, handler) {
    try {
      mediaSession.setActionHandler(action, handler);
    } catch (_err) {}
  }

  function togglePlayback() {
    if (typeof window.togglePlay === 'function') window.togglePlay();
  }

  function isPlaying() {
    return !!document.querySelector('.pc-playing-state');
  }

  function init() {
    if (!supportsMediaSession || initialized) return;
    setActionHandler('play', togglePlayback);
    setActionHandler('pause', togglePlayback);
    setActionHandler('stop', togglePlayback);
    mediaSession.playbackState = 'none';
    initialized = true;
  }

  function drawBackground(ctx, size) {
    const gradient = ctx.createLinearGradient(0, 0, size, size);
    gradient.addColorStop(0, '#07111b');
    gradient.addColorStop(1, '#102133');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }

  function drawTextArtwork(ctx, size, label, sublabel) {
    drawBackground(ctx, size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#00d2ff';
    ctx.font = `700 ${Math.round(size * 0.09)}px Arial, Helvetica, sans-serif`;
    ctx.fillText('Si468X', size / 2, size * 0.18, size * 0.84);

    ctx.fillStyle = '#ffffff';
    const words = usefulText(label).split(/\s+/).filter(Boolean);
    const first = words.length > 1 ? words.slice(0, -1).join(' ') : usefulText(label);
    const second = words.length > 1 ? words[words.length - 1] : '';
    if (second) {
      ctx.font = `800 ${Math.round(size * 0.18)}px Arial, Helvetica, sans-serif`;
      ctx.fillText(first, size / 2, size * 0.45, size * 0.84);
      ctx.font = `900 ${Math.round(size * 0.28)}px Arial, Helvetica, sans-serif`;
      ctx.fillText(second, size / 2, size * 0.67, size * 0.84);
    } else {
      ctx.font = `900 ${Math.round(size * 0.22)}px Arial, Helvetica, sans-serif`;
      ctx.fillText(usefulText(label) || 'FM', size / 2, size * 0.56, size * 0.84);
    }

    if (usefulText(sublabel)) {
      ctx.fillStyle = '#8aa1b5';
      ctx.font = `700 ${Math.round(size * 0.08)}px Arial, Helvetica, sans-serif`;
      ctx.fillText(usefulText(sublabel), size / 2, size * 0.88, size * 0.84);
    }
  }

  function drawImageArtwork(ctx, size, image, label) {
    const ratio = image.naturalWidth / image.naturalHeight;
    ctx.fillStyle = '#11191d';
    ctx.fillRect(0, 0, size, size);

    if (ratio > 0.82 && ratio < 1.22) {
      const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      ctx.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
      return;
    }

    const padding = Math.max(10, Math.round(size * 0.06));
    const scale = Math.min((size - padding * 2) / image.naturalWidth, (size - padding * 2) / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    ctx.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
  }

  function renderArtworkFromImage(image, label, sublabel) {
    return artworkSizes.map((size) => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      drawImageArtwork(ctx, size, image, label);
      return { size, dataUrl: canvas.toDataURL('image/jpeg', 0.9) };
    });
  }

  function renderArtworkFromText(label, sublabel) {
    return artworkSizes.map((size) => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      drawTextArtwork(ctx, size, label, sublabel);
      return { size, dataUrl: canvas.toDataURL('image/jpeg', 0.9) };
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  async function firstLoadableLogo(candidates) {
    for (const src of candidates) {
      try {
        const img = await loadImage(src);
        return img;
      } catch (_err) {}
    }
    return null;
  }

  function logoCandidates(pi, station) {
    const FM_LOGO_LOOKUP = false; // pune true cand ai logo-uri in /images/fm-logos/
    if (!FM_LOGO_LOOKUP) return [];
    const cleanPi = usefulText(pi).toUpperCase();
    const cleanStation = usefulText(station).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const names = [cleanPi, cleanStation].filter(Boolean);
    const exts = ['jpg', 'jpeg', 'png', 'webp'];
    const urls = [];
    names.forEach((name) => exts.forEach((ext) => urls.push(`/images/fm-logos/${name}.${ext}`)));
    return urls;
  }

  async function uploadArtwork(name, images) {
    const response = await fetch('/api/media-session-artwork', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, images })
    });
    if (!response.ok) throw new Error(`artwork upload ${response.status}`);
    const data = await response.json();
    return Array.isArray(data.artwork) ? data.artwork.map((item) => ({
      src: new URL(item.src, window.location.origin).href,
      sizes: item.sizes,
      type: item.type
    })) : null;
  }

  function buildState() {
    const mode = currentMode();
    const fmFreq = usefulText(byId('fmFreqDisplay')?.textContent) || usefulText(byId('headerTune')?.textContent);
    const fmTitle = usefulText(byId('fmStationTitle')?.textContent) || (fmFreq ? `${fmFreq}` : 'FM Radio');
    const fmPi = usefulText(byId('fmPIGrid')?.textContent) || usefulText(byId('fmPI')?.dataset?.pi);
    const fmText = usefulText(byId('fmRT')?.textContent);
    const dabTitle = usefulText(byId('pcStationTitle')?.textContent) || 'DAB Radio';
    const dabEnsemble = usefulText(byId('pcEnsembleName')?.textContent) || usefulText(byId('ensemble')?.textContent);
    const dabText = usefulText(byId('pcRtText')?.textContent);

    if (mode === 'fm') {
      const hdArt = byId('hdArtImg');
      const hdArtSrc = hdArt && hdArt.style.display !== 'none' ? hdArt.getAttribute('src') : '';
      const artworkSourceKey = hdArtSrc ? hdArtSrc.slice(0, 120) : 'logo';
      return {
        mode,
        title: fmTitle,
        artist: [fmFreq, fmPi ? `PI ${fmPi}` : ''].filter(Boolean).join(' - ') || 'FM Radio',
        album: fmText || 'Si468X Webserver',
        artworkKey: `fm|${fmPi || fmTitle}|${artworkSourceKey}`,
        sourceImage: hdArtSrc || '',
        logoPi: fmPi,
        logoStation: fmTitle
      };
    }

    const slideshow = byId('slideshow')?.getAttribute('src') || '';
    return {
      mode,
      title: dabTitle,
      artist: dabEnsemble || 'DAB Radio',
      album: dabText || 'Si468X Webserver',
      artworkKey: `dab|${dabTitle}|${slideshow.slice(0, 80)}`,
      sourceImage: slideshow,
      logoPi: '',
      logoStation: dabTitle
    };
  }

  async function prepareArtwork(state) {
    if (artworkBuildInProgress || state.artworkKey === lastArtworkKey) return;
    artworkBuildInProgress = true;
    try {
      let image = null;
      const sourceIsGeneratedText = state.mode === 'fm' && state.sourceImage.startsWith('data:image/svg+xml') && state.logoPi;
      if (state.sourceImage && !sourceIsGeneratedText && !state.sourceImage.includes('undefined;base64')) {
        image = await loadImage(state.sourceImage);
      }

      if (!image && state.mode === 'fm') {
        image = await firstLoadableLogo(logoCandidates(state.logoPi, state.logoStation));
      }

      const images = image
        ? renderArtworkFromImage(image, state.title)
        : renderArtworkFromText(state.title, state.artist);
      // Numele doar identifica postul: serverul adauga hash-ul de continut in
      // numele fisierelor, deci fiecare artwork nou primeste URL-uri noi si
      // browserul (Chrome inclusiv) le reincarca — altfel pointerul ramane pe
      // imaginea veche de la acelasi URL.
      const name = `${state.mode}-${usefulText(state.logoPi) || usefulText(state.title) || 'station'}-stable6`;
      currentArtwork = await uploadArtwork(name, images);
      artworkFailureDelay = 0;
      // Cheia se marcheaza doar dupa un upload reusit — pe esec se reia
      // incercarea la urmatorul update (cu backoff), nu ramanem pe placeholder.
      lastArtworkKey = state.artworkKey;
      update(true);
    } catch (err) {
      console.warn('Media Session artwork failed:', err);
      currentArtwork = null;
      lastArtworkKey = '';
      artworkFailureDelay = artworkFailureDelay ? Math.min(artworkFailureDelay * 2, 60000) : 10000;
      window.setTimeout(() => scheduleUpdate(false), artworkFailureDelay);
    } finally {
      artworkBuildInProgress = false;
      // O imagine MOT noua poate fi ajuns in timpul build-ului curent
      // (cheia ei a fost ignorata de gardul in-progress): prelucreaz-o
      // imediat, nu astepta urmatorul eveniment DOM.
      if (lastArtworkKey === state.artworkKey) {
        const latest = buildState();
        if (latest.artworkKey !== lastArtworkKey) prepareArtwork(latest);
      }
    }
  }

  function defaultArtwork(state) {
    return [{
      src: new URL('/images/default.jpg', window.location.origin).href,
      sizes: '512x512',
      type: 'image/jpeg'
    }];
  }

  function update(force) {
    if (!supportsMediaSession) return;
    init();
    const state = buildState();
    prepareArtwork(state);

    const artwork = currentArtwork || defaultArtwork(state);
    const metadata = {
      title: state.title,
      artist: state.artist,
      album: state.album,
      artwork: isAppleMobile() ? artwork : artwork.slice().reverse()
    };
    const key = JSON.stringify(metadata);
    if (!force && key === lastMetadataKey) return;
    lastMetadataKey = key;
    mediaSession.metadata = new MediaMetadata(metadata);
    mediaSession.playbackState = isPlaying() ? 'playing' : 'paused';
  }

  function scheduleUpdate(force) {
    window.clearTimeout(updateTimer);
    updateTimer = window.setTimeout(() => update(force), 120);
  }

  function bindObservers() {
    const observer = new MutationObserver(() => scheduleUpdate(false));
    [
      'pcStationTitle', 'pcEnsembleName', 'pcRtText', 'slideshow',
      'fmStationTitle', 'fmFreqDisplay', 'fmPI', 'fmPIGrid', 'fmRT',
      'hdArtImg', 'headerTune'
    ].forEach((id) => {
      const el = byId(id);
      if (el) observer.observe(el, { childList: true, subtree: true, characterData: true, attributes: true });
    });

    const layout = document.querySelector('.layout');
    if (layout) observer.observe(layout, { attributes: true, attributeFilter: ['class'] });
    document.querySelectorAll('.player-panel').forEach((panel) => {
      observer.observe(panel, { attributes: true, attributeFilter: ['class'] });
    });

    scheduleUpdate(true);
    [500, 1500, 4000].forEach((delay) => window.setTimeout(() => scheduleUpdate(true), delay));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindObservers);
  } else {
    bindObservers();
  }

  window.Si468xMediaSession = { update: () => scheduleUpdate(true) };
})(window, document);
