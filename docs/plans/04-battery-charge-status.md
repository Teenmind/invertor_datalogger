# Plan: identify battery charge power and estimate time to full

> Design record. See the [roadmap](00-roadmap.md) for implementation status and the [energy API](../api/energy-contract.md) for current behavior.

## Goal

Find the raw register corresponding to the inverter app's Battery power-flow
series, expose verified battery charge/discharge power in watts, and later
decide whether a useful time-to-full estimate can be made. This is read-only;
it must not change inverter settings or write Modbus registers.

## What the existing evidence supports

- The chart labels a Battery series in kW. At 2026-12-10 20:20 it shows Battery
  1.088 kW, Grid 1.293 kW, Load 0 kW, and Generation 0.001 kW. This is a useful
  correlation point, but does not reveal a register, scale, or sign convention.
- Polling already returns all registers in these blocks: 201–234 (SMG-II
  telemetry), 171–184 (device identification), 80–91 (alternative AC), 345–349
  (alternative battery), and 643 (rated-power candidate).
- The poller merges those values, but `createSnapshot` only emits entries in
  the named mapping files. The snapshot journal therefore contains mapped
  values only, not unmapped raw register values. Existing journal data cannot
  retrospectively reveal which unused address was near 1,000 W.
- Existing named candidates include battery SOC register 229, battery voltage
  register 215, and grid voltage register 202. These mappings have `unknown`
  confidence. The closed snapshot files available for analysis contained
  17,607 samples from 2026-12-07T20:38Z through 2026-12-10T23:59Z; candidate SOC
  ranged from 50% to 100% and voltage from 24.7 V to 29.2 V. Those readings can
  help classify context, but grid presence alone must not be used as proof of
  charging (SOC increases appeared in both grid-present and grid-absent data).
- The project implements Modbus register reads, not a model-specific semantic
  channel library.

## Work plan

1. **Implemented:** persist every raw register returned by polling with
   timestamp, address, unsigned value, signed interpretation, block, and any
   existing mapped definition. Keep unknown addresses unnamed and clearly
   diagnostic. The key/value block map is `mappings/register-blocks.json`.
2. **Implemented:** add an offline comparison report across the raw capture.
   Group samples by
   known grid-present (`SMG grid voltage` candidate >180 V) and grid-absent
   (<30 V) periods, and list each register's sample count, range, common
   values, and group difference. This should surface channels that change from
   near 0 toward about 1,000 while charging.
3. Align raw samples with chart tooltip points, starting with the supplied
   20:20 point (Battery 1.088 kW), and compare several other points. Check
   unsigned and signed values and likely scales. If possible include both
   charging and discharging examples to establish direction/sign. Do not infer
   channel meaning from grid state alone; solar charging or a bad grid mapping
   could confound it.
4. After a candidate is repeatably correlated, add a named battery
   charge/discharge power mapping with evidence, width, signedness, scale, unit
   W, and confidence. Expose direct watts and direction in the readings API.
   Until validated, leave this semantic reading unavailable rather than
   presenting a guess.
5. Consider time-to-full separately after direct power is validated. It also
   needs trustworthy SOC/capacity and must account for charge taper. Keep it
   distinct from the existing outage runtime estimate.

Do not run live diagnostics while the inverter supports apartment loads. The
next safe capture can start with ordinary read-only polls; no special write or
mode change is needed.

## Acceptance criteria

- Every address in the existing read blocks is available in a local diagnostic
  history with timestamp and signed/unsigned interpretations.
- A repeatable offline report compares grid contexts and chart-aligned examples
  without assigning invented names or units to unknown addresses.
- The final named battery-power mapping has multiple chart-correlated samples
  and documented scale/sign evidence; until then it remains unavailable.
- Any later time-to-full estimate is explicitly an estimate and remains
  separate from outage runtime.
