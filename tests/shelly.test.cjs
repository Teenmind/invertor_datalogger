'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createController, createDecision } = require('../src/shelly/controller.cjs');
const { createStateStore } = require('../src/api/state-store.cjs');

test('only advancing grid samples qualify Auto; repeated readings can maintain it', () => {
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
  assert.equal(sample(20000), true);
  assert.equal(sample(20000, 230, 22000, 'error'), null);
  assert.equal(sample(20000, 230, 24000), true);
  assert.equal(sample(20000, 230, 40000), false);
  assert.equal(sample(40000), false);
  assert.equal(sample(50000, 0), false);
  assert.equal(sample(60000, 120), false);
  assert.equal(sample(70000, 230, 70000, 'error'), false);
});

function fixture(t, restored = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const store = createStateStore();
  if (restored) sample();
  const commands = [];
  const controller = createController({
    host: 'offline.invalid', store,
    config: { gridPresentMinV: 180, gridConfirmationSamples: 2 },
    async request(url) {
      commands.push(new URL(url).search);
      return {};
    }
  });
  function sample(value = 230) {
    store.update({ timestamp: new Date().toISOString(), status: 'ok', measurements: [
      { name: 'SMG grid voltage', quality: 'ok', unit: 'V', value }
    ] });
  }
  async function tick(ms) {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  }
  return { controller, store, sample, tick, commands };
}

const on = '?id=0&on=true&toggle_after=10';
const off = '?id=0&on=false';

test('renew between polls, skip a failed reading and immediately revoke on grid loss', async t => {
  const { controller, store, sample, tick, commands } = fixture(t);
  sample();
  await controller.start();
  await tick(2000);
  await tick(2000);
  assert.ok(commands.every(command => command === off));
  await tick(6000);
  sample();
  await tick(2000);
  assert.equal(commands.at(-1), off);
  await tick(8000);
  sample();
  await tick(2000);
  await tick(2000);
  assert.deepEqual(commands.slice(-2), [on, on]);
  store.recordError(new Error('missed poll'));
  const before = commands.length;
  await tick(2000);
  assert.equal(commands.length, before);
  sample();
  await tick(2000);
  assert.equal(commands.at(-1), on);
  sample(0);
  await tick(2000);
  assert.equal(commands.at(-1), off);
  await controller.stop();
});

test('manual On uses the same local timer, Off and shutdown cancel renewal', async t => {
  const { controller, commands, tick, sample } = fixture(t);
  sample();
  await controller.start();
  await controller.setMode('on');
  await tick(2000);
  assert.deepEqual(commands.slice(-2), [on, on]);
  await controller.setMode('off');
  assert.equal(commands.at(-1), off);
  await controller.setMode('on');
  await controller.stop();
  assert.equal(commands.at(-1), off);
  const count = commands.length;
  await tick(12000);
  assert.equal(commands.length, count);
});

test('manual On allows battery with live data but cannot renew through telemetry loss', async t => {
  const { controller, store, commands, tick, sample } = fixture(t, true);
  await controller.start();
  await assert.rejects(controller.setMode('on'), /live inverter/);
  await tick(2000);
  sample(0);
  await controller.setMode('on');
  assert.equal(commands.at(-1), on);
  store.recordError(new Error('disconnected'));
  const count = commands.length;
  for (let i = 0; i < 6; i++) await tick(2000);
  assert.equal(commands.length, count);
  await assert.rejects(controller.setMode('on'), /live inverter/);
  sample(0);
  await tick(2000);
  assert.equal(commands.at(-1), on);
  await tick(18000);
  assert.equal(commands.at(-1), off);
  await controller.stop();
});

test('a plug RPC timeout does not trigger Off, and the next heartbeat renews', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  t.mock.method(console, 'error', () => {});
  const store = createStateStore();
  const commands = [];
  let expiredAt;
  let reachable = true;
  const controller = createController({
    host: 'offline.invalid', store,
    config: { gridPresentMinV: 180, gridConfirmationSamples: 2 },
    async request(url) {
      const query = new URL(url);
      commands.push(query.search);
      if (!reachable) throw new Error('timeout');
      expiredAt = Date.now() + Number(query.searchParams.get('toggle_after')) * 1000;
    }
  });
  async function beat() {
    t.mock.timers.tick(2000);
    await new Promise(resolve => setImmediate(resolve));
  }
  await controller.start();
  const timestamp = new Date().toISOString();
  store.update({ timestamp, status: 'ok', measurements: [] });
  await controller.setMode('on');
  assert.equal(expiredAt, 10000);
  reachable = false;
  await beat();
  assert.equal(expiredAt, 10000);
  reachable = true;
  await beat();
  assert.equal(expiredAt, 14000);
  assert.deepEqual(commands.slice(1), [on, on, on]);
  reachable = false;
  for (let n = 0; n < 5; n++) await beat();
  assert.equal(Date.now(), expiredAt);
  await controller.stop();
});
