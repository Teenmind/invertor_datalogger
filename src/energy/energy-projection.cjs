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

function createEnergyProjection(snapshot) {
  const gridVoltage = findMeasurement(snapshot, 202);
  const gridFrequency = findMeasurement(snapshot, 203);
  const batteryVoltage = findMeasurement(snapshot, 215);
  const gridVoltageV = observedValue(gridVoltage);

  return {
    timestamp: snapshot?.timestamp || null,
    grid: {
      presence: 'unknown',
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

module.exports = { BATTERY_MODEL, createEnergyProjection };
