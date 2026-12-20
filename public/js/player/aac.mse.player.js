// aac.mse.player.js — Low-latency AAC playback over the existing /audio-ws WebSocket.
// Consumes AAC/ADTS chunks, remuxes them client-side into fragmented MP4 and feeds
// MediaSource Extensions (ManagedMediaSource on iOS 17.1+) with a controlled live-edge
// buffer, mirroring the 3LAS player philosophy: small fixed target latency, purge and
// resync cleanly when the stream develops holes (server 'gap') or drifts.
//
// Exposes the same surface the rest of the UI expects from liveAudioPlayer:
//   HandleStreamGap(), Player.Volume, OnSocketDataReady(data)

function AacMsePlayer(logger) {
  this.Logger = logger || { Log: function () {} };
  this.Audio = null;
  this.ActiveSources = [];
  this._volume = 1;
  var self = this;
  this.Player = {
    get Volume() { return self._volume; },
    set Volume(v) {
      self._volume = v;
      if (self.element) self.element.volume = Math.max(0, Math.min(1, v));
    }
  };

  this.element = typeof audio !== 'undefined' ? audio : (typeof Audio !== 'undefined' ? new Audio() : null);
  this.mediaSource = null;
  this.sourceBuffer = null;
  this.objectUrl = null;
  this.onUpdateEndBound = null;
  this.onErrorBound = null;

  this.adts = { buf: new Uint8Array(0), cfg: null };
  this.initSegment = null;
  this.pendingFrames = [];
  this.pendingBytes = 0;
  this.lastFlushAt = 0;
  this.appendQueue = [];
  this.appendBusy = false;
  this.removeInProgress = false;
  this.pendingPurgeAfterUpdate = false;
  this.sequenceNumber = 0;
  this.nextDecodeTime = 0;
  this.needInitAppend = false;
  this.playbackStarted = false;
  this.playingReported = false;
  this.schedulerTimer = null;
  this.lastTelemetryAt = 0;
  this.lastTelemetryLatency = -1;
  this.statsStartedAt = 0;
  this.framesReceived = 0;
  this.bytesReceived = 0;
  this.framesAppended = 0;
  this.Debug = AacMsePlayer.isDebugEnabled();
  this.onFatal = null;
  this.onPlaying = null;
  this.playingReported = false;
  this.fatalTriggered = false;
  this.elementErrorBound = null;
  // Tinta de buffer a acestui player: porneste de la valorile clasei si creste singura daca
  // browserul nu tine pasul (ex. Safari pe unele Mac-uri: dupa fiecare salt la "acum" sta ~1 s,
  // bufferul creste iar peste limita si sare din nou -> sughite incontinuu)
  this.targetLatency = AacMsePlayer.TargetLatency;
  this.maxLatency = AacMsePlayer.MaxLatency;
  this.lastJumpAt = 0;
  this.jumpTimes = [];
  // Safari (WebKit): schimbarile dese de playbackRate (cu pitch pastrat) il incetinesc in loc sa-l
  // grabeasca — bufferul crestea ~1 s pe secunda la rate=1.015 si sarea incontinuu. Acolo nu reglam
  // viteza: ramane 1.0, iar abaterea de ceas (lenta) o rezolva un salt rar la "acum".
  this.noRateSteer = AacMsePlayer.isWebKitSafari();
}

AacMsePlayer.CODEC_STRING = 'audio/mp4; codecs="mp4a.40.2"';
AacMsePlayer.SAMPLES_PER_FRAME = 1024;
AacMsePlayer.TargetLatency = 0.4;
AacMsePlayer.MinStartBuffer = 0.4;
AacMsePlayer.Deadband = 0.06;
AacMsePlayer.SteerSpan = 0.8;
AacMsePlayer.MaxRateAdjust = 0.015;
AacMsePlayer.MaxLatency = 1.5;
AacMsePlayer.TrimBehindSeconds = 8;
AacMsePlayer.FlushIntervalMs = 60;
AacMsePlayer.FLUSH_FRAMES = 4;
AacMsePlayer.TelemetryMs = 10000;
AacMsePlayer.JumpGraceMs = 3000;        // dupa un salt: fara alt salt / reglaj de viteza
AacMsePlayer.JumpWindowMs = 30000;      // 3 salturi in fereastra asta -> buffer mai mare
AacMsePlayer.LatencyStep = 0.3;
AacMsePlayer.MaxTargetLatency = 1.5;

