'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDecision } = require('../bin/control-shelly.cjs');

test('only successive live grid readings grant leases; errors and stale readings revoke them', () => {
  const decide = createDecision(180, 2);
  function sample(time, value = 230, now = time, status = 'ok') {
    const timestamp = new Date(time).toISOString();
    return decide({ timestamp, status: 'ok', measurements: [
      { name: 'SMG grid voltage', value, quality: 'ok', unit: 'V' }
    ] }, { lastSnapshotAt: timestamp, status }, now);
  }
  assert.equal(sample(0), false);
  assert.equal(sample(10000), false);
  assert.equal(sample(20000), true);
  assert.equal(sample(20000), null);
  assert.equal(sample(20000, 230, 40000), false);
  assert.equal(sample(40000), false);
  assert.equal(sample(50000, 0), false);
  assert.equal(sample(60000, 120), false);
  assert.equal(sample(70000, 230, 70000, 'error'), false);
});
