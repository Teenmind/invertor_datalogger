#!/usr/bin/env node
'use strict';

const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');
const { createSnapshot } = require('../src/measurements/snapshot.cjs');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');

async function main() {
  const config = loadRuntimeConfig();
  const mappings = loadMappings();
  const client = createEybondClient(config);
  process.once('SIGINT', () => client.stop());

  try {
    const result = await client.connectAndReadAll();
    const snapshot = createSnapshot({
      registers: result.registers,
      mappings,
      deviceCode: result.deviceCode
    });
    console.log(JSON.stringify(snapshot, null, 2));
  } finally {
    client.stop();
  }
}

main().catch(error => {
  console.error(`[READ ERROR] ${error.message}`);
  process.exitCode = 1;
});
