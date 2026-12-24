'use strict';

const http = require('node:http');

function writeJson(response, statusCode, body) {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  });
  response.end(payload);
}

function readJsonBody(request, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    let tooLarge = false;
    request.setEncoding('utf8');
    request.on('data', chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        tooLarge = true;
        return;
      }
      body += chunk;
    });
    request.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        return;
      }
      try { resolve(JSON.parse(body)); }
      catch { reject(Object.assign(new Error('request body must be valid JSON'), { statusCode: 400 })); }
    });
    request.on('error', reject);
  });
}

function createReadOnlyApiServer({ store, energy, plug, host = '127.0.0.1', port = 8080 }) {
  const server = http.createServer((request, response) => {
    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      writeJson(response, 400, { error: 'invalid request URL' });
      return;
    }

    if (url.pathname === '/api/plug' && plug) {
      (async () => {
        if (request.method === 'GET') return writeJson(response, 200, await plug.status());
        if (request.method !== 'POST') return writeJson(response, 405, { error: 'method not allowed' });
        if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return writeJson(response, 415, { error: 'content-type must be application/json' });
        }
        const body = await readJsonBody(request);
        if (!['off', 'auto', 'on'].includes(body?.mode)) return writeJson(response, 400, { error: 'mode must be off, auto or on' });
        await plug.setMode(body.mode);
        writeJson(response, 200, await plug.status());
      })().catch(error => writeJson(response, error.statusCode || 503, { error: error.message }));
      return;
    }
    if (!store) return writeJson(response, 404, { error: 'not found' });

    if (request.method === 'POST' && [
      '/api/outage-sessions/backfill',
      '/api/outage-sessions/gap-estimates',
      '/api/outage-sessions/start',
      '/api/outage-sessions/end'
    ].includes(url.pathname)) {
      if (!energy) {
        writeJson(response, 503, { error: 'energy unavailable' });
        return;
      }
      if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
        writeJson(response, 415, { error: 'content-type must be application/json' });
        return;
      }
      readJsonBody(request).then(body => {
        if (url.pathname === '/api/outage-sessions/start') {
          writeJson(response, 200, energy.overrideStart(body));
          return;
        }
        const result = url.pathname === '/api/outage-sessions/backfill'
          ? energy.addManualBackfill(body)
          : url.pathname === '/api/outage-sessions/end' ? energy.endSession(body) : energy.addManualGapEstimate(body);
        writeJson(response, 200, result);
      }).catch(error => {
        if (!response.headersSent && !response.destroyed) {
          writeJson(response, error.statusCode || 500, { error: error.message });
        }
      });
      return;
    }

    if (request.method !== 'GET') {
      writeJson(response, 405, { error: 'method not allowed' });
      return;
    }

    if (url.pathname === '/api/readings') {
      const snapshot = store.getSnapshot();
      writeJson(response, snapshot ? 200 : 503, snapshot || { error: 'readings unavailable' });
      return;
    }

    if (url.pathname === '/api/health') {
      writeJson(response, 200, store.getHealth());
      return;
    }

    if (url.pathname === '/api/energy') {
      writeJson(response, energy ? 200 : 503, energy ? energy.getEnergy() : { error: 'energy unavailable' });
      return;
    }

    if (url.pathname === '/api/outage-sessions') {
      if (!energy) {
        writeJson(response, 503, { error: 'energy unavailable' });
        return;
      }
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit === null ? 20 : Number(rawLimit);
      if ((rawLimit !== null && !/^[1-9]\d*$/.test(rawLimit)) || !Number.isInteger(limit) || limit > 100) {
        writeJson(response, 400, { error: 'limit must be an integer from 1 to 100' });
        return;
      }
      writeJson(response, 200, { sessions: energy.getSessions(limit) });
      return;
    }

    writeJson(response, 404, { error: 'not found' });
  });

  return {
    server,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
    },
    stop() {
      return new Promise(resolve => server.close(() => resolve()));
    }
  };
}

module.exports = { createReadOnlyApiServer };
