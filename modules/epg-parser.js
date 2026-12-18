'use strict';

/**
 * DAB+ SPI EPG Binary Parser v2
 * Converts raw MSC Data Group packets → XML files (one per service per day)
 * Based on AbracaDABra spiapp.cpp / dabtables.cpp
 *
 * Usage:
 *   const { parseEpgPackets } = require('./epg-parser');
 *   const xmlFiles = parseEpgPackets(buffer);
 *   // xmlFiles = [ { filename, xml }, ... ]
 */

// ── MSC Data Group header parser ───────────────────────────────────────────
function parseMscHeader(pkt) {
    let pos = 0;
    const b0 = pkt[pos++];
    const extensionFlag  = (b0 >> 7) & 1;
    const segmentFlag    = (b0 >> 5) & 1;
    const userAccessFlag = (b0 >> 4) & 1;
    pos++; // continuity/repetition byte
    if (extensionFlag) pos += 2;
    let segNum = 0, lastSeg = true;   // fara segmentare = un singur segment
    if (segmentFlag) {
        lastSeg = (pkt[pos] & 0x80) !== 0;
        segNum = ((pkt[pos] & 0x7F) << 8) | pkt[pos + 1];
        pos += 2;
    }
    let transportId = null;
    if (userAccessFlag) {
        const ua0 = pkt[pos++];
        const tidFlag = (ua0 >> 4) & 1;
        const lenInd  = ua0 & 0x0F;
        if (tidFlag) { transportId = (pkt[pos] << 8) | pkt[pos + 1]; pos += 2; }
        pos += lenInd - (tidFlag ? 2 : 0);
    }
    return { segNum, lastSeg, transportId, payloadStart: pos };
}

// ── Segment assembly ────────────────────────────────────────────────────────
function assembleObjects(buffer) {
    // Format: segNum(2B LE) + numSegs(2B LE) + pktLen(2B LE) + payload(MSC Data Group)
    // Separam type 4 (MOT body) si type 6 (MOT directory)
    const bodySegs = new Map();
    const dirSegs  = new Map();
    const bodyLast = new Map();   // TID -> numarul ultimului segment (flag "last")
    let pos = 0;
    while (pos + 6 <= buffer.length) {
        const pktLen = buffer.readUInt16LE(pos + 4);
        pos += 6;
        if (pktLen === 0 || pos + pktLen > buffer.length) break;
        const pkt = buffer.slice(pos, pos + pktLen);
        pos += pktLen;
        const h = parseMscHeader(pkt);
        if (h.transportId === null) continue;
        const dgType = pkt[0] & 0x0F;
        const afterHdr = pkt.slice(h.payloadStart);
        const segSize = ((afterHdr[0] & 0x1F) << 8) | afterHdr[1];
        const payload = afterHdr.slice(2, 2 + segSize);
        if (dgType === 6) {
            if (!dirSegs.has(h.transportId)) dirSegs.set(h.transportId, new Map());
            dirSegs.get(h.transportId).set(h.segNum, payload);
        } else {
            if (!bodySegs.has(h.transportId)) bodySegs.set(h.transportId, new Map());
            bodySegs.get(h.transportId).set(h.segNum, payload);
            if (h.lastSeg) bodyLast.set(h.transportId, h.segNum);
        }
    }
    // obiecte complete: toate segmentele de la 0 la ultimul (altfel un PNG ar iesi taiat)
    const complete = new Set();
    for (const [tid, segs] of bodySegs) {
        const last = bodyLast.get(tid);
        if (last === undefined) continue;
        let ok = true;
        for (let i = 0; i <= last; i++) if (!segs.has(i)) { ok = false; break; }
        if (ok) complete.add(tid);
    }
    function assemble(segsMap) {
        const objects = new Map();
        for (const [tid, segs] of segsMap) {
            const parts = [...segs].sort((a, b) => a[0] - b[0]).map(([, p]) => p);
            objects.set(tid, Buffer.concat(parts));
        }
        return objects;
    }
    return { objects: assemble(bodySegs), directory: assemble(dirSegs), complete };
}

// ── SPI length decoder ──────────────────────────────────────────────────────
function spiLen(buf, pos) {
    if (pos >= buf.length) return [0, 1];
    const l = buf[pos];
    if (l < 0xFE) return [l, 1];
    if (l === 0xFE && pos + 2 < buf.length) return [(buf[pos+1] << 8) | buf[pos+2], 3];
    if (pos + 3 < buf.length) return [(buf[pos+1] << 16) | (buf[pos+2] << 8) | buf[pos+3], 4];
    return [0, 1];
}

// ── MJD → Date (AbracaDABra dabtables.cpp) ─────────────────────────────────
function mjdToDate(mjd) {
    const J=mjd+2400001, j=J+32044, g=Math.floor(j/146097), dg=j%146097;
    const c=Math.floor((Math.floor(dg/36524)+1)*3/4), dc=dg-c*36524;
    const b=Math.floor(dc/1461), db=dc%1461;
    const a=Math.floor((Math.floor(db/365)+1)*3/4), da=db-a*365;
    const y=g*400+c*100+b*4+a, m=Math.floor((da*5+308)/153)-2;
    const d=da-Math.floor((m+4)*153/5)+122;
    return { Y: y-4800+Math.floor((m+2)/12), M: ((m+2)%12)+1, D: d+1 };
}

