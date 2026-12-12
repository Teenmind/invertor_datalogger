'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEybondClient } = require('../src/transport/eybond-client.cjs');

test('transport client exposes safe shutdown without opening a connection', () => {
  const client = createEybondClient({
    loggerIp: '127.0.0.1', loggerPort: 1,
    localIp: '127.0.0.1', localPort: 0,
    requestTimeoutMs: 100, heartbeatDelayMs: 0, interBlockDelayMs: 0
  });
  assert.doesNotThrow(() => client.stop());
});
