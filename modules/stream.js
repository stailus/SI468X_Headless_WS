const { info, warn } = require('./logger')
const { ipFromReq, registerClient, touchClient, unregisterClient } = require('./clients')
const { encoders, getEncodingInfo, resolveRequestedCodec } = require('./audio')

// ================= HTTP AUDIO STREAM =================
// /stream            -> codecul implicit din config
// /stream?codec=mp3  -> flux MP3, daca e encodat (dual on sau implicit)
// /stream?codec=aac  -> flux AAC, la fel; cererile indisponibile cad pe implicit

// numele din Setup (server.name), doar ASCII tiparibil (antet HTTP)
function icyName() {
  let n = ''
  try { n = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../config.json'), 'utf8')).server?.name || '' } catch (e) {}
  return String(n).replace(/[^\x20-\x7E]/g, '').trim().slice(0, 60) || 'Si468X Webserver'
}

module.exports = function registerStream(app) {
  app.get('/stream', (req, res) => {
    let codec = null
    try { codec = new URL(req.url, 'http://localhost').searchParams.get('codec') } catch (e) {}
    const encoding = getEncodingInfo(resolveRequestedCodec(codec))
    const emitter = encoders[encoding.codec]
    const ip = ipFromReq(req)
    const clientId = registerClient('stream', req, { codec: encoding.codec })
    res.writeHead(200, {
      'Content-Type': encoding.contentType,
      'Transfer-Encoding': 'chunked',
      'Connection': 'keep-alive',
      'Cache-Control': 'no-cache, no-store',
      'X-Content-Duration': '0',
      'icy-br': String(parseInt(encoding.bitrate) || 128),
      'icy-metaint': '0',
      'icy-name': icyName(),
      'Access-Control-Allow-Origin': '*',
    });

    info(`[STREAM] Client connected (${encoding.codec.toUpperCase()}): ${ip}`);

    const onChunk = chunk => {
      if (res.writableLength > 256 * 1024) return;
      touchClient(clientId);
      try { res.write(chunk) } catch(e) {}
    };

    emitter.on('chunk', onChunk);

    req.on('close', () => {
      emitter.off('chunk', onChunk);
      unregisterClient(clientId);
      warn(`[STREAM] Client disconnected (${encoding.codec.toUpperCase()}): ${ip}`);
    });
  });
};
