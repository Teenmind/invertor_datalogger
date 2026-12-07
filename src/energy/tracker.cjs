'use strict';

const { randomUUID } = require('node:crypto');

const MODEL = Object.freeze({
  batteryChemistry: 'LiFePO4',
  nominalVoltageV: 25.6,
  capacityAh: 100,
  nominalDcEnergyWh: 2560,
  fullPackUsableAcEnergyWh: { min: 2050, max: 2300 },
  startsFullAtConfirmedOutage: true,
  chargingDuringOutage: false,
  idlePowerW: null,
  recentLoadWindowSeconds: 300
});

const DEFAULT_CONFIG = Object.freeze({
  gridAbsentMaxV: 30,
  gridPresentMinV: 180,
  confirmationSamples: 2,
  maxSampleGapMs: 60000,
  staleAfterMs: 30000,
  recentLoadWindowMs: 300000,
  minimumRuntimeLoadW: 10
});

function validMeasurement(snapshot, name, unit, min, max) {
  const item = snapshot.measurements?.find(measurement => measurement.name === name);
  return item?.quality === 'ok' && item.unit === unit && Number.isFinite(item.value)
    && item.value >= min && item.value <= max ? item : null;
}

function initialState() {
  return {
    version: 1,
    lastSnapshotAt: null,
    grid: { confirmedPresence: 'unknown', candidate: null, candidateCount: 0, candidateFirstSample: null, voltageV: null, frequencyHz: null, quality: 'unavailable', confidence: 'unknown' },
    battery: { voltageV: null, voltageQuality: 'unavailable' },
    outputPowerW: null,
    currentSession: null,
    completedSessions: []
  };
}

function validSession(session) {
  return session && typeof session.id === 'string'
    && Number.isFinite(Date.parse(session.startedAt))
    && Array.isArray(session.samples)
    && session.samples.every(sample => Number.isFinite(Date.parse(sample.timestamp)))
    && typeof session.startingEnergyKnown === 'boolean'
    && typeof session.hasUnknownEnergy === 'boolean'
    && typeof session.unverifiedInputs === 'boolean'
    && Number.isFinite(session.energyUsedWh) && session.energyUsedWh >= 0
    && Number.isInteger(session.gapCount) && session.gapCount >= 0;
}

function validState(state) {
  return state?.version === 1
    && (state.lastSnapshotAt === null || Number.isFinite(Date.parse(state.lastSnapshotAt)))
    && state.grid && ['present', 'absent', 'unknown'].includes(state.grid.confirmedPresence)
    && (state.grid.candidate === null || ['present', 'absent'].includes(state.grid.candidate))
    && Number.isInteger(state.grid.candidateCount) && state.grid.candidateCount >= 0
    && Array.isArray(state.completedSessions) && state.completedSessions.every(validSession)
    && (state.currentSession === null || validSession(state.currentSession));
}

function createSession(id, timestamp, startingEnergyKnown) {
  return {
    id, startedAt: timestamp, endedAt: null, startingEnergyKnown,
    energyUsedWh: 0, gapCount: 0, hasUnknownEnergy: false, unverifiedInputs: false,
    samples: [], lastIntegrableSample: null, pendingGridReturnAt: null, lastCalculatedAt: timestamp,
    manualBackfill: null
  };
}

function addSessionSample(session, sample, config) {
  const previous = session.lastIntegrableSample;
  session.samples.push(sample);
  session.lastCalculatedAt = sample.timestamp;
  if (sample.gridConfidence !== 'verified' || sample.outputConfidence !== 'verified') {
    session.unverifiedInputs = true;
  }

  if (sample.outputPowerW === null || sample.gridPresence !== 'absent') {
    session.lastIntegrableSample = null;
    session.hasUnknownEnergy = true;
    session.gapCount += 1;
    return;
  }

  if (previous) {
    const elapsedMs = Date.parse(sample.timestamp) - Date.parse(previous.timestamp);
    if (elapsedMs > 0 && elapsedMs <= config.maxSampleGapMs) {
      session.energyUsedWh += ((previous.outputPowerW + sample.outputPowerW) / 2) * elapsedMs / 3600000;
    } else {
      session.hasUnknownEnergy = true;
      session.gapCount += 1;
    }
  } else if (session.samples.length > 1) {
    session.hasUnknownEnergy = true;
  }
  session.lastIntegrableSample = { timestamp: sample.timestamp, outputPowerW: sample.outputPowerW };
}

