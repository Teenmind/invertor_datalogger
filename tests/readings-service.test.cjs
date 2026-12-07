'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createReadingsService } = require('../src/runtime/readings-service.cjs');
const { createStateStore } = require('../src/api/state-store.cjs');

test('wires a client poll into the API state store', async () => {
  const store = createStateStore();
  const recorded = [];
  const energy = { recordSnapshot(snapshot) { recorded.push(snapshot); } };
  let stopped = false;
  const client = {
    async connect() { return { deviceCode: 258, loggerId: 'I3000' }; },
    async readBlock(block) { return new Map([[block.start, block.start === 201 ? 1 : 0]]); },
    stop() { stopped = true; }
  };
  const service = createReadingsService({
    client,
    store,
    energy,
    mappings: [{ name: 'test output', register: 201, scale: 1, unit: 'W', confidence: 'unknown', source: 'test.json' }],
    intervalMs: 1000
  });

  await service.start();
  assert.equal(store.getSnapshot().measurements[0].value, 1);
  assert.equal(store.getSnapshot().loggerId, 'I3000');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0], store.getSnapshot());
  service.stop();
  assert.equal(stopped, true);
});
