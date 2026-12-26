'use strict';

const leaseSeconds = 10;
const heartbeatMs = 2000;
const maxAgeMs = 20000;

function hasLiveReading(snapshot, health, now) {
  const time = Date.parse(snapshot?.timestamp);
  return health.status === 'ok' && snapshot && snapshot.status === 'ok' &&
    health.lastSnapshotAt === snapshot.timestamp && Number.isFinite(time) &&
    time <= now && now - time < maxAgeMs;
}

function createDecision(minV, confirmations) {
  let previous = null;
  let count = 0;
  return function decide(snapshot, health, now) {
    if (!snapshot || health.status !== 'ok') {
      if (previous !== null && now >= previous && now - previous < maxAgeMs) return null;
      previous = null;
      count = 0;
      return false;
    }
    const time = Date.parse(snapshot.timestamp);
    const grid = snapshot.measurements?.find(item => item.name === 'SMG grid voltage');
    if (!hasLiveReading(snapshot, health, now) || grid?.quality !== 'ok' ||
        grid.unit !== 'V' || !Number.isFinite(grid.value) || grid.value < minV || grid.value > 300) {
      previous = null;
      count = 0;
      return false;
    }
    if (time === previous) return count >= confirmations; // A heartbeat is not another grid confirmation.
    if (previous === null || time < previous || time - previous >= maxAgeMs) {
      count = 0;
    } else {
      count++;
    }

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

function createController({ host, store, config, request = json, now = Date.now }) {
  const rpc = 'http://' + host + '/rpc/';
  // Construct after recovery. Only a subsequent live poll may grant power.
  const restored = store.getSnapshot();
  const reset = () => createDecision(config.gridPresentMinV, Math.max(2, config.gridConfirmationSamples));
  let decide = reset();
  let mode = 'auto';
  let timer;
  let stopped = false;
  let pending = Promise.resolve();

  function output() {
    if (stopped || mode === 'off') return false;
    const snapshot = store.getSnapshot();
    const health = store.getHealth();
    const time = now();
    if (snapshot === restored) return false;
    if (mode === 'auto') return decide(snapshot, health, time);
    // Manual On bypasses grid voltage only. Leave a missed poll to the local timer.
    if (health.status !== 'ok') return null;
    return hasLiveReading(snapshot, health, time);
  }

  function refresh() {
    // Evaluate when the previous RPC finishes so queued work cannot replay an old ON.
    const result = pending.then(async () => {
      const on = output();
      if (on === null) return; // On a transient read failure let the plug timer run.
      await request(rpc + 'Switch.Set?id=0&on=' + on + (on ? '&toggle_after=' + leaseSeconds : ''));
    });
    pending = result.catch(() => {});
    return result;
  }

  async function heartbeat() {
    try {
      await refresh();
    } catch (error) {
      // An unreachable plug must expire locally. Retry without cycling the relay.
      console.error('[Shelly]', error.message);
    }
    if (!stopped) timer = setTimeout(heartbeat, heartbeatMs);
  }

  return {
    start: heartbeat,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await refresh().catch(error => console.error('[Shelly OFF]', error.message));
    },
    async status() {
      const state = await request(rpc + 'Switch.GetStatus?id=0');
      if (typeof state.output !== 'boolean') throw new Error('invalid plug status');
      return { mode, on: state.output, powerW: Number.isFinite(state.apower) ? state.apower : null };
    },
    async setMode(next) {
      if (stopped) throw new Error('controller stopping');
      if (mode === next && next === 'auto') return;
      if (next === 'on' && (store.getSnapshot() === restored ||
          !hasLiveReading(store.getSnapshot(), store.getHealth(), now()))) {
        throw new Error('Manual On requires live inverter readings');
      }
      decide = reset();
      mode = next;
      await refresh();
    }
  };
}

module.exports = { createController, createDecision };
