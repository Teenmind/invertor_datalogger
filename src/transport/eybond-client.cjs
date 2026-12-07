'use strict';

const net = require('node:net');
const dgram = require('node:dgram');
const { createReadHoldingRegistersFrame, parseHoldingRegisters } = require('../protocol/modbus.cjs');
const { encodeFrame } = require('../protocol/frame.cjs');
const { READ_BLOCKS } = require('../runtime/poll-plan.cjs');

function heartbeat() {
  const now = new Date();
  return encodeFrame(1, 0, 1, 1, Buffer.from([
    now.getUTCFullYear() % 100,
    now.getUTCMonth() + 1,
    now.getUTCDate(),
    now.getUTCHours(),
    now.getUTCMinutes(),
    now.getUTCSeconds(),
    0x00, 0x05
  ]));
}

function createEybondClient(config) {
  let server;
  let udp;
  let socket;
  let deviceCode = 0;
  let loggerId = null;
  let transactionId = 1;
  let stopped = false;
  let requestTimer;
  let socketError = null;

  function stop() {
    stopped = true;
    clearTimeout(requestTimer);
    socket?.destroy();
    server?.close();
    try { udp?.close(); } catch {}
  }

  function sendUdpConfiguration() {
    return new Promise((resolve, reject) => {
      udp = dgram.createSocket('udp4');
      udp.once('error', reject);
      udp.bind(0, config.localIp, () => {
        const command = `set>server=${config.localIp}:${config.localPort};`;
        udp.send(command, config.loggerPort, config.loggerIp, error => error ? reject(error) : resolve());
      });
    });
  }

  function readBlock(block) {
    return new Promise((resolve, reject) => {
      if (!socket || socket.destroyed) return reject(new Error('logger TCP connection is unavailable'));
      if (socketError) return reject(socketError);
      const tid = ++transactionId;
      const packet = createReadHoldingRegistersFrame({
        transactionId: tid,
        deviceCode,
        start: block.start,
        count: block.count
      });

      const cleanup = () => {
        clearTimeout(requestTimer);
        socket.removeListener('data', onData);
        socket.removeListener('error', onError);
      };

      const onData = chunk => {
        cleanup();
        try {
          const length = chunk.readUInt16BE(4);
          const packetLength = length + 6;
          if (chunk.length < packetLength) throw new Error('fragmented response is not supported yet');
          if (chunk.readUInt16BE(0) !== tid) throw new Error('unexpected transaction ID');
          resolve(new Map(parseHoldingRegisters(chunk.subarray(8, packetLength), block).map(row => [row.register, row.unsigned])));
        } catch (error) {
          reject(error);
        }
      };

      const onError = error => {
        cleanup();
        reject(error);
      };

      socket.once('data', onData);
      socket.once('error', onError);
      requestTimer = setTimeout(() => {
        cleanup();
        reject(new Error(`timeout reading ${block.name}`));
      }, config.requestTimeoutMs);
      socket.write(packet);
    });
  }

  function waitForHeartbeat() {
    return new Promise((resolve, reject) => {
      const onData = chunk => {
        clearTimeout(requestTimer);
        socket.removeListener('data', onData);
        if (chunk.length < 8 || chunk.readUInt16BE(0) !== 1 || chunk[7] !== 1) {
          reject(new Error('unexpected heartbeat response'));
          return;
        }
        deviceCode = chunk.readUInt16BE(2);
        resolve(chunk.subarray(8));
      };

      socket.once('data', onData);
      requestTimer = setTimeout(() => {
        socket.removeListener('data', onData);
        reject(new Error('heartbeat response timeout'));
      }, config.requestTimeoutMs);
    });
  }

  async function connect() {
    if (stopped) throw new Error('client stopped');
    server = net.createServer(connection => {
      if (socket || connection.remoteAddress !== config.loggerIp) return connection.destroy();
      socket = connection;
      connection.setNoDelay(true);
      connection.on('error', error => {
        socketError = error;
      });
      connection.on('close', () => {
        if (!stopped && !socketError) socketError = new Error('logger TCP connection closed');
      });
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.localPort, config.localIp, resolve);
    });

    await sendUdpConfiguration();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('logger connection timeout')), config.requestTimeoutMs);
      const check = () => socket ? (clearTimeout(timer), resolve()) : setTimeout(check, 25);
      check();
    });

    socket.write(heartbeat());
    const heartbeatPayload = await waitForHeartbeat();
    loggerId = heartbeatPayload.toString('ascii');
    await new Promise(resolve => setTimeout(resolve, config.heartbeatDelayMs));
    return { deviceCode, loggerId };
  }

  async function readAll() {
    if (!socket || socket.destroyed) throw new Error('logger TCP connection is unavailable');
    const registers = new Map();
    for (const block of READ_BLOCKS) {
      const values = await readBlock(block);
      for (const [address, value] of values) registers.set(address, value);
      await new Promise(resolve => setTimeout(resolve, config.interBlockDelayMs));
    }
    return { registers, deviceCode, loggerId };
  }

  async function connectAndReadAll() {
    await connect();
    return readAll();
  }

  return { connect, readBlock, readAll, connectAndReadAll, stop };
}

module.exports = { createEybondClient };
