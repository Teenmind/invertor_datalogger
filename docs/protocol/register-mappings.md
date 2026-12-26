# Register mappings

> Protocol reference. The live backend owns the logger callback. Use [offline tests](../../README.md#offline-development) and keep register confidence labels intact.

Mappings are hypotheses until verified against the inverter/logger protocol or
stable observed output. Each mapping must include:

- register address
- raw register width
- signedness
- scale and unit
- source/evidence
- confidence: `verified`, `probable`, or `unknown`

Mappings live as separate JSON files in [`mappings/`](../../mappings/), grouped
by protocol/device area. The loader at
[`src/measurements/load-mappings.cjs`](../../src/measurements/load-mappings.cjs)
adds the source filename to each loaded mapping.

The poll request blocks are kept separately in
[`mappings/register-blocks.json`](../../mappings/register-blocks.json), keyed by
block definition (for example, `"SMG-II telemetry"`) with `start` and `count`
values. New snapshots retain all returned raw register values and associate
each address with its block and any existing measurement definition. Raw
values for unmapped addresses are diagnostic evidence only; they do not imply
that the register's meaning, unit, or scaling is known.
