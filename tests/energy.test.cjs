'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEnergyTracker } = require('../src/energy/tracker.cjs');
const { createFileEnergyStore } = require('../src/energy/file-store.cjs');

const start = Date.parse('2026-12-07T12:00:00.000Z');

function approximately(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 0.000001, `${actual} should be approximately ${expected}`);
}

function snapshot(offsetMs, gridVoltage, outputPowerW = 300, confidence = 'unknown') {
  const measurement = (name, value, unit) => ({
    name, value, unit, confidence,
    quality: value === null ? 'unavailable' : 'ok'
  });
  return {
    timestamp: new Date(start + offsetMs).toISOString(),
    status: 'ok',
    measurements: [
      measurement('SMG grid voltage', gridVoltage, 'V'),
      measurement('SMG grid frequency', gridVoltage === 0 ? 0 : 50, 'Hz'),
      measurement('SMG output power', outputPowerW, 'W'),
      measurement('SMG battery voltage', 26, 'V')
    ]
  };
}

function startConfirmedOutage(tracker) {
  tracker.recordSnapshot(snapshot(0, 230));
  tracker.recordSnapshot(snapshot(10000, 230));
  tracker.recordSnapshot(snapshot(20000, 0));
  tracker.recordSnapshot(snapshot(30000, 0));
}

test('integrates an outage once per snapshot and keeps AC energy and runtime as ranges', () => {
  const tracker = createEnergyTracker({ idFactory: () => 'outage-1' });
  startConfirmedOutage(tracker);
  for (let sample = 1; sample <= 719; sample += 1) {
    tracker.recordSnapshot(snapshot(30000 + sample * 10000, 0));
  }
  const at = start + 30000 + 719 * 10000;
  const result = tracker.getEnergy(at);
  assert.equal(result.grid.presence, 'absent');
  assert.equal(result.grid.confidence, 'unknown');
  assert.equal(result.grid.inputPowerW, null);
  approximately(result.outageSession.energyUsedWh, 600);
  approximately(result.outageSession.remainingAcEnergyWh.min, 1450);
  approximately(result.outageSession.remainingAcEnergyWh.max, 1700);
  approximately(result.outageSession.runtimeRemainingHours.min, 1450 / 300);
  approximately(result.outageSession.runtimeRemainingHours.max, 1700 / 300);
  assert.equal(result.outageSession.estimateStatus, 'uncertain');
  assert.equal(result.outageSession.reason, 'unverified_measurement_mapping');
  assert.equal(tracker.recordSnapshot(snapshot(30000 + 719 * 10000, 0)), false);
  approximately(tracker.getEnergy(at).outageSession.energyUsedWh, 600);
});

test('startup in an outage records usage but never assumes a full battery', () => {
  const tracker = createEnergyTracker({ idFactory: () => 'unknown-start' });
  tracker.recordSnapshot(snapshot(0, 0));
  tracker.recordSnapshot(snapshot(10000, 0));
  tracker.recordSnapshot(snapshot(20000, 0));
  const result = tracker.getEnergy(start + 20000).outageSession;
  assert.equal(result.energyUsedWh, 300 * 20000 / 3600000);
  assert.deepEqual(result.remainingAcEnergyWh, { min: null, max: null });
  assert.deepEqual(result.runtimeRemainingHours, { min: null, max: null });
  assert.equal(result.reason, 'outage_transition_not_observed');

  tracker.recordSnapshot(snapshot(30000, 230));
  tracker.recordSnapshot(snapshot(40000, 230));
  assert.equal(tracker.getEnergy(start + 40000).outageSession, null);
  assert.equal(tracker.getSessions()[0].id, 'unknown-start');
});

