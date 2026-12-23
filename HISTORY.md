# Si468X Webserver — History

## Unreleased

### New
- FM band scan with the Si468x board in 50 kHz steps (411 points instead of 206): a finer graph, the same stations. The count of stations and the frequencies written on the highest peaks take a flat or two-humped top as one station, on the 100 kHz raster.
- FM, station not identified (no PI): the pointer on the PI field opens the same map pop-up, with the transmitters of the fmdx list on that frequency within 200 km of the receiver, the most likely first (station, location, PI, power, distance).
- Tune password (Setup → Tune password): a second password, for people who may control the receiver while it is locked. Logging in with it in the Settings panel of the main page gives an operator session, which passes the control lock and nothing else: it does not open Setup, is not an admin for the plugins and cannot turn the lock off.
- Control lock: a logged-in admin can lock the receiver from the Settings panel of the main page (Admin box). While it is on, visitors listen and see everything but cannot change the reception (mode, channel, frequency, service, HD program, seek, scan, antenna, EPG download); a padlock shows in the header. It stays on, also over a restart, until an admin turns it off. Plugins: `api.tuner.locked()`.
- Signal strength graph: the vertical scale follows what is in the window (whole reference lines, at least 3 steps, held in place while the signal fits) with the values written on the left; new readings come in from the right and the line goes on at another station (the step shows; the scale follows once the old level has left the window), instead of a fixed 0 to 80 dBµV on which a change of 1 dB could not be seen.
- Plugins: `api.tuner.scan()` gives a plugin what the last DAB scan found (multiplexes and their services).
- Board watchdog: a board that still sends data but no longer takes commands is noticed within a few minutes (a warning in the log says since when) and is asked to restart; needs firmware from 15/12/2026 on, with older firmware the warning says to unplug the board.
- The serial port is opened again by itself after it closes (board restarted, USB cable pulled and put back) or when the board was not there at start; before, the server had to be restarted.