// ── Timestamp decoder (AbracaDABra getTime + dabTimeToUTC) ──────────────────
function decodeTime(buf, pos) {
    if (pos + 3 >= buf.length) return null;
    const b0=buf[pos], b1=buf[pos+1], b2=buf[pos+2], b3=buf[pos+3];
    const dhm = ((b0<<24)|(b1<<16)|(b2<<8)|b3) >>> 0;
    const mjd=(dhm>>14)&0x01FFFF, hours=(dhm>>6)&0x1F, minutes=dhm&0x3F;
    let secMsec=0, p=pos+4, ltoMinutes=0;
    if (dhm&(1<<11)) { if (p+1<buf.length) secMsec=buf[p]<<8; p+=2; }
    if (dhm&(1<<12)) {
        if (p<buf.length) {
            let lto=buf[p]&0x1F;
            if (buf[p]&(1<<5)) lto=-lto;
            ltoMinutes=lto*30;
        }
    }
    try {
        const sec=secMsec>>10;
        const {Y,M,D}=mjdToDate(mjd);
        // ora locala a postului (UTC + LTO) in campurile UTC ale Date; .lto = offsetul in minute,
        // ca sa scriem in XML offsetul real (nu +02:00 fix)
        const dt=new Date(Date.UTC(Y,M-1,D,hours,minutes,sec) + ltoMinutes*60000);
        dt.lto=ltoMinutes;
        return dt;
    } catch(e) { return null; }
}

// ── Bearer URI (AbracaDABra getBearerURI) ───────────────────────────────────
function decodeBearerURI(buf, pos, len) {
    if (len < 3) return null;
    const longSId=buf[pos]&0x10, scids=buf[pos]&0x0F; pos++;
    const haveEid=buf[pos]&0x40;
    let ecc=0, eid=0;
    if (haveEid) {
        if (len<6) return null;
        ecc=buf[pos++]; eid=(buf[pos++]<<8)|buf[pos++];
    } else { pos++; }
    if (longSId) {
        if (len<8) return null;
        const sid=(buf[pos]<<24)|(buf[pos+1]<<16)|(buf[pos+2]<<8)|buf[pos+3];
        return `dab:${((sid>>20)&0xF).toString(16)}${ecc.toString(16).padStart(2,'0')}.${eid.toString(16).padStart(4,'0')}.${sid.toString(16).padStart(8,'0')}.${scids}`;
    } else {
        const sid=(buf[pos]<<8)|buf[pos+1];
        return `dab:${((sid>>12)&0xF).toString(16)}${ecc.toString(16).padStart(2,'0')}.${eid.toString(16).padStart(4,'0')}.${sid.toString(16).padStart(4,'0')}.${scids}`;
    }
}

// ── Genre href decoder (AbracaDABra) ────────────────────────────────────────
const CS_PREFIXES = {
    1:'urn:tva:metadata:IntentionCS:2010:1',
    2:'urn:tva:metadata:FormatCS:2010:2',
    3:'urn:tva:metadata:ContentCS:2010:3',
    4:'urn:tva:metadata:IntendedAudienceCS:2010:4',
    5:'urn:tva:metadata:OriginationCS:2010:5',
    6:'urn:tva:metadata:ContentAlertCS:2010:6',
    7:'urn:tva:metadata:MediaTypeCS:2010:7',
    8:'urn:tva:metadata:AtmosphereCS:2010:8',
};

function decodeGenreHref(buf, pos, len) {
    const cs = buf[pos] & 0x0F;
    if (cs < 1 || cs > 8) return null;
    let href = CS_PREFIXES[cs];
    for (let n = 1; n < len && n < 4; n++) {
        href += `.${buf[pos + n]}`;
    }
    return href;
}

// ── Token table collector ───────────────────────────────────────────────────
function collectTokenTable(buf, tok) {
    let pos = 0;
    while (pos < buf.length - 1) {
        const tag=buf[pos]; const [length,lb]=spiLen(buf,pos+1);
        const ds=pos+1+lb; if (ds+length>buf.length) break;
        const payload=buf.slice(ds,ds+length);
        if (tag===0x04) {
            tok.clear(); let p2=0;
            while (p2<payload.length-1) {
                const tokId=payload[p2], tokLen=payload[p2+1]; p2+=2;
                if (p2+tokLen>payload.length) break;
                tok.set(tokId, payload.slice(p2,p2+tokLen).toString('utf8'));
                p2+=tokLen;
            }
        } else if (tag===0x02||tag===0x21) { collectTokenTable(payload,tok); }
        pos=ds+length;
    }
}

// ── Text extractor with token replacement ───────────────────────────────────
function getText(buf, tok) {
    let pos=0;
    while (pos<buf.length-1) {
        const tag=buf[pos]; const [length,lb]=spiLen(buf,pos+1);
        const ds=pos+1+lb; if (ds+length>buf.length) break;
        if (tag===0x01) {
            let str=buf.slice(ds,ds+length).toString('utf8');
            for (const [k,v] of tok) str=str.split(String.fromCharCode(k)).join(v);
            return str.trim();
        }
        pos=ds+length;
    }
    return '';
}

// ── Attribute reader from element ──────────────────────────────────────────
// Returns map of { attrTag: { data, len } }
function readAttrsAndChildren(buf) {
    const attrs=new Map(), children=[];
    let pos=0;
    while (pos<buf.length-1) {
        const tag=buf[pos]; const [length,lb]=spiLen(buf,pos+1);
        const ds=pos+1+lb; if (ds+length>buf.length) break;
        const payload=buf.slice(ds,ds+length);
        if (tag>=0x80) attrs.set(tag,{data:payload,len:length});
        else children.push({tag,payload});
        pos=ds+length;
    }
    return {attrs,children};
}

