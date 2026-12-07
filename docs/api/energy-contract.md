# Backend handoff: grid and outage-energy API

Status: implemented on `feature/grid-energy-contract`; offline tests pass, but live outage behavior and register mappings remain unverified. This document specifies data the read-only dashboard needs. It does not authorize inverter writes or claim that unverified register mappings are correct.

## Current backend and frontend boundary

- `GET /api/readings` serves the latest normalized snapshot from an in-memory store. It does not poll the inverter on each HTTP request.
- `GET /api/health` exposes the last snapshot timestamp and any poll error.
- The backend's default inverter poll delay is 10 seconds **after a poll completes**; the frontend may check the cached API every 3 seconds.
- Current candidate fields include `SMG grid voltage` (202), `SMG grid frequency` (203), `SMG output power` (213), and `SMG battery voltage` (215). Their mapping confidence is `unknown`.
- There is no verified grid input power (W), battery current/power (A/W), or reliable battery SOC in the current snapshot. Voltage alone cannot be converted into grid power.
- The existing backend plan `docs/plans/02-battery-energy-statistics.md` covers the energy-integration concept. This contract adds the API and outage-session semantics needed by the frontend.

## Confirmed battery model and session assumptions

- Battery: **24 V-class, 100 Ah LiFePO4** pack; nominal pack voltage **25.6 V**.
- Nominal DC stored energy: `25.6 V x 100 Ah = 2,560 Wh` (2.56 kWh).
- User-provided provisional **usable AC energy range** for a full pack: **2,050-2,300 Wh**. This is an estimate, not a measured capacity; calibration against a real discharge is still required.
- The pack is assumed **full when city/grid power turns off**. It **does not charge during an outage**. If a session begins after a backend restart without a recorded outage transition, the full-start assumption cannot be silently reapplied.
- The first estimator should track AC energy delivered during the outage against the usable **AC** range. Do not divide by inverter efficiency again: the supplied range already expresses the expected AC-side budget. Inverter idle draw and changing efficiency can still make the range optimistic, especially at very low load.
- The inverter's reported SOC is not an input to the estimate. Battery voltage remains useful as a separate observed reading and possible low-voltage warning, not a linear capacity gauge.

## Requested dashboard KPIs

1. City/grid: presence (`present`, `absent`, or `unknown`) and input voltage (V). Show grid input power (W) only if the backend obtains a verified meter/register; otherwise return `null` with an explicit reason. Do not label output/load power as grid power.
2. Inverter battery: estimated **usable AC energy remaining (Wh)** and **runtime remaining (hours)** as ranges during an outage. Do not use the inverter's reported SOC as the calculation source. Show AC energy delivered this outage (Wh) and current output load (W) as explanatory readings.
3. Keep every derived KPI labeled **estimated**, with model assumptions, data quality, and update timestamp. When required inputs are missing or stale, return `null` rather than a precise-looking number.

## Proposed read-only endpoint

`GET /api/energy` returns a cached projection. It does not trigger an inverter read. The existing endpoints remain unchanged. At startup, before the first snapshot, `timestamp` is `null` and `presence` is `unknown`.

```json
{
  "timestamp": "2026-12-07T13:18:27.289Z",
  "grid": {
    "presence": "unknown",
    "voltageV": null,
    "frequencyHz": null,
    "inputPowerW": null,
    "inputPowerUnavailableReason": "no_verified_measurement",
    "quality": "unavailable",
    "confidence": "unknown"
  },
  "battery": {
    "voltageV": null,
    "voltageQuality": "unavailable"
  },
  "outageSession": null
}
```

When an outage session exists, `outageSession` is:

```json
{
  "id": "opaque-session-id",
  "startedAt": "2026-12-07T13:00:00.000Z",
  "endedAt": null,
  "energyUsedWh": 0,
  "remainingAcEnergyWh": { "min": null, "max": null },
  "runtimeRemainingHours": { "min": null, "max": null },
  "currentOutputPowerW": 300,
  "recentOutputPowerW": null,
  "estimateStatus": "insufficient_inputs",
  "reason": "outage_transition_not_observed",
  "model": {
    "batteryChemistry": "LiFePO4",
    "nominalVoltageV": 25.6,
    "capacityAh": 100,
    "nominalDcEnergyWh": 2560,
    "fullPackUsableAcEnergyWh": { "min": 2050, "max": 2300 },
    "startsFullAtConfirmedOutage": true,
    "chargingDuringOutage": false,
    "idlePowerW": null,
    "recentLoadWindowSeconds": 300
  },
  "gapCount": 0,
  "lastCalculatedAt": "2026-12-07T13:00:00.000Z"
}
```

