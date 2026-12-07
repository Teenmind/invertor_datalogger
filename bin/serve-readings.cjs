#!/usr/bin/env node
'use strict';

const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');
const { createStateStore } = require('../src/api/state-store.cjs');
const { createReadOnlyApiServer } = require('../src/api/server.cjs');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');
const { createReadingsService } = require('../src/runtime/readings-service.cjs');

async function main() {
  const config = loadRuntimeConfig();
  const store = createStateStore();
  const api = createReadOnlyApiServer({
    store,
    host: config.apiHost,
    port: config.apiPort
  });
  const service = createReadingsService({
    client: createEybondClient(config),
    store,
    mappings: loadMappings(),
    intervalMs: config.pollIntervalMs
  });

  await api.start();
  console.log(`[API] http://${config.apiHost}:${config.apiPort}`);

  try {
    const identity = await service.start();
    console.log(`[LOGGER] ${identity.loggerId || 'unknown'} device=${identity.deviceCode}`);
    console.log('[API] GET /api/readings');
    console.log('[API] GET /api/health');
    await new Promise(resolve => process.once('SIGINT', resolve));
  } finally {
    service.stop();
    await api.stop();
  }
}

main().catch(error => {
  console.error(`[SERVER ERROR] ${error.message}`);
  process.exitCode = 1;
});