// ── Programme parser ─────────────────────────────────────────────────────────
function parseProgramme(buf, tok) {
    const {attrs,children}=readAttrsAndChildren(buf);
    const p = {
        id: null, shortId: null, lang: null,
        mediumName: null, mediumNameLang: null,
        longName: null, longNameLang: null,
        shortDesc: null, shortDescLang: null,
        longDesc: null, longDescLang: null,
        genres: [],
        startTime: null, durationSec: 0,
        broadcast: 'on-air', recommendation: 'no',
    };

    // Attributes on programme element
    for (const [atag,{data}] of attrs) {
        switch(atag) {
            case 0x80: p.id=data.toString('utf8'); break; // CRID id
            case 0x81: if(data.length>=3) p.shortId=(data[0]<<16)|(data[1]<<8)|data[2]; break;
            case 0x83: p.recommendation=(data[0]===2)?'yes':'no'; break;
            case 0x84: p.broadcast=(data[0]===2)?'off-air':'on-air'; break;
            case 0x86: p.lang=data.toString('utf8'); break; // xml:lang on programme
        }
    }

    for (const {tag,payload} of children) {
        const {attrs:ca}=readAttrsAndChildren(payload);
        switch(tag) {
            case 0x11: // mediumName
                p.mediumName=getText(payload,tok);
                if (ca.has(0x80)) p.mediumNameLang=ca.get(0x80).data.toString('utf8');
                break;
            case 0x12: // longName
                p.longName=getText(payload,tok);
                if (ca.has(0x80)) p.longNameLang=ca.get(0x80).data.toString('utf8');
                break;
            case 0x13: { // mediaDescription
                const {children:mc}=readAttrsAndChildren(payload);
                for (const {tag:mt,payload:mp} of mc) {
                    const {attrs:ma}=readAttrsAndChildren(mp);
                    if (mt===0x1a) { // shortDescription
                        p.shortDesc=getText(mp,tok);
                        if (ma.has(0x80)) p.shortDescLang=ma.get(0x80).data.toString('utf8');
                    }
                    if (mt===0x1b) { // longDescription
                        p.longDesc=getText(mp,tok);
                        if (ma.has(0x80)) p.longDescLang=ma.get(0x80).data.toString('utf8');
                    }
                }
                break;
            }
            case 0x14: { // genre
                const {attrs:ga}=readAttrsAndChildren(payload);
                const genre={href:null,type:null,text:getText(payload,tok)};
                if (ga.has(0x80)) genre.href=decodeGenreHref(ga.get(0x80).data,0,ga.get(0x80).len);
                if (ga.has(0x81)) {
                    const t=ga.get(0x81).data[0];
                    genre.type=t===1?'main':t===2?'secondary':'other';
                }
                if (genre.href) p.genres.push(genre);
                break;
            }
            case 0x19: { // location
                const {children:lc}=readAttrsAndChildren(payload);
                for (const {tag:lt,payload:lp} of lc) {
                    if (lt===0x2c) { // time
                        const {attrs:ta}=readAttrsAndChildren(lp);
                        if (ta.has(0x80)) p.startTime=decodeTime(ta.get(0x80).data,0);
                        if (ta.has(0x81)&&ta.get(0x81).len>=2) {
                            const d=ta.get(0x81).data;
                            p.durationSec=(d[0]<<8)|d[1];
                        }
                    }
                }
                break;
            }
        }
    }
    if (p.startTime&&p.durationSec)
        p.endTime=new Date(p.startTime.getTime()+p.durationSec*1000);
    return p.startTime ? p : null;
}

// ── EPG object walker ────────────────────────────────────────────────────────
function walkEpgObject(buf, tok, state) {
    let pos=0;
    while (pos<buf.length-1) {
        const tag=buf[pos]; const [length,lb]=spiLen(buf,pos+1);
        const ds=pos+1+lb; if (ds+length>buf.length) break;
        const payload=buf.slice(ds,ds+length);

        if (tag===0x02||tag===0x24) { walkEpgObject(payload,tok,state); }
        else if (tag===0x21) { // schedule — read creationTime, originator
            const {attrs}=readAttrsAndChildren(payload);
            if (attrs.has(0x81)) state.creationTime=decodeTime(attrs.get(0x81).data,0);
            if (attrs.has(0x82)) state.originator=attrs.get(0x82).data.toString('utf8');
            if (attrs.has(0x80)) {
                // xml:lang on epg element (via defaultLanguage 0x06)
            }
            walkEpgObject(payload,tok,state);
        }
        else if (tag===0x06) { // defaultLanguage
            state.lang=payload.toString('utf8').trim();
        }
        else if (tag===0x25) { // serviceScope
            const {attrs}=readAttrsAndChildren(payload);
            if (attrs.has(0x80)) {
                const bearer=decodeBearerURI(attrs.get(0x80).data,0,attrs.get(0x80).len);
                if (bearer) {
                    if (!state.bearer) {
                        state.bearer = bearer;
                    } else {
                        const curSid = state.bearer.split('.')[2];
                        const newSid = bearer.split('.')[2];
                        if (curSid !== newSid) state.bearer = bearer;
                    }
                }
            }
        }
        else if (tag===0x1c) { // programme
            const prog=parseProgramme(payload,tok);
            if (prog&&state.bearer&&prog.startTime) {
                state.onProgramme(state.bearer, prog);
            }
        }
        pos=ds+length;
    }
}