Nullable numeric fields are intentionally nullable; do not replace missing estimates with zero. `energyUsedWh` means estimated AC energy delivered to the output load during this outage, not directly measured battery DC discharge. The `min`/`max` values preserve the uncertain usable-AC range. `presence` is `present | absent | unknown`. `estimateStatus` is `available | stale | insufficient_inputs | uncertain`. `quality` and `confidence` should retain the backend's provenance semantics. All timestamps are UTC ISO 8601. Powers use W, energies use Wh, and runtime uses hours.

For auditability, `GET /api/outage-sessions?limit=N` returns `{ "sessions": [...] }` with completed sessions, newest first (default limit 20, maximum 100). Each item includes the session ID, start/end times, energy used, estimate status/reason, and gap count. A malformed limit returns HTTP 400. No endpoint may control the inverter.

The CLI keeps the tracker in `data/energy-state.json` by default; `ENERGY_STATE_PATH` overrides it. Each successful backend poll atomically replaces this local file with the latest session state and auditable samples. The file is ignored by Git and should be backed up if history matters. An invalid state file stops startup rather than silently resetting the energy counter. API GETs never write it.

## Backend calculation and persistence rules

1. Detect a grid transition only from validated, quality-OK evidence. The initial candidate thresholds are <=30 V for absent and >=180 V for present, with two consecutive samples required. Configure them with `GRID_ABSENT_MAX_V`, `GRID_PRESENT_MIN_V`, and `GRID_CONFIRMATION_SAMPLES`. Intermediate/invalid values are `unknown`. These thresholds are provisional, not a verified utility detector; the response preserves the mapping confidence and marks estimates uncertain while source mappings remain unverified.
2. Start one outage session on a confirmed `present -> absent` transition; close it on a confirmed `absent -> present` transition. The recorded start/end time is the first sample of the consecutively confirmed transition, not the exact physical switch instant. Persist the session and its samples locally so a backend restart does not silently reset energy used. If startup begins while grid is absent, mark the beginning and initial energy as unknown unless recovered from persisted evidence.
   While a return-to-grid transition is pending confirmation, remaining Wh/h are temporarily unavailable rather than shown as if battery discharge certainly continues.
3. Persist source samples with timestamps, output power, grid voltage, battery voltage, source quality/confidence, and any available battery/PV/grid power. Deduplicate timestamps and mark gaps; never fill a long gap as if the previous load were known. Keep raw evidence or references sufficient to audit aggregates.
4. Integrate quality-OK **output AC power over actual sample timestamps** using trapezoidal W x hours to get `energyUsedWh`. Do not integrate on frontend refreshes. Intervals over 60 seconds or with missing/invalid samples are not filled; `gapCount` increases and remaining Wh/h become unavailable. No charging term is needed for this battery during an outage. If a different source is later added, revise this model instead of silently applying it.
5. On a confirmed outage transition with the user-confirmed full pack, initialize the usable AC budget to the **2,050-2,300 Wh range**. For each bound, `remainingAcEnergyWh = max(0, fullPackUsableAcEnergyWh - energyUsedWh)`. Do not apply an additional inverter-efficiency deduction to this AC-side budget. If the outage transition was not observed or the full-pack assumption cannot be trusted, return null remaining-energy bounds while still reporting auditable session usage.
6. For each bound, `runtimeRemainingHours = remainingAcEnergyWh / recentOutputPowerW` when recent output load is valid and at least 10 W. The initial rolling window is five minutes with at least two valid samples. A snapshot over 30 seconds old is stale and makes remaining Wh/h unavailable. Idle draw may make this optimistic; disclose it until measured or calibrated. Runtime is a projection, not a guarantee.
7. Never derive remaining Wh from the inverter's reported SOC alone. Battery voltage may be shown as a separate observed field, but is not a linear energy gauge. Keep the user-provided AC capacity range and full-at-outage assumption in the response model.

## Decisions needed before implementation

- The usable AC range (2,050-2,300 Wh) needs calibration against actual discharge sessions. Determine whether the inverter's own idle draw should be modeled separately at low output loads, and whether battery cutoff/reserve warrants a lower usable range.
- Confirm the full-at-outage-start assumption operationally; if a session begins without an observed transition, the estimate stays unavailable until a trustworthy anchor is recovered.
- Grid-presence thresholds and confidence policy for the unverified grid-voltage mapping.
- A verified source for **grid input power W** if that KPI is required; otherwise its API value remains null.

## Acceptance checks

- Repeated frontend GETs do not change inverter poll frequency or session energy.
- Duplicate timestamps, failed polls, restarts, and data gaps do not double-count Wh.
- A measured 300 W AC output load for two hours contributes approximately 600 Wh to `energyUsedWh`; starting from a full pack, the estimated remaining usable AC range becomes 1,450-1,700 Wh before idle-draw uncertainty.
- An outage with unknown starting energy shows session usage but no remaining Wh/h.
- Grid watts stay unavailable when only grid voltage is known; reported SOC never drives the energy estimate.
