---
id: analysis
version: 3
when: phan tich|giao khoi|va cham|do day thanh|khoang ho|collision|interference
---

## Purpose

Distinguish interference, contact and usable clearance.

## When to use

A user asks about collisions, gaps or thin walls.

## Design rules

- Identify both parts and their poses.
- Overlapping bounds only flag candidates.
- Check intersection volume to distinguish contact from penetration.
- Measure minimum gaps and wall thickness locally, never from overall size.

## Technical parameters

Identify part IDs, assembly transforms, travel interval, minimum permissible gap and numerical tolerance.

## Workflow

1. Reject clearly separated pairs with broad bounds.
2. For remaining pairs evaluate intersection volume.
3. Measure closest distance for separated parts.
4. Inspect thin sections along the local normal.

## Formulas

Two intervals overlap by max(0,min(a1,b1)-max(a0,b0)). Multiply three overlaps only for axis-aligned solid boxes.

## Examples

Two 10 mm cubes offset by 5 mm along X overlap by 500 mm³. At 10 mm offset they touch with zero overlap and zero gap.

## Common mistakes

Zero intersection volume does not prove positive clearance. An exploded display is unsuitable for clash checks.

## Validation

Confirm transforms, report the pair and pose, and remeasure after changing clearance.

## Limitations

Discrete poses may miss collisions between samples. Report sampled coverage.
