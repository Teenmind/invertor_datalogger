# invertor_datalogger

Diagnostic tooling for an Eybond inverter logger. The project is intentionally
split between pure protocol code and explicitly opt-in network runtime code.

## Current status

The original discovery prototype is preserved in [`eybond_test.cjs`](./eybond_test.cjs).
The refactoring work starts in [`src/`](./src) and is currently offline-testable
only. It does not connect to the logger by default. The live-readings foundation
now includes a normalized snapshot contract and dependency-injected poller, but
also includes an explicit transport/CLI boundary. The CLI is not run by the
offline test command below.

Run offline tests with `npm test` (`npm.cmd test` in PowerShell if `npm.ps1` is
blocked). Do **not** use bare `node --test`: automatic discovery includes the
root `eybond_test.cjs` network diagnostic.

To perform live polling manually, after confirming network and inverter safety:

```text
node bin/read-inverter.cjs
```

The command emits one normalized JSON snapshot immediately and then once per
`INVERTER_POLL_INTERVAL_MS` (default: 10 seconds). Stop it with `Ctrl+C`.

To serve the same live snapshots through the local read-only API:

```text
node bin/serve-readings.cjs
```

The API listens on `127.0.0.1:8080` by default. Configure it with
`READINGS_API_HOST` and `READINGS_API_PORT`.

It serves cached `GET /api/readings`, `GET /api/health`, `GET /api/energy`, and
`GET /api/outage-sessions?limit=N`, plus `POST /api/outage-sessions/backfill` for
a manual pre-observation outage estimate. The energy endpoint distinguishes
city-grid house supply from inverter-battery house supply. It estimates outage
AC Wh used and remaining Wh/runtime ranges for the documented 25.6 V, 100 Ah
LiFePO4 pack. It does not derive capacity from the inverter's reported SOC.
Grid input power and battery charge power remain unavailable until measured.
See the [energy API contract](./docs/api/energy-contract.md) for request/response
fields and assumptions.

Outage samples and sessions persist in `data/energy-state.json` by default;
set `ENERGY_STATE_PATH` to relocate the file. The directory is ignored by Git.
An invalid file prevents startup so history is not silently reset. Initial
grid-presence thresholds can be configured with `GRID_ABSENT_MAX_V` (30 V),
`GRID_PRESENT_MIN_V` (180 V), and `GRID_CONFIRMATION_SAMPLES` (2). These and
the underlying register mappings remain provisional. No API GET polls the logger.

## Documentation

- [Architecture overview](./docs/architecture/overview.md)
- [Protocol boundary](./docs/protocol/eybond-transport.md)
- [Register mapping policy](./docs/protocol/register-mappings.md)
- [Backend roadmap](./docs/plans/00-roadmap.md)

## Repository workflow

- `master` is the release/stable branch.
- `dev` is the integration branch and the only target for feature pull requests.
- Each task is developed on a dedicated `feature/<short-name>` branch created
  from `dev`.
- Commits should stay focused on one feature or refactoring step.
- Merge feature branches into `dev` only after tests pass and live-device
  changes have been explicitly reviewed.
- Periodically promote a tested `dev` state to `master` through a dedicated
  release promotion PR.
- Never open feature PRs directly against `master`.

## Safety rule

Do not run network diagnostics while the inverter is supporting apartment loads
unless the logger behavior and packet sequence have been verified. Static tests
must remain the default validation path.