AacMsePlayer.SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000,
  22050, 16000, 12000, 11025, 8000, 7350
];

AacMsePlayer.isDebugEnabled = function () {
  try {
    if (/([?&])aacdebug=1\b/.test(window.location.search)) return true;
    return window.localStorage.getItem('aac_mse_debug') === '1';
  } catch (e) {
    return false;
  }
};

AacMsePlayer.isWebKitSafari = function () {
  try {
    var ua = navigator.userAgent || '';
    return /safari/i.test(ua) && !/chrome|chromium|crios|fxios|edg|android/i.test(ua);
  } catch (e) {
    return false;
  }
};

AacMsePlayer.isSupported = function () {
  var MS = window.ManagedMediaSource || window.MediaSource;
  try {
    return !!(MS && typeof MS.isTypeSupported === 'function' && MS.isTypeSupported(AacMsePlayer.CODEC_STRING));
  } catch (e) {
    return false;
  }
};

// ---------- byte helpers ----------

function bytesOf() {
  var total = 0, i, item;
  for (i = 0; i < arguments.length; i++) total += arguments[i].length;
  var out = new Uint8Array(total), pos = 0;
  for (i = 0; i < arguments.length; i++) {
    item = arguments[i];
    out.set(item instanceof Uint8Array ? item : Uint8Array.from(item), pos);
    pos += item.length;
  }
  return out;
}

function fourCC(t) { return [t.charCodeAt(0), t.charCodeAt(1), t.charCodeAt(2), t.charCodeAt(3)]; }
function u16(v) { return [(v >> 8) & 0xFF, v & 0xFF]; }
function u24(v) { return [(v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF]; }
function u32(v) { return [(v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF]; }

function box(type) {
  var parts = Array.prototype.slice.call(arguments, 1);
  var size = 8;
  parts.forEach(function (p) { size += p.length; });
  return bytesOf(u32(size), fourCC(type), bytesOf.apply(null, parts));
}

function fullBox(type, version, flags) {
  var parts = Array.prototype.slice.call(arguments, 3);
  return box(type, bytesOf([version], u24(flags)), bytesOf.apply(null, parts));
}

function identityMatrix() {
  return [].concat(
    u32(0x00010000), u32(0), u32(0),
    u32(0), u32(0x00010000), u32(0),
    u32(0), u32(0), u32(0x40000000)
  );
}

function audioSpecificConfig(aot, freqIndex, channels) {
  return [(aot << 3) | (freqIndex >> 1), ((freqIndex & 1) << 7) | ((channels & 0xF) << 3)];
}

// ---------- init segment (ftyp + moov, audio-only) ----------

AacMsePlayer.prototype.buildInitSegment = function (cfg) {
  var rate = cfg.sampleRate;
  var asc = audioSpecificConfig(cfg.audioObjectType, cfg.samplingFrequencyIndex, cfg.channelConfiguration);

  var esdsPayload = []
    .concat([0x03, 3 + (13 + 2 + asc.length) + 3], u16(0), [0x00])
    .concat([0x04, 13 + 2 + asc.length, 0x40, 0x15, 0, 0, 0], u32(0), u32(0))
    .concat([0x05, asc.length], asc)
    .concat([0x06, 1, 0x02]);
  var esds = fullBox('esds', 0, 0, esdsPayload);

  var mp4a = box('mp4a',
    bytesOf([0, 0, 0, 0, 0, 0], u16(1), u32(0), u32(0)),
    bytesOf(u16(cfg.channelConfiguration), u16(16), u16(0), u16(0), u32(rate << 16)),
    esds);

  var stsd = fullBox('stsd', 0, 0, u32(1), mp4a);
  var stts = fullBox('stts', 0, 0, u32(0));
  var stsc = fullBox('stsc', 0, 0, u32(0));
  var stsz = fullBox('stsz', 0, 0, u32(0), u32(0));
  var stco = fullBox('stco', 0, 0, u32(0));

  var stbl = box('stbl', stsd, stts, stsc, stsz, stco);
  var dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1));
  var dinf = box('dinf', dref);
  var smhd = fullBox('smhd', 0, 0, u16(0), u16(0));
  var minf = box('minf', smhd, dinf, stbl);
  var hdlr = fullBox('hdlr', 0, 0, u32(0), fourCC('soun'), u32(0), u32(0), u32(0), fourCC('Sound'), [0]);
  var mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(rate), u32(0), u16(0x55C4), u16(0));
  var mdia = box('mdia', mdhd, hdlr, minf);
  var tkhd = fullBox('tkhd', 0, 7,
    u32(0), u32(0), u32(1), u32(0), u32(0),
    u32(0), u32(0),
    u16(0), u16(0), u16(0x0100), u16(0),
    identityMatrix(), u32(0), u32(0));
  var trak = box('trak', tkhd, mdia);
  var mvhd = fullBox('mvhd', 0, 0,
    u32(0), u32(0), u32(1000), u32(0),
    u32(0x00010000), u16(0x0100), u16(0),
    u32(0), u32(0),
    identityMatrix(),
    u32(0), u32(0), u32(0), u32(0), u32(0), u32(0),
    u32(2));
  var mvex = box('mvex',
    fullBox('trex', 0, 0, u32(1), u32(1), u32(AacMsePlayer.SAMPLES_PER_FRAME), u32(0), u32(0)));
  var moov = box('moov', mvhd, trak, mvex);
  var ftyp = box('ftyp', fourCC('isom'), u32(512), fourCC('isom'), fourCC('iso2'), fourCC('mp41'));

  return bytesOf(ftyp, moov);
};

