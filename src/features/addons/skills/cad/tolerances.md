---
id: tolerances
version: 3
when: dung sai|lap ghep|khe ho|do ho|do doi|tolerance|clearance|h7
---

## Purpose

Evaluate fit across the full manufacturing range.

## When to use

A bore, shaft, slot or mating feature must assemble reliably.

## Design rules

- Separate nominal dimensions and deviations.
- Minimum diametral clearance = smallest bore minus largest shaft.
- Maximum = largest bore minus smallest shaft.
- State diametral or radial basis.
- A range crossing zero cannot guarantee clearance.
- Ask for fit class and temperature if needed.
- Do not guess limits.

## Technical parameters

Record nominal sizes, signed upper and lower deviations, units, temperature and whether clearance is radial or diametral.

## Workflow

1. Convert each dimension into limits.
2. Pair the tightest and loosest cases.
3. Classify positive clearance, interference or transition.
4. Ask for verified tables before assigning a standard fit.

## Formulas

Cmin = Dmin - dmax. Cmax = Dmax - dmin. For a centered shaft, radial gap is half the diametral gap.

## Examples

A bore 20.000–20.020 and shaft 19.980–19.990 mm yield 0.010–0.040 mm diametral clearance, or 0.005–0.020 mm centered radial gap.

## Common mistakes

Do not add a negative deviation twice. A nominal fit does not cover position error, finish or thermal growth.

## Validation

Check both limits against required running clearance and assembly conditions.

## Limitations

Do not infer ISO deviations from a label without its nominal diameter range and applicable table.
