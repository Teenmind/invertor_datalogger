'use strict';

const http = require('node:http');
const { createEnergyProjection } = require('../energy/energy-projection.cjs');

function writeJson(response, statusCode, body) {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  });
  response.end(payload);
}

function createReadOnlyApiServer({ store, host = '127.0.0.1', port = 8080 }) {
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET') {
      writeJson(response, 405, { error: 'method not allowed' });
      return;
    }

    if (request.url === '/api/readings') {
      const snapshot = store.getSnapshot();
      writeJson(response, snapshot ? 200 : 503, snapshot || { error: 'readings unavailable' });
      return;
    }

    if (request.url === '/api/health') {
      writeJson(response, 200, store.getHealth());
      return;
    }

    if (request.url === '/api/energy') {
      const projection = store.getEnergy() || createEnergyProjection(store.getSnapshot());
      writeJson(response, store.getSnapshot() ? 200 : 503, projection);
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
