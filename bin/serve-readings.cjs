#!/usr/bin/env node
'use strict';

const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');
const { createStateStore } = require('../src/api/state-store.cjs');
const { createReadOnlyApiServer } = require('../src/api/server.cjs');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');
const { createReadingsService } = require('../src/runtime/readings-service.cjs');
const { createJsonlStore } = require('../src/energy/sample-store.cjs');
const { createEnergySessionTracker } = require('../src/energy/session-tracker.cjs');
const path = require('node:path');

async function main() {
  const config = loadRuntimeConfig();
  const store = createStateStore();
  const dataDirectory = process.env.INVERTER_DATA_DIR || path.resolve(__dirname, '..', 'data');
  const energyTracker = createEnergySessionTracker({
    sampleStore: createJsonlStore(path.join(dataDirectory, 'energy-samples.jsonl')),
    sessionStore: createJsonlStore(path.join(dataDirectory, 'outage-sessions.jsonl')),
    assumeFullOnStartup: config.assumeFullOnStartup
  });
  const api = createReadOnlyApiServer({
    store,
    host: config.apiHost,
    port: config.apiPort
  });
  const service = createReadingsService({
    client: createEybondClient(config),
    store,
    mappings: loadMappings(),
    intervalMs: config.pollIntervalMs,
    energyTracker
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
