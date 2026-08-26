const { info, warn } = require('./logger')
const { ipFromReq, registerClient, touchClient, unregisterClient } = require('./clients')

// ================= HTTP AUDIO STREAM =================

module.exports = function registerStream(app, audioEmitter) {
  app.get('/stream', (req, res) => {
    const { getAudioEncoding } = require('./audio')
    const encoding = getAudioEncoding()
    const contentType = encoding.codec === 'aac' ? 'audio/aac' : 'audio/mpeg'
    const ip = ipFromReq(req)
    const clientId = registerClient('stream', req)
    res.writeHead(200, {
      'Content-Type': contentType,
      'Transfer-Encoding': 'chunked',
      'Connection': 'keep-alive',
      'Cache-Control': 'no-cache, no-store',
      'X-Content-Duration': '0',
      'icy-br': String(parseInt(encoding.bitrate) || 128),
      'icy-metaint': '0',
      'icy-name': 'DAB+ PMC Timisoara',
      'Access-Control-Allow-Origin': '*',
    });

    info(`[STREAM] Client connected: ${ip}`);

    const onChunk = chunk => {
      if (res.writableLength > 256 * 1024) return;
      touchClient(clientId);
      try { res.write(chunk) } catch(e) {}
    };

    audioEmitter.on('chunk', onChunk);

    req.on('close', () => {
      audioEmitter.off('chunk', onChunk);
      unregisterClient(clientId);
      warn(`[STREAM] Client disconnected: ${ip}`);
    });
  });
};
