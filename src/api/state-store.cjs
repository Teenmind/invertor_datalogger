'use strict';

function createStateStore() {
  let snapshot = null;
  let lastError = null;

  return {
    update(nextSnapshot) {
      snapshot = nextSnapshot;
      lastError = null;
    },
    recordError(error) {
      lastError = { message: error.message, timestamp: new Date().toISOString() };
    },
    getSnapshot() {
      return snapshot;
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
