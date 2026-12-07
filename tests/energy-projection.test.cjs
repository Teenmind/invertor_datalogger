'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnergyProjection, deriveGridPresence } = require('../src/energy/energy-projection.cjs');

test('projects observed battery voltage while keeping unverified energy estimates null', () => {
  const projection = createEnergyProjection({
    timestamp: '2026-12-07T13:18:27.289Z',
    measurements: [
      { register: 202, value: 0, quality: 'ok', confidence: 'unknown' },
      { register: 203, value: 0, quality: 'ok', confidence: 'unknown' },
      { register: 215, value: 26.1, quality: 'ok', confidence: 'unknown' }
    ]
  });

  assert.equal(projection.timestamp, '2026-12-07T13:18:27.289Z');
  assert.equal(projection.grid.presence, 'absent');
  assert.equal(projection.grid.presenceConfidence, 'provisional');
  assert.equal(projection.grid.voltageV, null);
  assert.equal(projection.grid.inputPowerW, null);
  assert.equal(projection.battery.voltageV, 26.1);
  assert.equal(projection.outageSession, null);
});

test('derives present grid state from plausible voltage and frequency', () => {
  const result = deriveGridPresence({ measurements: [
    { register: 202, value: 230, quality: 'ok' },
    { register: 203, value: 50, quality: 'ok' }
  ] });
  assert.deepEqual(result, {
    presence: 'present',
    confidence: 'provisional',
    reason: 'voltage_frequency_heuristic'
  });
});
