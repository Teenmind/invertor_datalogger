'use strict';

const BATTERY_MODEL = Object.freeze({
  batteryChemistry: 'LiFePO4',
  nominalVoltageV: 25.6,
  capacityAh: 100,
  nominalDcEnergyWh: 2560,
  fullPackUsableAcEnergyWh: { min: 2050, max: 2300 },
  startsFullAtConfirmedOutage: true,
  chargingDuringOutage: false,
  idlePowerW: null,
  recentLoadWindowSeconds: null
});

function findMeasurement(snapshot, register) {
  return snapshot?.measurements?.find(measurement => measurement.register === register) || null;
}

function observedValue(measurement) {
  if (!measurement || measurement.quality !== 'ok' || !Number.isFinite(measurement.value) || measurement.value <= 0) {
    return null;
  }
  return measurement.value;
}

function deriveGridPresence(snapshot) {
  const voltage = findMeasurement(snapshot, 202);
  const frequency = findMeasurement(snapshot, 203);
  if (voltage?.quality !== 'ok' || frequency?.quality !== 'ok') {
    return { presence: 'unknown', confidence: 'provisional', reason: 'grid_measurement_unavailable' };
  }

  const voltageValue = Number(voltage.value);
  const frequencyValue = Number(frequency.value);
  if (!Number.isFinite(voltageValue) || !Number.isFinite(frequencyValue)) {
    return { presence: 'unknown', confidence: 'provisional', reason: 'grid_measurement_invalid' };
  }
  if (voltageValue >= 180 && frequencyValue >= 45) {
    return { presence: 'present', confidence: 'provisional', reason: 'voltage_frequency_heuristic' };
  }
  if (voltageValue === 0 && frequencyValue === 0) {
    return { presence: 'absent', confidence: 'provisional', reason: 'zero_voltage_frequency_heuristic' };
  }
  return { presence: 'unknown', confidence: 'provisional', reason: 'grid_values_inconsistent' };
}

function createEnergyProjection(snapshot) {
  const gridVoltage = findMeasurement(snapshot, 202);
  const gridFrequency = findMeasurement(snapshot, 203);
  const batteryVoltage = findMeasurement(snapshot, 215);
  const gridVoltageV = observedValue(gridVoltage);
  const gridPresence = deriveGridPresence(snapshot);

  return {
    timestamp: snapshot?.timestamp || null,
    grid: {
      presence: gridPresence.presence,
      presenceConfidence: gridPresence.confidence,
      presenceReason: gridPresence.reason,
      voltageV: gridVoltageV,
      frequencyHz: observedValue(gridFrequency),
      inputPowerW: null,
      inputPowerUnavailableReason: 'no_verified_measurement',
      quality: gridVoltageV === null ? 'unavailable' : gridVoltage.quality,
      confidence: gridVoltage?.confidence || 'unknown'
    },
    battery: {
      voltageV: observedValue(batteryVoltage),
      voltageQuality: batteryVoltage?.quality || 'unavailable'
    },
    outageSession: null,
    model: BATTERY_MODEL
  };
}

module.exports = { BATTERY_MODEL, createEnergyProjection, deriveGridPresence };
