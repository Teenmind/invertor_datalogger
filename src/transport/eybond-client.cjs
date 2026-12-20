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
  let server = null;
  let socket = null;
  let deviceCode = 0;
  let loggerId = null;
  let transactionId = 1;
  let stopped = false;
  let socketError = null;

  function handleConnection(connection) {
    if (stopped || (socket && !socket.destroyed)
      || connection.remoteAddress !== config.loggerIp) {
      connection.destroy();
      return;
    }
    socket = connection;
    socketError = null;
    connection.setNoDelay(true);
    connection.on('error', error => {
      if (socket === connection) socketError = error;
    });
    connection.on('close', () => {
      if (socket === connection) {
        socketError ||= new Error('logger TCP connection closed');
        socket = null;
      }
    });
  }

  async function ensureServer() {
    if (server?.listening) return;
    const listener = net.createServer(handleConnection);
    listener.on('error', error => { socketError = error; });
    server = listener;
    try {
      await new Promise((resolve, reject) => {
        const onListening = () => {
          listener.removeListener('error', onError);
          resolve();
        };
        const onError = error => {
          listener.removeListener('listening', onListening);
          reject(error);
        };
        listener.once('error', onError);
        listener.once('listening', onListening);
        listener.listen(config.localPort, config.localIp);
      });
    } catch (error) {
      if (server === listener) server = null;
      throw error;
    }
  }

  function sendUdpConfiguration() {
    return new Promise((resolve, reject) => {
      const udp = dgram.createSocket('udp4');
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        udp.removeAllListeners('error');
        try { udp.close(); } catch {}
        if (error) reject(error);
        else resolve();
      };
      udp.once('error', finish);
      udp.bind(0, config.localIp, () => {
        const command = `set>server=${config.localIp}:${config.localPort};`;
        udp.send(command, config.loggerPort, config.loggerIp, finish);
      });
    });
  }

  function waitForLoggerSocket() {
    if (socket && !socket.destroyed) return Promise.resolve(socket);
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + config.requestTimeoutMs;
      const interval = setInterval(() => {
        if (socket && !socket.destroyed) {
          clearInterval(interval);
          resolve(socket);
        } else if (Date.now() >= deadline) {
          clearInterval(interval);
          reject(new Error('logger connection timeout'));
        }
      }, 25);
    });
  }

  function waitForHeartbeat(connection) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        connection.removeListener('data', onData);
        connection.removeListener('error', onError);
        connection.removeListener('close', onClose);
      };
      const onData = chunk => {
        cleanup();
        if (chunk.length < 8 || chunk.readUInt16BE(0) !== 1 || chunk[7] !== 1) {
          reject(new Error('unexpected heartbeat response'));
          return;
        }
        deviceCode = chunk.readUInt16BE(2);
        resolve(chunk.subarray(8));
      };
      const onError = error => { cleanup(); reject(error); };
      const onClose = () => { cleanup(); reject(new Error('logger closed during heartbeat')); };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('heartbeat response timeout'));
      }, config.requestTimeoutMs);

      connection.once('data', onData);
      connection.once('error', onError);
      connection.once('close', onClose);
    });
  }

  async function connect() {
    if (stopped) throw new Error('client stopped');
    await ensureServer();
    socketError = null;
    try {
      await sendUdpConfiguration();
      const connection = await waitForLoggerSocket();
      const heartbeatResponse = waitForHeartbeat(connection);
      connection.write(heartbeat());
      const heartbeatPayload = await heartbeatResponse;
      loggerId = heartbeatPayload.toString('ascii');
      await new Promise(resolve => setTimeout(resolve, config.heartbeatDelayMs));
      return { deviceCode, loggerId };
    } catch (error) {
      const failedSocket = socket;
      if (failedSocket) {
        socket = null;
        failedSocket.destroy();
      }
      socketError = error;
      throw error;
    }
  }

  async function reconnect() {
    if (stopped) throw new Error('client stopped');
    const previousSocket = socket;
    socket = null;
    socketError = null;
    previousSocket?.destroy();
    return connect();
  }

  function readBlock(block) {
    return new Promise((resolve, reject) => {
      if (socketError) return reject(socketError);
      if (!socket || socket.destroyed) return reject(new Error('logger TCP connection is unavailable'));
      const connection = socket;
      // Read IDs occupy a 16-bit wire field; keep 1 reserved for heartbeat.
      transactionId = transactionId === 0xffff ? 2 : transactionId + 1;
      const tid = transactionId;
      const packet = createReadHoldingRegistersFrame({
        transactionId: tid,
        deviceCode,
        start: block.start,
        count: block.count
      });

      const cleanup = () => {
        clearTimeout(timer);
        connection.removeListener('data', onData);
        connection.removeListener('error', onError);
        connection.removeListener('close', onClose);
      };
      const onData = chunk => {
        cleanup();
        try {
          const length = chunk.readUInt16BE(4);
          const packetLength = length + 6;
          if (chunk.length < packetLength) throw new Error('fragmented response is not supported yet');
          if (chunk.readUInt16BE(0) !== tid) throw new Error('unexpected transaction ID');
          resolve(new Map(parseHoldingRegisters(chunk.subarray(8, packetLength), block)
            .map(row => [row.register, row.unsigned])));
        } catch (error) {
          reject(error);
        }
      };
      const onError = error => { cleanup(); reject(error); };
      const onClose = () => {
        cleanup();
        reject(socketError || new Error('logger TCP connection closed'));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timeout reading ${block.name}`));
      }, config.requestTimeoutMs);

      connection.once('data', onData);
      connection.once('error', onError);
      connection.once('close', onClose);
      connection.write(packet, error => { if (error) onError(error); });
    });
  }

  async function readAll() {
    if (!socket || socket.destroyed) throw socketError || new Error('logger TCP connection is unavailable');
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

  function stop() {
    stopped = true;
    const activeSocket = socket;
    socket = null;
    socketError = new Error('client stopped');
    activeSocket?.destroy();
    if (server?.listening) server.close();
    server = null;
  }

  return { connect, reconnect, readBlock, readAll, connectAndReadAll, stop };
}

module.exports = { createEybondClient };