// ---------- fragment (moof + mdat) ----------

AacMsePlayer.prototype.buildFragment = function (frames) {
  var n = frames.length;
  var payloadLength = 0;
  frames.forEach(function (f) { payloadLength += f.length; });

  var tfhd = fullBox('tfhd', 0, 0x020000, u32(1));
  var t = this.nextDecodeTime;
  var tfdt = fullBox('tfdt', 1, 0, u32(Math.floor(t / 4294967296)), u32(t >>> 0));

  var trunSize = 20 + 8 * n;
  var moofSize = 8 + 16 + (8 + 16 + 20 + trunSize);
  var dataOffset = moofSize + 8;

  var trunPayload = u32(n).concat(u32(dataOffset));
  for (var i = 0; i < n; i++) trunPayload = trunPayload.concat(u32(AacMsePlayer.SAMPLES_PER_FRAME), u32(frames[i].length));
  var trun = fullBox('trun', 0, 0x000301, trunPayload);

  var moof = box('moof',
    fullBox('mfhd', 0, 0, u32(this.sequenceNumber)),
    box('traf', tfhd, tfdt, trun));

  var mdatParts = [u32(payloadLength + 8), fourCC('mdat')];
  var mdatHeader = bytesOf.apply(null, mdatParts);

  var payload = new Uint8Array(payloadLength);
  var pos = 0;
  for (var j = 0; j < n; j++) { payload.set(frames[j], pos); pos += frames[j].length; }

  this.sequenceNumber = (this.sequenceNumber + 1) >>> 0;
  this.nextDecodeTime += n * AacMsePlayer.SAMPLES_PER_FRAME;
  this.framesAppended = (this.framesAppended || 0) + n;
  return bytesOf(moof, mdatHeader, payload);
};

// ---------- ADTS parser ----------

