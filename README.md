# Si468X Headless Webserver

A web interface for the **Si468x-Headless** DAB+ / FM / HD Radio receiver. The receiver board is connected to a computer by USB; the webserver controls it, captures its audio and serves everything to any browser on the network: live audio, station information, slideshow, programme guide, signal measurements and the tools needed to explore a band.

What you get depends on the chip on the board, which is detected automatically:

| Chip | DAB / DAB+ | FM + RDS | HD Radio |
|---|:---:|:---:|:---:|
| Si4684 | ✅ | ✅ | – |
| Si4688, Si4689 | ✅ | ✅ | ✅ |

The server runs on **Linux** (PC, Raspberry Pi and other ARM boards), **Windows** and **macOS**. The page works in current desktop and mobile browsers (Chrome, Firefox, Edge, Safari, including iPhone and Android), with a phone layout of its own.

![DAB+ reception](docs/img/dab.jpg)

---

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Installation](#installation)
- [First start](#first-start)
- [Setup](#setup)
- [Audio](#audio)
- [Skins, colours and languages](#skins-colours-and-languages)
- [Tools](#tools)
- [Files and folders](#files-and-folders)
- [Running behind a reverse proxy](#running-behind-a-reverse-proxy)
- [Security notes](#security-notes)
- [Troubleshooting](#troubleshooting)
- [History](#history)
- [License and credits](#license-and-credits)

---

## Features

### DAB / DAB+

- **Band scan** of all Band III channels (5A to 13F), with the ensembles and services found kept between restarts; services list with search, favourites and station logos.
- **Player**: station name, DAB+ / DAB badge, dynamic label (DLS), **DL Plus** tags (title, artist, links, phone numbers), **slideshow** (SLS) with an enlarged view. The last slideshow image of each station is kept and shown, marked "Saved", until a new one arrives.
- **Service information**: bitrate, codec (HE-AAC, HE-AAC v2, AAC-LC, MP2) with sample rates, audio mode, programme type, language, protection level, sub-channel size.
- **Ensemble card**: name, country flag, EId, ECC, number of audio and data services, and a capacity bar with one segment per sub-channel.
- **Ensemble map**: capacity units used by every sub-channel, with expandable details for each service: announcement support and clusters (FIG 0/18, 0/19), service linking (FIG 0/6), frequency information (FIG 0/21) and other ensembles carrying the service (FIG 0/24). An **ANNO** chip shows when an announcement is running.
- **Programme guide (EPG / SPI)**: downloaded automatically in the background, per ensemble, with resume; a timeline window with all services, and "Now / Next" under the station name.
- **Station logos** from SPI, and from **RadioDNS** for stations that send none; services without a logo get an icon with their initials.
- **Journaline** news (ETSI TS 102 979), from X-PAD or as a data service of its own, in a news window.
- **Broadcast Website** (BWS, ETSI TS 101 498): the site sent by the station is downloaded and can be opened from the page.
- **Signal**: RSSI, SNR, CNR, FIC quality and FIC error rate with a 30 s history.
- Secondary service components shown under their parent service.

![Ensemble map](docs/img/map.jpg)

### FM

- Tuning by frequency, step or **seek** (thresholds adjustable in Setup), favourites.
- **RDS / RBDS**: PS, PI, programme type, radiotext and **RadioText Plus**, TP / TA, alternative frequencies (click to tune), ECC and country; European RDS or North American RBDS region.
- **Band scan** with a spectrum of the whole band; click a peak to tune.
- **Transmitter lookup**: the likely transmitter for the station tuned (from the fmdx.org database, by frequency, PI and your location), with distance, bearing, power and the other stations on the same site, on a map.
- **Station logos**, looked up by country and PI.
- Signal level, SNR, multipath, stereo blend shown as it really is (Stereo / Stereo n% / Mono), de-emphasis 50 / 75 µs.

![FM reception with RDS](docs/img/fm.jpg)

### HD Radio (Si4688 / Si4689)

- Automatic switch to digital audio; program buttons for **HD1 to HD8**.
- Station name, slogan, title, artist and album (PSD), **cover art** and **station logo**; station logos are saved and shown the next time the station is tuned.
- Service mode after NRSC-5 (for example "MP3 (extended hybrid)"), codec mode, HD presence level, digital audio quality.
- Emergency alerts.
- **Traffic and weather maps** sent by some stations: traffic map and animated weather radar, with legend.

![HD Radio reception](docs/img/hdradio.jpg)

### For every listener

- **Live audio** in the browser, with low delay (MP3 or AAC, see [Audio](#audio)), and a plain HTTP stream for external players.
- **Recording** (REC) of what is heard, to the listener's own device, without re-encoding; a new file starts when the station changes.
- **Loudness meter** (EBU R128 / ITU-R BS.1770): momentary, short-term, integrated and peak.
- Lock screen / media key controls with station name and artwork.
- Settings panel on the page: skin, colour and language, per browser.
- Two antenna inputs can be switched from the page, if the board has them.

---

## Requirements

**Hardware**

- A Si468x-Headless receiver with its firmware, connected by USB. It appears on the computer as a serial port.
- The receiver's audio available on the computer as a recording (capture) device.

![The Si468x-Headless receiver](docs/img/device.png)

**Software**

| | Linux | Windows 10 / 11 | macOS |
|---|---|---|---|
| Node.js 18 or newer | required | required | required |
| Audio capture | `arecord` (package `alsa-utils`) | built in (DirectShow) | `sox` (`brew install sox`) |
| FFmpeg | bundled | bundled | bundled |

FFmpeg comes with `npm install` (package `ffmpeg-static`). If the bundled one cannot be used on your machine, the `ffmpeg` found in `PATH` is used instead.

---

## Installation

### Linux (including Raspberry Pi)

```bash
sudo apt install git alsa-utils
git clone https://github.com/stailus/SI468X_Headless_WS.git
cd SI468X_Headless_WS
npm install
node server.js
```

Node.js must be version 18 or newer (`node --version`). The version from `apt` is too old on some systems; install a current one from [nodejs.org](https://nodejs.org) or with `nvm`.

The user running the server needs access to the serial port and the sound card:

```bash
sudo usermod -aG dialout,audio $USER
```

Log out and in again after this.

**Run as a service** (starts at boot, restarts on failure):

```bash
sudo ./install-service.sh
```

The script finds the folder, the user and Node.js by itself and creates the systemd service `si468x-ws`. A different name can be given, for example for a second receiver on the same machine:

```bash
sudo ./install-service.sh si468x-second
sudo ./install-service.sh si468x-second remove     # remove it again
```

Useful commands:

```bash
sudo systemctl restart si468x-ws
sudo systemctl status si468x-ws
journalctl -u si468x-ws -f
```

### Windows

1. Install Node.js (LTS) from [nodejs.org](https://nodejs.org).
2. Download the repository (green **Code** button → **Download ZIP**, or `git clone`) and unpack it.
3. Open a command prompt in the folder and run `npm install` once.
4. Start the server with a double click on **`start_server.bat`**.

The serial port shows up as `COMx` in Device Manager.

### macOS

```bash
brew install node sox
git clone https://github.com/stailus/SI468X_Headless_WS.git
cd SI468X_Headless_WS
npm install
node server.js
```

macOS asks for permission to use the microphone the first time audio is captured; allow it for the terminal the server runs in.

---

## First start

1. Open `http://localhost:3000` on the same computer, or `http://<address-of-the-computer>:3000` from another device.
2. With no password set, you are taken to a page where you choose the setup password (at least 6 characters).
3. In **Setup**, choose the **serial port** of the receiver and the **audio device**, then save. The server tells you when a restart is needed.
4. Back on the main page, run a **DAB band scan** (or switch to FM and tune).

`config.json` is created at the first start and written by the Setup page. `config.example.json` lists every option with its default.

---

## Setup

`/setup` (gear icon → Setup) is protected by the password; a login lasts 4 hours.

| Card | What it sets |
|---|---|
| **Serial Port / HTTP Port** | Serial port of the receiver, HTTP port (default 3000), server name shown in the header |
| **Audio** | Capture device, sample rate, channels, default codec, MP3 and AAC bitrates, dual encoding |
| **Features** | DAB receiver, FM receiver, HD Radio, automatic EPG download, RadioDNS logos, HD maps, LEDs, antenna switch and antenna names, RDS region, seek thresholds, FM AGC threshold, stereo blend, high cut, HD analog to digital threshold, DAB soft mute and comfort noise |
| **UI Theme** | Default skin, colour theme and language for visitors |
| **Location** | Latitude and longitude of the receiver (for the FM transmitter lookup) |
| **Saved DAB Muxes** | Ensembles found by the scan; delete one, or reset its downloaded SPI data |
| **Debug** | Serial log, MOT slideshow debug, raw EPG files, HD Radio diagnostics |
| **Connected Clients** | Who is listening now: address, country, browser, codec |

Theme, language and default codec apply at once. Serial port, audio device, HTTP port and dual encoding need a restart of the server.

---

## Audio

The receiver's audio is captured once and encoded in real time.

| Codec | In the browser | Address |
|---|---|---|
| MP3 | 3LAS low-latency player | `ws://<server>/audio-ws?codec=mp3` |
| AAC | Media Source Extensions, fragmented MP4 | `ws://<server>/audio-ws?codec=aac` |
| MP3 or AAC | any external player (VLC, internet radio) | `http://<server>:3000/stream` or `/stream?codec=aac` |

- **Dual encoding** (recommended, on by default): MP3 and AAC are encoded at the same time by one FFmpeg process, and each browser gets the format that works best for it. With dual encoding off, only the default codec is produced.
- Bitrates are set per codec (defaults: MP3 320 kbit/s, AAC 128 kbit/s).
- The AAC player keeps about 400 ms of buffer and corrects drift by slightly changing the playback speed; the MP3 player has its own drift correction.

---

## Skins, colours and languages

- **Skins**: *Modern* (default) and *Classic*. A skin is one CSS file in `public/css/skins/`; how to write your own is described in [SKINS.md](SKINS.md).
- **Colour themes**: Cyan, Amber / Gold, CRT Yellow, Phosphor Green, Red / Crimson, Purple / Synthwave, Teal, Orange / HAM, Mint / FM-DX, Lime / Acid.
- **Languages**: English, Română, Deutsch, Español, Français, Italiano, Nederlands, Dansk, Norsk. Translations are JSON files in `public/lang/`; copy `_template.json` to add a language. It appears in Setup by itself.

Setup holds the defaults for all visitors; every visitor can choose their own from the settings panel on the page (saved in the browser).

---

## Tools

- **Continuous DAB scan** (`/setup/dabscan`): repeats a scan over a channel range until stopped. Waterfall, list of every ensemble seen (first and last time, count, best signal and CNR), CSV export. Meant for watching band openings. The page needs the setup password.

---

## Files and folders

| Path | Contents |
|---|---|
| `server.js`, `modules/` | The server |
| `public/` | The web page: `js/`, `css/` (with `skins/`), `lang/`, `images/` |
| `config.json` | Your settings (created at the first start; not part of the repository) |
| `config.example.json` | All options with their defaults |
| `data/` | Everything the server collects: scan results, EPG and logos, saved slideshow images, HD Radio logos and maps, Broadcast Websites, FM logos and the transmitter database |
| `server.log`, `serial.log` | Logs (`serial.log` only when switched on in Setup → Debug) |
| `install-service.sh` | Installs the systemd service (Linux) |
| `start_server.bat` | Starts the server (Windows) |
| `HISTORY.md` | Changes, version by version |
| `SKINS.md` | How to write a skin |

To move an installation to another machine, copy `config.json` and `data/`.

**Updating**

```bash
git pull
npm install
sudo systemctl restart si468x-ws      # or stop and start the server by hand
```

---

## Running behind a reverse proxy

The server speaks plain HTTP. For access from the internet, put it behind a reverse proxy with HTTPS (nginx, Caddy, Apache) that also passes WebSocket connections (`/data-ws`, `/audio-ws`, `/rds`).

The visitor's address is taken from `X-Forwarded-For` only when the request comes from a trusted proxy. By default these are the loopback and private address ranges; another list can be given in `server.trustProxy` in `config.json` (same format as Express `trust proxy`).

---

## Security notes

- **Set the setup password before the server can be reached from outside.** Until a password exists, the first visitor is asked to choose it.
- The password is stored as a salted hash (scrypt). Login attempts are limited.
- **Listening and tuning are open to every visitor**: anyone who can open the page can change the station, as on a shared radio. Only Setup and the continuous scan are protected. If that is not what you want, restrict access in the reverse proxy or the firewall.
- Text and files received over the air (station names, radiotext, EPG, logos, websites) are treated as untrusted: text is escaped before it is shown, and broadcast websites are displayed without scripts.
- The logs hold the addresses of visitors. Keep `server.log`, `config.json` and `data/` private.

---

## Troubleshooting

| Problem | Check |
|---|---|
| "Serial port not configured" in the log | Choose the port in Setup and restart |
| The port cannot be opened (Linux) | The user is in the `dialout` group; no other program holds the port |
| No sound | The right capture device is chosen in Setup; on Linux the user is in the `audio` group; on macOS `sox` is installed and microphone access is allowed |
| Sound in VLC but not in the browser | Press play on the page (browsers do not start audio by themselves); behind a proxy, WebSocket must be passed through |
| No HD Radio controls | They appear only with a Si4688 / Si4689 and with HD Radio switched on in Setup → Features |
| No station logos on DAB | They arrive with the SPI download, which takes a few minutes per ensemble; RadioDNS needs internet access |
| `npm install` fails or the server does not start | Node.js is older than 18 |

For a problem report, switch on **Setup → Debug → Serial log**, reproduce the problem and attach `serial.log` and `server.log`.

---

## History

All changes are listed in [HISTORY.md](HISTORY.md).

---

## License and credits

Copyright © 2026 Mihai Popa.

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License, version 3** (see [LICENSE](LICENSE)). It comes without any warranty.

The webserver is written for the Si468x-Headless receiver and uses the work of others:

| Part | From | License |
|---|---|---|
| RDS decoder (`modules/rds-native.js`) | ported from [RDSExpert](https://github.com/LucasGallone/RDSExpert) by Lucas Gallone | GPL-3.0 |
| MP3 player (`public/js/player/3las.*.js`) | [3LAS](https://github.com/JoJoBond/3LAS) by JoJoBond | GPL-2.0 |
| EPG / SPI parser (`modules/epg-parser.js`) | based on parts of [AbracaDABra](https://github.com/KejPi/AbracaDABra) by Petr Kopecký | MIT |
| Fonts | Titillium Web (Accademia di Belle Arti di Urbino), Roboto Mono (The Roboto Mono Project Authors) | SIL OFL 1.1, Apache 2.0 |

Thanks to the contributors and testers who helped with dual MP3 / AAC encoding and with audio capture on macOS.
