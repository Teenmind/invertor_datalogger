'use strict';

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
  assumeFullOnStartup: false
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
    assumeFullOnStartup: env.INVERTER_ASSUME_FULL_ON_STARTUP === 'true'
  };

  if (!Number.isInteger(config.pollIntervalMs) || config.pollIntervalMs < 1000) {
    throw new RangeError('INVERTER_POLL_INTERVAL_MS must be at least 1000');
  }

  return Object.freeze(config);
}

module.exports = { DEFAULT_CONFIG, loadRuntimeConfig };
