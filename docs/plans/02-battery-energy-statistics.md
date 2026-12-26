# Plan: battery energy statistics and runtime estimates

> Design record. See the [roadmap](00-roadmap.md) for implementation status and the [energy API](../api/energy-contract.md) for current behavior.

## Goal

Record inverter snapshots every `X` seconds and estimate energy usage and
remaining runtime from measured load power.

The first outage-session implementation and its read-only API are specified in
[the energy API contract](../api/energy-contract.md). The configured battery is
a 25.6 V nominal, 100 Ah LiFePO4 pack (2,560 Wh nominal DC). The user estimates
2,050-2,300 Wh usable on the AC side, assumes it is full when grid power fails,
and confirms it does not charge during an outage. The first estimator therefore
integrates AC output power against that **AC** energy range; it does not apply
inverter-efficiency losses a second time. This remains a provisional estimate,
especially while grid and output register mappings have unknown confidence.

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
   data quality — durable tracker implemented.
2. **Implement interval integration** with gap detection and restart handling —
   outage AC energy and runtime projections implemented.
3. **Add daily/session aggregates**: Wh consumed, average W, peak W, runtime.
4. **Add configurable battery model** with reserve and efficiency parameters.
5. **Add runtime estimate** using a clearly labeled recent-load window.
6. **Validate against a known load and external energy measurement** before
   relying on the estimate.

The API also accepts a manual pre-observation average-load backfill when the
backend starts after an outage has begun. The request and replacement behavior
are documented in the [energy API contract](../api/energy-contract.md).
It also exposes detected outage sample gaps and accepts a replaceable manual
average-load estimate for an exact gap interval.

## Acceptance criteria

- W and Wh are never displayed interchangeably.
- A two-hour, 300 W AC output load contributes approximately `600 Wh` of AC
  energy delivered. The configured usable AC budget already includes an
  estimated loss allowance; do not deduct inverter efficiency again.
- Gaps and duplicate timestamps do not double-count energy.
- Estimates are marked unavailable when load or battery data is stale.
- Stored raw samples make every aggregate auditable.
