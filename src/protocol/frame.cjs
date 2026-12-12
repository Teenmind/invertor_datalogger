'use strict';

const HEADER_SIZE = 8;

function encodeFrame(transactionId, deviceCode, address, functionCode, payload) {
  if (!Buffer.isBuffer(payload)) throw new TypeError('payload must be a Buffer');

  const header = Buffer.alloc(HEADER_SIZE);
  header.writeUInt16BE(transactionId, 0);
  header.writeUInt16BE(deviceCode, 2);
  header.writeUInt16BE(payload.length + 2, 4);
  header[6] = address;
  header[7] = functionCode;
  return Buffer.concat([header, payload]);
}

function frameLengthFromHeader(header) {
  if (header.length < HEADER_SIZE) throw new RangeError('incomplete frame header');
  const payloadLength = header.readUInt16BE(4);
  if (payloadLength < 2 || payloadLength > 8192) throw new RangeError('invalid frame length');
  return payloadLength + 6;
}

module.exports = { HEADER_SIZE, encodeFrame, frameLengthFromHeader };
