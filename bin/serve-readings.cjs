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
const { createController } = require('../src/shelly/controller.cjs');

function waitForShutdownSignal() {
  return new Promise(resolve => {
    const cleanup = () => {
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    };
    const onSigint = () => { cleanup(); resolve('SIGINT'); };
    const onSigterm = () => { cleanup(); resolve('SIGTERM'); };
    process.once('SIGINT', onSigint);
    process.once('SIGTERM', onSigterm);
  });
}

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
  const journal = createSnapshotJournal({
    directory: config.snapshotJournalDirectory,
    maxBytes: config.snapshotJournalMaxBytes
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

  const plug = process.env.SHELLY_HOST
    ? createController({ host: process.env.SHELLY_HOST, store, config })
    : undefined;
  const api = createReadOnlyApiServer({
    plug,
    store,
    energy,
    host: config.apiHost,
    port: config.apiPort
  });
  await api.start();
  console.log(`[API] http://${config.apiHost}:${config.apiPort}`);

  try {
    const shutdownSignal = waitForShutdownSignal();
    void plug?.start();
    const identity = await service.start();
    if (identity) console.log(`[LOGGER] ${identity.loggerId || 'unknown'} device=${identity.deviceCode}`);
    else console.log('[LOGGER] Not connected; reconnect attempts are scheduled');
    console.log('[API] GET /api/readings');
    console.log('[API] GET /api/health');
    console.log('[API] GET /api/energy');
    console.log('[API] GET /api/outage-sessions');
    await shutdownSignal;
  } finally {
    try {
      await plug?.stop();
      await service.stop();
    } finally {
      await api.stop();
    }
  }
}

main().catch(error => {
  console.error(`[SERVER ERROR] ${error.message}`);
  process.exitCode = 1;
});
