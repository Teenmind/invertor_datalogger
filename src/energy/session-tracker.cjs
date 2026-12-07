'use strict';

const crypto = require('node:crypto');
const { BATTERY_MODEL, createEnergyProjection, deriveGridPresence } = require('./energy-projection.cjs');

function measurement(snapshot, register) {
  return snapshot?.measurements?.find(item => item.register === register) || null;
}

function outputPower(snapshot) {
  const item = measurement(snapshot, 213);
  return item?.quality === 'ok' && Number.isFinite(item.value) && item.value >= 0 ? item.value : null;
}

function parseTimestamp(timestamp) {
  const value = Date.parse(timestamp);
  return Number.isFinite(value) ? value : null;
}

function createEnergySessionTracker({ sampleStore, sessionStore, model = BATTERY_MODEL, recentWindowSeconds = 300, maxGapSeconds = 120, assumeFullOnStartup = false }) {
  let previous = null;
  let activeSession = null;

  function recentAveragePower(samples) {
    const valid = samples.filter(sample => Number.isFinite(sample.outputPowerW));
    if (!valid.length) return null;
    return valid.reduce((sum, sample) => sum + sample.outputPowerW, 0) / valid.length;
  }

  function projection(snapshot) {
    const base = createEnergyProjection(snapshot);
    if (!activeSession) return base;

    const now = parseTimestamp(snapshot.timestamp);
    const recent = activeSession.samples.filter(sample => {
      const time = parseTimestamp(sample.timestamp);
      return now !== null && time !== null && now - time <= recentWindowSeconds * 1000;
    });
    const recentPowerW = recentAveragePower(recent);
    const remaining = {
      min: Math.max(0, model.fullPackUsableAcEnergyWh.min - activeSession.energyUsedWh),
      max: Math.max(0, model.fullPackUsableAcEnergyWh.max - activeSession.energyUsedWh)
    };

    return {
      ...base,
      outageSession: {
        id: activeSession.id,
        startedAt: activeSession.startedAt,
        endedAt: null,
        energyUsedWh: Number(activeSession.energyUsedWh.toFixed(3)),
        remainingAcEnergyWh: remaining,
        runtimeRemainingHours: recentPowerW > 0
          ? { min: remaining.min / recentPowerW, max: remaining.max / recentPowerW }
          : { min: null, max: null },
        currentOutputPowerW: outputPower(snapshot),
        recentOutputPowerW: recentPowerW,
        estimateStatus: activeSession.startReason === 'startup_full_pack_assumption'
          ? 'uncertain'
          : recentPowerW > 0 ? 'available' : 'insufficient_inputs',
        reason: activeSession.startReason === 'startup_full_pack_assumption'
          ? activeSession.startReason
          : recentPowerW > 0 ? null : 'no_recent_positive_load',
        model,
        lastCalculatedAt: snapshot.timestamp
      }
    };
  }

  function ingest(snapshot) {
    const timestampMs = parseTimestamp(snapshot.timestamp);
    const sample = {
      timestamp: snapshot.timestamp,
      gridPresence: snapshot.gridPresence || deriveGridPresence(snapshot).presence,
      outputPowerW: outputPower(snapshot),
      quality: snapshot.status === 'ok' ? 'ok' : 'unavailable'
    };
    sampleStore.append(sample);

    if (!previous && sample.gridPresence === 'absent' && assumeFullOnStartup) {
      activeSession = {
        id: crypto.randomUUID(),
        startedAt: sample.timestamp,
        startReason: 'startup_full_pack_assumption',
        energyUsedWh: 0,
        samples: []
      };
    }

    if (previous && activeSession && timestampMs !== null && previous.timestampMs !== null) {
      const gapSeconds = (timestampMs - previous.timestampMs) / 1000;
      if (gapSeconds > 0 && gapSeconds <= maxGapSeconds && Number.isFinite(previous.outputPowerW) && Number.isFinite(sample.outputPowerW)) {
        activeSession.energyUsedWh += ((previous.outputPowerW + sample.outputPowerW) / 2) * (gapSeconds / 3600);
      }
    }

    if (previous?.gridPresence === 'present' && sample.gridPresence === 'absent') {
      activeSession = {
        id: crypto.randomUUID(),
        startedAt: sample.timestamp,
        startReason: 'confirmed_grid_transition',
        energyUsedWh: 0,
        samples: []
      };
    } else if (previous?.gridPresence === 'absent' && sample.gridPresence === 'present' && activeSession) {
      sessionStore.append({
        id: activeSession.id,
        startedAt: activeSession.startedAt,
        endedAt: sample.timestamp,
        energyUsedWh: Number(activeSession.energyUsedWh.toFixed(3)),
        sampleCount: activeSession.samples.length
      });
      activeSession = null;
    }

    if (activeSession) activeSession.samples.push(sample);
    previous = { ...sample, timestampMs };
    return projection(snapshot);
  }

  return { ingest, getProjection: projection };
}

module.exports = { createEnergySessionTracker };
