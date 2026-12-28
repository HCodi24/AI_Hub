---
id: geometry-check
version: 3
when: always
---

## Purpose

Test a proposed solid against its design requirements.

## When to use

Before preview, after edits and during repair.

## Design rules

- Check XYZ extrema including protrusions and repeats.
- expect.size is the whole project's XYZ size in mm.
- expect.count counts parts after repeat expansion.
- Preserve targets during repair.
- Check hole radii, edge margins, spacing, corner clearance and cut depth.
- Bounds cannot verify holes or fillets.
- Report measurements, collisions or safety only with evidence.

## Technical parameters

Collect target dimensions, measured extrema, hole axes, radii, counts and applicable tolerances.

## Workflow

1. Measure in the intended coordinate frame.
2. Compare overall bounds first, then critical local dimensions.
3. Trace the first mismatch to a source feature.
4. Recheck after the smallest correction.

## Formulas

Size = max - min per axis. For four through holes of diameter D in a rounded plate, V = T*(L*W-(4-π)*R²-π*D²), assuming distinct internal holes.

## Examples

A 500 × 300 × 5 plate with 20 mm margins has X centers 20 and 480, Y centers 20 and 280. Check four cylindrical walls of radius 5 and four corners of radius 15 separately.

## Common mistakes

A bounding box can pass when holes are blind or missing. Summed part volumes double count overlaps.

## Validation

Check feature count, hole depth, corner radii and expected size. Report missing measurements as unknown.

## Limitations

Mesh bounds approximate curved geometry. Use exact surfaces for critical fits.
