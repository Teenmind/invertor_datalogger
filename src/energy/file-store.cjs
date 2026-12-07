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

function createFileEnergyStore({ filePath, config } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new TypeError('energy state file path is required');
  const savedState = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : undefined;
  let tracker = createEnergyTracker({ state: savedState, config });

  return {
    recordSnapshot(snapshot) {
      const previousState = tracker.exportState();
      if (!tracker.recordSnapshot(snapshot)) return false;
      try {
        writeStateAtomically(filePath, tracker.exportState());
      } catch (error) {
        tracker = createEnergyTracker({ state: previousState, config });
        throw error;
      }
      return true;
    },
    addManualBackfill(input) {
      const previousState = tracker.exportState();
      const result = tracker.addManualBackfill(input);
      try {
        writeStateAtomically(filePath, tracker.exportState());
      } catch (error) {
        tracker = createEnergyTracker({ state: previousState, config });
        throw error;
      }
      return result;
    },
    getEnergy(now) { return tracker.getEnergy(now); },
    getSessions(limit) { return tracker.getSessions(limit); }
  };
}

module.exports = { createFileEnergyStore };
