#!/usr/bin/env node
'use strict';

const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');
const { createSnapshot } = require('../src/measurements/snapshot.cjs');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');
const { READ_BLOCKS } = require('../src/runtime/poll-plan.cjs');
const { createPoller } = require('../src/runtime/poller.cjs');

async function main() {
  const config = loadRuntimeConfig();
  const mappings = loadMappings();
  const client = createEybondClient(config);
  process.once('SIGINT', () => client.stop());

  try {
    const identity = await client.connect();
    const poller = createPoller({
      blocks: READ_BLOCKS,
      intervalMs: config.pollIntervalMs,
      readBlock: client.readBlock,
      onSnapshot: registers => console.log(JSON.stringify(createSnapshot({
        registers,
        mappings,
        registerBlocks: READ_BLOCKS,
        deviceCode: identity.deviceCode,
        loggerId: identity.loggerId
      }))),
      onError: error => console.error(`[POLL ERROR] ${error.message}`)
    });

    await poller.pollOnce();
    poller.start();
    await new Promise(resolve => process.once('SIGINT', resolve));
    poller.stop();
  } finally {
    client.stop();
  }
}

main().catch(error => {
  console.error(`[READ ERROR] ${error.message}`);
  process.exitCode = 1;
});