### Changed
- EPG: the days gone by are no longer listed in the EPG window, and their programme files are deleted from `data/epg` (at start and every hour; yesterday's are kept one more day).

### Fixed
- FM band scan: a scan whose result never comes (receiver unplugged, port closed) no longer leaves the server and the pages on 'scanning' until a restart.
- Control lock: a command refused to a visitor no longer leaves the page showing what it did not do (Scan stuck on "Scanning…", the seek button lit, another frequency shown, an emptied station list). While locked, a visitor's Scan, seek, tuning and DAB scan buttons do nothing but show the notice; for anything else the server sends the full state again after a refusal.
- FM: changing the antenna clears the RDS data (PI, PS, RadioText, AF…), as a change of frequency does. Before, the data of the station heard on the other antenna stayed on the page.
- Modern skin, DAB channel list: the list opened some way below the channel box (at the bottom edge of the panel), as if torn off it. It now opens right under the box.
- Header buttons (padlock, plugins, settings) are now alike: 32 px squares with the same frame and an 18 px icon; the gear no longer turns on hover. The buttons of the Admin box in Settings are icons of one size.
- Signal strength graph: after a page reload on DAB the line began with a dip. The state sent at connection carries the last FM level too, and it went into the graph as a point of its own. Only the level of the current mode goes in now.
- Log messages of the FM logo lookup were in Romanian; they are in English now, like the rest of the log.
- EPG: for the current day a station sends only what is still to come, and saving that over the full day received a day or two before wiped the morning from the guide. The programmes that begin before the first one of the new file are now kept from the file already saved.
- FM band graph (skins with an automatic scale): tuned to a strong station, the whole graph pulsed up and down with that station's level whenever it moved by more than 3 dB. The top of the scale now sits on 5 dB steps, goes up at once and comes down only after 30 s.
- FM logos: reading the transmitter list (after every start, at the first logo) kept the whole server still for 2-3 s on a slow machine: sound, pages and Bluetooth stopped. The list is now read in small pieces, and downloaded and prepared in a separate thread (`modules/fmlogo-db.js`).
- Plugins: after a plugin was updated the page could go on using its old `client.js` for hours when the server is behind a proxy that keeps `.js` files (Cloudflare); the address now carries the version and the time of the file.
- EPG window: the day buttons were round or oval depending on how their text wrapped; they are all the same now (weekday above the day), share the row evenly and scroll when there are many days. The window also keeps its size while the programme loads (it opened small and then jumped).
- DAB → FM: the PS and radiotext of the station heard last time on FM showed for a moment, until the tune; they are cleared at the switch.

## 2.4.0 — 15/12/2026

### New
- Antenna by mode (Setup, under Antenna switch): DAB on one antenna of the board's antenna switch, FM / HD Radio on the other. The server switches the antenna with the mode and the antenna selector of the main page is hidden.
- An example plugin comes with the webserver (`plugins/demo/`): for everyone, shows what is tuned; off until switched on in Setup. A plugin can ask to start switched off (`"enabled": false` in its `plugin.json`).
- Plugin bar in the main page: one button next to the gear opens a side panel with a tile for each plugin (icon, name, a line of state); a click opens the plugin's panel there, wider, or in a window, as its `plugin.json` asks. A plugin is for everyone or for the admin only (`access`); visitors see the first kind, the admin both.
- Admin login in the settings panel of the main page (the Setup password), without opening Setup: what is for the admin, such as the buttons of plugins, shows at once; log out from the same place.
- Setup shows a "Loading…" screen until the saved settings are in the page.
- Plugins: a folder in `plugins/` adds to the webserver without changing it (a button with a panel in the page, a device the server drives). Setup has a Plugins card with on / off and the settings each plugin declares in its `plugin.json`. A plugin gets what is tuned, can send the commands a page sends, can read the decoded sound and keeps its files in `data/plugins/`; it installs nothing. For plugin authors: `plugins/README.md`.

### Fixed
- Logging in (Setup or the admin box) no longer stops the server for a moment while the password is checked; on a slow board the sound sent to a Bluetooth speaker broke for that long.
- Sound in the page after a restart of the server: the player tried to reconnect only once, one second after the sound stopped, which is before the server is back; the page then stayed silent with Play on until a reload. It now keeps trying every 2 s while Play is on.
- Setup page: it used the default colour (cyan) unless the browser had chosen a colour theme of its own; now it takes the server's theme (Setup → UI Theme), as the main page does.
- FM band scan graph: with the automatic scale, the whole graph moved up and down when the station tuned was the strongest in the band (its point follows the live signal and set the top of the scale). The top is now held unless the maximum rises or drops by more than 3 dB.

### Changed
- Setup → Debug: with the serial log off, the other debug options (MOT slideshow debug, raw EPG, HD Radio diagnostic) are shown dimmed and cannot be changed. With DAB off, the DAB debug options keep their place, dimmed, so the HD Radio ones no longer move.

## 2.3.0 — 09/12/2026

### Security
- A malformed message on the data WebSocket (`null`) stopped the server; so did a command (LEDs, antenna, scan, de-emphasis, enable) sent while no serial port is configured. Any visitor could send one. Messages are checked now and an error in a command is logged, not fatal.
- RadioDNS: redirects are followed one by one and each address is checked, so a redirect cannot lead the server to a private address.
- FM logos (SVG, downloaded): served with a policy that runs no script if the file is opened directly.
- /stream: the ICY name is the server name from Setup (a fixed name was sent).

### Removed
- Antenna calibration page (`/setup/antcal`) and its raw command route: a board development tool, not needed for normal use.

### New
- README rewritten, with screenshots.
- Journaline as a data service of its own on the ensemble (packet mode, user application 0x44A, e.g. hr journaline on 7B, next to hr EPG and hr TPEG in one sub-channel): a JML row in the Ensemble card, under SPI and WEB, with its name and the pages received; a click opens it. Journaline in a station's X-PAD (Dlf) keeps its chip by the station's. The service is started automatically on the ensemble (`EPGSTART=<index>`, the firmware sends its packets as `$JML=` lines with the service's SId, as for X-PAD); the firmware keeps one data service at a time, so the order is SPI, then BWS, then Journaline, which stays on while the ensemble is tuned and is paused while SPI / BWS download.

### Changed
- HD Radio, "Service mode": the NRSC-5 primary service mode is said in words too, "MP3 (extended hybrid) · P1", after the current standard (NRSC-5-E, SY_IDD_1011s rev. H, tables 4-1 and 6-2): MP1 hybrid; MP2, MP3, MP11, MP1X, MP1XOV extended hybrid; MP5, MP6, MP6OV extended hybrid or all digital. "MP3" alone read as the audio format.
- HD Radio: a logo or cover (square) no longer has dark bands at its sides in the 4:3 box: a blurred copy of the image fills them. FM logos are as before.
- More info, HD Radio: "Program types" lists only the programs that have a genre, "-" when none has (with nrsc5 a station sending no genre showed "HD1 name:" rows with nothing after; the Si468x board showed "-").
- Player: the speaker by the volume slider is larger and in the theme colour; muted, it is red and struck through (the FM one stayed unchanged before).
- Setup: the debug options have a card of their own, below Features. "Serial log" is always there (it no longer needs the DAB receiver on); "MOT slideshow debug" and "Save raw EPG" show with the DAB receiver on, "HD Radio diagnostic" with FM and HD Radio on.
- More info → HD Radio: the program types list sits under its label, on the full width of the window (long program names no longer wrap).
- Ensemble card: the SPI / WEB / JML chips are one width, text centred (Modern 40 px, Classic 52 px).

### Fixed
- HD Radio: a title or artist holding ";" was cut there ("DUELO; LOS INVASORES DE NUEVO LEON" showed as "DUELO"): the `$T=` line is split only before its field names.
- SPI / BWS download: the three carousel periods after which an incomplete download stops are counted from the carousel directory, not from the start, and it goes on while new objects or segments still come (a whole period without anything new ends it). With receivers that lose packets the directory came late and the download stopped at 98-99/100.
- FM: the favourite star stands before the station name, so it stays in place (after the name it moved with every word of stations that scroll text through the PS).
- install-service.sh: the service gets the newest Node.js the user has (and refuses one older than 18, which express 5 needs). It took the first one found: on Raspbian Buster the old Node 10 from apt in /usr/bin instead of the newer one the user's shell runs, and the service failed at start (`SyntaxError: Unexpected token .`).
- EPG window: the "now" line is drawn where the programmes are (it was placed outside the scrolling grid, so it was never where one looked), with the browser's time in the hours row above it, moved every 30 s. The hours row itself had no height (empty); it now shows and follows the grid when it scrolls sideways, at the grid's full width.

## 2.2.0 — 04/12/2026

### New
- Setup → Debug: "Serial log (serial.log)" switch, off by default (before it was always on and grew without limit). When on, every receiver line is written as it arrives; above 20 MB the file moves to serial.log.old. Applies immediately, no restart.
- DAB announcements: the ensemble map shows which announcement types each service supports (FIG 0/18, e.g. Road traffic flash), and an ANNO chip next to SLS/DLS appears while an announcement is running on the current ensemble (FIG 0/19; tooltip: type and station). Needs the matching firmware.
- Ensemble map: service linking (FIG 0/6, e.g. the same programme on DAB or FM with its PI), frequency information (FIG 0/21) and other ensembles carrying the service (FIG 0/24), as received from the chip; they fill in over a few minutes since these FIGs repeat slowly. Needs the matching firmware.
- Settings side panel on the main page (gear icon, like FM-DX): skin, color and language per browser ("Server default" follows Setup), link to Setup and the version. Replaces the palette button.
- DAB: the last slideshow image of each service is kept and shown, marked "Saved" with the time it was received, when you return to a station that has no SPI/RadioDNS logo and no live SLS yet. Images stay in RAM and are written to `data/slides` only when leaving the service, every 30 minutes and at shutdown (SD card friendly).
- DAB: programme type, language, announcement support, service linking, other ensembles and frequency information are kept per ensemble (EId) and shown in the ensemble map, marked "cache" with the time, as soon as you return to an ensemble, until they arrive live (these FIGs can take minutes). Kept in RAM and written to `data/figcache.json` only when leaving the ensemble, every 30 minutes and at shutdown.
- DAB announcements: the ensemble map shows the announcement cluster(s) of each service next to its announcement types, and the ANNO chip tooltip gives the cluster of each running announcement and whether it is on the programme you listen to ("this programme") or on another one of its cluster ("your cluster"). Needs the matching firmware (6th field of `$SVX=`).
- Ensemble map, service linking: the FM PI equal to the service's own SId is shown again (e.g. FM D911 hard on BAYERN 1 Schw; only the set's key, the first ID, is left out), DAB SIds of the current ensemble carry the station name ("DAB D711 (BAYERN 1 Main)"), and the sets of other services that contain this one are listed ("also in the set of BAYERN 1 Main soft LSN 193").
- DAB+: for HE-AAC services the "Sample Rate" cell of the service info grid becomes "Codec": HE-AAC or HE-AAC v2, the output rate and the AAC core rate, e.g. "HE-AAC · 48 kHz (AAC 24 kHz + SBR)"; without SBR it shows "AAC-LC · 48 kHz" (DAB+) or "MP2 · 48 kHz" (DAB), from the component's ASCTy. The ensemble map names ASCTy 0x3F "DAB+, MPEG-4 AAC" (it covers AAC-LC, HE-AAC and HE-AAC v2). Needs the matching firmware (`SBRPS=` in `$I=`).

### Changed
- DAB saved slideshow: a service without a saved image on the current ensemble uses the newest one of the same SId saved on another ensemble of the same country (the same station on several regional muxes).
- FM: the generated station image (no logo / cover) is 4:3 and fills the image frame; the frequency is no longer shown twice.
- FM frequency field: numeric keypad on phones; on touch screens the frequency is also tuned when the keyboard is closed (the iPhone keypad has no Enter key).
- FM: signal header like DAB (value next to the title); the HD level bar, renamed "HD presence", moved from the RDS / HD grids to the right of the signal header (on phones on its own line below the title).
- Phone layout (Modern, DAB, up to 760 px), like an app: four tabs at the bottom (Player, Services, Signal, Ensemble), each showing only its cards. Player: only the player (slideshow and loudness centred, Service info folds). Signal: one-line channel bar (◀ 10B 211.648 MHz ▶, tap the channel for the list), the signal line (dBuV, lock), graph, CNR / SNR / Quality / FIC and band scan. On the other tabs a mini player above the tabs: image, station, DLS, previous / play-pause / next service of the ensemble. FM has three tabs: Player, Stations (frequency, favorites, AF list) and Signal (graph, RDS / SNR, FM band scan); ⏮ ⏭ in the mini player seek. The chosen tab is remembered in the browser, separately for DAB and FM. Desktop and Classic unchanged.
- Modern (desktop, DAB): larger slideshow image (248×186, 4:3), reaching down to the DLS box.
- Modern (desktop): rounded-square play button, top-aligned with the station name; DAB+ / DAB shown as a filled chip, same size as SLS / DLS.
- FM: no "FM Radio" label above the station name (like DAB). Modern, DAB: the short name line under the station name is no longer shown (short name in the name's tooltip, SID in the info grid). In Modern the play button spans from the top of the name to the bottom of the chips row, on DAB and FM.
- Player (DAB and FM): shorter volume slider; the loudness meter moved from under the text box to the volume row, after REC (on narrow layouts it goes to the line below).
- The enlarged slideshow image follows new SLS images while it is open; Esc closes it.
- DAB: "Now / Next" from the EPG (SPI) under the station name, when the ensemble's programme information has been downloaded; click opens the EPG. Its line is always reserved, so the player does not change height when the EPG appears.
- DAB top row reorganised: the Ensemble card shows only the ensemble: name, country, EId, ECC, number of services (audio / data), a capacity bar with one segment per sub-channel (click opens the ensemble map; replaces the "Ensemble map" button) and the ensemble's data services, SPI and WEB, with their download status (moved from the station chips; they belong to the ensemble, not to the service; always shown, grey when the ensemble has none, so the card does not jump). Signal graph header: the dBuV value next to the title, the lock indicator on the right. Modern skin (desktop): CNR / SNR / Quality / FIC errors under the signal graph in the same card; the channel is shown large between the arrows, MHz below, and a click on it opens the channel list (no repeated "12D — 229.072 MHz" selector). The "Now Playing" label is no longer shown on DAB. Modern: the signal value uses the same font and size as the panel title; "Locked" is styled like the other titles. Classic: Signal Status is its own panel under Ensemble.
- State files `fm-bandscan.json`, `dab-bandscan.json` and `epg-grab-log.json` moved from the project root to `data/` (moved automatically at the first start). `config.json` stays in the root.

### Fixed
- Modern: letters with descenders (g, p, y) in the station name overlapped the chips below.
- HD Radio program buttons flickered under the mouse and sometimes ignored clicks: they were rebuilt on every HD status update; now only when something changes.
- HD Radio program buttons (1, 2, 3...) were stretched on phones; now square, the same height as MAP (Modern).
- SPI logos: a logo is kept only if the image really has the declared size; a wrong match between the MOT directory and the carousel objects could save another station's logo (e.g. Antenne NÖ 128×128 as the 320×240 logo of Radio MediaMarkt). Logo files already saved with the wrong size are skipped when shown as the station image.
- Skin CSS (css/skins/*.css) was cached by browsers (Safari) after updates: its version now changes with each release.
- Phone: with the EPG button visible the header buttons went past the right edge and the page scrolled sideways.
- EPG (SPI) times were written with a fixed +02:00 offset instead of the station's own (LTO): German programmes in winter showed one hour early, and stations without LTO two hours off. Already saved EPG files keep the wrong times until downloaded again (Setup → SPI reset). "Today" in the EPG is now the server's local day, not the UTC day.
- Startup log: "config.json created" line now has the timestamp; no duplicated [INFO] on "Server running".

## 2.1.0 — 29/11/2026

### New
- **Recording**: REC button next to the volume (DAB and FM) saves the live stream to the listener's device, as received (MP3 or AAC, no re-encoding). With dual encoding the format can be chosen. A new file starts automatically on a station, mode or HD program change. File names: `DAB_<channel>_<station>_<bitrate>k_<date>`, `FM_<freq>_<PS>_<date>`, `FM_<freq>_HD<n>_<callsign>_<date>`.
- **Loudness meter (EBU R128 / ITU-R BS.1770)** computed on the server from the raw PCM of the receiver (not from the decoded MP3/AAC): momentary bar, integrated (with marker), short-term and sample peak; reset on station change.
- **Continuous DAB scan** (`/setup/dabscan`): repeats a full scan over a channel range until stopped; waterfall, list of every ensemble seen (first/last seen, count, max signal and CNR), CSV export, configurable lock wait and pause, optional antenna A/B alternation per sweep, overlay with a link on the main page while it runs.
- Setup: **DAB soft mute and comfort noise** on weak signal (DAB_ACF_ENABLE); DAB reception restarts briefly to apply them.
- Setup: **FM AGC threshold**, **stereo blend** and **high cut** offsets, **HD analog-to-digital** threshold.
- FM audio badge shows the real stereo blend (Stereo / Stereo n% / Mono weak signal / Mono).
- `logos.json?size=128`: best logo per SID for the Android app.
- Antcal page shows the AGC registers (AGCRAW).

### Changed
- Setup: DAB options grouped under DAB receiver with a full-width Band scan button; debug options separated.
- Setup login returns to the requested setup page.
- Antcal and DAB scan pages use the selected UI theme colours.
- The selected antenna is kept after restart.
- HD Radio logo hidden when HD Radio is not available or disabled; HD LEVEL shown in the RDS grid only when HD is likely (always in the RBDS region).
- Services list: on page load only the active service's mux is open and scrolled into view.
- Main page fully translated in all languages (technical terms such as PI, TP, TA, SNR stay untranslated).

### Fixed
- Ensemble ECC cleared on mux change: RadioDNS, SPI logos and EPG no longer use the previous mux's country.
- Texts rendered before the UI language was loaded stayed in English.
- Layout shift on load (web fonts, scrollbar space).
- SPI download: new segments count as progress (slow carousels no longer stop after 5 minutes).
- SPI logos: file names without "d" before the SID are accepted (e.g. `e2_efea_128x128_2.png`).
- Volume slider could push the REC button out of the panel (Classic skin).

## 2.0.0 — 25/11/2026
Last version on `main`. Changes recorded from 23/11/2026 (earlier history not recorded):
- Journaline (ETSI TS 102 979) news from X-PAD, JML chip and news window.
- BWS (Broadcast Website, TS 101 498): automatic MOT carousel download, served under `/bws`; WEB chip.
- Ensemble capacity map (CU per sub-channel), audio type (DAB+ / DAB MP2), expandable service details.
- Automatic SPI/EPG download in background with SPI chip; incremental download, resume per mux, adaptive time limit; SPI from X-PAD; PNG and JPEG logos; service list icons.
- RadioDNS logos for stations without an SPI logo; initials icons for services without any logo.
- Secondary service components shown under their parent service.
- FIC error rate with 30 s history; sub-channel size (CU) in service info.
- Service selection and highlighting by SID; last DAB service restored by SID/name after FM->DAB.
- Skins renamed: Neon -> Classic, Clean -> Modern (default); `config.example.json` with all options.
- Signal bars: CNR/SNR scales include negative values, coloured by zone.
- Repair of double-encoded UTF-8 (mojibake) in serial text.