test('missing or widely separated samples do not silently estimate remaining energy', () => {
  const tracker = createEnergyTracker();
  startConfirmedOutage(tracker);
  tracker.recordSnapshot(snapshot(40000, 0, null));
  tracker.recordSnapshot(snapshot(120000, 0));
  const session = tracker.getEnergy(start + 120000).outageSession;
  assert.equal(session.gapCount > 0, true);
  assert.deepEqual(session.remainingAcEnergyWh, { min: null, max: null });
  assert.equal(session.reason, 'sample_gap');
  assert.equal(tracker.getEnergy(start + 200000).outageSession.estimateStatus, 'stale');
});

test('confirmed grid return closes the outage at first return evidence without adding a false gap', () => {
  const tracker = createEnergyTracker({ idFactory: () => 'closed-outage' });
  startConfirmedOutage(tracker);
  tracker.recordSnapshot(snapshot(40000, 0));
  tracker.recordSnapshot(snapshot(50000, 230));
  assert.equal(tracker.getEnergy(start + 50000).outageSession !== null, true);
  assert.deepEqual(tracker.getEnergy(start + 50000).outageSession.remainingAcEnergyWh, { min: null, max: null });
  assert.equal(tracker.getEnergy(start + 50000).outageSession.reason, 'grid_transition_pending');
  tracker.recordSnapshot(snapshot(60000, 230));
  assert.equal(tracker.getEnergy(start + 60000).outageSession, null);
  const completed = tracker.getSessions()[0];
  assert.equal(completed.endedAt, new Date(start + 50000).toISOString());
  assert.equal(completed.gapCount, 0);
  assert.equal(completed.reason, 'unverified_measurement_mapping');
});

test('a long restart gap before grid return is recorded as unknown energy', () => {
  const tracker = createEnergyTracker();
  startConfirmedOutage(tracker);
  tracker.recordSnapshot(snapshot(120000, 230));
  tracker.recordSnapshot(snapshot(130000, 230));
  const completed = tracker.getSessions()[0];
  assert.equal(completed.gapCount, 1);
  assert.equal(completed.reason, 'sample_gap');
});

test('a brief grid return or wrong units cannot create a confident estimate', () => {
  const tracker = createEnergyTracker();
  startConfirmedOutage(tracker);
  tracker.recordSnapshot(snapshot(40000, 230));
  tracker.recordSnapshot(snapshot(50000, 0));
  assert.equal(tracker.getEnergy(start + 50000).outageSession.reason, 'sample_gap');

  const badGrid = snapshot(60000, 230);
  badGrid.measurements[0].unit = 'W';
  tracker.recordSnapshot(badGrid);
  assert.equal(tracker.getEnergy(start + 60000).grid.presence, 'unknown');
});

test('persists an active outage across restart without double-counting', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inverter-energy-'));
  const filePath = path.join(directory, 'state.json');
  try {
    const first = createFileEnergyStore({ filePath });
    startConfirmedOutage(first);
    first.recordSnapshot(snapshot(40000, 0));
    const before = first.getEnergy(start + 40000).outageSession.energyUsedWh;

    const restored = createFileEnergyStore({ filePath });
    assert.equal(restored.getEnergy(start + 40000).outageSession.energyUsedWh, before);
    assert.equal(restored.recordSnapshot(snapshot(40000, 0)), false);
    restored.recordSnapshot(snapshot(50000, 0));
    approximately(restored.getEnergy(start + 50000).outageSession.energyUsedWh, before + 300 * 10000 / 3600000);
    const durable = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(durable.version, 1);
    assert.equal(durable.currentSession.samples[0].evidence.gridVoltage.quality, 'ok');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('invalid durable state fails closed rather than restarting the battery counter', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inverter-energy-'));
  const filePath = path.join(directory, 'state.json');
  try {
    fs.writeFileSync(filePath, '{broken');
    assert.throws(() => createFileEnergyStore({ filePath }), SyntaxError);
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, grid: {}, completedSessions: [], currentSession: null }));
    assert.throws(() => createFileEnergyStore({ filePath }), /invalid energy state file/);
    fs.writeFileSync(filePath, 'null');
    assert.throws(() => createFileEnergyStore({ filePath }), /invalid energy state file/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
