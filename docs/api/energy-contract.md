# Backend handoff: grid and outage-energy API

Status: implemented in the readings backend; live grid-present readings have been observed, while outage behavior and measurement mappings remain provisional. This document specifies the dashboard contract. It does not authorize inverter writes or claim that unverified register mappings are correct.

## Current backend and frontend boundary

- `GET /api/readings` serves the latest normalized snapshot from an in-memory store. It does not poll the inverter on each HTTP request.
- `GET /api/health` exposes the last snapshot timestamp and any poll error.
- Successful normalized snapshots are journaled locally. On restart, records
  newer than the energy checkpoint are replayed and the latest saved snapshot
  hydrates the existing `/api/readings` response before the API listens. No new
  frontend endpoint or response field is required. The saved timestamp remains
  the timestamp of the actual observation; replay does not imply a new reading.
- Backend or logger downtime cannot produce readings. Resume with the first new
  poll after recovery and preserve the unobserved interval as a data gap.
- The backend's default inverter poll delay is 10 seconds **after a poll completes**; the frontend may check the cached API every 3 seconds.
- Current candidate fields include `SMG grid voltage` (202), `SMG grid frequency` (203), `SMG output power` (213), and `SMG battery voltage` (215). Their mapping confidence is `unknown`.
- There is no verified grid input power (W) or reliable battery SOC in the current snapshot. Voltage alone cannot be converted into grid power.
- With city grid present, the house is supplied directly by city power and the inverter acts as the battery charger. During an outage, the inverter supplies the house from the battery. The inverter's AC output power is not total house consumption while city power is present.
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
  "powerFlow": {
    "mode": "grid_connected",
    "houseSupply": "city_grid",
    "inverterRole": "battery_charger",
    "houseConsumptionW": null,
    "batteryChargePowerW": null,
    "measurementStatus": "not_measured"
  },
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

`powerFlow.mode` is `grid_connected | battery_outage | unknown`. `houseSupply`
is `city_grid | inverter_battery | unknown`; `inverterRole` is
`battery_charger | house_inverter | unknown`. These describe the configured
power path, not measured watts. House consumption is not measured. For the
dashboard, use **powerFlow.batteryChargePowerW** (signed register 217, W)
and **powerFlow.batteryChargeCurrentA** (signed register 216, tenths of an A).
Both are journal-correlated mappings, clamped to zero during discharge and
null individually when unavailable or stale. The measurement status
"battery_measured" refers to battery power only.

**battery.estimatedHoursToFull** uses equal min/max values for a single rounded
estimate while charging. It predicts the inverter indicating 100% for a minute,
not a verified physical full charge. It uses the median remaining time from
at least two uninterrupted grid periods that reached that indication, matching
the current reported SOC and elapsed time since that level was first seen.
It is null when stale, not charging, or lacking matching history. Dashboard
copy should describe it as based on past charges, not the instantaneous rate.
The tracker integrates signed DC power over actual sample intervals against
the nominal 2,560 Wh capacity. Unknown initial charge or a missing interval
resets the possible stored energy to 0?2,560 Wh; subsequent measurements
narrow those bounds. The estimate does not use the inverter SOC reading.

