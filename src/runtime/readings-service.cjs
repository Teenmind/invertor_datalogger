'use strict';

const { READ_BLOCKS } = require('./poll-plan.cjs');
const { createPoller } = require('./poller.cjs');
const { createSnapshot } = require('../measurements/snapshot.cjs');

function createReadingsService({ client, store, energy, mappings, intervalMs }) {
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
        if (energy?.recordSnapshot(snapshot) === false) return;
        store.update(snapshot);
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
