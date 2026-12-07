'use strict';

function readRaw(registers, address) {
  if (registers instanceof Map) return registers.get(address);
  return registers?.[address];
}

function createSnapshot({ registers, mappings, timestamp = new Date().toISOString(), deviceCode = null, loggerId = null, status = 'ok' }) {
  const measurements = mappings.map(mapping => {
    const raw = readRaw(registers, mapping.register);
    const available = Number.isInteger(raw);
    return {
      name: mapping.name,
      register: mapping.register,
      raw: available ? raw : null,
      value: available ? raw / mapping.scale : null,
      unit: mapping.unit,
      confidence: mapping.confidence,
      quality: available ? 'ok' : 'unavailable',
      source: mapping.source
    };
  });

  return Object.freeze({
    timestamp,
    status,
    deviceCode,
    loggerId,
    measurements: Object.freeze(measurements)
  });
}

module.exports = { createSnapshot };
