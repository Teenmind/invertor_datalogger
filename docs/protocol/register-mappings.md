# Register mappings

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
