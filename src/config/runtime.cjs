'use strict';

const path = require('node:path');

const DEFAULT_CONFIG = Object.freeze({
  loggerIp: '192.168.0.210',
  loggerPort: 58899,
  localIp: '192.168.0.215',
  localPort: 8899,
  pollIntervalMs: 10000,
  requestTimeoutMs: 5000,
  heartbeatDelayMs: 300,
  interBlockDelayMs: 350,
  apiHost: '127.0.0.1',
  apiPort: 8080,
  energyStatePath: path.resolve(__dirname, '../../data/energy-state.json'),
  snapshotJournalDirectory: path.resolve(__dirname, '../../data/snapshots'),
  snapshotJournalMaxBytes: 256 * 1024 * 1024,
  energyCheckpointIntervalMs: 60000,
  gridAbsentMaxV: 30,
  gridPresentMinV: 180,
  gridConfirmationSamples: 2
});

function loadRuntimeConfig(env = process.env) {
  const config = {
    loggerIp: env.INVERTER_LOGGER_IP || DEFAULT_CONFIG.loggerIp,
    loggerPort: Number(env.INVERTER_LOGGER_PORT || DEFAULT_CONFIG.loggerPort),
    localIp: env.INVERTER_LOCAL_IP || DEFAULT_CONFIG.localIp,
    localPort: Number(env.INVERTER_LOCAL_PORT || DEFAULT_CONFIG.localPort),
    pollIntervalMs: Number(env.INVERTER_POLL_INTERVAL_MS || DEFAULT_CONFIG.pollIntervalMs),
    requestTimeoutMs: Number(env.INVERTER_REQUEST_TIMEOUT_MS || DEFAULT_CONFIG.requestTimeoutMs),
    heartbeatDelayMs: DEFAULT_CONFIG.heartbeatDelayMs,
    interBlockDelayMs: DEFAULT_CONFIG.interBlockDelayMs,
    apiHost: env.READINGS_API_HOST || DEFAULT_CONFIG.apiHost,
    apiPort: Number(env.READINGS_API_PORT || DEFAULT_CONFIG.apiPort),
    energyStatePath: env.ENERGY_STATE_PATH || DEFAULT_CONFIG.energyStatePath,
    snapshotJournalDirectory: env.SNAPSHOT_JOURNAL_DIRECTORY || DEFAULT_CONFIG.snapshotJournalDirectory,
    snapshotJournalMaxBytes: Number(env.SNAPSHOT_JOURNAL_MAX_BYTES ?? DEFAULT_CONFIG.snapshotJournalMaxBytes),
    energyCheckpointIntervalMs: Number(env.ENERGY_CHECKPOINT_INTERVAL_MS || DEFAULT_CONFIG.energyCheckpointIntervalMs),
    gridAbsentMaxV: Number(env.GRID_ABSENT_MAX_V ?? DEFAULT_CONFIG.gridAbsentMaxV),
    gridPresentMinV: Number(env.GRID_PRESENT_MIN_V ?? DEFAULT_CONFIG.gridPresentMinV),
    gridConfirmationSamples: Number(env.GRID_CONFIRMATION_SAMPLES ?? DEFAULT_CONFIG.gridConfirmationSamples)
  };

  if (!Number.isInteger(config.pollIntervalMs) || config.pollIntervalMs < 1000) {
    throw new RangeError('INVERTER_POLL_INTERVAL_MS must be at least 1000');
  }

  if (!Number.isInteger(config.energyCheckpointIntervalMs) || config.energyCheckpointIntervalMs < 10000) {
    throw new RangeError('ENERGY_CHECKPOINT_INTERVAL_MS must be at least 10000');
  }

  if (!Number.isSafeInteger(config.snapshotJournalMaxBytes) || config.snapshotJournalMaxBytes < 1) {
    throw new RangeError('SNAPSHOT_JOURNAL_MAX_BYTES must be a positive safe integer');
  }

  if (!Number.isFinite(config.gridAbsentMaxV) || config.gridAbsentMaxV < 0
    || !Number.isFinite(config.gridPresentMinV) || config.gridPresentMinV <= config.gridAbsentMaxV
    || config.gridPresentMinV > 300
    || !Number.isInteger(config.gridConfirmationSamples) || config.gridConfirmationSamples < 1) {
    throw new RangeError('invalid grid presence configuration');
  }

  return Object.freeze(config);
}

module.exports = { DEFAULT_CONFIG, loadRuntimeConfig };
