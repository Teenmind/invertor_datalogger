# Backend handoff: grid and outage-energy API

Status: proposed contract; not implemented. This document specifies data the read-only dashboard needs. It does not authorize inverter writes or claim that unverified register mappings are correct.

## Current backend and frontend boundary

- `GET /api/readings` serves the latest normalized snapshot from an in-memory store. It does not poll the inverter on each HTTP request.
- `GET /api/health` exposes the last snapshot timestamp and any poll error.
- The backend's default inverter poll delay is 10 seconds **after a poll completes**; the frontend may check the cached API every 3 seconds.
- Current candidate fields include `SMG grid voltage` (202), `SMG grid frequency` (203), `SMG output power` (213), and `SMG battery voltage` (215). Their mapping confidence is `unknown`.
- There is no verified grid input power (W), battery current/power (A/W), charge direction, PV contribution, or reliable battery SOC in the current snapshot. Voltage alone cannot be converted into grid power.
- The existing backend plan `docs/plans/02-battery-energy-statistics.md` covers the energy-integration concept. This contract adds the API and outage-session semantics needed by the frontend.

## Requested dashboard KPIs

1. City/grid: presence (`present`, `absent`, or `unknown`) and input voltage (V). Show grid input power (W) only if the backend obtains a verified meter/register; otherwise return `null` with an explicit reason. Do not label output/load power as grid power.
2. Inverter battery: estimated **usable energy remaining (Wh)** and **runtime remaining (hours)** during an outage. Do not use the inverter's reported SOC as the calculation source. Show energy used this outage (Wh) and current load (W) as explanatory readings.
3. Keep every derived KPI labeled **estimated**, with model assumptions, data quality, and update timestamp. When required inputs are missing or stale, return `null` rather than a precise-looking number.

## Proposed read-only endpoint

`GET /api/energy` returns a cached projection. It must not trigger an inverter read. The existing endpoints remain unchanged.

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
  "energyUsedWh": null,
  "usableEnergyRemainingWh": null,
  "runtimeRemainingHours": null,
  "currentOutputPowerW": null,
  "recentBatteryDrawW": null,
  "estimateStatus": "insufficient_inputs",
  "reason": "starting_energy_unknown",
  "model": {
    "usableCapacityWh": null,
    "startingEnergyWh": null,
    "inverterEfficiency": null,
    "idlePowerW": null,
    "recentLoadWindowSeconds": null
  },
  "lastCalculatedAt": null
}
```

Nullable numeric fields are intentionally nullable; do not replace missing estimates with zero. `presence` is `present | absent | unknown`. `estimateStatus` is `available | stale | insufficient_inputs | uncertain`. `quality` and `confidence` should retain the backend's provenance semantics. All timestamps are UTC ISO 8601. Powers use W, energies use Wh, and runtime uses hours.

For auditability, add `GET /api/outage-sessions?limit=N` for persisted summaries. Its items should contain the session ID, start/end times, energy used, estimate quality, and gap count. No endpoint may control the inverter.

## Backend calculation and persistence rules

1. Detect a grid transition only from validated, quality-OK evidence. Make voltage thresholds and required consecutive samples configurable. If the mapping is still unverified, expose that confidence and avoid claiming a definitive utility outage. `unknown` must not be silently treated as `absent`.
2. Start one outage session on a confirmed `present -> absent` transition; close it on a confirmed `absent -> present` transition. Persist the session and its samples locally so a backend restart does not silently reset energy used. If startup begins while grid is absent, mark the beginning and initial energy as unknown unless recovered from persisted evidence.
3. Persist source samples with timestamps, output power, grid voltage, battery voltage, source quality/confidence, and any available battery/PV/grid power. Deduplicate timestamps and mark gaps; never fill a long gap as if the previous load were known. Keep raw evidence or references sufficient to audit aggregates.
4. Integrate over **actual sample timestamps** (for example trapezoidal W x hours) to get Wh. Do not integrate on frontend refreshes. Estimate battery draw from measured battery power when available. Otherwise, output AC power adjusted for a configured inverter efficiency and idle consumption is only a model; if PV or another source may contribute without measurement, mark the battery estimate uncertain or unavailable.
5. `usableEnergyRemainingWh = clamp(startingEnergyWh - estimatedBatteryEnergyUsedWh + measuredRechargeWh, 0, usableCapacityWh)`. Do not assume a full battery at outage start unless the user explicitly configures/calibrates that assumption. Without starting energy, return a null remaining-energy estimate.
6. `runtimeRemainingHours = usableEnergyRemainingWh / recentBatteryDrawW` when both terms are valid and draw is meaningfully positive. Use a documented rolling window, cap/flag stale data, and return null for near-zero load or insufficient recent samples. Runtime is a projection, not a guarantee.
7. Never derive remaining Wh from the inverter's reported SOC alone. Battery voltage may be shown as a separate observed field, but is not a linear energy gauge. Record reserve/cutoff and usable capacity assumptions in the response model.

## Decisions needed before implementation

- Battery nominal voltage, Ah/Wh capacity, usable reserve or cutoff, and inverter efficiency/idle draw (or permission to leave estimates unavailable until calibrated).
- Whether PV or any other source can power/charge the battery during a grid outage; if yes, which measured signals distinguish net battery draw from output load.
- Whether the battery is known to be full at outage start, or how starting energy will be calibrated. A session counter alone cannot determine remaining Wh without this anchor.
- Grid-presence thresholds and confidence policy for the unverified grid-voltage mapping.
- A verified source for **grid input power W** if that KPI is required; otherwise its API value remains null.

## Acceptance checks

- Repeated frontend GETs do not change inverter poll frequency or session energy.
- Duplicate timestamps, failed polls, restarts, and data gaps do not double-count Wh.
- A measured 300 W battery draw for two hours contributes approximately 600 Wh. If 300 W is instead AC output load, account for separately documented inverter losses before treating it as battery draw.
- An outage with unknown starting energy shows session usage but no remaining Wh/h.
- Grid watts stay unavailable when only grid voltage is known; reported SOC never drives the energy estimate.
