'use strict';

function readRaw(registers, address) {
  if (registers instanceof Map) return registers.get(address);
  return registers?.[address];
}

function asEntries(registers) {
  if (registers instanceof Map) return [...registers.entries()];
  return Object.entries(registers || {});
}

function signedInt16(value) {
  return value & 0x8000 ? value - 0x10000 : value;
}

function createSnapshot({ registers, mappings, registerBlocks = [], timestamp = new Date().toISOString(), deviceCode = null, loggerId = null, status = 'ok' }) {
  const measurements = mappings.map(mapping => {
    const raw = readRaw(registers, mapping.register);
    const available = Number.isInteger(raw);
    return {
      name: mapping.name,
      register: mapping.register,
      raw: available ? raw : null,
      value: available ? (mapping.signed ? signedInt16(raw) : raw) / mapping.scale : null,
      unit: mapping.unit,
      confidence: mapping.confidence,
      quality: available ? 'ok' : 'unavailable',
      source: mapping.source
    };
  });

  const mappingByRegister = new Map(mappings.map(mapping => [mapping.register, mapping]));
  const rawRegisters = asEntries(registers)
    .map(([key, value]) => {
      const register = Number(key);
      if (!Number.isInteger(register) || !Number.isInteger(value)) return null;
      const block = registerBlocks.find(candidate => register >= candidate.start
        && register < candidate.start + candidate.count);
      return Object.freeze({
        register,
        block: block?.name ?? null,
        definition: mappingByRegister.get(register)?.name ?? null,
        unsigned: value,
        signed: signedInt16(value)
      });
    })
    .filter(Boolean);

  return Object.freeze({
    timestamp,
    status,
    deviceCode,
    loggerId,
    measurements: Object.freeze(measurements),
    rawRegisters: Object.freeze(rawRegisters)
  });
}

module.exports = { createSnapshot, signedInt16 };
