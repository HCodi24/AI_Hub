---
id: resin-powder
version: 3
when: sla|sls|mjf|resin|in bot
---

## Purpose

Avoid trapped material and blocked internal features.

## When to use

Choose this for SLA, SLS, MJF or hollow printed bodies.

## Design rules

- For resin shells, orient drain and vent holes to prevent trapped resin and suction cups.
- For powder processes, provide escape paths and separation gaps.
- Confirm shrinkage, wall limits and finishing with the supplier.

## Technical parameters

Request process, material, wall limits, escape path requirements, finish and shrinkage data.

## Workflow

1. For resin, inspect cavity formation in build order and provide low drains and high vents.
2. For powder, trace a practical cleanup route from each void.
3. Verify internal moving gaps.

## Formulas

For uniform measured linear shrinkage s, pre-scale by 1/(1-s) only when the supplier has not already compensated.

## Examples

With measured 1% shrinkage, an uncompensated 50 mm target would require about 50.51 mm. Confirm whether the service already scales files.

## Common mistakes

A sealed shell can trap resin or powder. A drain that opens too late may leave suction during printing.

## Validation

Check each cavity in section, cleanup access and final dimensions after curing or finishing.

## Limitations

Example shrinkage is not a material constant. Use validated supplier data.
