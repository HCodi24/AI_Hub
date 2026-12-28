---
id: assemblies
version: 3
when: assembly
---

## Purpose

Place separate parts so interfaces meet.

## When to use

Several parts share alignment, motion or clearances.

## Design rules

- Use a common origin and shared interface dimensions.
- Name each manufactured part.
- Check clearance, assembly order and motion.
- For a nine-part desk use one top, four legs and four rails.
- With length L, square leg S and inset M, use "=M+i*(L-2*M-S)" for leg X and "=L-2*M-2*S" for the rail span.
- Avoid overlaps and unsupported mate fields.

## Technical parameters

Identify fixed reference, mating axes, contact faces, offsets and required travel.

## Workflow

1. Place the fixed part first.
2. Derive moving parts from shared references.
3. Fit braces between supports and preserve tool access.
4. Test end positions and intermediate travel.

## Formulas

Clear span = outer width - left inset - right inset - both support widths. A repeated pair at x0 and x1 uses x0+i*(x1-x0).

## Examples

For L=1200, W=600, S=40, M=30 the leg origins are X=30,1130 and Y=30,530. Long rails span 1060 mm and short rails 460 mm.

## Common mistakes

A corner-based box and a center-based cylinder need different offsets. Do not rotate a translated part twice.

## Validation

Count all instances, verify face contacts and test unintended overlaps. Check that changes preserve mating positions.

## Limitations

Aligned geometry alone does not constrain motion. Without a solver, describe remaining freedom.
