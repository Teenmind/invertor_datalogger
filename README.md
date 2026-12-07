# invertor_datalogger

Diagnostic tooling for an Eybond inverter logger. The project is intentionally
split between pure protocol code and explicitly opt-in network runtime code.

## Current status

The original discovery prototype is preserved in [`eybond_test.cjs`](./eybond_test.cjs).
The refactoring work starts in [`src/`](./src) and is currently offline-testable
only. It does not connect to the logger by default. The live-readings foundation
now includes a normalized snapshot contract and dependency-injected poller, but
also includes an explicit transport/CLI boundary. The CLI is not run by tests.

To perform live polling manually, after confirming network and inverter safety:

```text
node bin/read-inverter.cjs
```

The command emits one normalized JSON snapshot immediately and then once per
`INVERTER_POLL_INTERVAL_MS` (default: 10 seconds). Stop it with `Ctrl+C`.

## Documentation

- [Architecture overview](./docs/architecture/overview.md)
- [Protocol boundary](./docs/protocol/eybond-transport.md)
- [Register mapping policy](./docs/protocol/register-mappings.md)
- [Backend roadmap](./docs/plans/00-roadmap.md)

## Repository workflow

- `main` is the stable baseline.
- `dev` is the integration branch.
- Each task is developed on a dedicated `feature/<short-name>` branch created
  from `dev`.
- Commits should stay focused on one feature or refactoring step.
- Push feature branches for review; merge them into `dev` only after tests pass
  and live-device changes have been explicitly reviewed.

## Safety rule

Do not run network diagnostics while the inverter is supporting apartment loads
unless the logger behavior and packet sequence have been verified. Static tests
must remain the default validation path.
