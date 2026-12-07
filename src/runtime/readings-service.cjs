'use strict';

const { READ_BLOCKS } = require('./poll-plan.cjs');
const { createPoller } = require('./poller.cjs');
const { createSnapshot } = require('../measurements/snapshot.cjs');

function createReadingsService({ client, store, energy, journal, mappings, intervalMs }) {
  let poller;
  let identity;

  async function restore() {
    if (!journal) return { latestSnapshot: null, recoveredCount: 0, skippedCount: 0 };
    const recovery = await journal.recover({
      afterTimestamp: energy?.getLastSnapshotAt?.() || null,
      onSnapshot(snapshot) {
        energy?.recordSnapshot(snapshot);
      }
    });
    if (recovery.latestSnapshot) store.update(recovery.latestSnapshot);
    if (recovery.recoveredCount > 0) energy?.checkpoint?.();
    return recovery;
  }

  async function start() {
    identity = await client.connect();
    poller = createPoller({
      blocks: READ_BLOCKS,
      intervalMs,
      readBlock: client.readBlock,
      onSnapshot: async registers => {
        const snapshot = createSnapshot({
          registers,
          mappings,
          deviceCode: identity.deviceCode,
          loggerId: identity.loggerId
        });
        if (journal && !(await journal.append(snapshot))) return;
        if (energy?.recordSnapshot(snapshot) === false) return;
        store.update(snapshot);
      },
      onError: error => store.recordError(error)
    });

    await poller.pollOnce();
    poller.start();
    return identity;
  }

  async function stop() {
    poller?.stop();
    client.stop();
    try {
      energy?.checkpoint?.();
    } finally {
      await journal?.close?.();
    }
  }

  return { restore, start, stop };
}

module.exports = { createReadingsService };
