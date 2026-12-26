'use strict';

const { randomUUID } = require('node:crypto');

const MODEL = Object.freeze({
  batteryChemistry: 'LiFePO4',
  nominalVoltageV: 25.6,
  capacityAh: 100,
  nominalDcEnergyWh: 2560,
  fullPackUsableAcEnergyWh: { min: 2050, max: 2300 },
  startsFullAtConfirmedOutage: false,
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
    && (session.nonGapUnknownEnergy === undefined || typeof session.nonGapUnknownEnergy === 'boolean')
    && (session.gaps === undefined || (Array.isArray(session.gaps) && session.gaps.every(gap =>
      gap && typeof gap.from === 'string' && typeof gap.to === 'string'
      && Number.isFinite(Date.parse(gap.from)) && Number.isFinite(Date.parse(gap.to))
      && Date.parse(gap.to) > Date.parse(gap.from)
      && typeof gap.reason === 'string'
      && (gap.source === null || gap.source === 'manual_cloud_estimate')
      && (gap.averageLoadW === null || (Number.isFinite(gap.averageLoadW) && gap.averageLoadW >= 0 && gap.averageLoadW <= 10000))
      && (gap.energyUsedWh === null || (Number.isFinite(gap.energyUsedWh) && gap.energyUsedWh >= 0))
      && (gap.note === null || (typeof gap.note === 'string' && gap.note.length <= 500))
      && (gap.updatedAt === null || Number.isFinite(Date.parse(gap.updatedAt))))))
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

function migrateSession(session, config) {
  if (!Array.isArray(session.gaps)) {
    session.gaps = [];
    const previousGapCount = session.gapCount;
    for (let index = 1; index < session.samples.length; index += 1) {
      const previous = session.samples[index - 1];
      const current = session.samples[index];
      const elapsedMs = Date.parse(current.timestamp) - Date.parse(previous.timestamp);
      const samplesIntegrable = Number.isFinite(previous.outputPowerW)
        && Number.isFinite(current.outputPowerW)
        && previous.gridPresence === 'absent' && current.gridPresence === 'absent'
        && elapsedMs > 0 && elapsedMs <= config.maxSampleGapMs;
      if (!samplesIntegrable && elapsedMs > 0) {
        session.gaps.push({
          from: previous.timestamp,
          to: current.timestamp,
          reason: current.outputPowerW === null || current.gridPresence !== 'absent'
            ? 'invalid_sample' : 'sample_gap',
          source: null,
          averageLoadW: null,
          energyUsedWh: null,
          note: null,
          updatedAt: null
        });
      }
    }
    session.nonGapUnknownEnergy = Boolean(session.hasUnknownEnergy)
      && (session.gaps.length === 0 || previousGapCount > session.gaps.length);
    session.gapCount = Math.max(previousGapCount, session.gaps.length);
  } else if (typeof session.nonGapUnknownEnergy !== 'boolean') {
    session.nonGapUnknownEnergy = Boolean(session.hasUnknownEnergy);
  }
}

function createSession(id, timestamp, startingEnergyKnown) {
  return {
    id, startedAt: timestamp, endedAt: null, startingEnergyKnown,
    energyUsedWh: 0, gapCount: 0, hasUnknownEnergy: false, nonGapUnknownEnergy: false,
    unverifiedInputs: false, gaps: [],
    samples: [], lastIntegrableSample: null, pendingGridReturnAt: null, lastCalculatedAt: timestamp,
    manualBackfill: null
  };
}

function addUnknownGap(session, from, to, reason) {
  const durationMs = Date.parse(to) - Date.parse(from);
  if (!(durationMs > 0)) {
    session.nonGapUnknownEnergy = true;
    session.hasUnknownEnergy = true;
    return;
  }
  if (session.gaps.some(gap => gap.from === from && gap.to === to)) return;
  session.gaps.push({
    from,
    to,
    reason,
    source: null,
    averageLoadW: null,
    energyUsedWh: null,
    note: null,
    updatedAt: null
  });
  session.gapCount += 1;
  session.hasUnknownEnergy = true;
}

function addSessionSample(session, sample, config) {
  const previousObservation = session.samples.at(-1);
  if (!previousObservation && session.manualAverageLoadW != null && !session.manualBackfill) {
    const energyUsedWh = session.manualAverageLoadW * (Date.parse(sample.timestamp) - Date.parse(session.startedAt)) / 3600000;
    session.manualBackfill = {
      source: 'manual', outageStartedAt: session.startedAt, coveredUntil: sample.timestamp,
      averageLoadW: session.manualAverageLoadW, energyUsedWh,
      fullBatteryAtStart: session.manualFullBattery, note: null, updatedAt: sample.timestamp
    };
    session.energyUsedWh += energyUsedWh;
    session.unverifiedInputs = true;
  }
  session.samples.push(sample);
  session.lastCalculatedAt = sample.timestamp;
  if (sample.gridConfidence !== 'verified' || sample.outputConfidence !== 'verified') {
    session.unverifiedInputs = true;
  }

  if (sample.outputPowerW === null || sample.gridPresence !== 'absent') {
    if (previousObservation) addUnknownGap(session, previousObservation.timestamp, sample.timestamp, 'invalid_sample');
    else {
      session.nonGapUnknownEnergy = true;
      session.hasUnknownEnergy = true;
    }
    session.lastIntegrableSample = null;
    return;
  }

  const previous = session.lastIntegrableSample;
  if (previous) {
    const elapsedMs = Date.parse(sample.timestamp) - Date.parse(previous.timestamp);
    if (elapsedMs > 0 && elapsedMs <= config.maxSampleGapMs) {
      session.energyUsedWh += ((previous.outputPowerW + sample.outputPowerW) / 2) * elapsedMs / 3600000;
    } else {
      addUnknownGap(session, previous.timestamp, sample.timestamp, 'sample_gap');
    }
  } else if (previousObservation) {
    addUnknownGap(session, previousObservation.timestamp, sample.timestamp, 'sample_gap');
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

function createEnergyTracker({ state: savedState, config: overrides = {}, idFactory = randomUUID, onEdit } = {}) {
  const config = { ...DEFAULT_CONFIG, ...overrides };
  if (!(config.gridAbsentMaxV >= 0 && config.gridAbsentMaxV < config.gridPresentMinV)
    || !Number.isInteger(config.confirmationSamples) || config.confirmationSamples < 1
    || !(config.maxSampleGapMs > 0) || !(config.staleAfterMs > 0)
    || !(config.recentLoadWindowMs > 0)) throw new RangeError('invalid energy tracker configuration');
  let state = savedState === undefined ? initialState() : structuredClone(savedState);
  if (!validState(state)) {
    throw new Error('unsupported or invalid energy state file');
  }
  state.completedSessions.forEach(session => migrateSession(session, config));
  if (state.currentSession) migrateSession(state.currentSession, config);
  // Older manual closures left the detector latched on "absent". Resume
  // journal replay at the correction, not at the later, stuck checkpoint.
  const lastClosed = state.completedSessions.at(-1);
  if (!state.currentSession && lastClosed?.endSource === 'manual' && !lastClosed.detectorRearmed
    && state.grid.confirmedPresence === 'absent') {
    state.lastSnapshotAt = lastClosed.endedAt;
    state.grid = initialState().grid;
    state.chargeLedger = null;
    lastClosed.detectorRearmed = true;
  }

  // Learn elapsed time to the inverter indicating full, rather than treating
  // its voltage-dependent SOC indication as a linear energy measurement.
  function trackChargeTiming(snapshot) {
    const model = state.chargeTiming ??= { lastAt: null, cycle: null, durations: {} };
    const at = Date.parse(snapshot.timestamp);
    if (model.lastAt !== null && at <= model.lastAt) return;
    if (at - model.lastAt > config.maxSampleGapMs) model.cycle = null;
    model.lastAt = at;
    const grid = validMeasurement(snapshot, 'SMG grid voltage', 'V', 0, 300);
    const soc = validMeasurement(snapshot, 'SMG battery SOC', '%', 0, 100)?.value;
    if (snapshot.status !== 'ok' || !grid || grid.value < config.gridPresentMinV || !Number.isInteger(soc)) {
      model.cycle = null;
      return;
    }
    const cycle = model.cycle ??= { firstSeen: {}, fullSince: null, complete: false };
    cycle.soc = soc;
    if (cycle.complete) return;
    if (soc < 100) {
      cycle.firstSeen[soc] ??= at;
      cycle.fullSince = null;
      return;
    }
    cycle.fullSince ??= at;
    if (at - cycle.fullSince < 60000) return;
    cycle.complete = true;
    for (const [level, firstAt] of Object.entries(cycle.firstSeen)) {
      const history = model.durations[level] ??= [];
      history.push(cycle.fullSince - firstAt);
      if (history.length > 32) history.shift();
    }
  }

  function estimatedHoursToFull(charge) {
    const model = state.chargeTiming;
    const cycle = model?.cycle;
    if (!(charge?.watts > 0) || !cycle || model.lastAt !== Date.parse(charge.timestamp)) return null;
    if (cycle.complete && cycle.soc === 100) return { min: 0, max: 0 };
    if (cycle.complete) return null;
    const elapsed = model.lastAt - cycle.firstSeen[cycle.soc];
    const matches = (model.durations[cycle.soc] ?? [])
      .filter(duration => duration > elapsed).sort((a, b) => a - b);
    if (matches.length < 2) return null;
    const mid = Math.floor(matches.length / 2);
    const median = (matches[mid] + matches[Math.floor((matches.length - 1) / 2)]) / 2;
    const hours = Math.max(1, Math.round((median - elapsed) / 60000)) / 60;
    return { min: hours, max: hours };
  }

  function trackBattery(snapshot) {
    trackChargeTiming(snapshot);
    const signed = address => {
      const raw = snapshot.rawRegisters?.find(item => item.register === address)?.signed;
      return snapshot.status === 'ok' && Number.isInteger(raw) && raw >= -32768 && raw <= 32767 ? raw : null;
    };
    const watts = signed(217);
    const deciamps = signed(216);
    const prev = state.chargeLedger;
    const timestamp = snapshot.timestamp;
    const elapsed = Date.parse(timestamp) - Date.parse(prev?.timestamp);
    if (elapsed <= 0) return prev;
    const continuous = elapsed <= config.maxSampleGapMs && watts !== null && prev?.watts != null;
    const capacity = MODEL.nominalDcEnergyWh;
    const delta = continuous ? (prev.watts + watts) * elapsed / 7200000 : 0;
    const clamp = value => Math.max(0, Math.min(capacity, value));
    const voltage = validMeasurement(snapshot, 'SMG grid voltage', 'V', 0, 300)?.value;
    const present = voltage >= config.gridPresentMinV;
    const absent = voltage <= config.gridAbsentMaxV;
    const newCharge = present && prev?.absent;
    const observedCharging = present && (watts > 0 || Boolean(continuous && prev.present && prev.observedCharging));
    // An indicated 100% alone is not a full-pack anchor: require a seen
    // charge followed by sustained idle power at the observed top voltage.
    const soc = validMeasurement(snapshot, 'SMG battery SOC', '%', 0, 100);
    const pack = validMeasurement(snapshot, 'SMG battery voltage', 'V', 0, 100);
    const fullIdle = observedCharging && soc?.value === 100 && pack?.value >= 28 && watts === 0;
    const idleSince = fullIdle ? (continuous && prev.idleSince || Date.parse(timestamp)) : null;
    const full = idleSince !== null && Date.parse(timestamp) - idleSince >= 60000;
    let chargedWh = newCharge ? 0 : prev?.chargedWh ?? 0;
    if (continuous && prev.present && present) {
      chargedWh += (Math.max(0, prev.watts) + Math.max(0, watts)) * elapsed / 7200000;
    }
    state.chargeLedger = {
      timestamp, watts, amps: deciamps === null ? null : deciamps / 10,
      fullAnchorVersion: 1, observedCharging, idleSince,
      min: full ? capacity : clamp((continuous ? prev.min : 0) + delta),
      max: full ? capacity : clamp((continuous ? prev.max : capacity) + delta),
      present, absent, chargedWh,
      incomplete: !continuous || (!present && !absent) || (!newCharge && (prev?.incomplete ?? true))
    };
    return state.chargeLedger;
  }

  function setBudget(session, ledger) {
    if (session.manualBackfill) return;
    session.startingAcEnergyWh = {
      min: MODEL.fullPackUsableAcEnergyWh.min * ledger.min / MODEL.nominalDcEnergyWh,
      max: MODEL.fullPackUsableAcEnergyWh.max * ledger.max / MODEL.nominalDcEnergyWh
    };
    session.preOutageChargeWh = ledger.chargedWh;
    session.preOutageChargeIncomplete = ledger.incomplete;
  }

  function recordSnapshot(snapshot) {
    const timestampMs = Date.parse(snapshot?.timestamp);
    if (!Number.isFinite(timestampMs)) throw new TypeError('snapshot timestamp must be ISO 8601');
    if (state.lastSnapshotAt && timestampMs <= Date.parse(state.lastSnapshotAt)) return false;

    const ledger = trackBattery(snapshot);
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

    observeSession(sample, ledger);
    state.lastSnapshotAt = snapshot.timestamp;
    return true;
  }

  function observeSession(sample, ledger) {
    const observed = sample.gridPresence;
    if (observed === 'unknown') {
      state.grid.candidate = null;
      state.grid.candidateCount = 0;
      state.grid.candidateFirstSample = null;
    } else {
      if (observed !== state.grid.candidate) {
        state.grid.candidateFirstSample = sample;
        state.grid.candidateBudget = ledger;
      }
      state.grid.candidateCount = observed === state.grid.candidate ? state.grid.candidateCount + 1 : 1;
      state.grid.candidate = observed;
      if (state.grid.candidateCount >= config.confirmationSamples && observed !== state.grid.confirmedPresence) {
        const previous = state.grid.confirmedPresence;
        state.grid.confirmedPresence = observed;
        if (observed === 'absent' && !state.currentSession) {
          const firstSample = state.grid.candidateFirstSample;
          state.currentSession = createSession(idFactory(), firstSample.timestamp, previous === 'present');
          if (previous === 'present' && state.grid.candidateBudget) setBudget(state.currentSession, state.grid.candidateBudget);
          if (firstSample.timestamp !== sample.timestamp) addSessionSample(state.currentSession, firstSample, config);
        } else if (observed === 'present' && state.currentSession) {
          const returnAt = state.currentSession.pendingGridReturnAt ?? sample.timestamp;
          const lastAt = state.currentSession.samples.at(-1)?.timestamp;
          if (lastAt && Date.parse(returnAt) - Date.parse(lastAt) > config.maxSampleGapMs) {
            addUnknownGap(state.currentSession, lastAt, returnAt, 'sample_gap');
          }
          state.currentSession.endedAt = returnAt;
          state.completedSessions.push(state.currentSession);
          state.currentSession = null;
        }
      }
    }

    if (state.currentSession) {
      if (observed === 'present') {
        state.currentSession.pendingGridReturnAt ??= sample.timestamp;
      } else {
        if (state.currentSession.pendingGridReturnAt) {
          state.currentSession.pendingGridReturnAt = null;
          state.currentSession.lastIntegrableSample = null;
        }
        addSessionSample(state.currentSession, sample, config);
      }
    }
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
    const samples = [...(session.excludedStartSamples ?? []), ...session.samples];
    const firstIndex = samples.findIndex(sample => Date.parse(sample.timestamp) >= startedAtMs);
    if (firstIndex < 0) {
      throw Object.assign(new Error('Start time cannot be later than the latest outage reading: ' + state.lastSnapshotAt), { statusCode: 400 });
    }
    if (Date.parse(samples[0].timestamp) - startedAtMs > 7 * 86400000) {
      throw Object.assign(new Error('The unobserved interval before the first reading cannot exceed seven days'), { statusCode: 400 });
    }
    const previousEnd = state.completedSessions.at(-1)?.endedAt;
    if (previousEnd && startedAtMs < Date.parse(previousEnd)) {
      throw Object.assign(new Error('Start time overlaps the previous outage, which ended at ' + previousEnd), { statusCode: 400 });
    }
    const observedStartMs = Date.parse(samples[firstIndex].timestamp);
    const durationMs = observedStartMs - startedAtMs;
    const estimatedWh = input.averageLoadW * durationMs / 3600000;
    // Keep excluded readings and estimates so another edit can move the
    // boundary back without losing observed usage or applying it twice.
    const estimates = new Map([...(session.excludedStartEstimates ?? []), ...session.gaps]
      .filter(gap => gap.source === 'manual_cloud_estimate').map(gap => [gap.from, gap]));
    Object.assign(session, createSession(session.id, input.outageStartedAt, input.fullBatteryAtStart));
    session.excludedStartSamples = samples.slice(0, firstIndex);
    for (const sample of samples.slice(firstIndex)) addSessionSample(session, sample, config);
    for (const gap of session.gaps) {
      const estimate = estimates.get(gap.from);
      if (!estimate || estimate.to !== gap.to) continue;
      Object.assign(gap, estimate);
      session.energyUsedWh += estimate.energyUsedWh;
      estimates.delete(gap.from);
    }
    session.excludedStartEstimates = [...estimates.values()];
    session.hasUnknownEnergy = session.nonGapUnknownEnergy || session.gaps.some(gap => gap.energyUsedWh === null);
    session.energyUsedWh += estimatedWh;
    session.startedAt = new Date(startedAtMs).toISOString();
    session.startingEnergyKnown = input.fullBatteryAtStart;
    delete session.startingAcEnergyWh;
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

  function endSession(input) {
    const original = state.currentSession;
    const end = typeof input?.endedAt === 'string' ? Date.parse(input.endedAt) : NaN;
    if (!original || original.id !== input?.sessionId) {
      throw Object.assign(new Error('The specified outage is no longer active'), { statusCode: 409 });
    }
    if (!Number.isFinite(end) || end <= Date.parse(original.startedAt) || end > Date.now()) {
      throw Object.assign(new Error('End time must be after outage start and not in the future'), { statusCode: 400 });
    }
    const closed = truncateSession(original, end);
    const endedAt = closed.endedAt;
    state.completedSessions.push(closed);
    state.currentSession = null;
    Object.assign(state.grid, { confirmedPresence: 'unknown', candidate: null,
      candidateCount: 0, candidateFirstSample: null, candidateBudget: null });
    for (const sample of original.samples) {
      if (Date.parse(sample.timestamp) > end) observeSession(sample, null);
    }
    return { sessionId: closed.id, endedAt, endSource: 'manual', energyUsedWh: closed.energyUsedWh };
  }

  function truncateSession(original, end) {
    const endedAt = new Date(end).toISOString();
    const closed = { ...original, ...createSession(original.id, original.startedAt, original.startingEnergyKnown), endedAt, endSource: 'manual' };
    if (!original.samples.length && original.manualAverageLoadW != null) {
      closed.energyUsedWh = original.manualAverageLoadW * (end - Date.parse(original.startedAt)) / 3600000;
      closed.unverifiedInputs = true;
    }
    if (original.manualBackfill) {
      const coveredUntil = new Date(Math.min(end, Date.parse(original.manualBackfill.coveredUntil))).toISOString();
      const energyUsedWh = original.manualBackfill.averageLoadW * (Date.parse(coveredUntil) - Date.parse(original.startedAt)) / 3600000;
      closed.manualBackfill = { ...original.manualBackfill, coveredUntil, energyUsedWh };
      closed.energyUsedWh = energyUsedWh;
      closed.unverifiedInputs = true;
    }
    for (const sample of original.samples) {
      if (Date.parse(sample.timestamp) > end) break;
      addSessionSample(closed, sample, config);
    }
    const last = closed.samples.at(-1);
    if (last && Date.parse(last.timestamp) < end) addUnknownGap(closed, last.timestamp, endedAt, 'sample_gap');
    const estimates = new Map(original.gaps.filter(g => g.source === 'manual_cloud_estimate').map(g => [g.from, g]));
    for (const gap of closed.gaps) {
      const estimate = estimates.get(gap.from);
      if (!estimate || Date.parse(estimate.to) < Date.parse(gap.to)) continue;
      const wh = estimate.averageLoadW * (Date.parse(gap.to) - Date.parse(gap.from)) / 3600000;
      Object.assign(gap, { ...estimate, to: gap.to, energyUsedWh: wh });
      closed.energyUsedWh += wh;
      closed.unverifiedInputs = true;
    }
    closed.hasUnknownEnergy = closed.nonGapUnknownEnergy || closed.gaps.some(g => g.energyUsedWh === null);
    closed.lastCalculatedAt = endedAt;
    closed.detectorRearmed = true;
    return closed;
  }

  function overrideStart(input) {
    const at = Date.parse(input?.startedAt);
    if (!Number.isFinite(at) || at > Date.now()) {
      throw Object.assign(new Error('Choose an outage start time that is not in the future.'), { statusCode: 400 });
    }
    const active = state.currentSession;
    const startedAt = new Date(at).toISOString();
    const load = input.averageLoadW;
    const capacity = input.startingEnergyWh;
    if ((load !== undefined && (!Number.isFinite(load) || load < 0 || load > 10000))
      || (capacity != null && (!Number.isFinite(capacity) || capacity < 0 || capacity > MODEL.nominalDcEnergyWh || input.fullBatteryAtStart !== false))) {
      throw Object.assign(new Error('Invalid average load or starting battery energy.'), { statusCode: 400 });
    }
    const sameStart = active?.manualStart && active.startedAt === startedAt;
    if (sameStart && active.manualAverageLoadW === load && active.manualFullBattery === input.fullBatteryAtStart
      && active.manualStartingWh === capacity) return { sessionId: active.id, startedAt };
    if ((active?.id ?? null) !== input.sessionId) {
      throw Object.assign(new Error('The active outage changed. Refresh and try again.'), { statusCode: 409 });
    }
    const next = createSession(sameStart ? active.id : idFactory(), startedAt, input.fullBatteryAtStart === true);
    if (next.startingEnergyKnown) next.startingAcEnergyWh = { ...MODEL.fullPackUsableAcEnergyWh };
    if (capacity != null) {
      next.startingAcEnergyWh = { min: capacity, max: capacity };
      next.startingEnergyKnown = true;
    }
    next.manualAverageLoadW = load;
    next.manualStartingWh = capacity;
    next.manualFullBattery = input.fullBatteryAtStart;
    next.manualStart = true;
    const completed = [];
    for (const old of [...state.completedSessions, ...(active ? [active] : [])]) {
      if (old.endedAt && Date.parse(old.endedAt) <= at) {
        completed.push(old);
        continue;
      }
      if (Date.parse(old.startedAt) < at) completed.push(truncateSession(old, at));
      for (const sample of old.samples) {
        if (Date.parse(sample.timestamp) < at) continue;
        if (load == null && !next.samples.length && sample.timestamp !== startedAt) addUnknownGap(next, startedAt, sample.timestamp, 'sample_gap');
        addSessionSample(next, sample, config);
      }
      for (const estimate of old.gaps.filter(g => g.source === 'manual_cloud_estimate')) {
        const gap = next.gaps.find(g => g.from === estimate.from && g.to === estimate.to && g.source === null);
        if (gap) { Object.assign(gap, estimate); next.energyUsedWh += estimate.energyUsedWh; }
      }
    }
    next.hasUnknownEnergy = next.nonGapUnknownEnergy || next.gaps.some(g => g.energyUsedWh === null);
    state.completedSessions = completed;
    state.currentSession = next;
    Object.assign(state.grid, { confirmedPresence: 'absent', candidate: null, candidateCount: 0, candidateFirstSample: null });
    return { sessionId: next.id, startedAt };
  }

  function addManualGapEstimate(input) {
    if (!input || typeof input !== 'object'
      || typeof input.sessionId !== 'string' || !input.sessionId
      || typeof input.from !== 'string' || !Number.isFinite(Date.parse(input.from))
      || typeof input.to !== 'string' || !Number.isFinite(Date.parse(input.to))
      || !Number.isFinite(input.averageLoadW) || input.averageLoadW < 0 || input.averageLoadW > 10000
      || (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500))) {
      const error = new Error('sessionId, valid from/to timestamps, averageLoadW (0-10000), and an optional note (up to 500 characters) are required');
      error.statusCode = 400;
      throw error;
    }

    const session = state.currentSession?.id === input.sessionId
      ? state.currentSession : state.completedSessions.find(item => item.id === input.sessionId);
    if (!session) {
      const error = new Error('outage session not found');
      error.statusCode = 404;
      throw error;
    }
    const from = new Date(Date.parse(input.from)).toISOString();
    const to = new Date(Date.parse(input.to)).toISOString();
    if (Date.parse(to) <= Date.parse(from)) {
      const error = new Error('to must be later than from');
      error.statusCode = 400;
      throw error;
    }
    const gap = session.gaps.find(item => item.from === from && item.to === to);
    if (!gap) {
      const error = new Error('the requested interval does not match a recorded outage data gap');
      error.statusCode = 409;
      throw error;
    }

    const energyUsedWh = input.averageLoadW * (Date.parse(to) - Date.parse(from)) / 3600000;
    session.energyUsedWh += energyUsedWh - (gap.energyUsedWh || 0);
    gap.source = 'manual_cloud_estimate';
    gap.averageLoadW = input.averageLoadW;
    gap.energyUsedWh = energyUsedWh;
    gap.note = input.note?.trim() || null;
    gap.updatedAt = new Date().toISOString();
    session.unverifiedInputs = true;
    session.hasUnknownEnergy = session.nonGapUnknownEnergy || session.gaps.some(item => item.energyUsedWh === null);

    return {
      applied: true,
      sessionId: session.id,
      gap: structuredClone(gap),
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
      const budget = session.startingAcEnergyWh ?? (session.manualBackfill?.fullBatteryAtStart
        ? MODEL.fullPackUsableAcEnergyWh : { min: 0, max: MODEL.fullPackUsableAcEnergyWh.max });
      const remaining = canEstimate ? {
        min: Math.max(0, budget.min - session.energyUsedWh),
        max: Math.max(0, budget.max - session.energyUsedWh)
      } : { min: null, max: null };
      const runtimeAtLoad = watts => canEstimate && watts > 0 && watts >= config.minimumRuntimeLoadW
        ? { min: remaining.min / watts, max: remaining.max / watts }
        : { min: null, max: null };
      outageSession = {
        id: session.id, startedAt: session.startedAt, endedAt: null,
        energyUsedWh: session.energyUsedWh,
        remainingAcEnergyWh: remaining,
        startingAcEnergyWh: session.startingEnergyKnown ? budget : null,
        preOutageChargeWh: session.preOutageChargeWh ?? null,
        preOutageChargeIncomplete: session.preOutageChargeIncomplete ?? true,
        runtimeRemainingHours: runtimeAtLoad(recentPower),
        immediateRuntimeRemainingHours: runtimeAtLoad(state.outputPowerW),
        currentOutputPowerW: stale ? null : state.outputPowerW,
        recentOutputPowerW: stale ? null : recentPower,
        ...sessionStatus(session, state, stale, recentPower, config),
        gapCount: session.gapCount,
        gaps: structuredClone(session.gaps),
        model: { ...MODEL, recentLoadWindowSeconds: config.recentLoadWindowMs / 1000 },
        lastCalculatedAt: session.lastCalculatedAt
      };
    }
    const gridPresence = stale || state.grid.candidate !== state.grid.confirmedPresence
      ? 'unknown'
      : state.grid.confirmedPresence;
    const charge = !stale && state.chargeLedger?.timestamp === state.lastSnapshotAt ? state.chargeLedger : null;
    const powerFlow = {
      mode: gridPresence === 'present' ? 'grid_connected'
        : gridPresence === 'absent' ? 'battery_outage' : 'unknown',
      houseSupply: gridPresence === 'present' ? 'city_grid'
        : gridPresence === 'absent' ? 'inverter_battery' : 'unknown',
      inverterRole: gridPresence === 'present' ? 'battery_charger'
        : gridPresence === 'absent' ? 'house_inverter' : 'unknown',
      houseConsumptionW: null,
      batteryChargePowerW: charge?.watts != null ? Math.max(0, charge.watts) : null,
      batteryChargeCurrentA: charge?.amps != null ? Math.max(0, charge.amps) : null,
      measurementStatus: charge?.watts != null ? 'battery_measured' : 'not_measured'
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
        estimatedHoursToFull: estimatedHoursToFull(charge),
        voltageV: state.battery.voltageV,
        voltageQuality: stale && state.lastSnapshotAt ? 'stale' : state.battery.voltageQuality
      },
      outageSession
    };
  }

  function getSessions(limit = 20) {
    return state.completedSessions.slice(-limit).reverse().map(session => ({
      id: session.id, startedAt: session.startedAt, endedAt: session.endedAt,
      startingAcEnergyWh: session.startingAcEnergyWh ?? null,
      preOutageChargeWh: session.preOutageChargeWh ?? null,
      preOutageChargeIncomplete: session.preOutageChargeIncomplete ?? true,
      energyUsedWh: session.energyUsedWh, gapCount: session.gapCount,
      gaps: structuredClone(session.gaps),
      estimateStatus: !session.startingEnergyKnown ? 'insufficient_inputs'
        : session.hasUnknownEnergy || session.unverifiedInputs ? 'uncertain' : 'available',
      reason: !session.startingEnergyKnown ? 'outage_transition_not_observed'
        : session.hasUnknownEnergy ? 'sample_gap'
          : session.unverifiedInputs ? 'unverified_measurement_mapping' : null
    }));
  }

  // Manual edits rebuild sample lists from read-only observations. Only the
  // grid, session fields and gap records need private copies for rollback.
  function durableEdit(edit) {
    if (!onEdit) return edit;
    return input => {
      const previous = state;
      const copySession = session => ({
        ...session,
        gaps: session.gaps.map(gap => ({ ...gap }))
      });
      state = {
        ...previous,
        grid: { ...previous.grid },
        currentSession: previous.currentSession && copySession(previous.currentSession),
        completedSessions: previous.completedSessions.map(copySession)
      };
      try {
        const result = edit(input);
        onEdit();
        return result;
      } catch (error) {
        state = previous;
        throw error;
      }
    };
  }

  return {
    needsChargeReplay: () => Boolean(state.lastSnapshotAt && (!state.chargeLedger?.fullAnchorVersion || !state.chargeTiming)),
    replayBattery(snapshot) {
      if (!state.chargeLedger?.fullAnchorVersion) state.chargeLedger = null;
      const ledger = trackBattery(snapshot);
      if (ledger.timestamp === snapshot.timestamp && state.currentSession?.startedAt === snapshot.timestamp) setBudget(state.currentSession, ledger);
    },
    recordSnapshot,
    addManualBackfill: durableEdit(addManualBackfill),
    addManualGapEstimate: durableEdit(addManualGapEstimate),
    endSession: durableEdit(endSession),
    overrideStart: durableEdit(overrideStart),
    getEnergy,
    getSessions,
    getLastSnapshotAt: () => state.lastSnapshotAt,
    serializeState: () => JSON.stringify(state),
    exportState: () => structuredClone(state)
  };
}

module.exports = { MODEL, DEFAULT_CONFIG, createEnergyTracker };
