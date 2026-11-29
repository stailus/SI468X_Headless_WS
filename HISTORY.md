# Si468X Webserver — History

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
