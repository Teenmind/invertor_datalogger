# Plan: battery energy statistics and runtime estimates

## Goal

Record inverter snapshots every `X` seconds and estimate energy usage and
remaining runtime from measured load power.

## Units and model

- Instantaneous load is **W** (watts).
- Energy consumed is **Wh** (watt-hours).
- Battery capacity must be represented as **Wh**, not W.
- If a battery is described by Ah and nominal voltage, start with:
  `capacityWh = ampHours × nominalVoltage` and document the assumptions.

For samples separated by `dtHours`:

```text
energyUsedWh += loadPowerW × dtHours
```

For irregular samples, use the actual timestamp difference rather than the
configured polling interval. A better estimate uses trapezoidal integration:

```text
energyUsedWh += ((previousPowerW + currentPowerW) / 2) × dtHours
```

Runtime is an estimate, not a guarantee:

```text
hoursRemaining ≈ usableEnergyRemainingWh / recentAverageLoadW
```

## Important battery assumptions

The estimate must eventually account for:

- battery nominal capacity and usable depth-of-discharge
- inverter conversion losses
- battery voltage variation
- load changes and startup surges
- charge/discharge direction
- low-voltage cutoff and reserve margin
- missing, stale, or implausible samples

The first implementation should show assumptions alongside the estimate rather
than presenting a false precision value.

## Phases

1. **Persist raw snapshots** with timestamp, power, battery voltage, SOC, and
   data quality — JSONL sample persistence started.
2. **Implement interval integration** with gap detection and restart handling —
   timestamp-based trapezoidal integration started.
3. **Add daily/session aggregates**: Wh consumed, average W, peak W, runtime.
4. **Add configurable battery model** with reserve and efficiency parameters.
5. **Add runtime estimate** using a clearly labeled recent-load window.
6. **Validate against a known load and external energy measurement** before
   relying on the estimate.

## Acceptance criteria

- W and Wh are never displayed interchangeably.
- A two-hour, 300 W load contributes approximately `600 Wh`, before losses.
- Gaps and duplicate timestamps do not double-count energy.
- Estimates are marked unavailable when load or battery data is stale.
- Stored raw samples make every aggregate auditable.

The current tracker intentionally does not start a session when the backend
starts while grid state is `absent` or `unknown`. It requires an observed
`present -> absent` transition. The default maximum integration gap is 120
seconds; larger gaps are persisted but not silently converted into energy.