AacMsePlayer.prototype.parseAdts = function (chunk) {
  var st = this.adts;
  var merged = new Uint8Array(st.buf.length + chunk.length);
  merged.set(st.buf);
  merged.set(chunk, st.buf.length);

  var pos = 0;
  while (merged.length - pos >= 7) {
    if (merged[pos] !== 0xFF || (merged[pos + 1] & 0xF0) !== 0xF0) { pos++; continue; }
    var layer = (merged[pos + 1] >> 1) & 0x03;
    if (layer !== 0) { pos++; continue; }
    var protectionAbsent = merged[pos + 1] & 0x01;
    var headerLen = protectionAbsent ? 7 : 9;
    var frameLength = ((merged[pos + 3] & 0x03) << 11) | ((merged[pos + 4] & 0xFF) << 3) | ((merged[pos + 5] >> 5) & 0x07);
    if (frameLength < headerLen || frameLength > 8192) { pos++; continue; }
    if (merged.length - pos < frameLength) break;

    var samplingFrequencyIndex = (merged[pos + 2] >> 2) & 0x0F;
    var channelConfiguration = ((merged[pos + 2] & 0x01) << 2) | ((merged[pos + 3] >> 6) & 0x03);
    var audioObjectType = ((merged[pos + 2] >> 6) & 0x03) + 1;

    if (!st.cfg) {
      if (samplingFrequencyIndex >= AacMsePlayer.SAMPLE_RATES.length || channelConfiguration === 0) { pos++; continue; }
      st.cfg = {
        audioObjectType: audioObjectType,
        samplingFrequencyIndex: samplingFrequencyIndex,
        channelConfiguration: channelConfiguration,
        sampleRate: AacMsePlayer.SAMPLE_RATES[samplingFrequencyIndex]
      };
      this.initSegment = this.buildInitSegment(st.cfg);
      this.needInitAppend = true;
      this.Logger.Log("AAC config: " + st.cfg.sampleRate + " Hz, " + st.cfg.channelConfiguration + " ch, AOT " + st.cfg.audioObjectType);
    }

    this.pendingFrames.push(merged.slice(pos + headerLen, pos + frameLength));
    this.pendingBytes += frameLength - headerLen;
    this.framesReceived++;
    this.bytesReceived += frameLength - headerLen;
    pos += frameLength;

    if (this.pendingFrames.length >= AacMsePlayer.FLUSH_FRAMES) this.flushPendingFrames();
  }

  st.buf = merged.slice(pos);
};

AacMsePlayer.prototype.resetAdts = function () {
  this.adts.buf = new Uint8Array(0);
  this.pendingFrames = [];
  this.pendingBytes = 0;
};

// ---------- SourceBuffer plumbing ----------

AacMsePlayer.prototype.enqueue = function (bytes) {
  this.appendQueue.push(bytes);
  this.pumpAppends();
};

AacMsePlayer.prototype.isAlive = function () {
  try {
    return !!(
      this.mediaSource && this.sourceBuffer && this.element &&
      this.mediaSource.readyState === 'open' &&
      this.mediaSource.sourceBuffers.length > 0 &&
      !this.fatalTriggered
    );
  } catch (e) {
    return false;
  }
};

AacMsePlayer.prototype.fatal = function (reason) {
  if (this.fatalTriggered) return;
  this.fatalTriggered = true;
  this.Logger.Log("Fatal player error (" + reason + "), rebuilding audio pipeline.");
  var cb = this.onFatal;
  this.Stop();
  if (cb) setTimeout(cb, 200);
};

AacMsePlayer.prototype.pumpAppends = function () {
  var sb = this.sourceBuffer;
  if (!sb || this.appendBusy || this.removeInProgress || sb.updating) return;
  if (!this.appendQueue.length) return;
  if (this.mediaSource && this.mediaSource.readyState !== 'open') return;
  var next = this.appendQueue.shift();
  this.appendBusy = true;
  try {
    sb.appendBuffer(next);
  } catch (e) {
    this.appendBusy = false;
    if (!this.isAlive()) { this.fatal("append on detached buffer (" + e.name + ")"); return; }
    this.appendQueue.unshift(next);
    this.Logger.Log("appendBuffer failed (" + e.name + "), trimming buffer");
    this.trimAggressively();
  }
};

AacMsePlayer.prototype.trimAggressively = function () {
  var sb = this.sourceBuffer, el = this.element;
  if (!sb || this.removeInProgress) return;
  try {
    if (sb.buffered.length) {
      var cut = Math.max(sb.buffered.start(0), el.currentTime - 2);
      if (cut > sb.buffered.start(0)) {
        var from = sb.buffered.start(0);
        sb.remove(from, cut);
        this.removeInProgress = true;
        return;
      }
    }
    if (this.appendQueue.length) setTimeout(this.pumpAppends.bind(this), 120);
  } catch (e) {}
};

AacMsePlayer.prototype.purgeAndResync = function () {
  this.Logger.Log("Purging stream buffer, resyncing at live edge.");
  this.resetAdts();
  this.appendQueue = [];
  this.sequenceNumber = 0;
  // the new audio continues at the playhead: from time 0 it lay behind it, nothing played it
  // (the element waits where it is) and the page stayed silent until reloaded
  var rate = this.adts.cfg ? this.adts.cfg.sampleRate : 48000;
  var t = 0;
  try { t = this.element ? this.element.currentTime : 0; } catch (e) {}
  this.nextDecodeTime = Math.max(0, Math.round(t * rate));
  this.playbackStarted = false;
  if (this.element) try { this.element.playbackRate = 1; } catch (e) {}
  this.needInitAppend = true;
  var sb = this.sourceBuffer;
  if (!sb) return;
  try { sb.abort(); } catch (e) {}
  if (sb.updating) {
    this.pendingPurgeAfterUpdate = true;
  } else if (sb.buffered.length) {
    try {
      sb.remove(sb.buffered.start(0), sb.buffered.end(sb.buffered.length - 1));
      this.removeInProgress = true;
    } catch (e) {}
  }
};

