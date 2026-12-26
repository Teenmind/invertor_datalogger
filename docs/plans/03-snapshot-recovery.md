# Snapshot journal and restart recovery

## Goal

Keep successful normalized readings durable, restore the last reading quickly
after a backend restart, and replay readings written after the last energy
checkpoint without changing the frontend API contract.

## Current deployment

Production uses private storage outside releases. The default rolling cap
is 256 MiB. Checkpoints still serialize and sync on the main event loop,
but no longer deep-copy the sample archive before serialization. See the
[recovery procedure](https://github.com/Teenmind/homeserver-infra/blob/main/RUNBOOK.md#backup-and-recovery).

## Storage layout

- `data/snapshots/YYYY-MM-DD-HH.jsonl`: append-only UTC hourly segments. Each
  line is a versioned JSON record containing one normalized snapshot, including
  timestamp, raw and normalized measurement values, quality, mapping confidence,
  and logger/device identity.
- `data/energy-state.json`: atomic energy-tracker checkpoint. It is checkpointed
  periodically (default 60 seconds), and immediately after manual backfill or
  manual gap estimate or recovery replay.
- Both locations are local, ignored runtime data. Back them up separately if
  they must survive disk loss or machine replacement.

## Write and recovery flow

1. A complete successful poll creates one normalized snapshot.
2. The journal appends one JSONL line and calls `datasync` before the snapshot is
   accepted into the energy tracker and in-memory API store. Journal failure is
   surfaced as a poll error instead of reporting an unpersisted reading as
   current.
3. Energy state is checkpointed at the configured interval rather than
   rewriting the whole tracker state on every poll. Manual backfills are saved
   immediately.
4. On startup, before binding the API port, scan journal segments starting from
   the checkpoint's hour. Ignore entries at or before the checkpoint timestamp;
   apply later entries through the tracker's timestamp-deduplicating API and
   checkpoint the recovered tracker state.
5. Restore the newest valid journal snapshot into the in-memory readings store,
   then start the API and connect to the logger. Existing endpoints and JSON
   shapes are unchanged. The frontend can retry its existing requests and see
   the recovered reading without a recovery-specific API.
6. The journal rotates hourly and prunes the oldest closed segments
   to meet the byte limit. The active segment can temporarily exceed it.
   Completed outage summaries are retained in the separate checkpoint.

Observed outage gaps are exposed in the existing energy/session responses. The
FE can fill a specific gap with a cloud-app average via
`POST /api/outage-sessions/gap-estimates`; exact interval matching prevents
overlap with measured energy, and estimates replace rather than accumulate.

An incomplete final line caused by a process interruption is ignored. Invalid
complete records fail recovery rather than silently resetting history.

## What recovery can and cannot do

- It recovers successfully polled readings durably written before the backend
  stopped, and any journaled readings newer than the latest energy checkpoint.
- When the backend is stopped, or cannot communicate with the logger, it cannot
  collect readings for that interval. The next successful poll resumes the
  stream; energy calculations must preserve the missing interval as a gap, not
  extrapolate the previous load.
- If the logger supports its own store-and-forward history, that could later be
  integrated as a separate capability. No such buffering is assumed here.
- During backend downtime the API is unavailable. Process supervision and FE
  retry behavior are operational follow-ups; after restart the existing API
  contract is sufficient to serve recovered data.
- If the logger TCP session drops while the backend remains up, polling pauses
  and the client reissues the existing logger callback configuration and
  heartbeat handshake with exponential backoff capped at 30 seconds. The cached
  last reading remains available, while `/api/health` reports the poll error
  until a new snapshot succeeds.
- `SIGINT` and `SIGTERM` stop polling, checkpoint energy state, and close the
  journal before the process exits.

## Configuration

- `SNAPSHOT_JOURNAL_DIRECTORY` — journal folder; default `data/snapshots/`.
- `ENERGY_CHECKPOINT_INTERVAL_MS` — checkpoint interval; default 60,000 ms and
  minimum 10,000 ms.
- `ENERGY_STATE_PATH` — energy checkpoint path; default
  `data/energy-state.json`.

## Operational safeguards

- Keep the journal append-only and version each record format.
- Preserve raw values and quality metadata; do not turn invalid values into
  plausible readings during replay.
- Export older raw segments before rotation if you need them.
- Monitor free disk space and journal/checkpoint write errors.
- Recovery is local-disk resilience, not protection against disk failure.
