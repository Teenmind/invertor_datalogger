# invertor_datalogger

Diagnostic tooling for an Eybond inverter logger. The project is intentionally
split between pure protocol code and explicitly opt-in network runtime code.

## Current status

The original discovery prototype is preserved in [`eybond_test.cjs`](./eybond_test.cjs).
The refactoring work starts in [`src/`](./src) and is currently offline-testable
only. It does not connect to the logger by default. The live-readings foundation
now includes a normalized snapshot contract and dependency-injected poller, but
no network transport adapter yet.

## Documentation

- [Architecture overview](./docs/architecture/overview.md)
- [Protocol boundary](./docs/protocol/eybond-transport.md)
- [Register mapping policy](./docs/protocol/register-mappings.md)
- [Backend roadmap](./docs/plans/00-roadmap.md)

## Safety rule

Do not run network diagnostics while the inverter is supporting apartment loads
unless the logger behavior and packet sequence have been verified. Static tests
must remain the default validation path.