AacMsePlayer.prototype.attachSource = function () {
  var self = this;
  var MS = window.ManagedMediaSource || window.MediaSource;
  this.mediaSource = new MS();

  if (this.objectUrl) { try { URL.revokeObjectURL(this.objectUrl); } catch (e) {} this.objectUrl = null; }

  // Required for MMS to start the audio session and produce output.
  if ('disableRemotePlayback' in this.element) {
    this.element.disableRemotePlayback = true;
  }

  // ManagedMediaSource requires srcObject (Apple); fall back to blob URL for classic MSE.
  if (window.ManagedMediaSource && 'srcObject' in this.element) {
    try {
      this.element.srcObject = this.mediaSource;
    } catch (e) {
      this.objectUrl = URL.createObjectURL(this.mediaSource);
      this.element.src = this.objectUrl;
    }
  } else {
    this.objectUrl = URL.createObjectURL(this.mediaSource);
    this.element.src = this.objectUrl;
  }

  var onOpen = function () {
    try {
      self.sourceBuffer = self.mediaSource.addSourceBuffer(AacMsePlayer.CODEC_STRING);
    } catch (e) {
      self.Logger.Log("addSourceBuffer failed: " + e.message);
      return;
    }
    self.onUpdateEndBound = function () {
      self.appendBusy = false;
      self.removeInProgress = false;
      var deferredPurge = self.pendingPurgeAfterUpdate;
      self.pendingPurgeAfterUpdate = false;
      if (deferredPurge) {
        var s = self.sourceBuffer;
        try {
          if (s && s.buffered.length) {
            s.remove(s.buffered.start(0), s.buffered.end(s.buffered.length - 1));
            self.removeInProgress = true;
            return;
          }
        } catch (e) {}
      }
      self.pumpAppends();
    };
    self.onErrorBound = function () { self.fatal("SourceBuffer decode error"); };
    self.elementErrorBound = function () {
      var err = self.element.error;
      self.fatal("media element error" + (err ? " code=" + err.code : ""));
    };
    self.element.addEventListener('error', self.elementErrorBound);
    self.sourceBuffer.addEventListener('updateend', self.onUpdateEndBound);
    self.sourceBuffer.addEventListener('error', self.onErrorBound);
  };

  this.mediaSource.addEventListener('sourceopen', onOpen);
  if (window.ManagedMediaSource) {
    this.mediaSource.addEventListener('startstreaming', function () { self.Logger.Log("ManagedMediaSource streaming started"); });
  }
};

// ---------- public API ----------

AacMsePlayer.prototype.Init = function () {
  var self = this;
  this.Logger.Log("Using MSE AAC player" + (window.ManagedMediaSource ? " (ManagedMediaSource)" : "") +
    (this.noRateSteer ? ", no rate steering (Safari)" : ""));
  this.element.volume = this._volume;
  if ('preservesPitch' in this.element) this.element.preservesPitch = true;
  else if ('webkitPreservesPitch' in this.element) this.element.webkitPreservesPitch = true;
  this.element.playbackRate = 1;
  this.lastTelemetryAt = Date.now();
  this.lastTelemetryLatency = -1;
  this.statsStartedAt = Date.now();
  this.framesAppended = 0;
  this.attachSource();
  this.schedulerTimer = setInterval(function () { self.tick(); }, 250);
  this.lastFlushAt = Date.now();
};

AacMsePlayer.prototype.OnSocketDataReady = function (data) {
  this.parseAdts(new Uint8Array(data));
};

AacMsePlayer.prototype.HandleStreamGap = function () {
  this.purgeAndResync();
};

