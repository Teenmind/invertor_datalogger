#!/usr/bin/env node
'use strict';

const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');
const { createStateStore } = require('../src/api/state-store.cjs');
const { createReadOnlyApiServer } = require('../src/api/server.cjs');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');
const { createReadingsService } = require('../src/runtime/readings-service.cjs');
const { createFileEnergyStore } = require('../src/energy/file-store.cjs');
const { createSnapshotJournal } = require('../src/persistence/snapshot-journal.cjs');

async function main() {
  const config = loadRuntimeConfig();
  const store = createStateStore();
  const energy = createFileEnergyStore({
    filePath: config.energyStatePath,
    config: {
      gridAbsentMaxV: config.gridAbsentMaxV,
      gridPresentMinV: config.gridPresentMinV,
      confirmationSamples: config.gridConfirmationSamples
    },
    checkpointIntervalMs: config.energyCheckpointIntervalMs
  });
  const journal = createSnapshotJournal({ directory: config.snapshotJournalDirectory });
  const api = createReadOnlyApiServer({
    store,
    energy,
    host: config.apiHost,
    port: config.apiPort
  });
  const service = createReadingsService({
    client: createEybondClient(config),
    store,
    energy,
    journal,
    mappings: loadMappings(),
    intervalMs: config.pollIntervalMs
  });

  const recovery = await service.restore();
  if (recovery.recoveredCount || recovery.truncatedTailCount) {
    console.log(`[RECOVERY] replayed=${recovery.recoveredCount} skipped=${recovery.skippedCount} truncatedTail=${recovery.truncatedTailCount}`);
  }

  await api.start();
  console.log(`[API] http://${config.apiHost}:${config.apiPort}`);

  try {
    const identity = await service.start();
    console.log(`[LOGGER] ${identity.loggerId || 'unknown'} device=${identity.deviceCode}`);
    console.log('[API] GET /api/readings');
    console.log('[API] GET /api/health');
    console.log('[API] GET /api/energy');
    console.log('[API] GET /api/outage-sessions');
    await new Promise(resolve => process.once('SIGINT', resolve));
  } finally {
    await service.stop();
    await api.stop();
  }
}

main().catch(error => {
  console.error(`[SERVER ERROR] ${error.message}`);
  process.exitCode = 1;
});
