# Backend roadmap

The backend is planned as separate capabilities so the protocol layer remains
small and testable:

1. **Protocol and mapping verification** — current phase
2. **Read-only live readings** — [plan 01](./01-live-inverter-readings.md)
3. **Battery energy statistics** — [plan 02](./02-battery-energy-statistics.md)
4. **Snapshot persistence and restart recovery** — [plan 03](./03-snapshot-recovery.md)
5. **Control features** — separate future design; not included in monitoring
   work

The monitoring and statistics tasks should consume a shared normalized snapshot
contract, but they should not share persistence or UI assumptions prematurely.