AacMsePlayer.prototype.Stop = function () {
  if (this.schedulerTimer) { clearInterval(this.schedulerTimer); this.schedulerTimer = null; }
  this.resetAdts();
  this.appendQueue = [];
  var sb = this.sourceBuffer;
  if (sb) {
    if (this.onUpdateEndBound) sb.removeEventListener('updateend', this.onUpdateEndBound);
    if (this.onErrorBound) sb.removeEventListener('error', this.onErrorBound);
  }
  if (this.elementErrorBound && this.element) this.element.removeEventListener('error', this.elementErrorBound);
  try { if (this.mediaSource && this.mediaSource.readyState === 'open') this.mediaSource.endOfStream(); } catch (e) {}
  try { this.element.pause(); } catch (e) {}
  try { this.element.playbackRate = 1; } catch (e) {}
  try { if ('srcObject' in this.element) this.element.srcObject = null; } catch (e) {}
  try { this.element.removeAttribute('src'); this.element.load(); } catch (e) {}
  if (this.objectUrl) { try { URL.revokeObjectURL(this.objectUrl); } catch (e) {} this.objectUrl = null; }
  this.sourceBuffer = null;
  this.mediaSource = null;
  this.playbackStarted = false;
};

// ---------- scheduler ----------

/** Un salt la "acum": daca sunt 3 in 30 s, bufferul tinta creste (pana la 1,5 s) pentru aceasta sesiune. */
AacMsePlayer.prototype.noteJump = function (now) {
  this.lastJumpAt = now;
  this.jumpTimes = this.jumpTimes.filter(function (t) { return now - t < AacMsePlayer.JumpWindowMs; });
  this.jumpTimes.push(now);
  if (this.jumpTimes.length >= 3 && this.targetLatency < AacMsePlayer.MaxTargetLatency) {
    this.targetLatency = Math.min(AacMsePlayer.MaxTargetLatency, this.targetLatency + AacMsePlayer.LatencyStep);
    this.maxLatency = this.targetLatency + 1.2;
    this.jumpTimes = [];
    this.Logger.Log("Too many jumps: buffer target raised to " + Math.round(this.targetLatency * 1000) +
      " ms (jump above " + Math.round(this.maxLatency * 1000) + " ms)");
  }
};

AacMsePlayer.prototype.flushPendingFrames = function () {
  if (!this.pendingFrames.length) return;
  if (this.removeInProgress || this.appendBusy && this.appendQueue.length > 2) return;
  var frames = this.pendingFrames;
  this.pendingFrames = [];
  this.pendingBytes = 0;
  this.lastFlushAt = Date.now();
  var frag = this.buildFragment(frames);
  if (this.needInitAppend && this.initSegment) {
    this.enqueue(this.initSegment);
    this.needInitAppend = false;
  }
  this.enqueue(frag);
};

AacMsePlayer.prototype.resumePlayback = function () {
  var self = this;
  var p = this.element.play();
  if (p && p.then) p.then(function () { self.playbackStarted = true; }).catch(function () {});
  else this.playbackStarted = true;
};

AacMsePlayer.prototype.describeRanges = function (ranges) {
  var parts = [];
  for (var i = 0; i < ranges.length; i++) {
    parts.push(Math.round(ranges[i].s * 1000) + '-' + Math.round(ranges[i].e * 1000));
  }
  return '[' + parts.join(' ') + ']';
};

