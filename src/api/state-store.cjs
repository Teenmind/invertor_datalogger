'use strict';

function createStateStore() {
  let snapshot = null;
  let energy = null;
  let lastError = null;

  return {
    update(nextSnapshot, nextEnergy = null) {
      snapshot = nextSnapshot;
      energy = nextEnergy;
      lastError = null;
    },
    recordError(error) {
      lastError = { message: error.message, timestamp: new Date().toISOString() };
    },
    getSnapshot() {
      return snapshot;
    },
    getEnergy() {
      return energy;
    },
    getHealth() {
      return {
        status: lastError ? 'error' : snapshot ? 'ok' : 'starting',
        lastSnapshotAt: snapshot?.timestamp || null,
        lastError
      };
    }
  };
}

module.exports = { createStateStore };
