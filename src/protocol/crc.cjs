'use strict';

function modbusCrc(buffer) {
  let crc = 0xffff;

  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }

  const result = Buffer.alloc(2);
  result.writeUInt16LE(crc);
  return result;
}

module.exports = { modbusCrc };
