# Eybond transport boundary

> Protocol reference. The live backend owns the logger callback. Use [offline tests](../../README.md#offline-development) and keep register confidence labels intact.

The current prototype uses UDP to configure the logger and accepts one TCP
connection from the logger. The logger then sends a heartbeat/identification
exchange followed by register responses.

This document describes the observed boundary only; it is not a claim that the
protocol is fully verified.

## Observed frame shape

The prototype uses an 8-byte header containing transaction ID, device code,
length, address, and function code, followed by a payload. The Modbus request
payload contains slave address, function `3`, start register, count, and a
little-endian Modbus CRC.

## Operational safety

- Keep logger and local addresses configurable.
- Never probe arbitrary addresses while the inverter is carrying apartment
  loads.
- Keep requests sequential; do not issue a second request while one response is
  outstanding.
- Treat CRC, transaction ID, slave address, function code, byte count, and frame
  length as mandatory validation fields.