function recentOutputPowerW(session, nowMs, config) {
  const samples = session.samples.filter(sample => sample.outputPowerW !== null
    && sample.gridPresence === 'absent'
    && nowMs - Date.parse(sample.timestamp) <= config.recentLoadWindowMs);
  if (samples.length < 2) return null;
  return samples.reduce((sum, sample) => sum + sample.outputPowerW, 0) / samples.length;
}

function sessionStatus(session, state, stale, recentPower, config) {
  if (stale) return { estimateStatus: 'stale', reason: 'snapshot_stale' };
  if (!session.startingEnergyKnown) return { estimateStatus: 'insufficient_inputs', reason: 'outage_transition_not_observed' };
  if (state.grid.candidate !== 'absent' || state.grid.confirmedPresence !== 'absent') {
    return { estimateStatus: 'insufficient_inputs', reason: 'grid_transition_pending' };
  }
  if (session.hasUnknownEnergy) return { estimateStatus: 'uncertain', reason: 'sample_gap' };
  if (session.unverifiedInputs || state.grid.confidence !== 'verified') {
    return { estimateStatus: 'uncertain', reason: 'unverified_measurement_mapping' };
  }
  if (recentPower === null || recentPower < config.minimumRuntimeLoadW) {
    return { estimateStatus: 'insufficient_inputs', reason: 'recent_load_unavailable' };
  }
  return { estimateStatus: 'available', reason: null };
}

