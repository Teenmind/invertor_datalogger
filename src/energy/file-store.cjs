'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createEnergyTracker } = require('./tracker.cjs');

function writeStateAtomically(filePath, serialized) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const descriptor = fs.openSync(temporaryPath, 'wx');
    try {
      fs.writeFileSync(descriptor, serialized);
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
  const tracker = createEnergyTracker({ state: savedState, config, onEdit: checkpoint });
  let lastCheckpointAt = savedState === undefined ? 0 : Date.now();

  function checkpoint() {
    writeStateAtomically(filePath, tracker.serializeState());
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
    addManualBackfill: tracker.addManualBackfill,
    addManualGapEstimate: tracker.addManualGapEstimate,
    checkpoint,
    overrideStart: tracker.overrideStart,
    endSession: tracker.endSession,
    getLastSnapshotAt: () => tracker.getLastSnapshotAt(),
    getEnergy(now) { return tracker.getEnergy(now); },
    getSessions(limit) { return tracker.getSessions(limit); }
  };
}

module.exports = { createFileEnergyStore };
