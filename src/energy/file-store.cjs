'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createEnergyTracker } = require('./tracker.cjs');

function writeStateAtomically(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const descriptor = fs.openSync(temporaryPath, 'wx');
    try {
      fs.writeFileSync(descriptor, JSON.stringify(state));
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    throw error;
  }
}

function createFileEnergyStore({ filePath, config, checkpointIntervalMs = 60000 } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new TypeError('energy state file path is required');
  if (!Number.isInteger(checkpointIntervalMs) || checkpointIntervalMs < 10000) {
    throw new RangeError('checkpointIntervalMs must be at least 10000');
  }
  const savedState = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : undefined;
  let tracker = createEnergyTracker({ state: savedState, config });
  let lastCheckpointAt = savedState === undefined ? 0 : Date.now();

  function checkpoint() {
    writeStateAtomically(filePath, tracker.exportState());
    lastCheckpointAt = Date.now();
  }

  return {
    needsChargeReplay: () => tracker.needsChargeReplay(),
    replayBattery: snapshot => tracker.replayBattery(snapshot),
    recordSnapshot(snapshot) {
      if (!tracker.recordSnapshot(snapshot)) return false;
      if (Date.now() - lastCheckpointAt >= checkpointIntervalMs) checkpoint();
      return true;
    },
    addManualBackfill(input) {
      const previousState = tracker.exportState();
      const result = tracker.addManualBackfill(input);
      try {
        checkpoint();
      } catch (error) {
        tracker = createEnergyTracker({ state: previousState, config });
        throw error;
      }
      return result;
    },
    addManualGapEstimate(input) {
      const previousState = tracker.exportState();
      const result = tracker.addManualGapEstimate(input);
      try {
        checkpoint();
      } catch (error) {
        tracker = createEnergyTracker({ state: previousState, config });
        throw error;
      }
      return result;
    },
    checkpoint,
    overrideStart(input) {
      const previous = tracker.exportState();
      try {
        const result = tracker.overrideStart(input);
        checkpoint();
        return result;
      } catch (error) {
        tracker = createEnergyTracker({ state: previous, config });
        throw error;
      }
    },
    endSession(input) {
      const previous = tracker.exportState();
      const result = tracker.endSession(input);
      try { checkpoint(); }
      catch (error) { tracker = createEnergyTracker({ state: previous, config }); throw error; }
      return result;
    },
    getLastSnapshotAt: () => tracker.getLastSnapshotAt(),
    getEnergy(now) { return tracker.getEnergy(now); },
    getSessions(limit) { return tracker.getSessions(limit); }
  };
}

module.exports = { createFileEnergyStore };