// ── Format helpers ───────────────────────────────────────────────────────────
// offsetul LTO ca "+HH:MM" (fara LTO de la post: ora e UTC -> +00:00)
function fmtOffset(lto) {
    const pad=n=>String(n).padStart(2,'0');
    const m=Math.abs(lto||0);
    return `${(lto||0)<0?'-':'+'}${pad(Math.floor(m/60))}:${pad(m%60)}`;
}

function fmtDt(dt) {
    // dt already has LTO applied — display as-is with the station's +HH:MM offset (was a fixed +02:00:
    // German EPG in winter, LTO +01:00, came out one hour early)
    const pad=n=>String(n).padStart(2,'0');
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth()+1)}-${pad(dt.getUTCDate())}T`+
           `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}.000${fmtOffset(dt.lto)}`;
}

function fmtDtUTC(dt) {
    const pad=n=>String(n).padStart(2,'0');
    // dt has LTO applied, convert back to UTC for creationTime
    dt=new Date(dt.getTime()-(dt.lto||0)*60000);
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth()+1)}-${pad(dt.getUTCDate())}T`+
           `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}.000Z`;
}

function fmtDur(secs) {
    return `PT${Math.floor(secs/3600)}H${Math.floor((secs%3600)/60)}M${secs%60}S`;
}

function esc(s) { return (s||'').replace(/]]>/g,']]]]><![CDATA[>'); }

function localDate(dt) {
    const pad=n=>String(n).padStart(2,'0');
    return `${dt.getUTCFullYear()}${pad(dt.getUTCMonth()+1)}${pad(dt.getUTCDate())}`;
}

// ── XML generator ────────────────────────────────────────────────────────────
function generateXml(bearer, dayStr, programmes, meta) {
    const pad=n=>String(n).padStart(2,'0');
    const y=dayStr.slice(0,4), m=dayStr.slice(4,6), d=dayStr.slice(6,8);
    const nextDay=new Date(Date.UTC(parseInt(y),parseInt(m)-1,parseInt(d)+1));
    const nd=`${nextDay.getUTCFullYear()}-${pad(nextDay.getUTCMonth()+1)}-${pad(nextDay.getUTCDate())}`;

    const off=fmtOffset(programmes.find(p=>p.startTime&&p.startTime.lto!=null)?.startTime.lto);
    const scopeStart=`${y}-${m}-${d}T00:00:00.000${off}`;
    const scopeStop=`${nd}T00:00:00.000${off}`;

    const lang=meta.lang||'de';
    let scheduleAttrs='';
    if (meta.creationTime) scheduleAttrs+=` creationTime="${fmtDtUTC(meta.creationTime)}"`;
    if (meta.originator)   scheduleAttrs+=` originator="${meta.originator}"`;

    const lines=[
        '<?xml version="1.0" encoding="utf-8"?>',
        `<epg xml:lang="${lang}">`,
        ` <schedule${scheduleAttrs}>`,
        `  <scope startTime="${scopeStart}" stopTime="${scopeStop}">`,
        `   <serviceScope id="${bearer}"/>`,
        '  </scope>',
    ];

    for (const p of programmes) {
        const idAttr   = p.id       ? ` id="${esc(p.id)}"` : '';
        const sidAttr  = p.shortId !== null ? ` shortId="${p.shortId}"` : '';
        const langAttr = p.lang     ? ` xml:lang="${p.lang}"` : '';
        lines.push(`  <programme broadcast="${p.broadcast}"${idAttr} recommendation="${p.recommendation}"${langAttr}${sidAttr}>`);

        const mn=(p.mediumName||'').slice(0,16);
        const mnLang=p.mediumNameLang?` xml:lang="${p.mediumNameLang}"`:'';
        const ln=p.longName||p.mediumName||'';
        const lnLang=p.longNameLang?` xml:lang="${p.longNameLang}"`:'';

        if (mn) lines.push(`   <mediumName${mnLang}><![CDATA[${esc(mn)}]]></mediumName>`);
        if (ln) lines.push(`   <longName${lnLang}><![CDATA[${esc(ln)}]]></longName>`);

        lines.push('   <location>');
        lines.push(`    <time duration="${fmtDur(p.durationSec)}" time="${fmtDt(p.startTime)}"/>`);
        lines.push('   </location>');

        if (p.shortDesc||p.longDesc) {
            lines.push('   <mediaDescription>');
            if (p.shortDesc) {
                const sdLang=p.shortDescLang?` xml:lang="${p.shortDescLang}"`:'';
                lines.push(`    <shortDescription${sdLang}><![CDATA[${esc(p.shortDesc)}]]></shortDescription>`);
            }
            if (p.longDesc) {
                const ldLang=p.longDescLang?` xml:lang="${p.longDescLang}"`:'';
                lines.push(`    <longDescription${ldLang}><![CDATA[${esc(p.longDesc)}]]></longDescription>`);
            }
            lines.push('   </mediaDescription>');
        }

        for (const g of p.genres) {
            const hrefAttr=g.href?` href="${g.href}"`:'';
            const typeAttr=g.type?` type="${g.type}"`:'';
            lines.push(`   <genre${hrefAttr}${typeAttr}><![CDATA[${esc(g.text)}]]></genre>`);
        }

        lines.push('  </programme>');
    }

    lines.push(' </schedule>','</epg>');
    return lines.join('\n');
}

