
const net = require('node:net');
const dgram = require('node:dgram');

const LOGGER_IP = '192.168.0.210';
const LOGGER_PORT = 58899;
const LOCAL_IP = '192.168.0.215';
const LOCAL_PORT = 8899;

const BLOCKS = [
  { start: 201, count: 34, name: 'SMG-II telemetry' },
  { start: 171, count: 14, name: 'Device identification' },
  { start: 80, count: 12, name: 'Alternative AC telemetry' },
  { start: 345, count: 5, name: 'Alternative battery telemetry' },
  { start: 643, count: 1, name: 'Rated power candidate' },
];

const udp = dgram.createSocket('udp4');
const registers = new Map();

let activeSocket;
let finished = false;
let requestTimer;
let transactionId = 1;
let pending = null;
let deviceCode = 0;
let blockIndex = 0;

function frame(tid, device, address, fc, payload) {
  const header = Buffer.alloc(8);

  header.writeUInt16BE(tid, 0);
  header.writeUInt16BE(device, 2);
  header.writeUInt16BE(payload.length + 2, 4);

  header[6] = address;
  header[7] = fc;

  return Buffer.concat([header, payload]);
}

function modbusCRC(buffer) {
  let crc = 0xffff;

  for (const byte of buffer) {
    crc ^= byte;

    for (let i = 0; i < 8; i++) {
      crc = crc & 1
        ? (crc >>> 1) ^ 0xa001
        : crc >>> 1;
    }
  }

  const result = Buffer.alloc(2);
  result.writeUInt16LE(crc);

  return result;
}

function heartbeat() {
  const now = new Date();

  return frame(1, 0, 1, 1, Buffer.from([
    now.getUTCFullYear() % 100,
    now.getUTCMonth() + 1,
    now.getUTCDate(),
    now.getUTCHours(),
    now.getUTCMinutes(),
    now.getUTCSeconds(),
    0x00, 0x05
  ]));
}

function readRegisters(tid, start, count) {
  const request = Buffer.alloc(6);

  request[0] = 1; // Modbus slave
  request[1] = 3; // READ holding registers

  request.writeUInt16BE(start, 2);
  request.writeUInt16BE(count, 4);

  return frame(
    tid,
    deviceCode,
    1,
    4,
    Buffer.concat([request, modbusCRC(request)])
  );
}

function nextBlock() {
  if (finished) return;

  if (!activeSocket || activeSocket.destroyed) {
    finish();
    return;
  }

  if (blockIndex >= BLOCKS.length) {
    finish();
    return;
  }

  const block = BLOCKS[blockIndex++];
  const tid = ++transactionId;

  pending = { ...block, tid };

  console.log(
    `\n--- ${block.name}: ` +
    `${block.start}-${block.start + block.count - 1} ---`
  );

  const packet = readRegisters(
    tid,
    block.start,
    block.count
  );

  console.log('[TX]', packet.toString('hex'));

  requestTimer = setTimeout(() => {
    console.log('[TIMEOUT]', block.name);
    pending = null;

    // Avoid overlapping unanswered serial requests.
    finish();
  }, 5000);

  activeSocket.write(packet);
}

function parseResponse(payload, block) {
  if (payload.length === 0) {
    console.log('[EMPTY RESPONSE]');
    return;
  }

  if (
    payload.length < 5 ||
    !modbusCRC(payload.subarray(0, -2))
      .equals(payload.subarray(-2))
  ) {
    console.log('[INVALID CRC OR RESPONSE]');
    return;
  }

  if (payload[0] !== 1) {
    console.log('[UNEXPECTED SLAVE ADDRESS]');
    return;
  }

  if (payload[1] === 0x83) {
    console.log('[MODBUS EXCEPTION]', payload[2]);
    return;
  }

  if (
    payload[1] !== 3 ||
    payload[2] !== block.count * 2 ||
    payload.length !== block.count * 2 + 5
  ) {
    console.log('[UNEXPECTED RESPONSE FORMAT]');
    return;
  }

  const rows = [];

  for (let i = 0; i < block.count; i++) {
    const offset = 3 + i * 2;
    const address = block.start + i;

    const unsigned = payload.readUInt16BE(offset);
    const signed = payload.readInt16BE(offset);

    registers.set(address, unsigned);

    rows.push({
      register: address,
      unsigned,
      signed,
      hex: '0x' + unsigned.toString(16).padStart(4, '0')
    });
  }

  console.table(rows);
}

