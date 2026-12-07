'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnergySessionTracker } = require('../src/energy/session-tracker.cjs');

function memoryStore() {
  const values = [];
  return { values, append(value) { values.push(value); } };
}

function snapshot(timestamp, gridPresence, power) {
  const base = {
    timestamp,
    status: 'ok',
    measurements: [{ register: 213, value: power, quality: 'ok' }]
  };
  if (gridPresence === 'present') base.measurements.push(
    { register: 202, value: 230, quality: 'ok' },
    { register: 203, value: 50, quality: 'ok' }
  );
  if (gridPresence === 'absent') base.measurements.push(
    { register: 202, value: 0, quality: 'ok' },
    { register: 203, value: 0, quality: 'ok' }
  );
  return base;
}

test('integrates outage load using actual sample time and persists samples', () => {
  const samples = memoryStore();
  const sessions = memoryStore();
  const tracker = createEnergySessionTracker({
    sampleStore: samples,
    sessionStore: sessions,
    maxGapSeconds: 7200
  });

  tracker.ingest(snapshot('2026-12-07T13:00:00.000Z', 'present', 0));
  tracker.ingest(snapshot('2026-12-07T13:00:01.000Z', 'absent', 300));
  const projection = tracker.ingest(snapshot('2026-12-07T15:00:01.000Z', 'absent', 300));

  assert.equal(samples.values.length, 3);
  assert.equal(projection.outageSession.energyUsedWh, 600);
  assert.equal(projection.outageSession.remainingAcEnergyWh.min, 1450);
  assert.equal(projection.outageSession.remainingAcEnergyWh.max, 1700);
  assert.equal(projection.outageSession.runtimeRemainingHours.min, 1450 / 300);
});

test('does not create an outage session when startup begins with unknown/absent grid state', () => {
  const tracker = createEnergySessionTracker({ sampleStore: memoryStore(), sessionStore: memoryStore() });
  const projection = tracker.ingest(snapshot('2026-12-07T13:00:00.000Z', 'absent', 300));
  assert.equal(projection.outageSession, null);
});

test('can explicitly estimate from a full-pack startup assumption', () => {
  const tracker = createEnergySessionTracker({
    sampleStore: memoryStore(),
    sessionStore: memoryStore(),
    assumeFullOnStartup: true
  });
  const projection = tracker.ingest(snapshot('2026-12-07T13:00:00.000Z', 'absent', 300));
  assert.equal(projection.outageSession.estimateStatus, 'uncertain');
  assert.equal(projection.outageSession.reason, 'startup_full_pack_assumption');
  assert.equal(projection.outageSession.remainingAcEnergyWh.min, 2050);
});
