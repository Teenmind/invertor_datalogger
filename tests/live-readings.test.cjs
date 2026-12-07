'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');
const { createSnapshot } = require('../src/measurements/snapshot.cjs');
const { READ_BLOCKS } = require('../src/runtime/poll-plan.cjs');
const { createPoller } = require('../src/runtime/poller.cjs');
const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');

test('creates a normalized snapshot without network access', () => {
  const mappings = loadMappings();
  const snapshot = createSnapshot({
    mappings,
    registers: new Map([[210, 2301], [212, 5000]]),
    timestamp: '2026-12-07T12:00:00.000Z',
    deviceCode: 0x0102,
    loggerId: 'I30000251455265374'
  });

  const outputVoltage = snapshot.measurements.find(item => item.register === 210);
  const batteryVoltage = snapshot.measurements.find(item => item.register === 215);
  assert.equal(outputVoltage.value, 230.1);
  assert.equal(outputVoltage.quality, 'ok');
  assert.equal(batteryVoltage.value, null);
  assert.equal(batteryVoltage.quality, 'unavailable');
});

test('polls blocks sequentially and does not overlap requests', async () => {
  const started = [];
  const poller = createPoller({
    blocks: READ_BLOCKS.slice(0, 2),
    intervalMs: 1000,
    readBlock: async block => {
      started.push(block.name);
      return new Map([[block.start, block.count]]);
    }
  });

  const registers = await poller.pollOnce();
  assert.deepEqual(started, ['SMG-II telemetry', 'Device identification']);
  assert.equal(registers.get(201), 34);
  assert.equal(registers.get(171), 14);
});

test('transport modules are inert until explicitly connected', () => {
  const config = loadRuntimeConfig({});
  const client = createEybondClient(config);
  assert.equal(typeof client.connectAndReadAll, 'function');
  client.stop();
});
