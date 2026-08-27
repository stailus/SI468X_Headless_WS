# DAB Webserver

The Si4686 DAB Webserver can be used with the SI468X-Headless project (https://github.com/PE5PVB/SI4684-DAB-Receiver / https://github.com/stailus/SI468X_Headless_WS). It requires connecting the receiver via USB serial and routing its sound output to a sound card input.

<img width="1920" height="917" alt="image" src="https://github.com/user-attachments/assets/6f3233f2-9a4d-431c-8410-10567e87c907" />

---

## Requirements

- Node.js 18+
- FFmpeg installed and available in PATH
- SI468X-Headless / SI4684-DAB-Receiver hardware
- Windows: sound card accessible via DirectShow (dshow)
- Linux/RPi: sound card accessible via ALSA (`plughw:...`)

---

## Installation

```bash
npm install
node server.js
```

On first run, if `config.json` has no password set, the browser will be automatically redirected to the setup page.

---

## Configuration

`config.json` is generated and edited from the setup interface (`/setup`) and is **not tracked in git** (see `config.example.json` as a template). Structure:

```json
{
  "serial": { "port": "COM3", "baudRate": 1000000 },
  "audio": {
    "device": "",
    "sampleRate": 48000,
    "channels": 2,
    "codec": "mp3",
    "dualEncode": true,
    "mp3Bitrate": "320k",
    "aacBitrate": "128k"
  },
  "server": { "port": 3000 },
  "scan": { "autoScanOnStart": false },
  "auth": { "password": "your_password" }
}
```

- `audio.codec` — default codec for new connections (`mp3` or `aac`)
- `audio.dualEncode` — when enabled (recommended), **both MP3 and AAC are encoded simultaneously** (single ffmpeg process, two outputs). This keeps every browser on its best format; toggling it requires a server restart. When disabled, only the default codec is encoded.
- `audio.mp3Bitrate` / `audio.aacBitrate` — per-codec bitrates (legacy `audio.bitrate` is kept as a fallback)

> **Note:** `baudRate` is fixed at `1000000` and cannot be changed from the UI.

---

## Setup (`/setup`)

The setup page allows configuring serial port, audio device, sample rate, channels, **MP3/AAC bitrates, default codec and the dual-encode toggle**, HTTP server port, UI theme/language, and hardware features (LEDs, antenna, DAB/FM, RDS, location).

- **First run** — if no password exists, you are redirected to `/setup/first-run` to set one
- **Subsequent access** — `/setup` requires authentication; session is valid for 4 hours
- **Live updates** — theme, language and the default codec apply immediately to new connections (no restart). Dual-encode, serial and audio device changes require a restart.

---

## Audio streaming

Live audio from the receiver's sound output is captured and encoded in real time.

**Codecs & players**

| Codec | Player | Path |
|-------|--------|------|
| MP3 | 3LAS (Low Latency Live Audio Streaming) | `GET /audio-ws?codec=mp3` |
| AAC | MSE/ManagedMediaSource fragmented MP4 | `GET /audio-ws?codec=aac` |

- **Single or dual encoding** — one ffmpeg process can encode MP3 and AAC in parallel to separate pipes (pipe:3 / pipe:4), so one capture feeds both streams
- **Per-client negotiation** — browsers request `?codec=`; MSE-capable browsers receive AAC when the default is AAC, otherwise MP3/3LAS; unsupported requests fall back to the configured default. The server's `fallback` reply tells the client the granted codec.
- **Low-latency tuning** — AAC target buffer ~400 ms with proportional speed-steering (±1.5 %), 30 ms WebSocket coalescing, 100 ms DirectShow capture buffer, fragmented MP4 for MSE. MP3 via 3LAS uses its own drift correction and resync.
- **Direct HTTP streams** — also available for external players:

```bash
vlc --network-caching=200 "http://<server-ip>:3000/stream?codec=aac"
vlc "http://<server-ip>:3000/stream?codec=mp3"
vlc "http://<server-ip>:3000/stream"            # default codec
```

Reduce VLC's *Network caching* (Preferences → Input/Codecs) to 200–300 ms on LAN for lowest latency.

Compatibil cu Chrome, Firefox, Safari (inclusiv iPhone); legacy browsers without MSE receive MP3 when dual encode is enabled.

---

## Languages

UI translations live in `public/lang/*.json` (`_template.json` as a starting point). The setup page auto-discovers available languages and lets you preview them live. Currently shipped:

- English (`en`), Română (`ro`), Español (`es`), **Italiano (`it`)**

Contributions for additional languages are welcome.

---

## WebSocket data (`/data-ws`)

Main communication channel between server and clients. All messages are JSON.

---

## Scanner

Automatically scans all 38 DAB channels (Band III). For each detected channel it saves:
- Channel name and frequency
- Ensemble ID and name
- List of available services
- Signal level

If `autoScanOnStart: true` in `config.json`, the scan starts automatically 3 seconds after server startup.

---

## Tested platforms

| Platform | Status |
|-----------|--------|
| Windows 10/11 | ✅ |
| Raspberry Pi (Linux) | ✅ |
| iOS Safari | ✅ |
| Android Chrome | ✅ |
