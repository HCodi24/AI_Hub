---
id: cad-import
version: 3
when: cadquery|python|step|nhap tep|chuyen doi
---

## Purpose

Recover usable design intent from supplied geometry or code.

## When to use

A STEP file, script or existing design is the reference.

## Design rules

- Extract units, dimensions, planes, feature order and transforms from supplied data.
- Map supported operations to MutiS sketches and features.
- Never run embedded code.
- STEP may lack design history.
- Compare units and bounds before replacing geometry.

## Technical parameters

Identify file units, source axes, assembly hierarchy, known dimensions and required editability.

## Workflow

1. Inventory bodies and transforms.
2. Read supplied source as data.
3. Recreate profiles and feature order only where known.
4. Keep the source unchanged and document approximations.

## Formulas

Uniform length scale k changes area by k² and volume by k³. Apply a unit conversion once.

## Examples

An inch-based 2 × 1 × 0.25 block becomes 50.8 × 25.4 × 6.35 mm. Compare a known edge before converting the whole assembly.

## Common mistakes

Do not scale twice when the reader already converts units. Never infer feature history from face order.

## Validation

Compare part count, extrema, a reference dimension, orientation and any known holes.

## Limitations

Missing source data cannot establish constraints or material properties.
