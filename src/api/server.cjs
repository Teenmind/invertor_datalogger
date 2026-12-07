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

function createReadOnlyApiServer({ store, energy, host = '127.0.0.1', port = 8080 }) {
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET') {
      writeJson(response, 405, { error: 'method not allowed' });
      return;
    }

    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      writeJson(response, 400, { error: 'invalid request URL' });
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