// ── Main export ──────────────────────────────────────────────────────────────
function parseEpgPackets(buffer) {
    const { objects } = assembleObjects(buffer);
    const allEntries=new Map();

    for (const [,obj] of objects) {
        if (!obj.length||obj[0]!==0x02) continue;
        const tok=new Map();
        collectTokenTable(obj,tok);

        const state={bearer:null,creationTime:null,originator:null,lang:null};
        state.onProgramme=(bearer,prog)=>{
            const day=localDate(prog.startTime);
            const key=`${bearer}|${day}`;
            if (!allEntries.has(key)) allEntries.set(key,{bearer,day,progs:new Map(),meta:{
                creationTime:state.creationTime,
                originator:state.originator,
                lang:state.lang,
            }});
            const entry=allEntries.get(key);
            const sid=prog.shortId??`t${prog.startTime.getTime()}`;
            const ex=entry.progs.get(sid);
            const score=p=>(p.longName||'').length+(p.shortDesc||'').length+(p.longDesc||'').length;
            if (!ex||score(prog)>score(ex)) entry.progs.set(sid,prog);
        };

        walkEpgObject(obj,tok,state);
    }

    const results=[];
    for (const [,{bearer,day,progs,meta}] of allEntries) {
        const programmes=[...progs.values()].sort((a,b)=>a.startTime-b.startTime);
        const parts=bearer.replace('dab:','').split('.');
        const filename=`${day}_${parts[0]}${parts[1]}${parts[2]}_${parts[3]}_PI.xml`;
        results.push({filename, xml:generateXml(bearer,day,programmes,meta)});
    }

    return results.sort((a,b)=>a.filename.localeCompare(b.filename));
}

// ── Pastrarea emisiunilor trecute ──
// Pentru ziua in curs postul transmite doar ce urmeaza (ex. dimineata la 9 fisierul zilei incepe de la
// 9 sau 10), desi cu o zi-doua inainte trimisese ziua intreaga. Salvat peste cel vechi, fisierul scurtat
// ar sterge dimineata din ghid. Din fisierul pe care il aveam se pastreaza deci emisiunile care incep
// inaintea primei emisiuni din cel nou; restul e cel nou (programul de acum incolo poate fi schimbat de post).
function keepEarlierProgrammes(oldXml, newXml) {
    try {
        const blocks = s => s.match(/[ \t]*<programme\b[\s\S]*?<\/programme>[ \t]*\r?\n?/g) || [];
        const start = b => { const m = b.match(/<time\b[^>]*\btime="([^"]+)"/); const t = m ? new Date(m[1]).getTime() : NaN; return t; };
        const fresh = blocks(newXml);
        if (!fresh.length) return newXml;
        const first = Math.min(...fresh.map(start).filter(t => !isNaN(t)));
        if (!isFinite(first)) return newXml;
        const kept = blocks(oldXml).filter(b => start(b) < first).sort((a, b) => start(a) - start(b));
        if (!kept.length) return newXml;
        const at = newXml.indexOf(fresh[0]);
        return newXml.slice(0, at) + kept.map(b => /\n$/.test(b) ? b : b + '\n').join('') + newXml.slice(at);
    } catch (e) { return newXml; }
}

// ── Logo extraction ──────────────────────────────────────────────────────────

// PNG sau JPEG (standardul permite ambele; ex. MPBNL trimite logo-urile ca .jpg).
// Se salveaza tot sub numele *_WxH.png folosit peste tot ca cheie; browserul recunoaste
// formatul dupa continut, iar mime-ul trimis paginii se ia din continut (serial.js).
function isLogoImage(obj) {
    return obj.length > 8 && ((obj[0]===0x89 && obj[1]===0x50 && obj[2]===0x4E && obj[3]===0x47) ||
                              (obj[0]===0xFF && obj[1]===0xD8 && obj[2]===0xFF));
}