AacMsePlayer.prototype.tick = function () {
  if (!this.isAlive()) return;
  try {
    if (Date.now() - this.lastFlushAt >= AacMsePlayer.FlushIntervalMs) this.flushPendingFrames();

    var sb = this.sourceBuffer, el = this.element;
    if (!sb || this.removeInProgress || !sb.buffered.length) return;

    var ranges = [];
    for (var ri = 0; ri < sb.buffered.length; ri++) {
      ranges.push({ s: sb.buffered.start(ri), e: sb.buffered.end(ri) });
    }
    var current = el.currentTime;

    var cur = null;
    for (var ci = 0; ci < ranges.length; ci++) {
      if (current >= ranges[ci].s - 0.05 && current <= ranges[ci].e + 0.05) { cur = ranges[ci]; break; }
    }

    if (!cur) {
      var nextAhead = null;
      for (var ni = 0; ni < ranges.length; ni++) {
        if (ranges[ni].s > current - 0.05) { nextAhead = ranges[ni]; break; }
      }
      if (nextAhead) {
        this.Logger.Log("Playhead outside buffered ranges (t=" + Math.round(current * 1000) + "ms), resuming at " + Math.round(nextAhead.s * 1000) + "ms" +
          " ranges=" + this.describeRanges(ranges));
        el.currentTime = nextAhead.s;
        el.playbackRate = 1;
        return;
      }
      if (el.paused && this.playbackStarted && ranges.length) {
        this.Logger.Log("Element paused outside buffer, restarting at live edge.");
        el.currentTime = ranges[ranges.length - 1].e - this.targetLatency;
        this.resumePlayback();
      }
      return;
    }

    var start = cur.s;
    var end = cur.e;
    var latency = end - current;

    if (!this.playbackStarted) {
      if (latency >= Math.max(AacMsePlayer.MinStartBuffer, this.targetLatency) && el.paused) {
        this.resumePlayback();
      }
      return;
    }

    if (el.paused && latency >= AacMsePlayer.MinStartBuffer) {
      this.Logger.Log("Element paused mid-stream, resuming.");
      this.resumePlayback();
      return;
    }

    if (!this.playingReported && this.onPlaying) {
      this.playingReported = true;
      this.onPlaying();
    }

    var now = Date.now();
    if (this.Debug && now - this.lastTelemetryAt >= AacMsePlayer.TelemetryMs) {
      var driftPerSec = this.lastTelemetryLatency >= 0 ? ((latency - this.lastTelemetryLatency) / ((now - this.lastTelemetryAt) / 1000)) : 0;
      var elapsed = (now - this.statsStartedAt) / 1000;
      var appendedMs = this.adts.cfg && this.framesAppended ? Math.round(this.framesAppended * AacMsePlayer.SAMPLES_PER_FRAME / this.adts.cfg.sampleRate * 1000) : 0;
      var produced = elapsed > 0.5 ? Math.round(appendedMs / elapsed) : 0;
      var kbps = elapsed > 0.5 ? Math.round(this.bytesReceived * 8 / 1000 / elapsed) : 0;
      this.Logger.Log("latency=" + Math.round(latency * 1000) + "ms rate=" + (el.playbackRate || 1).toFixed(3) +
        " drift=" + Math.round(driftPerSec * 1000) + "ms/s" +
        " paused=" + el.paused + " rdy=" + el.readyState +
        " ranges=" + this.describeRanges(ranges) +
        " | produced=" + produced + "ms/s wall=" + Math.round(elapsed) + "s" +
        " in=" + kbps + "kbps q=" + this.appendQueue.length + " pend=" + this.pendingFrames.length);
      this.lastTelemetryAt = now;
      this.lastTelemetryLatency = latency;
    }

    // imediat dupa un salt browserul inca porneste: il lasam, altfel sare iar si iar
    if (now - this.lastJumpAt < AacMsePlayer.JumpGraceMs) {
      if ((el.playbackRate || 1) !== 1) el.playbackRate = 1;
      return;
    }

    if (latency > this.maxLatency) {
      this.noteJump(now);
      this.Logger.Log("Latency grew to " + Math.round(latency * 1000) + " ms, jumping to live edge." +
        " q=" + this.appendQueue.length + " pend=" + this.pendingFrames.length +
        " rate=" + (el.playbackRate || 1).toFixed(3) +
        " paused=" + el.paused + " rdy=" + el.readyState +
        " ranges=" + this.describeRanges(ranges));
      el.currentTime = Math.max(start, end - this.targetLatency);
      el.playbackRate = 1;
      return;
    }

    var error = latency - this.targetLatency;
    var newRate;
    if (this.noRateSteer || Math.abs(error) <= AacMsePlayer.Deadband) newRate = 1;
    else newRate = 1 + Math.max(-AacMsePlayer.MaxRateAdjust, Math.min(AacMsePlayer.MaxRateAdjust, (error / AacMsePlayer.SteerSpan) * AacMsePlayer.MaxRateAdjust));
    if (Math.abs(newRate - (el.playbackRate || 1)) > 0.001) el.playbackRate = newRate;

    if (current - start > AacMsePlayer.TrimBehindSeconds) {
      if (!sb.updating && !this.removeInProgress && !this.pendingPurgeAfterUpdate) {
        sb.remove(start, current - AacMsePlayer.TrimBehindSeconds / 2);
        this.removeInProgress = true;
      }
    }
  } catch (e) {
    this.fatal(e.name || "tick failure");
  }
};

