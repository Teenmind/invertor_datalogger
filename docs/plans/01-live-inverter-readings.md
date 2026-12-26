# Plan: live inverter readings

> Design record. See the [roadmap](00-roadmap.md) for implementation status and the [energy API](../api/energy-contract.md) for current behavior.

## Goal

Read a safe, stable set of inverter measurements every `X` seconds and expose
them to a webpage for personal monitoring.

This plan is intentionally read-only. Control commands are out of scope and
must be designed separately with stronger authorization and safety checks.

## Proposed flow

```text
logger polling -> validated frame -> raw register snapshot
              -> mapping/normalization -> latest state API -> webpage
```

## Phases

1. **Define the measurement contract** — started
   - voltage, frequency, power, battery voltage, SOC, rated power
   - raw value, normalized value, unit, timestamp, quality, mapping confidence
   - explicit `unavailable` state for zero/missing/invalid values
2. **Build a read-only poller** — pure scheduling and transport foundation started
   - one sequential request cycle every `X` seconds
   - no overlapping cycles
   - bounded timeout and reconnect behavior
   - configuration supplied outside protocol modules
3. **Add an in-process state boundary**
   - latest snapshot only at first
   - retain raw values for diagnostics
   - include logger/device identity and protocol status
4. **Add a small read-only HTTP/API layer** — state store and endpoints started
   - endpoint for latest snapshot
   - endpoint for health/connection status
   - no inverter write endpoints
5. **Add the webpage**
   - clear units and timestamps
   - stale-data indicator
   - distinguish measured, unavailable, and estimated values

The current implementation includes a transport adapter and explicit runtime
entry point, but live operation remains a manual decision. The adapter is
read-only at the Modbus level and must be tested against the real logger before
it is used for periodic polling.

The API layer currently has no inverter dependency: it serves an injected latest
snapshot and health state. Runtime wiring and webpage work remain separate.

The explicit `serve-readings.cjs` entry point now wires the live poller to this
state store and API. It remains a manual runtime command and is not started by
tests or imports.

## Acceptance criteria

- Importing modules never opens sockets or starts polling.
- A failed read cannot produce a fresh-looking measurement.
- The webpage shows when data is stale or unverified.
- Polling is sequential and cannot flood the logger.
- The first release exposes no control operation.
