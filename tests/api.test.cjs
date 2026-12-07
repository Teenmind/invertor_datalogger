'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createStateStore } = require('../src/api/state-store.cjs');
const { createReadOnlyApiServer } = require('../src/api/server.cjs');

function request(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves latest readings and health without inverter access', async () => {
  const store = createStateStore();
  const api = createReadOnlyApiServer({ store, port: 0 });
  await api.start();
  const port = api.server.address().port;

  try {
    assert.equal((await request(port, '/api/readings')).status, 503);
    assert.equal((await request(port, '/api/health')).body.status, 'starting');
    assert.equal((await request(port, '/api/energy')).status, 503);
    store.update({ timestamp: '2026-12-07T13:00:00.000Z', measurements: [] });
    const readings = await request(port, '/api/readings');
    assert.equal(readings.status, 200);
    assert.equal(readings.body.timestamp, '2026-12-07T13:00:00.000Z');
    assert.equal((await request(port, '/api/health')).body.status, 'ok');
    const energy = await request(port, '/api/energy');
    assert.equal(energy.status, 200);
    assert.equal(energy.body.outageSession, null);
    assert.equal(energy.body.battery.voltageV, null);
    assert.equal(energy.body.model.fullPackUsableAcEnergyWh.max, 2300);
    assert.equal((await request(port, '/unknown')).status, 404);
    assert.equal((await request(port, '/api/readings', 'POST')).status, 405);
  } finally {
    await api.stop();
  }
});
