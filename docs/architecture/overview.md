# Architecture overview

## Runtime boundaries

```text
logger → transport → protocol decoder → normalized measurements
                                         ├── journal and energy tracker
                                         └── live store → HTTP API and Auto decisions
```

- The readings entry point wires the logger, journal, local API and optional
  Shelly module. One process owns polling and relay renewals. Inverter
  monitoring is read-only. Shelly uses separate HTTP commands.
- Configuration supplies addresses, limits and timing. Protocol parsing
  stays pure. Measurement mappings preserve units and quality.
- The readings service recovers the checkpoint and replays newer journal
  entries before listening. A recovered sample cannot turn the relay on.
- The API serves cached inverter data, manual outage edits and plug control.
  Reading plug status queries the plug directly. See the [plug contract](../../README.md).
- Periodic checkpoints serialize the tracker directly. Manual edits share
  historical samples and copy editable fields for rollback. The temporary
  file is flushed and atomically renamed before a successful response.
  A slow write can still delay the two-second relay heartbeat.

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
main <- release promotion <- dev <- feature/<short-name>
```

Create feature branches from `dev` and open their pull requests only against
`dev`. Do not develop directly on `main` or `dev`. Periodically promote a
tested `dev` state to `main` through a dedicated release promotion PR. Never
open feature PRs directly against `main`. Changes involving live inverter
communication require explicit review before merging.
