#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { loadRuntimeConfig } = require('../src/config/runtime.cjs');

function createStats() {
  return { count: 0, sum: 0, min: Infinity, max: -Infinity, frequencies: new Map() };
}

function add(stats, value) {
  stats.count += 1;
  stats.sum += value;
  stats.min = Math.min(stats.min, value);
  stats.max = Math.max(stats.max, value);
  stats.frequencies.set(value, (stats.frequencies.get(value) || 0) + 1);
}

function summarize(stats) {
  if (!stats.count) return null;
  const common = [...stats.frequencies.entries()]
    .sort((left, right) => right[1] - left[1] || left[0] - right[0])
    .slice(0, 3)
    .map(([value]) => value)
    .join(',');
  return {
    count: stats.count,
    mean: Number((stats.sum / stats.count).toFixed(2)),
    min: stats.min,
    max: stats.max,
    common
  };
}

async function main() {
  const config = loadRuntimeConfig();
  const directory = path.resolve(process.argv[2] || config.snapshotJournalDirectory);
  const files = (await fs.promises.readdir(directory))
    .filter(name => /^\d{4}-\d{2}-\d{2}-\d{2}\.jsonl$/.test(name))
    .sort();
  const registers = new Map();
  let rawSampleCount = 0;
  let missingRawSampleCount = 0;

  for (const file of files) {
    const lines = readline.createInterface({
      input: fs.createReadStream(path.join(directory, file)),
      crlfDelay: Infinity
    });
    let lineNumber = 0;
    for await (const line of lines) {
      lineNumber += 1;
      if (!line) continue;
      let snapshot;
      try { snapshot = JSON.parse(line).snapshot; }
      catch (cause) {
        throw new Error(`invalid JSON in ${file}:${lineNumber}`, { cause });
      }
      if (!Array.isArray(snapshot?.rawRegisters) || snapshot.rawRegisters.length === 0) {
        missingRawSampleCount += 1;
        continue;
      }

      const grid = snapshot.measurements?.find(item => item.name === 'SMG grid voltage');
      const gridValue = grid?.quality === 'ok' ? grid.value : null;
      const group = Number.isFinite(gridValue)
        ? gridValue > config.gridPresentMinV ? 'gridPresent'
          : gridValue < config.gridAbsentMaxV ? 'gridAbsent' : null
        : null;
      if (!group) continue;
      rawSampleCount += 1;

      for (const raw of snapshot.rawRegisters) {
        if (!Number.isInteger(raw.register) || !Number.isInteger(raw.signed)) continue;
        let row = registers.get(raw.register);
        if (!row) {
          row = { register: raw.register, block: raw.block, gridPresent: createStats(), gridAbsent: createStats() };
          registers.set(raw.register, row);
        }
        add(row[group], raw.signed);
      }
    }
  }

  if (registers.size === 0) {
    console.log(`No raw-register samples with classifiable grid voltage found in ${directory}.`);
    if (missingRawSampleCount) {
      console.log(`${missingRawSampleCount} existing snapshots have no rawRegisters field; old journals cannot recover discarded register values.`);
    }
    console.log('Start the read-only poller to collect new raw-register snapshots, then run this report again.');
    return;
  }

  const report = [...registers.values()].map(row => {
    const present = summarize(row.gridPresent);
    const absent = summarize(row.gridAbsent);
    return {
      register: row.register,
      block: row.block,
      gridOnN: present?.count ?? 0,
      gridOnMean: present?.mean ?? null,
      gridOffN: absent?.count ?? 0,
      gridOffMean: absent?.mean ?? null,
      deltaOnMinusOff: present && absent ? Number((present.mean - absent.mean).toFixed(2)) : null,
      gridOnRange: present ? `${present.min}..${present.max}` : '',
      gridOffRange: absent ? `${absent.min}..${absent.max}` : '',
      gridOnCommon: present?.common ?? '',
      gridOffCommon: absent?.common ?? ''
    };
  }).sort((left, right) => {
    if (left.deltaOnMinusOff === null) return 1;
    if (right.deltaOnMinusOff === null) return -1;
    return Math.abs(right.deltaOnMinusOff) - Math.abs(left.deltaOnMinusOff);
  });

  console.log(`Classifiable raw snapshots: ${rawSampleCount}; omitted legacy/no-raw snapshots: ${missingRawSampleCount}`);
  console.log(`Grid thresholds: absent < ${config.gridAbsentMaxV} V; present > ${config.gridPresentMinV} V (candidate SMG grid voltage mapping).`);
  console.table(report);
}

main().catch(error => {
  console.error(`[REGISTER ANALYSIS ERROR] ${error.message}`);
  process.exitCode = 1;
});
