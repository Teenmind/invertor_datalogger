'use strict';

// Run alongside serve-readings, never against a replay file.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const leaseSeconds = 30;
const maxAgeMs = 20000;

function createDecision(minV, confirmations) {
  let previous = null;
  let count = 0;
  return function decide(snapshot, health, now) {
    const time = Date.parse(snapshot.timestamp);
    const grid = snapshot.measurements?.find(item => item.name === 'SMG grid voltage');
    if (health.status !== 'ok' || snapshot.status !== 'ok' ||
        health.lastSnapshotAt !== snapshot.timestamp || !Number.isFinite(time) ||
        time > now || now - time >= maxAgeMs || grid?.quality !== 'ok' ||
        grid.unit !== 'V' || !Number.isFinite(grid.value) || grid.value < minV || grid.value > 300) {
      previous = null;
      count = 0;
      return false;
    }
    if (time === previous) return null; // Never renew on a cached reading.
    if (previous === null || time < previous || time - previous >= maxAgeMs) count = 0;
    // First timestamp is only a baseline: it could have been restored at startup.
    count = previous !== null && time > previous ? count + 1 : 0;
    previous = time;
    return count >= confirmations;
  };
}

async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'error' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const data = await response.json();
  if (data.error) throw new Error(data.error.message);
  return data;
}

async function main() {
  const host = process.env.SHELLY_HOST;
  if (!host) throw new Error('Set SHELLY_HOST to the plug LAN address');
  const rpc = 'http://' + host + '/rpc/';
  const api = process.env.READINGS_API_URL || 'http://127.0.0.1:8080';
  const { loadRuntimeConfig } = require('../src/config/runtime.cjs');
  const config = loadRuntimeConfig();
  const reset = () => createDecision(config.gridPresentMinV, Math.max(2, config.gridConfirmationSamples));
  let decide = reset();
  let stopping = false;
  process.once('SIGINT', () => { stopping = true; });
  process.once('SIGTERM', () => { stopping = true; });
  const set = on => json(rpc + 'Switch.Set?id=0&on=' + on + (on ? '&toggle_after=' + leaseSeconds : ''));
  let mode = 'auto';
  let pending = Promise.resolve();
  function command(on) {
    const result = pending.then(async () => {
      const output = !stopping && (mode === 'on' || (mode === 'auto' && on));
      await set(output);
      return output;
    });
    pending = result.catch(() => {});
    return result;
  }
  const { createReadOnlyApiServer } = require('../src/api/server.cjs');
  const server = createReadOnlyApiServer({
    host: process.env.SHELLY_API_HOST || '127.0.0.1',
    port: Number(process.env.SHELLY_API_PORT || 8081),
    plug: {
      async status() {
        const state = await json(rpc + 'Switch.GetStatus?id=0');
        if (typeof state.output !== 'boolean') throw new Error('invalid plug status');
        return { mode, on: state.output, powerW: Number.isFinite(state.apower) ? state.apower : null };
      },
      async setMode(next) {
        if (mode === next && next === 'auto') return;
        decide = reset();
        mode = next;
        await command(false); // Auto starts off until fresh grid confirmations.
      }
    }
  });
  await server.start();
  let lastOutput = null;
  try {
    while (!stopping) {
      try {
        if (mode === 'on') {
          await command(false); // Manual mode renews the lease independently of readings.
          await sleep(2000);
          continue;
        }
        const snapshot = await json(api + '/api/readings');
        const health = await json(api + '/api/health');
        const on = decide(snapshot, health, Date.now());
        if (on !== null && !stopping) {
          const output = await command(on);
          if (lastOutput !== output) console.log(new Date().toISOString(), output ? 'ON (30s lease)' : 'OFF');
          lastOutput = output;
        }
      } catch (error) {
        decide = reset();
        lastOutput = null;
        console.error('[Shelly]', error.message);
        await command(false).catch(err => console.error('[Shelly OFF]', err.message));
      }
      if (!stopping) await sleep(2000);
    }
  } finally {
    try { await command(false); } finally { await server.stop(); }
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { createDecision };
