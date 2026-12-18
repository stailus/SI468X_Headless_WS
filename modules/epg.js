'use strict'

const fs   = require('fs')
const path = require('path')
const { DOMParser } = require('@xmldom/xmldom')

const { state } = require('./state')
const { info } = require('./logger')

const EPG_DIR = path.resolve('./data/epg')

// local day of the server as YYYYMMDD (off = days from today)
function dayStr(off = 0) {
    const d = new Date(); d.setDate(d.getDate() + off)
    const p2 = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`
}

// Programme files of the days gone by are deleted: nobody looks at what has been on.
// Yesterday's stay one more day (a programme can run past midnight); the page does not list them.
function purgeOldEpg() {
    try {
        if (!fs.existsSync(EPG_DIR)) return
        const keep = dayStr(-1)
        let n = 0
        for (const f of fs.readdirSync(EPG_DIR)) {
            if (!/^\d{8}_.*_PI\.xml$/.test(f) || f.slice(0, 8) >= keep) continue
            try { fs.unlinkSync(path.join(EPG_DIR, f)); n++ } catch (e) {}
        }
        if (n) info(`EPG: ${n} programme files of past days deleted`)
    } catch (e) {}
}

// ── Parse un fisier XML EPG → array de programe ──────────────────────────────
function parseEpgXml(xmlStr) {
    const doc = new DOMParser().parseFromString(xmlStr, 'text/xml')
    const programmes = []

    const progNodes = doc.getElementsByTagName('programme')
    for (let i = 0; i < progNodes.length; i++) {
        const p   = progNodes[i]
        const loc = p.getElementsByTagName('time')[0]
        if (!loc) continue

        const timeStr = loc.getAttribute('time')
        const durStr  = loc.getAttribute('duration')
        if (!timeStr) continue

        const startTime = new Date(timeStr)
        const durationSec = parseDuration(durStr)

        const mediumName = getText(p.getElementsByTagName('mediumName')[0])
        const longName   = getText(p.getElementsByTagName('longName')[0])
        const shortDesc  = getText(p.getElementsByTagName('shortDescription')[0])

        programmes.push({
            id:          p.getAttribute('shortId') || p.getAttribute('id'),
            name:        mediumName || longName || '?',
            longName:    longName || mediumName,
            shortDesc,
            startTime:   startTime.toISOString(),
            durationSec,
            endTime:     new Date(startTime.getTime() + durationSec * 1000).toISOString(),
        })
    }

    return programmes
}

function getText(el) {
    if (!el) return null
    const cd = el.getElementsByTagName('![CDATA[')
    const t = el.textContent || ''
    return t.trim() || null
}

function parseDuration(str) {
    if (!str) return 0
    // PT1H30M0S
    const m = str.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/)
    if (!m) return 0
    return (parseInt(m[1]||0)*3600) + (parseInt(m[2]||0)*60) + parseInt(m[3]||0)
}

// ── Endpoint GET /api/epg ────────────────────────────────────────────────────
function registerEpg(app) {
    purgeOldEpg()
    setInterval(purgeOldEpg, 60 * 60 * 1000).unref()

    app.get('/api/epg', (req, res) => {
        const eid = (req.query.ensemble || state.ensemble || '').toLowerCase().replace(/[^a-f0-9]/g, '')
        const dateStr = req.query.date // YYYYMMDD optional

        if (!eid) return res.json({ error: 'no ensemble', services: [] })

        if (!fs.existsSync(EPG_DIR)) {
            return res.json({ error: 'epg dir not found', services: [] })
        }

        const files = fs.readdirSync(EPG_DIR).filter(f => f.endsWith('_PI.xml'))

        // Filtreaza fisierele pentru EID-ul curent si data (azi daca nu e specificata)
        // ziua locala a serverului (fisierele sunt pe ziua locala a postului); cu UTC, dupa miezul
        // noptii inca se lua ziua de ieri pana la 01:00 / 02:00
        const d = new Date(), p2 = n => String(n).padStart(2, '0')
        const today = dateStr || `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`

        const matched = files.filter(f => {
            const parts = f.split('_')
            // Format: YYYYMMDD_ecc+eid+sid_scids_PI.xml
            // EID-ul e inclus in parts[1], ex: de010ec sau e010ec
            return parts[0] === today && parts[1] && parts[1].includes(eid)
        })
        info(`EPG: mux ${eid.toUpperCase()}, day ${today} — ${matched.length} programme files (of ${files.length} saved)`)

        const services = {}

        for (const file of matched) {
            try {
                const xml = fs.readFileSync(path.join(EPG_DIR, file), 'utf8')
                const doc = new DOMParser().parseFromString(xml, 'text/xml')

                // Extrage serviceScope id (bearer)
                const scope  = doc.getElementsByTagName('serviceScope')[0]
                const bearer = scope ? scope.getAttribute('id') : null
                if (!bearer) continue

                // Extrage SID din bearer: dab:de0.10ec.d391.0 → D391
                const sidMatch = bearer.match(/dab:[^.]+\.[^.]+\.([^.]+)\./i)
                const sid = sidMatch ? sidMatch[1].toUpperCase() : bearer

                const programmes = parseEpgXml(xml)

                services[sid] = {
                    bearer,
                    sid,
                    programmes,
                }
            } catch(e) {
                console.error('[EPG] Error parsing', file, e.message)
            }
        }

        // Fisierul unei zile nu incepe la miezul noptii, ci la granita de zi a postului (ex. 06:00):
        // emisiunile incepute inainte de ea stau in fisierul zilei dinainte. Fara ele, dimineata apar
        // goluri la posturile a caror emisiune a inceput mai devreme. Din fisierele zilei dinainte se
        // iau deci, pentru fiecare serviciu, emisiunile care se intind peste inceputul grilei si
        // incep inaintea primei emisiuni a zilei (nimic in plus in stanga grilei, nimic dublat).
        try {
            const starts = Object.values(services).flatMap(s => s.programmes.map(p => new Date(p.startTime).getTime()))
            if (starts.length) {
                const gridStart = Math.min(...starts)
                const dd = new Date(Number(today.slice(0, 4)), Number(today.slice(4, 6)) - 1, Number(today.slice(6, 8)) - 1)
                const prev = `${dd.getFullYear()}${p2(dd.getMonth() + 1)}${p2(dd.getDate())}`
                for (const file of files) {
                    const parts = file.split('_')
                    if (parts[0] !== prev || !parts[1] || !parts[1].includes(eid)) continue
                    const xml = fs.readFileSync(path.join(EPG_DIR, file), 'utf8')
                    const m = xml.match(/<serviceScope[^>]*\bid="dab:[^."]+\.[^."]+\.([^."]+)\./i)
                    const svc = m && services[m[1].toUpperCase()]
                    if (!svc || !svc.programmes.length) continue
                    const first = Math.min(...svc.programmes.map(p => new Date(p.startTime).getTime()))
                    for (const p of parseEpgXml(xml)) {
                        const ps = new Date(p.startTime).getTime(), pe = new Date(p.endTime).getTime()
                        if (pe > gridStart && ps < first) svc.programmes.push(p)
                    }
                }
            }
        } catch (e) { console.error('[EPG] previous day:', e.message) }

        // Ordoneaza serviciile dupa SID
        const sortedServices = Object.values(services).sort((a, b) =>
            a.sid.localeCompare(b.sid)
        )

        // Sorteaza programele dupa startTime
        sortedServices.forEach(svc => {
            svc.programmes.sort((a, b) => new Date(a.startTime) - new Date(b.startTime))
        })

        // Adauga names din servicesMap (SID hex -> name) populat din $I=
        sortedServices.forEach(svc => {
            const name = (state.servicesMap || {})[svc.sid.toUpperCase()]
            svc.name = name || svc.sid
        })

        res.json({
            ensemble: state.ensemble,
            ensembleName: state.ensembleName,
            date: today,
			serverTime: new Date().toISOString(),
            services: sortedServices,
        })
    })

    // Lista de date disponibile pentru EPG
    app.get('/api/epg/dates', (req, res) => {
        if (!fs.existsSync(EPG_DIR)) return res.json([])
        const eid = (state.ensemble || '').toLowerCase()
        const files = fs.readdirSync(EPG_DIR).filter(f =>
            f.endsWith('_PI.xml') && eid && f.includes(eid)
        )
        const today = dayStr()
        const dates = [...new Set(files.map(f => f.split('_')[0]))].filter(d => d >= today).sort()   // not the days gone by
        res.json(dates)
    })
}

// Exista program EPG (XML) pentru ensemble-ul dat, de azi sau din zilele urmatoare?
// Butonul EPG din pagina apare doar atunci (un mux poate avea serviciu de date doar cu logo-uri).
function hasEpgData(ensemble) {
    const eid = String(ensemble || '').toLowerCase().replace(/[^a-f0-9]/g, '')
    if (!eid || !fs.existsSync(EPG_DIR)) return false
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '')
    try {
        return fs.readdirSync(EPG_DIR).some(f => {
            if (!f.endsWith('_PI.xml')) return false
            const parts = f.split('_')
            return parts[0] >= today && parts[1] && parts[1].includes(eid)
        })
    } catch (e) { return false }
}

module.exports = { registerEpg, hasEpgData }