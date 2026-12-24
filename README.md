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

Run one controller alongside the readings server (PowerShell, Node 18+):

```powershell
$env:SHELLY_HOST = '192.168.0.151'
node bin/control-shelly.cjs
```

The controller uses the local readings API (override with `READINGS_API_URL`).
Keep the plug's power-on default OFF. The first healthy grid-present timestamp
is a baseline; two subsequent distinct grid-present samples enable the relay.
Each fresh sample renews a 30-second timer on the plug. Missing, ambiguous,
unhealthy or 20-second-old readings request OFF. If the controller or Wi-Fi
disappears, the last timer expires without a network command. Use the default
10-second logger interval; longer sample gaps can prevent activation.
Stop with Ctrl+C; restart the controller alongside the server after a reboot.

The controller serves `/api/plug` on `127.0.0.1:8081` (override with
`SHELLY_API_HOST` and `SHELLY_API_PORT`). Proxy that path through the FE server
for same-origin browser requests. GET returns actual relay state and live watts,
e.g. `{"mode":"auto","on":false,"powerW":0}`. Missing watt telemetry is null;
an unreachable plug returns 503, not a fabricated OFF or 0 W.
POST JSON `{"mode":"off"}` to hold OFF, or `{"mode":"auto"}` to enable
grid-controlled ON. Manual mode (`{"mode":"on"}`) powers the plug even on battery
and renews its timer without grid readings. All modes return the same live status shape. Mode is in memory and starts as auto on restart.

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

## Repository workflow

- `master` is the release/stable branch.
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
- Periodically promote a tested `dev` state to `master` through a dedicated
  release promotion PR.
- Never open feature PRs directly against `master`.

## Safety rule

Do not run network diagnostics while the inverter is supporting apartment loads
unless the logger behavior and packet sequence have been verified. Static tests
must remain the default validation path.
