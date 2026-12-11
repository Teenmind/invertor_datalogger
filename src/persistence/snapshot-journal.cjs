'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');

function hourKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 13);
}

function fileName(key) {
  return `${key.replace('T', '-')}.jsonl`;
}

function parseJournalRecord(line, filePath, lineNumber) {
  let record;
  try { record = JSON.parse(line); }
  catch (cause) {
    throw new Error(`invalid snapshot journal JSON at ${filePath}:${lineNumber}`, { cause });
  }
  if (record?.version !== 1 || record.type !== 'snapshot'
    || !record.snapshot || !Number.isFinite(Date.parse(record.snapshot.timestamp))) {
    throw new Error(`invalid snapshot journal record at ${filePath}:${lineNumber}`);
  }
  return record.snapshot;
}

async function truncateIncompleteTail(filePath) {
  const fileHandle = await fsp.open(filePath, 'r+');
  try {
    const stat = await fileHandle.stat();
    const chunkSize = 64 * 1024;
    let position = stat.size;
    while (position > 0) {
      const start = Math.max(0, position - chunkSize);
      const buffer = Buffer.alloc(position - start);
      const { bytesRead } = await fileHandle.read(buffer, 0, buffer.length, start);
      const newline = buffer.subarray(0, bytesRead).lastIndexOf(10);
      if (newline >= 0) {
        await fileHandle.truncate(start + newline + 1);
        return;
      }
      position = start;
    }
    await fileHandle.truncate(0);
  } finally {
    await fileHandle.close();
  }
}

function createSnapshotJournal({ directory, maxBytes = 256 * 1024 * 1024 } = {}) {
  if (typeof directory !== 'string' || !directory.trim()) {
    throw new TypeError('snapshot journal directory is required');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError('snapshot journal maxBytes must be a positive safe integer');
  }

  let handle = null;
  let activeKey = null;
  let lastTimestamp = null;
  let bytesSincePrune = 0;

  async function pruneOldFiles() {
    const names = (await fsp.readdir(directory))
      .filter(name => /^\d{4}-\d{2}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort();
    if (names.length < 2) return;

    const activeName = activeKey ? fileName(activeKey) : names[names.length - 1];
    const entries = await Promise.all(names.map(async name => ({
      name,
      size: (await fsp.stat(path.join(directory, name))).size
    })));
    let totalBytes = entries.reduce((sum, entry) => sum + entry.size, 0);
    for (const entry of entries) {
      if (totalBytes <= maxBytes) break;
      if (entry.name === activeName) continue;
      await fsp.unlink(path.join(directory, entry.name));
      totalBytes -= entry.size;
    }
  }

  async function recover({ afterTimestamp = null, onSnapshot } = {}) {
    if (typeof onSnapshot !== 'function') throw new TypeError('recovery callback is required');
    await fsp.mkdir(directory, { recursive: true });
    const files = (await fsp.readdir(directory))
      .filter(name => /^\d{4}-\d{2}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort();
    const startKey = afterTimestamp ? hourKey(afterTimestamp) : null;
    let latestSnapshot = null;
    let recoveredCount = 0;
    let skippedCount = 0;
    let truncatedTailCount = 0;

    for (const name of files) {
      const key = name.slice(0, -6).replace(/^(\d{4}-\d{2}-\d{2})-(\d{2})$/, '$1T$2');
      if (startKey && key < startKey) continue;
      const filePath = path.join(directory, name);
      const stat = await fsp.stat(filePath);
      const fileHandle = await fsp.open(filePath, 'r');
      let endsWithNewline = true;
      if (stat.size > 0) {
        const finalByte = Buffer.alloc(1);
        await fileHandle.read(finalByte, 0, 1, stat.size - 1);
        endsWithNewline = finalByte[0] === 10;
      }
      await fileHandle.close();
      const lines = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
      let lineNumber = 0;
      let truncateTail = false;
      for await (const line of lines) {
        lineNumber += 1;
        if (!line) continue;
        let snapshot;
        try { snapshot = parseJournalRecord(line, filePath, lineNumber); }
        catch (error) {
          if (!endsWithNewline) {
            truncatedTailCount += 1;
            truncateTail = true;
            continue;
          }
          throw error;
        }
        if (!latestSnapshot || Date.parse(snapshot.timestamp) > Date.parse(latestSnapshot.timestamp)) {
          latestSnapshot = snapshot;
        }
        if (afterTimestamp && Date.parse(snapshot.timestamp) <= Date.parse(afterTimestamp)) {
          skippedCount += 1;
          continue;
        }
        await onSnapshot(snapshot);
        recoveredCount += 1;
      }
      if (truncateTail) await truncateIncompleteTail(filePath);
      else if (!endsWithNewline) await fsp.appendFile(filePath, '\n');
    }

    lastTimestamp = afterTimestamp && (!latestSnapshot
      || Date.parse(afterTimestamp) > Date.parse(latestSnapshot.timestamp))
      ? afterTimestamp : latestSnapshot?.timestamp || null;
    await pruneOldFiles();
    return { latestSnapshot, recoveredCount, skippedCount, truncatedTailCount };
  }

  async function append(snapshot) {
    const timestampMs = Date.parse(snapshot?.timestamp);
    if (!Number.isFinite(timestampMs)) throw new TypeError('snapshot timestamp must be ISO 8601');
    if (lastTimestamp && timestampMs <= Date.parse(lastTimestamp)) return false;

    await fsp.mkdir(directory, { recursive: true });
    const key = hourKey(snapshot.timestamp);
    if (key !== activeKey) {
      if (handle) {
        const previousHandle = handle;
        handle = null;
        activeKey = null;
        await previousHandle.close();
      }
      const nextHandle = await fsp.open(path.join(directory, fileName(key)), 'a');
      handle = nextHandle;
      activeKey = key;
    }

    const record = `${JSON.stringify({ version: 1, type: 'snapshot', snapshot })}\n`;
    await handle.writeFile(record, 'utf8');
    await handle.datasync();
    lastTimestamp = snapshot.timestamp;
    bytesSincePrune += Buffer.byteLength(record, 'utf8');
    if (bytesSincePrune >= 1024 * 1024) {
      await pruneOldFiles();
      bytesSincePrune = 0;
    }
    return true;
  }

  async function close() {
    if (!handle) return;
    await handle.close();
    handle = null;
    activeKey = null;
  }

  return { recover, append, close };
}

module.exports = { createSnapshotJournal };
