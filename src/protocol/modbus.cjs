'use strict';

const { modbusCrc } = require('./crc.cjs');
const { encodeFrame } = require('./frame.cjs');

function createReadHoldingRegistersFrame({ transactionId, deviceCode, start, count }) {
  const request = Buffer.alloc(6);
  request[0] = 1;
  request[1] = 3;
  request.writeUInt16BE(start, 2);
  request.writeUInt16BE(count, 4);
  return encodeFrame(
    transactionId,
    deviceCode,
    1,
    4,
    Buffer.concat([request, modbusCrc(request)])
  );
}

function parseHoldingRegisters(payload, { start, count }) {
  if (!Buffer.isBuffer(payload) || payload.length < 5) throw new Error('empty or short response');
  if (!modbusCrc(payload.subarray(0, -2)).equals(payload.subarray(-2))) throw new Error('invalid CRC');
  if (payload[0] !== 1) throw new Error('unexpected slave address');
  if (payload[1] === 0x83) throw new Error(`Modbus exception: ${payload[2]}`);
  if (payload[1] !== 3 || payload[2] !== count * 2 || payload.length !== count * 2 + 5) {
    throw new Error('unexpected response format');
  }

  return Array.from({ length: count }, (_, index) => {
    const raw = payload.readUInt16BE(3 + index * 2);
    return { register: start + index, unsigned: raw, signed: payload.readInt16BE(3 + index * 2) };
  });
}

module.exports = { createReadHoldingRegistersFrame, parseHoldingRegisters };
