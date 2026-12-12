# Architecture overview

## Boundaries

```text
configuration -> transport (network I/O) -> frame decoder
                                      -> Modbus payload parser
register definitions -----------------> measurements
```

- `src/config/` contains addresses and timing values only.
- `src/protocol/` contains pure packet and register logic. It must not open
  sockets, write to the network, or read process environment directly.
- `src/transport/` will contain network adapters. It is the only place allowed
  to perform UDP/TCP I/O.
- `src/measurements/` will contain named register mappings and scaling rules.
- `src/persistence/` contains local durable snapshot journaling and recovery.
- `tests/` contains offline tests for pure modules.
- `docs/` records protocol knowledge and operational constraints.

## Safety constraints

1. Importing any module must not create sockets or send packets.
2. Network execution must require an explicit CLI entry point.
3. A timeout or malformed frame must fail closed and close the diagnostic
   session; it must not retry indefinitely.
4. Candidate register mappings remain marked as unverified until confirmed by
   independent evidence.
5. Changes to packet format or request ordering require an ADR in
   `docs/decisions/`.

## Branching and release rule

Repository work follows this flow:

```text
master <- release promotion <- dev <- feature/<short-name>
```

Create feature branches from `dev` and open their pull requests only against
`dev`. Do not develop directly on `master` or `dev`. Periodically promote a
tested `dev` state to `master` through a dedicated release promotion PR. Never
open feature PRs directly against `master`. Changes involving live inverter
communication require explicit review before merging.
