'use strict';

function createPoller({ blocks, readBlock, intervalMs = 10000, onSnapshot, onError }) {
  if (typeof readBlock !== 'function') throw new TypeError('readBlock must be a function');
  if (!Number.isInteger(intervalMs) || intervalMs < 1000) throw new RangeError('intervalMs must be at least 1000');

  let timer = null;
  let running = false;

  async function pollOnce() {
    const registers = new Map();
    for (const block of blocks) {
      let values;
      try { values = await readBlock(block); }
      catch (error) {
        if (error && typeof error === 'object') error.pollerStage = 'transport';
        throw error;
      }
      for (const [address, value] of values) registers.set(address, value);
    }
    try { await onSnapshot?.(registers); }
    catch (error) {
      if (error && typeof error === 'object') error.pollerStage = 'snapshot';
      throw error;
    }
    return registers;
  }

  function schedule() {
    if (!running) return;
    timer = setTimeout(async () => {
      try {
        await pollOnce();
      } catch (error) {
        onError?.(error);
      } finally {
        schedule();
      }
    }, intervalMs);
  }

  return {
    pollOnce,
    start() {
      if (running) return;
      running = true;
      schedule();
    },
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    get running() { return running; }
  };
}

module.exports = { createPoller };