// Dimensiunea reala a imaginii (PNG: IHDR; JPEG: primul SOFn) -> "WxH", sau null daca nu se poate citi.
// Potrivirea nume de fisier -> obiect din carusel poate gresi (ex. un logo 128x128 salvat ca 32x32 al
// altui post); un logo se pastreaza doar daca are chiar dimensiunea declarata.
function imageSize(buf) {
    if (!buf || buf.length < 24) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50) return `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
    if (buf[0] === 0xFF && buf[1] === 0xD8) {
        let p = 2;
        while (p + 9 < buf.length) {
            if (buf[p] !== 0xFF) { p++; continue; }
            const mk = buf[p + 1];
            if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC)
                return `${buf.readUInt16BE(p + 7)}x${buf.readUInt16BE(p + 5)}`;
            if (mk === 0xD8 || (mk >= 0xD0 && mk <= 0xD7) || mk === 0x01) { p += 2; continue; }
            p += 2 + buf.readUInt16BE(p + 2);
        }
    }
    return null;
}
function sizeMatches(buf, size) { const s = imageSize(buf); return !s || s === size; }

function extractLogos(objects, directory = new Map(), complete = null) {
    // Step 1: Colecteaza PNG-uri per TID (doar obiectele primite complet)
    const pngByTid = new Map();
    for (const [tid, obj] of objects) {
        if (complete && !complete.has(tid)) continue;
        if (isLogoImage(obj)) {
            pngByTid.set(tid, obj);
        }
    }

    // Step 2a: directorul MOT parsat dupa standard (EN 301 234): ContentName -> TID.
    // Merge si cand fisierele nu au extensia ".png" (ex. TelTower Madrid: logo-urile se numesc "a", "b"...).
    const filenameToTid = new Map();
    for (const [, dir] of directory) {
        if (dir.length < 13) continue;
        const nobj = dir.readUInt16BE(4);
        let d = 13 + dir.readUInt16BE(11);
        for (let i = 0; i < nobj && d + 9 <= dir.length; i++) {
            const tid = dir.readUInt16BE(d); d += 2;
            const h = dir.subarray(d);
            const hdrSize = ((h[3] & 0x0f) << 9) | (h[4] << 1) | (h[5] >> 7);
            if (hdrSize < 7 || hdrSize > h.length) break;
            let x = 7, name = '';
            while (x < hdrSize) {
                const pli = h[x] >> 6, pid = h[x] & 0x3f; x++;
                let len = pli === 0 ? 0 : pli === 1 ? 1 : pli === 2 ? 4 : 0;
                if (pli === 3) { if (h[x] & 0x80) { len = ((h[x] & 0x7f) << 8) | h[x + 1]; x += 2; } else { len = h[x] & 0x7f; x++; } }
                if (pid === 0x0c && len > 1) name = h.subarray(x + 1, x + len).toString('latin1');
                x += len;
            }
            if (name && pngByTid.has(tid)) {
                filenameToTid.set(name, tid);
                const normalized = name.replace(/^[^a-zA-Z0-9]+/, '');
                if (normalized !== name) filenameToTid.set(normalized, tid);
            }
            d += hdrSize;
        }
    }

    // Step 2b (vechi, euristic): MOT Directory vine pe type 6 - deja separat in `directory`
    let motDir = null;
    for (const [, obj] of directory) {
        if (obj.length > 50 && obj.indexOf(Buffer.from('.png')) > 0) {
            motDir = obj; break;
        }
    }
    // Fallback: cauta in objects (format vechi)
    if (!motDir) {
        for (const [, obj] of objects) {
            if (obj.length > 100 && obj.indexOf(Buffer.from('.png')) > 0) {
                let pngCount = 0, idx = 0;
                while ((idx = obj.indexOf(Buffer.from('.png'), idx)) >= 0) { pngCount++; idx++; }
                if (pngCount >= 3) { motDir = obj; break; }
            }
        }
    }

    if (!motDir && !filenameToTid.size) return [];

    // Step 3: Parse MOT directory - TID la bytes[-12:-10] fata de end-ul filename
    let searchPos = 0;
    while (motDir && searchPos < motDir.length - 4) {
        const pngIdx = motDir.indexOf(Buffer.from('.png'), searchPos);
        if (pngIdx < 0) break;

        let fnStart = pngIdx;
        while (fnStart > 0 && motDir[fnStart-1] >= 32 && motDir[fnStart-1] < 127) fnStart--;
        const fname = motDir.slice(fnStart, pngIdx + 4).toString('ascii');

        let foundTid = null;
        for (let tryOff = 5; tryOff <= 20; tryOff++) {
            const tidOffset = fnStart - tryOff;
            if (tidOffset < 0) continue;
            const tid = (motDir[tidOffset] << 8) | motDir[tidOffset + 1];
            if (tid > 0 && tid < 65535 && pngByTid.has(tid)) {
                foundTid = tid; break;
            }
        }
        if (foundTid && !filenameToTid.has(fname)) {
            filenameToTid.set(fname, foundTid);
            const normalized = fname.replace(/^[^a-zA-Z0-9]+/, '');
            if (normalized !== fname) filenameToTid.set(normalized, foundTid);
        }

        searchPos = pngIdx + 4;
    }

    // Step 4: Parseaza serviceInformation (tag 0x03) pentru bearer -> filename
    const bearerToLogos = new Map();
    for (const [, obj] of objects) {
        if (!obj.length || obj[0] !== 0x03) continue;

        function parseServiceInfo(buf) {
            let pos = 0;
            while (pos < buf.length - 1) {
                const tag = buf[pos];
                const [length, lb] = spiLen(buf, pos + 1);
                const ds = pos + 1 + lb;
                if (ds + length > buf.length) break;
                const payload = buf.slice(ds, ds + length);

                if (tag === 0x03 || tag === 0x26) parseServiceInfo(payload); // serviceInfo/ensemble
                else if (tag === 0x28) parseService(payload); // service
                pos = ds + length;
            }
        }

        function parseService(buf) {
            let bearer = null, logos = [];
            let pos = 0;
            while (pos < buf.length - 1) {
                const tag = buf[pos];
                const [length, lb] = spiLen(buf, pos + 1);
                const ds = pos + 1 + lb;
                if (ds + length > buf.length) break;
                const payload = buf.slice(ds, ds + length);

                if (tag === 0x2D || tag === 0x29) { // bearer
                    let p2 = 0;
                    while (p2 < payload.length - 1) {
                        const at = payload[p2];
                        const [al, alb] = spiLen(payload, p2 + 1);
                        const ads = p2 + 1 + alb;
                        if (ads + al > payload.length) break;
                        if (at === 0x80) bearer = decodeBearerURI(payload, ads, al);
                        p2 = ads + al;
                    }
                } else if (tag === 0x13) { // mediaDescription
                    let p2 = 0;
                    while (p2 < payload.length - 1) {
                        const t2 = payload[p2];
                        const [l2, lb2] = spiLen(payload, p2 + 1);
                        const ds2 = p2 + 1 + lb2;
                        if (ds2 + l2 > payload.length) break;
                        if (t2 === 0x2B) { // multimedia
                            const mm = payload.slice(ds2, ds2 + l2);
                            let url = null, w = 0, h = 0;
                            let p3 = 0;
                            while (p3 < mm.length - 1) {
                                const t3 = mm[p3];
                                const [l3, lb3] = spiLen(mm, p3 + 1);
                                const ds3 = p3 + 1 + lb3;
                                if (ds3 + l3 > mm.length) break;
                                if (t3 === 0x82) url = mm.slice(ds3, ds3 + l3).toString('utf8');
                                if (t3 === 0x83 && l3 >= 1) {
                                    if (mm[ds3] === 0x04) { w = 32;  h = 32;  }  // logo_colour_square
                                    if (mm[ds3] === 0x06) { w = 112; h = 32;  }  // logo_colour_rectangle
                                }
                                if (t3 === 0x84 && l3 >= 2) w = (mm[ds3] << 8) | mm[ds3 + 1];
                                if (t3 === 0x85 && l3 >= 2) h = (mm[ds3] << 8) | mm[ds3 + 1];
                                p3 = ds3 + l3;
                            }
                            if (url) {
                                logos.push({ url, w, h });
                                // Normalizeaza URL: elimina prefix non-alfanumeric
                                const normUrl = url.replace(/^[^a-zA-Z0-9]+/, '');
                                if (normUrl !== url) logos.push({ url: normUrl, w, h });
                            }
                        }
                        p2 = ds2 + l2;
                    }
                }
                pos = ds + length;
            }
            if (bearer && logos.length) {
                // Ca AbracaDABra: 32x32 (SmallLogo) si 320x240 (SLSLogo)
                const small = logos.find(l => l.w === 32  && l.h === 32);
                const large = logos.find(l => l.w === 320 && l.h === 240);
                const bearerLogos = [];
                if (small) bearerLogos.push({ url: small.url, size: '32x32' });
                if (large) bearerLogos.push({ url: large.url, size: '320x240' });
                // Salveaza extra logos (128x128, 112x32) separat
                const extraLogos = logos.filter(l =>
                    !((l.w===32&&l.h===32)||(l.w===320&&l.h===240)||(l.w===112&&l.h===32))
                    && l.url
                );
                if (bearerLogos.length || extraLogos.length) {
                    bearerToLogos.set(bearer, { main: bearerLogos, extra: extraLogos });
                }
            }
        }

        parseServiceInfo(obj);
    }

    // Step 5: Combina bearer -> logos -> TID -> PNG data
    const results = [];
    for (const [bearer, { main, extra }] of bearerToLogos) {
        const parts = bearer.replace('dab:', '').split('.');

        for (const { url, size } of main) {
            const tid = filenameToTid.get(url);
            if (!tid) continue;
            const png = pngByTid.get(tid);
            if (!png || !sizeMatches(png, size)) continue;   // alt obiect decat cel declarat
            const logoFilename = `${parts[0]}${parts[1]}_${parts[2]}_${size}.png`;
            results.push({ bearer, filename: logoFilename, size, data: png, extra: false });
        }

        for (const { url, w, h } of extra) {
            const tid = filenameToTid.get(url);
            if (!tid) continue;
            const png = pngByTid.get(tid);
            if (!png) continue;
            const size = `${w}x${h}`;
            if (w && h && !sizeMatches(png, size)) continue;
            const logoFilename = `${parts[0]}${parts[1]}_${parts[2]}_${size}.png`;
            results.push({ bearer, filename: logoFilename, size, data: png, extra: true });
        }
    }

    return results;
}


// ── Logo extraction pentru servicii SPI dedicat ──────────────────────────────
// Format NDR/standard: @e0_dSIDHEX_WIDTHxHEIGHT_INDEX.png
// TID gasit in directorul MOT prin cautare backwards
function extractLogosFromSpiService(objects, directory = new Map(), ensembleInfo = {}, complete = null) {
    const pngByTid = new Map();
    for (const [tid, obj] of objects) {
        if (complete && !complete.has(tid)) continue;
        if (isLogoImage(obj)) {
            pngByTid.set(tid, obj);
        }
    }

    // Gaseste MOT directory - prioritar type 6, fallback in objects
    let motDir = null;
    for (const [, obj] of directory) {
        if (obj.length > 50 && obj.indexOf(Buffer.from('.png')) > 0) { motDir = obj; break; }
    }
    if (!motDir) {
        for (const [, obj] of objects) {
            if (obj.length > 0 && (obj[0] === 0x02 || obj[0] === 0x03)) continue;
            if (obj.length > 50 && obj.indexOf(Buffer.from('.png')) > 0) {
                let pngCount = 0, idx = 0;
                while ((idx = obj.indexOf(Buffer.from('.png'), idx)) >= 0) { pngCount++; idx++; }
                if (pngCount >= 3 && !motDir) motDir = obj;
            }
        }
    }
    if (!motDir) return [];

    // Parse entries din MOT directory
    // Format: @e0_dSIDHEX_WIDTHxHEIGHT_INDEX.png
    // TID cautat backwards din fnStart
    const allTids = [...pngByTid.keys()];
    const minTid = Math.min(...allTids);
    const maxTid = Math.max(...allTids);

    const sidToLogos = new Map();
    let searchPos = 0;
    while (searchPos < motDir.length - 4) {
        const pngIdx = motDir.indexOf(Buffer.from('.png'), searchPos);
        if (pngIdx < 0) break;

        let fnStart = pngIdx;
        while (fnStart > 0 && motDir[fnStart-1] >= 32 && motDir[fnStart-1] < 127) fnStart--;
        const fname = motDir.slice(fnStart, pngIdx + 4).toString('ascii').replace(/^@/, '');

        // Cauta TID backwards din fnStart
        let tid = null;
        for (let tryOff = 6; tryOff <= 20; tryOff++) {
            const tidOff = fnStart - tryOff;
            if (tidOff < 0) continue;
            const t = (motDir[tidOff] << 8) | motDir[tidOff+1];
            if (t >= minTid && t <= maxTid && pngByTid.has(t)) { tid = t; break; }
        }

        if (tid) {
            // Parse filename: e0_dSIDHEX_WIDTHxHEIGHT_INDEX
            // sau format vechi: SIDHEXa
            let sidHex = null, dim = null;
            // Format NDR: e0_dSIDHEX_WIDTHxHEIGHT_INDEX; fara "d" la Madrid (RNE/MF): e2_efea_128x128_2
            const m1 = fname.match(/[0-9a-fA-F]{2}_d?([0-9a-fA-F]{4,8})_(\d+x\d+)_\d+\.png$/);
            if (m1) { sidHex = m1[1].toUpperCase(); dim = m1[2]; }
            else {
                // Format Brussels: SIDHEXa/b/c/d
                const DIM_MAP = { 'a':'32x32', 'b':'112x32', 'c':'128x128', 'd':'320x240' };
                const m2 = fname.match(/([0-9a-fA-F]+)([abcd])\.png$/);
                if (m2) { sidHex = m2[1].toUpperCase(); dim = DIM_MAP[m2[2]]; }
            }

            if (sidHex && dim && sizeMatches(pngByTid.get(tid), dim)) {
                if (!sidToLogos.has(sidHex)) sidToLogos.set(sidHex, new Map());
                sidToLogos.get(sidHex).set(dim, pngByTid.get(tid));
            }
        }

        searchPos = pngIdx + 4;
    }

    const results = [];
    const ecc = (ensembleInfo.ecc || '00').toLowerCase().replace(/^0x/,'');
    const eid = (ensembleInfo.eid || '0000').toLowerCase().replace(/^0x/,'');

    for (const [sidHex, logos] of sidToLogos) {
        const sid = sidHex.toLowerCase();
        const sidNum = parseInt(sidHex, 16);
        const prefix = ((sidNum >> 12) & 0xF).toString(16);
        const bearer = `dab:${prefix}${ecc}.${eid}.${sid}.0`;
        const parts = bearer.replace('dab:','').split('.');

        for (const [dim, png] of logos) {
            const filename = `${parts[0]}${parts[1]}_${parts[2]}_${dim}.png`;
            results.push({ bearer, filename, size: dim, data: png });
        }
    }

    return results;
}

/**
 * Parse raw EPG packets → { xmlFiles, logos }
 * logos = [ { bearer, filename, data: Buffer } ]
 */
function parseEpgPacketsFull(buffer, ensembleInfo = {}) {
    const { objects, directory, complete } = assembleObjects(buffer);
    const xmlFiles = parseEpgPackets(buffer);
    // Detectam tipul de serviciu: EPG (0x02) sau doar SI (0x03, lista de servicii cu logo-uri,
    // ex. "EPG ORS" Austria) -> logo-urile se leaga prin SI. Daca nu iese nimic,
    // incercam formatul de serviciu SPI logos dedicat (NDR / Brussels).
    const hasSpi = [...objects.values()].some(obj => obj.length > 0 && (obj[0] === 0x02 || obj[0] === 0x03));
    let logos = hasSpi ? extractLogos(objects, directory, complete) : [];
    if (!logos.length) logos = extractLogosFromSpiService(objects, directory, ensembleInfo, complete);
    return { xmlFiles, logos };
}

module.exports = { parseEpgPackets, parseEpgPacketsFull, imageSize, keepEarlierProgrammes };

// ── CLI ──────────────────────────────────────────────────────────────────────
if (require.main===module) {
    const fs=require('fs'), path=require('path');
    const [,,inputFile,outputDir='.',ecc,eid]=process.argv;
    if (!inputFile) { console.error('Usage: node epg-parser.js <epg_packets.bin> [output_dir] [ecc] [eid]'); process.exit(1); }
    const buffer=fs.readFileSync(inputFile);
    fs.mkdirSync(outputDir,{recursive:true});

    const { xmlFiles, logos } = parseEpgPacketsFull(buffer, { ecc, eid });

    for (const {filename,xml} of xmlFiles) {
        fs.writeFileSync(path.join(outputDir,filename),xml,'utf8');
        console.log(`  ${filename}`);
    }
    console.log(`\nGenerated ${xmlFiles.length} XML files in ${outputDir}/`);

    if (logos.length) {
        const logoDir = path.join(outputDir, 'logos');
        fs.mkdirSync(logoDir, {recursive:true});
        for (const {bearer, filename, size, data, extra: isExtra} of logos) {
            const targetDir = isExtra ? path.join(logoDir, 'extra') : logoDir;
            fs.mkdirSync(targetDir, {recursive:true});
            fs.writeFileSync(path.join(targetDir, filename), data);
            const prefix = isExtra ? 'logos/extra/' : 'logos/';
            console.log(`  ${prefix}${filename}  (${bearer}) ${size}`);
        }
        console.log(`\nExtrase ${logos.length} logo-uri in ${logoDir}/`);
    }
}