function createEnergyTracker({ state: savedState, config: overrides = {}, idFactory = randomUUID } = {}) {
  const config = { ...DEFAULT_CONFIG, ...overrides };
  if (!(config.gridAbsentMaxV >= 0 && config.gridAbsentMaxV < config.gridPresentMinV)
    || !Number.isInteger(config.confirmationSamples) || config.confirmationSamples < 1
    || !(config.maxSampleGapMs > 0) || !(config.staleAfterMs > 0)
    || !(config.recentLoadWindowMs > 0)) throw new RangeError('invalid energy tracker configuration');
  let state = savedState === undefined ? initialState() : structuredClone(savedState);
  if (!validState(state)) {
    throw new Error('unsupported or invalid energy state file');
  }

  function recordSnapshot(snapshot) {
    const timestampMs = Date.parse(snapshot?.timestamp);
    if (!Number.isFinite(timestampMs)) throw new TypeError('snapshot timestamp must be ISO 8601');
    if (state.lastSnapshotAt && timestampMs <= Date.parse(state.lastSnapshotAt)) return false;

    const gridVoltage = validMeasurement(snapshot, 'SMG grid voltage', 'V', 0, 300);
    const gridFrequency = validMeasurement(snapshot, 'SMG grid frequency', 'Hz', 0, 70);
    const batteryVoltage = validMeasurement(snapshot, 'SMG battery voltage', 'V', 0, 100);
    const outputPower = validMeasurement(snapshot, 'SMG output power', 'W', 0, 10000);
    const evidence = {
      gridVoltage: snapshot.measurements?.find(item => item.name === 'SMG grid voltage') ?? null,
      gridFrequency: snapshot.measurements?.find(item => item.name === 'SMG grid frequency') ?? null,
      batteryVoltage: snapshot.measurements?.find(item => item.name === 'SMG battery voltage') ?? null,
      outputPower: snapshot.measurements?.find(item => item.name === 'SMG output power') ?? null
    };
    const observed = snapshot.status !== 'ok' || !gridVoltage ? 'unknown'
      : gridVoltage.value <= config.gridAbsentMaxV ? 'absent'
        : gridVoltage.value >= config.gridPresentMinV ? 'present' : 'unknown';

    state.grid.voltageV = gridVoltage?.value ?? null;
    state.grid.frequencyHz = gridFrequency?.value ?? null;
    state.grid.quality = gridVoltage ? 'ok' : 'unavailable';
    state.grid.confidence = gridVoltage?.confidence ?? 'unknown';
    state.battery.voltageV = batteryVoltage?.value ?? null;
    state.battery.voltageQuality = batteryVoltage ? 'ok' : 'unavailable';
    state.outputPowerW = outputPower?.value ?? null;
    const sample = {
      timestamp: snapshot.timestamp,
      gridPresence: observed,
      gridVoltageV: gridVoltage?.value ?? null,
      batteryVoltageV: batteryVoltage?.value ?? null,
      outputPowerW: outputPower?.value ?? null,
      gridConfidence: gridVoltage?.confidence ?? 'unknown',
      outputConfidence: outputPower?.confidence ?? 'unknown',
      evidence
    };

    if (observed === 'unknown') {
      state.grid.candidate = null;
      state.grid.candidateCount = 0;
      state.grid.candidateFirstSample = null;
    } else {
      if (observed !== state.grid.candidate) state.grid.candidateFirstSample = sample;
      state.grid.candidateCount = observed === state.grid.candidate ? state.grid.candidateCount + 1 : 1;
      state.grid.candidate = observed;
      if (state.grid.candidateCount >= config.confirmationSamples && observed !== state.grid.confirmedPresence) {
        const previous = state.grid.confirmedPresence;
        state.grid.confirmedPresence = observed;
        if (observed === 'absent' && !state.currentSession) {
          const firstSample = state.grid.candidateFirstSample;
          state.currentSession = createSession(idFactory(), firstSample.timestamp, previous === 'present');
          if (firstSample.timestamp !== sample.timestamp) addSessionSample(state.currentSession, firstSample, config);
        } else if (observed === 'present' && state.currentSession) {
          const returnAt = state.currentSession.pendingGridReturnAt ?? snapshot.timestamp;
          const lastAt = state.currentSession.lastIntegrableSample?.timestamp;
          if (lastAt && Date.parse(returnAt) - Date.parse(lastAt) > config.maxSampleGapMs) {
            state.currentSession.hasUnknownEnergy = true;
            state.currentSession.gapCount += 1;
          }
          state.currentSession.endedAt = returnAt;
          state.completedSessions.push(state.currentSession);
          state.currentSession = null;
        }
      }
    }

    if (state.currentSession) {
      if (observed === 'present') {
        state.currentSession.pendingGridReturnAt ??= snapshot.timestamp;
      } else {
        if (state.currentSession.pendingGridReturnAt) {
          state.currentSession.pendingGridReturnAt = null;
          state.currentSession.lastIntegrableSample = null;
          state.currentSession.hasUnknownEnergy = true;
          state.currentSession.gapCount += 1;
        }
        addSessionSample(state.currentSession, sample, config);
      }
    }
    state.lastSnapshotAt = snapshot.timestamp;
    return true;
  }

  function addManualBackfill(input) {
    if (!state.currentSession || state.grid.confirmedPresence !== 'absent'
      || state.grid.candidate !== 'absent') {
      const error = new Error('manual outage backfill requires a confirmed active outage');
      error.statusCode = 409;
      throw error;
    }
    if (!input || typeof input !== 'object'
      || typeof input.outageStartedAt !== 'string'
      || !Number.isFinite(Date.parse(input.outageStartedAt))
      || !Number.isFinite(input.averageLoadW) || input.averageLoadW <= 0 || input.averageLoadW > 10000
      || typeof input.fullBatteryAtStart !== 'boolean'
      || (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500))) {
      const error = new Error('outageStartedAt, averageLoadW (0-10000), and fullBatteryAtStart are required; note must be at most 500 characters');
      error.statusCode = 400;
      throw error;
    }

    const session = state.currentSession;
    const startedAtMs = Date.parse(input.outageStartedAt);
    const observedStartMs = Date.parse(session.manualBackfill?.coveredUntil || session.startedAt);
    const durationMs = observedStartMs - startedAtMs;
    if (durationMs <= 0 || durationMs > 7 * 24 * 60 * 60 * 1000) {
      const error = new Error('outageStartedAt must precede the backend observation time by no more than 7 days');
      error.statusCode = 400;
      throw error;
    }

    const estimatedWh = input.averageLoadW * durationMs / 3600000;
    const previousWh = session.manualBackfill?.energyUsedWh || 0;
    session.energyUsedWh = Math.max(0, session.energyUsedWh - previousWh + estimatedWh);
    session.startedAt = new Date(startedAtMs).toISOString();
    session.startingEnergyKnown = input.fullBatteryAtStart;
    session.unverifiedInputs = true;
    session.manualBackfill = {
      source: 'manual',
      outageStartedAt: session.startedAt,
      coveredUntil: new Date(observedStartMs).toISOString(),
      averageLoadW: input.averageLoadW,
      energyUsedWh: estimatedWh,
      fullBatteryAtStart: input.fullBatteryAtStart,
      note: input.note?.trim() || null,
      updatedAt: new Date().toISOString()
    };

    return {
      applied: true,
      manualBackfill: structuredClone(session.manualBackfill),
      energy: getEnergy(state.lastSnapshotAt || Date.now())
    };
  }

  function getEnergy(now = Date.now()) {
    const nowMs = typeof now === 'number' ? now : Date.parse(now);
    if (!Number.isFinite(nowMs)) throw new TypeError('current time must be valid');
    const stale = !state.lastSnapshotAt || nowMs - Date.parse(state.lastSnapshotAt) > config.staleAfterMs;
    const session = state.currentSession;
    let outageSession = null;
    if (session) {
      const recentPower = recentOutputPowerW(session, nowMs, config)
        ?? session.manualBackfill?.averageLoadW
        ?? null;
      const canEstimate = session.startingEnergyKnown && !session.hasUnknownEnergy && !stale
        && state.grid.candidate === 'absent' && state.grid.confirmedPresence === 'absent';
      const remaining = canEstimate ? {
        min: Math.max(0, MODEL.fullPackUsableAcEnergyWh.min - session.energyUsedWh),
        max: Math.max(0, MODEL.fullPackUsableAcEnergyWh.max - session.energyUsedWh)
      } : { min: null, max: null };
      const runtime = canEstimate && recentPower !== null && recentPower >= config.minimumRuntimeLoadW
        ? { min: remaining.min / recentPower, max: remaining.max / recentPower }
        : { min: null, max: null };
      outageSession = {
        id: session.id, startedAt: session.startedAt, endedAt: null,
        energyUsedWh: session.energyUsedWh,
        remainingAcEnergyWh: remaining,
        runtimeRemainingHours: runtime,
        currentOutputPowerW: stale ? null : state.outputPowerW,
        recentOutputPowerW: stale ? null : recentPower,
        ...sessionStatus(session, state, stale, recentPower, config),
        gapCount: session.gapCount,
        model: { ...MODEL, recentLoadWindowSeconds: config.recentLoadWindowMs / 1000 },
        lastCalculatedAt: session.lastCalculatedAt
      };
    }
    const gridPresence = stale || state.grid.candidate !== state.grid.confirmedPresence
      ? 'unknown'
      : state.grid.confirmedPresence;
    const powerFlow = {
      mode: gridPresence === 'present' ? 'grid_connected'
        : gridPresence === 'absent' ? 'battery_outage' : 'unknown',
      houseSupply: gridPresence === 'present' ? 'city_grid'
        : gridPresence === 'absent' ? 'inverter_battery' : 'unknown',
      inverterRole: gridPresence === 'present' ? 'battery_charger'
        : gridPresence === 'absent' ? 'house_inverter' : 'unknown',
      houseConsumptionW: null,
      batteryChargePowerW: null,
      measurementStatus: 'not_measured'
    };

    return {
      timestamp: state.lastSnapshotAt,
      powerFlow,
      grid: {
        presence: gridPresence,
        voltageV: state.grid.voltageV,
        frequencyHz: state.grid.frequencyHz,
        inputPowerW: null,
        inputPowerUnavailableReason: 'no_verified_measurement',
        quality: stale ? state.lastSnapshotAt ? 'stale' : 'unavailable' : state.grid.quality,
        confidence: state.grid.confidence
      },
      battery: {
        voltageV: state.battery.voltageV,
        voltageQuality: stale && state.lastSnapshotAt ? 'stale' : state.battery.voltageQuality
      },
      outageSession
    };
  }

  function getSessions(limit = 20) {
    return state.completedSessions.slice(-limit).reverse().map(session => ({
      id: session.id, startedAt: session.startedAt, endedAt: session.endedAt,
      energyUsedWh: session.energyUsedWh, gapCount: session.gapCount,
      estimateStatus: !session.startingEnergyKnown ? 'insufficient_inputs'
        : session.hasUnknownEnergy || session.unverifiedInputs ? 'uncertain' : 'available',
      reason: !session.startingEnergyKnown ? 'outage_transition_not_observed'
        : session.hasUnknownEnergy ? 'sample_gap'
          : session.unverifiedInputs ? 'unverified_measurement_mapping' : null
    }));
  }

  return { recordSnapshot, addManualBackfill, getEnergy, getSessions, exportState: () => structuredClone(state) };
}

module.exports = { MODEL, DEFAULT_CONFIG, createEnergyTracker };
