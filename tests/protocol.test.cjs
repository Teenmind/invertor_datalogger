'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { modbusCrc } = require('../src/protocol/crc.cjs');
const { encodeFrame, frameLengthFromHeader } = require('../src/protocol/frame.cjs');
const { createReadHoldingRegistersFrame, parseHoldingRegisters } = require('../src/protocol/modbus.cjs');
const { loadMappings } = require('../src/measurements/load-mappings.cjs');

test('calculates the standard Modbus CRC', () => {
  assert.equal(modbusCrc(Buffer.from('01030000000a', 'hex')).toString('hex'), 'c5cd');
});

test('encodes and measures a frame without network access', () => {
  const frame = encodeFrame(2, 0x1234, 1, 4, Buffer.from('abcd', 'hex'));
  assert.equal(frameLengthFromHeader(frame), frame.length);
  assert.equal(frame.readUInt16BE(0), 2);
});

test('creates a read request with CRC', () => {
  const frame = createReadHoldingRegistersFrame({ transactionId: 2, deviceCode: 7, start: 201, count: 2 });
  assert.equal(frame.subarray(-2).toString('hex'), '1435');
});

test('parses signed and unsigned holding registers', () => {
  const body = Buffer.from([1, 3, 4, 0, 100, 0xff, 0x9c]);
  const payload = Buffer.concat([body, modbusCrc(body)]);
  assert.deepEqual(parseHoldingRegisters(payload, { start: 10, count: 2 }), [
    { register: 10, unsigned: 100, signed: 100 },
    { register: 11, unsigned: 65436, signed: -100 }
  ]);
});

test('loads mappings from separate JSON files', () => {
  const mappings = loadMappings();
  assert.equal(mappings.length, 15);
  assert.ok(mappings.some(mapping => mapping.source === 'smg-ii.json'));
  assert.ok(mappings.every(mapping => mapping.confidence === 'unknown'));
});
