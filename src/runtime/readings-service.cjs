'use strict';

const { READ_BLOCKS } = require('./poll-plan.cjs');
const { createPoller } = require('./poller.cjs');
const { createSnapshot, signedInt16 } = require('../measurements/snapshot.cjs');

function createReadingsService({ client, store, energy, journal, mappings, intervalMs }) {
  let poller = null;
  let identity;
  let running = false;
  let connecting = false;
  let reconnectTimer = null;
  let reconnectAttempts = 0;

  const reconnectDelay = () => Math.min(1000 * (2 ** reconnectAttempts++), 30000);

  async function restore() {
    if (!journal) return { latestSnapshot: null, recoveredCount: 0, skippedCount: 0 };
    const checkpoint = energy?.getLastSnapshotAt?.() || null;
    const rebuildCharge = energy?.needsChargeReplay?.();
    const recovery = await journal.recover({
      afterTimestamp: rebuildCharge ? null : checkpoint,
      onSnapshot(snapshot) {
        if (rebuildCharge && Date.parse(snapshot.timestamp) <= Date.parse(checkpoint)) energy.replayBattery(snapshot);
        else energy?.recordSnapshot(snapshot);
      }
    });
    if (recovery.latestSnapshot) {
      // Older journals stored signed channels as unsigned measurements.
      const latest = recovery.latestSnapshot;
      const signedMappings = new Map(mappings.filter(mapping => mapping.signed)
        .map(mapping => [mapping.register, mapping]));
      store.update({ ...latest, measurements: latest.measurements.map(item => {
        const mapping = signedMappings.get(item.register);
        return mapping && Number.isInteger(item.raw)
          ? { ...item, value: signedInt16(item.raw) / mapping.scale } : item;
      }) });
    }
    if (recovery.recoveredCount > 0) energy?.checkpoint?.();
    return recovery;
  }

  function createServicePoller() {
    return createPoller({
      blocks: READ_BLOCKS,
      intervalMs,
      readBlock: client.readBlock,
      onSnapshot: async registers => {
        const snapshot = createSnapshot({
          registers,
          mappings,
          registerBlocks: READ_BLOCKS,
          deviceCode: identity.deviceCode,
          loggerId: identity.loggerId
        });
        if (journal && !(await journal.append(snapshot))) return;
        if (energy?.recordSnapshot(snapshot) === false) return;
        store.update(snapshot);
      },
      onError: handlePollError
    });
  }

  function scheduleReconnect(error) {
    if (!running || reconnectTimer) return;
    poller?.stop();
    poller = null;
    const delayMs = reconnectDelay();
    console.error(`[LOGGER] ${error.message}; reconnecting in ${delayMs}ms`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectAndPoll(true);
    }, delayMs);
  }

  function handlePollError(error) {
    store.recordError(error);
    if (error.pollerStage === 'transport') scheduleReconnect(error);
  }

  async function connectAndPoll(isReconnect) {
    if (!running || connecting) return;
    connecting = true;
    let retryError = null;
    try {
      identity = isReconnect && typeof client.reconnect === 'function'
        ? await client.reconnect() : await client.connect();
      poller = createServicePoller();
      try {
        await poller.pollOnce();
      } catch (error) {
        if (error.pollerStage === 'transport') throw error;
        store.recordError(error);
      }
      if (!running) {
        poller.stop();
        poller = null;
        return;
      }
      poller.start();
      reconnectAttempts = 0;
      if (isReconnect) console.log(`[LOGGER] Reconnected: ${identity.loggerId || 'unknown'} device=${identity.deviceCode}`);
    } catch (error) {
      retryError = error;
      store.recordError(error);
      poller?.stop();
      poller = null;
    } finally {
      connecting = false;
      if (retryError) scheduleReconnect(retryError);
    }
  }

  async function start() {
    if (running) return identity;
    running = true;
    await connectAndPoll(false);
    return identity || null;
  }

  async function stop() {
    running = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    poller?.stop();
    poller = null;
    client.stop();
    try {
      energy?.checkpoint?.();
    } finally {
      await journal?.close?.();
    }
  }

  return { restore, start, stop };
}

module.exports = { createReadingsService };
