# Backend roadmap

The numbered documents record the original design and verification work.
Use the [README](../../README.md) for startup and the
[energy contract](../api/energy-contract.md) for the current API.

| Area | Status |
| --- | --- |
| Protocol and mappings | Read-only collector in service. Mapping confidence remains field-specific. |
| [Live readings](01-live-inverter-readings.md) | One collector serves a cached API. |
| [Outage history](02-battery-energy-statistics.md) | Energy estimates, manual backfill and gap corrections are available. |
| [Recovery](03-snapshot-recovery.md) | Rolling journal and atomic energy checkpoint in use. |
| [Charge estimates](04-battery-charge-status.md) | Treat the original research assumptions separately from current telemetry quality. |
| Relay | The same backend renews a plug-local timer. Inverter writes remain outside this workflow. |

Watch the interval between readings during disk writes and builds. Verify
relay behavior during ordinary use. Keep the offline fixtures independent
of live network clients.