function printCandidates() {
  const candidates = [
    ['SMG grid voltage', 202, 10],
    ['SMG grid frequency', 203, 100],
    ['SMG output voltage', 210, 10],
    ['SMG output frequency', 212, 100],
    ['SMG output power', 213, 1],
    ['SMG battery voltage', 215, 10],
    ['SMG battery SOC', 229, 1],
    ['Alternative grid voltage', 80, 10],
    ['Alternative grid frequency', 82, 100],
    ['Alternative output voltage', 88, 10],
    ['Alternative output frequency', 90, 100],
    ['Alternative battery voltage', 345, 10],
    ['Device model code', 171, 1],
    ['Protocol version', 184, 1],
    ['Rated power candidate', 643, 1]
  ];

  console.log('\n=== CANDIDATE MEASUREMENTS ===');

  console.table(candidates.map(([name, register, scale]) => ({
    name,
    register,
    value: registers.has(register)
      ? registers.get(register) / scale
      : 'Unavailable'
  })));

  console.log('All mappings remain unverified.');
}

function finish() {
  if (finished) return;

  finished = true;

  clearTimeout(requestTimer);
  clearTimeout(totalTimer);

  printCandidates();

  console.log('\nDiagnostic finished');

  activeSocket?.destroy();
  server.close();

  try {
    udp.close();
  } catch {}
}

const server = net.createServer(socket => {
  if (socket.remoteAddress !== LOGGER_IP || activeSocket) {
    socket.destroy();
    return;
  }

  activeSocket = socket;

  socket.setNoDelay(true);

  console.log('[TCP] Connected:', socket.remoteAddress);

  let buffer = Buffer.alloc(0);

  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);

    while (buffer.length >= 8 && !finished) {
      const length = buffer.readUInt16BE(4);

      if (length < 2 || length > 8192) {
        console.log('[INVALID FRAME LENGTH]');
        finish();
        return;
      }

      const totalLength = length + 6;

      if (buffer.length < totalLength) break;

      const packet = buffer.subarray(0, totalLength);
      buffer = buffer.subarray(totalLength);

      const tid = packet.readUInt16BE(0);
      const device = packet.readUInt16BE(2);
      const fc = packet[7];
      const payload = packet.subarray(8);

      console.log('[RX]', packet.toString('hex'));

      if (tid === 1 && fc === 1 && deviceCode === 0) {
        deviceCode = device;

        console.log('[LOGGER ID]', payload.toString('ascii'));
        console.log('[DEVICE CODE]', deviceCode.toString(16));

        setTimeout(nextBlock, 300);
        continue;
      }

      if (
        fc === 4 &&
        pending &&
        tid === pending.tid
      ) {
        clearTimeout(requestTimer);

        const block = pending;
        pending = null;

        parseResponse(payload, block);

        setTimeout(nextBlock, 350);
      }
    }
  });

  socket.on('error', err => {
    console.log('[TCP ERROR]', err.message);
    finish();
  });

  socket.on('close', () => {
    console.log('[TCP] Disconnected');
    finish();
  });

  const packet = heartbeat();

  console.log('[TX HEARTBEAT]', packet.toString('hex'));
  socket.write(packet);
});

udp.on('message', (msg, remote) => {
  console.log('[UDP]', remote.address, msg.toString());
});

udp.on('error', err => {
  console.log('[UDP ERROR]', err.message);
  finish();
});

server.on('error', err => {
  console.log('[SERVER ERROR]', err.message);
  finish();
});

const totalTimer = setTimeout(finish, 45000);

server.listen(LOCAL_PORT, LOCAL_IP, () => {
  console.log(`Listening on ${LOCAL_IP}:${LOCAL_PORT}`);

  const command = `set>server=${LOCAL_IP}:${LOCAL_PORT};`;

  udp.bind(0, LOCAL_IP, () => {
    udp.send(command, LOGGER_PORT, LOGGER_IP, err => {
      if (err) {
        console.log('[SEND ERROR]', err.message);
        finish();
      } else {
        console.log('[SENT]', command);
      }
    });
  });
});

process.on('SIGINT', finish);
