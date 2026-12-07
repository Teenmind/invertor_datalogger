'use strict';

const { READ_BLOCKS } = require('./poll-plan.cjs');
const { createPoller } = require('./poller.cjs');
const { createSnapshot } = require('../measurements/snapshot.cjs');

function createReadingsService({ client, store, mappings, intervalMs, energyTracker = null }) {
  let poller;
  let identity;

  async function start() {
    identity = await client.connect();
    poller = createPoller({
      blocks: READ_BLOCKS,
      intervalMs,
      readBlock: client.readBlock,
      onSnapshot: registers => {
        const snapshot = createSnapshot({
          registers,
          mappings,
          deviceCode: identity.deviceCode,
          loggerId: identity.loggerId
        });
        store.update(snapshot, energyTracker?.ingest(snapshot) || null);
      },
      onError: error => store.recordError(error)
    });

    await poller.pollOnce();
    poller.start();
    return identity;
  }

  function stop() {
    poller?.stop();
    client.stop();
  }

  return { start, stop };
}

module.exports = { createReadingsService };