At outage start, **outageSession.startingAcEnergyWh** scales those stored
fractions by the usable AC capacity bounds. Remaining energy and runtime use
that starting budget, not an assumed full pack. **preOutageChargeWh** is
the observed positive DC Wh during the preceding grid period, not the pack's
total energy; **preOutageChargeIncomplete** flags incomplete coverage.
A manually confirmed full start still overrides the automatic starting budget.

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
  "gaps": [],
  "model": {
    "batteryChemistry": "LiFePO4",
    "nominalVoltageV": 25.6,
    "capacityAh": 100,
    "nominalDcEnergyWh": 2560,
    "fullPackUsableAcEnergyWh": { "min": 2050, "max": 2300 },
    "startsFullAtConfirmedOutage": false,
    "chargingDuringOutage": false,
    "idlePowerW": null,
    "recentLoadWindowSeconds": 300
  },
  "gapCount": 0,
  "lastCalculatedAt": "2026-12-07T13:00:00.000Z"
}
```

Nullable numeric fields are intentionally nullable; do not replace missing estimates with zero. Each gap item has `from`, `to`, `reason`, `source`, `averageLoadW`, `energyUsedWh`, `note`, and `updatedAt`; `energyUsedWh: null` means it has not been manually estimated. `energyUsedWh` means estimated AC energy delivered to the output load during this outage, not directly measured battery DC discharge. The `min`/`max` values preserve the uncertain usable-AC range. `presence` is `present | absent | unknown`. `estimateStatus` is `available | stale | insufficient_inputs | uncertain`. `quality` and `confidence` should retain the backend's provenance semantics. All timestamps are UTC ISO 8601. Powers use W, energies use Wh, and runtime uses hours.

For auditability, `GET /api/outage-sessions?limit=N` returns `{ "sessions": [...] }` with completed sessions, newest first (default limit 20, maximum 100). Each item includes the session ID, start/end times, energy used, estimate status/reason, gap count, and recorded gap intervals. Active outage gaps are included in `/api/energy` as well. A malformed limit returns HTTP 400. No endpoint may control the inverter.

### Manual outage backfill

When the backend starts after an outage has already been in progress, FE can
provide a user-estimated average load for the unobserved interval:

```http
POST /api/outage-sessions/backfill
Content-Type: application/json
```

```json
{
  "outageStartedAt": "2026-12-07T14:00:00.000Z",
  "averageLoadW": 300,
  "fullBatteryAtStart": true,
  "note": "Estimated from typical apartment usage"
}
```

The backend uses the first confirmed outage observation as `coveredUntil` and
calculates `manualEnergyWh = averageLoadW × (coveredUntil - outageStartedAt)` in
hours. It adds this pre-observation energy to the live session and recomputes
remaining usable AC energy from the configured 2,050–2,300 Wh range. Runtime
uses actual recent inverter output samples where available, falling back to the
submitted average until enough live samples exist. The response includes the
manual interval and the updated energy projection. It is persisted in
`data/energy-state.json`.

Submitting the backfill again replaces the previous manual interval estimate;
it does not add the same interval a second time. `fullBatteryAtStart` must be an
explicit user confirmation. If false, usage is recorded but remaining-energy
and runtime bounds stay unavailable. Manual estimates are labeled `uncertain`
and retain the note, average W, covered interval, and update time. Requests are
limited to a 7-day backfill, average load from 0 to 10,000 W, and a 500-character
note. The endpoint returns `409` unless the backend has confirmed an active
outage, `400` for invalid fields, and `415` for non-JSON content.

### Manual estimate for a recorded outage gap

When polling resumes after a gap during an observed outage, FE can submit the
user's cloud-app average load for that exact interval:

```http
POST /api/outage-sessions/gap-estimates
Content-Type: application/json
```

```json
{
  "sessionId": "opaque-session-id",
  "from": "2026-12-07T15:00:00.000Z",
  "to": "2026-12-07T15:20:00.000Z",
  "averageLoadW": 300,
  "note": "Cloud app average for this interval"
}
```

`from` and `to` must exactly match a gap returned by `/api/energy` or
`/api/outage-sessions`; arbitrary or overlapping intervals are rejected to
prevent double-counting observed energy. Energy is estimated as
`averageLoadW × intervalHours`. Re-submitting the same gap replaces its prior
estimate rather than adding it again. The estimate is persisted immediately,
retains its source, average, interval, note, and update time, and is marked
uncertain. Once every recorded gap is filled, the session's remaining Wh/runtime
can be recalculated if its starting energy and other required inputs are known.
The historical `gapCount` remains a count of intervals that had missing data;
the per-gap records show which are now estimated. Unknown intervals without
observed start/end boundaries remain unresolved and cannot be filled through
this endpoint. Invalid fields return `400`, an unknown session returns `404`,
an interval that is not a recorded gap returns `409`, and non-JSON requests
return `415`.

The CLI keeps the tracker in `data/energy-state.json` by default; `ENERGY_STATE_PATH` overrides it. Each successful backend poll atomically replaces this local file with the latest session state and auditable samples. The file is ignored by Git and should be backed up if history matters. An invalid state file stops startup rather than silently resetting the energy counter. API GETs never write it.

## Backend calculation and persistence rules

1. Detect a grid transition only from validated, quality-OK evidence. The initial candidate thresholds are <=30 V for absent and >=180 V for present, with two consecutive samples required. Configure them with `GRID_ABSENT_MAX_V`, `GRID_PRESENT_MIN_V`, and `GRID_CONFIRMATION_SAMPLES`. Intermediate/invalid values are `unknown`. These thresholds are provisional, not a verified utility detector; the response preserves the mapping confidence and marks estimates uncertain while source mappings remain unverified. Grid presence also selects the reported house-supply path; it does not make inverter output watts a measurement of house load while grid-connected.
2. Start one outage session on a confirmed `present -> absent` transition; close it on a confirmed `absent -> present` transition. The recorded start/end time is the first sample of the consecutively confirmed transition, not the exact physical switch instant. Persist the session and its samples locally so a backend restart does not silently reset energy used. If startup begins while grid is absent, mark the beginning and initial energy as unknown unless recovered from persisted evidence.
   While a return-to-grid transition is pending confirmation, remaining Wh/h are temporarily unavailable rather than shown as if battery discharge certainly continues.
3. Persist source samples with timestamps, output power, grid voltage, battery voltage, source quality/confidence, and any available battery/PV/grid power. Deduplicate timestamps and mark gaps; never fill a long gap as if the previous load were known. Keep raw evidence or references sufficient to audit aggregates.
4. Integrate quality-OK **output AC power over actual sample timestamps** using trapezoidal W x hours to get `energyUsedWh`. Do not integrate on frontend refreshes. Intervals over 60 seconds or with missing/invalid samples are not automatically filled; record their exact boundaries and make remaining Wh/h unavailable until the user supplies a manual average for every fillable gap. Such estimates remain labeled uncertain. No charging term is needed for this battery during an outage. If a different source is later added, revise this model instead of silently applying it.
5. On a confirmed outage transition with the user-confirmed full pack, initialize the usable AC budget to the **2,050-2,300 Wh range**. For each bound, `remainingAcEnergyWh = max(0, fullPackUsableAcEnergyWh - energyUsedWh)`. Do not apply an additional inverter-efficiency deduction to this AC-side budget. If the outage transition was not observed or the full-pack assumption cannot be trusted, return null remaining-energy bounds while still reporting auditable session usage.
6. For each bound, `runtimeRemainingHours = remainingAcEnergyWh / recentOutputPowerW` when recent output load is valid and at least 10 W. The initial rolling window is five minutes with at least two valid samples. A snapshot over 30 seconds old is stale and makes remaining Wh/h unavailable. Idle draw may make this optimistic; disclose it until measured or calibrated. Runtime is a projection, not a guarantee.
7. Never derive remaining Wh from the inverter's reported SOC alone. Battery voltage may be shown as a separate observed field, but is not a linear energy gauge. Keep the user-provided AC capacity range and full-at-outage assumption in the response model.
8. A manual backfill covers only the interval before the first backend outage observation. It uses user-supplied average W and explicitly confirmed full-at-outage state, is stored as an auditable manual estimate, and is replaceable without double-counting.
9. A manual gap estimate must match one recorded outage gap exactly; replace a prior estimate for that same gap, never add duplicate usage.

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

## Frontend local development

The companion dashboard proxies relative `/api` requests to the loopback
backend on port 8080 in Vite and through nginx in production. The same
process handles relay requests when configured. See the [backend README](../../README.md)
for the plug API. A history edit may finish after a browser timeout. Check
the interval on refresh before submitting the estimate again.
