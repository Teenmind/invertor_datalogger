# invertor_datalogger

Diagnostic tooling for an Eybond inverter logger. The project is intentionally
split between pure protocol code and explicitly opt-in network runtime code.

## Current status

The home server runs one Node process for live collection, local history,
the HTTP API and optional Shelly automation. The [dashboard](https://github.com/Teenmind/invertor_dashboard) uses
the same API for monitoring, outage edits and relay modes. Only the server
should own the live logger callback. Starting another copy can redirect
readings and interrupt control.

[Infrastructure and operator runbook](https://github.com/Teenmind/homeserver-infra) · [Energy API](docs/api/energy-contract.md)
· [Runtime boundaries](docs/architecture/overview.md)

## Offline development

Run offline tests with `npm test` (`npm.cmd test` in PowerShell if `npm.ps1` is
blocked). Do **not** use bare `node --test`: automatic discovery includes the
root `eybond_test.cjs` network diagnostic.

To perform live polling manually, after confirming network and inverter safety:

```text
node bin/read-inverter.cjs
```

The command emits one normalized JSON snapshot immediately and then once per
`INVERTER_POLL_INTERVAL_MS` (default: 10 seconds). Stop it with `Ctrl+C`.

To serve the same live snapshots through the local HTTP API:

```text
node bin/serve-readings.cjs
```

The API listens on `127.0.0.1:8080` by default. Configure it with
`READINGS_API_HOST` and `READINGS_API_PORT`.

It serves cached `GET /api/readings`, `GET /api/health`, `GET /api/energy`, and
`GET /api/outage-sessions?limit=N`, plus `POST /api/outage-sessions/backfill` for
a manual pre-observation outage estimate and `POST /api/outage-sessions/gap-estimates`
to fill a recorded outage gap with a manual average load. The energy endpoint distinguishes
city-grid house supply from inverter-battery house supply. It estimates outage
AC Wh used and remaining Wh/runtime ranges for the documented 25.6 V, 100 Ah
LiFePO4 pack. It does not derive capacity from the inverter's reported SOC.
Grid input power remains unavailable. The energy response includes battery charging watts and amps, a time-to-full range, and the observed recharge before an outage.
See the [energy API contract](./docs/api/energy-contract.md) for request/response
fields and assumptions.

Outage samples and sessions persist in `data/energy-state.json` by default;
set `ENERGY_STATE_PATH` to relocate the file. The directory is ignored by Git.
An invalid file prevents startup so history is not silently reset. Initial
grid-presence thresholds can be configured with `GRID_ABSENT_MAX_V` (30 V),
`GRID_PRESENT_MIN_V` (180 V), and `GRID_CONFIRMATION_SAMPLES` (2). These and
the underlying register mappings remain provisional. No API GET polls the logger.

Every successful poll is also appended to an hourly JSONL journal under
`data/snapshots/` by default. Startup replays records newer than the energy
checkpoint and restores the latest cached reading before the API listens. Set
`SNAPSHOT_JOURNAL_DIRECTORY` to change the journal location and
`SNAPSHOT_JOURNAL_MAX_BYTES` to change its disk cap (default: 268,435,456 bytes,
256 MiB). When over the cap, the journal removes oldest hourly files and keeps
the newest/current hour. Pruning is file-granular, so the cap can be exceeded
by up to the size of the protected current-hour file.
`ENERGY_CHECKPOINT_INTERVAL_MS` to adjust the energy checkpoint interval
(default: 60 seconds). Journal records are synced to disk per poll. The journal
does not contain readings from periods when the backend or logger connection
was unavailable; those intervals remain gaps rather than invented values.
If the logger TCP connection drops, the API keeps serving the last cached
snapshot while the backend reconnects with a capped delay (1 to 30 seconds).
Stop the server with `Ctrl+C`; `SIGTERM` also triggers a checkpoint and clean
journal close.

### Grid-controlled Shelly plug

Set `SHELLY_HOST` to the plug LAN address before launching the readings
server. This enables relay control in the same process. Leave it unset
for monitoring only. Never use a live plug with replay data.

```powershell
$env:SHELLY_HOST = '<plug LAN address>'
node bin/serve-readings.cjs
```

Auto starts off. After a baseline and at least two advancing healthy grid
confirmations the backend renews a 10-second timer on the plug every two
seconds. Repeated readings never count as confirmations. A failed logger
poll pauses renewals. Invalid grid voltage or a sample aged 20 seconds
requests Off. The heartbeat does not increase inverter polling frequency.
Configure power-on Off. During normal operation, check that timer renewals
keep the output steady and observe expiry on a natural connection drop.

The standalone controller entry point has been retired. The readings API serves `/api/plug` on the same port as `/api/health`.
GET returns actual relay state and live watts,
e.g. `{"mode":"auto","on":false,"powerW":0}`. Missing watt telemetry is null;
an unreachable plug returns 503, not a fabricated OFF or 0 W.
POST JSON `{"mode":"off"}` to hold OFF, or `{"mode":"auto"}` to enable
grid-controlled ON. Manual mode (`{"mode":"on"}`) powers the plug even on battery
while healthy live inverter readings are available. A journal replay alone
cannot authorize On. A failed poll suspends renewals until healthy readings
return. An explicit Off or graceful shutdown requests Off immediately.
All modes return the same live status shape. Mode is in memory and starts as auto on restart.

Each new snapshot also includes `rawRegisters`: every register returned by the
poll blocks, with address, block, current mapped definition (if any), unsigned
raw value, and signed 16-bit interpretation. The poll blocks are defined in
[`mappings/register-blocks.json`](./mappings/register-blocks.json), as a
key/value JSON object. Existing journal rows are not backfilled with raw
registers because those values were not persisted at the time.

After collecting new grid-present and grid-absent samples, compare all raw
addresses offline with `npm run analyze-registers` (or pass a journal directory
after `--`). The report ranks register changes between the two grid contexts;
use chart tooltip points to confirm a candidate's scale and meaning. It makes
no network connection and treats unknown register addresses as raw values,
not verified measurements.

## Documentation

- [Architecture overview](./docs/architecture/overview.md)
- [Protocol boundary](./docs/protocol/eybond-transport.md)
- [Register mapping policy](./docs/protocol/register-mappings.md)
- [Backend roadmap](./docs/plans/00-roadmap.md)
- [Snapshot journal and restart recovery](./docs/plans/03-snapshot-recovery.md)

## Production releases

A merge to `main` makes this revision eligible for automatic deployment.
The host runs the explicit offline suite in isolation. A backend change
stops the sole controller, requests Off and starts the new process in Auto.
A dashboard-only release keeps the collector running. Leave production
addresses and history on the server. See the [operations guide](https://github.com/Teenmind/homeserver-infra/blob/main/RUNBOOK.md).

## Repository workflow

- `main` is the release/stable branch.
- `dev` is the integration branch and the only target for feature pull requests.
- Before continuing on the current branch, check its associated pull request and
  verify whether it has already been merged into `dev`; do not infer PR status
  from the local branch alone.
- If the branch was merged, treat subsequent work as a new task: switch to the
  latest `dev`, fetch/pull and fast-forward from `origin/dev`, then create a new
  `feature/<short-name>` branch before making changes.
- Every new task starts from the latest `dev`: switch to `dev`, pull/fetch and
  fast-forward it from `origin/dev`, then create a dedicated
  `feature/<short-name>` branch from that updated `dev` before making changes.
- Do not start new work from another feature branch or an outdated local `dev`.
- Commits should stay focused on one feature or refactoring step.
- Merge feature branches into `dev` only after tests pass and live-device
  changes have been explicitly reviewed.
- Periodically promote a tested `dev` state to `main` through a dedicated
  release promotion PR.
- Never open feature PRs directly against `main`.

## Safety rule

Do not run network diagnostics while the inverter is supporting apartment loads
unless the logger behavior and packet sequence have been verified. Static tests
must remain the default validation path.
