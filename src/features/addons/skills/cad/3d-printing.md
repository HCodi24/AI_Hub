---
id: 3d-printing
version: 3
when: in 3d|fdm|fff|3d print|soi nhua|vo in rong
---

## Purpose

Adapt a model for filament deposition.

## When to use

FDM or FFF is the intended process.

## Design rules

- Confirm the process first. For hollow resin or powder parts, check drainage or powder escape and vent paths. Apply the following rules only to FDM.
- Ask for nozzle size, line width, layer height and material.
- Size walls in extrusion lines.
- Orient layers for load, especially at clip roots.
- Check support needs and test fit with a coupon.
- Overhang limits vary by printer.

## Technical parameters

Specify material, extrusion width w, layer height h, nozzle, build volume, orientation and mating clearance.

## Workflow

1. Orient the main load path.
2. Plan perimeter count, supported bridges and accessible support removal.
3. Inspect slicing near thin ribs and overhangs.
4. Print a fit coupon.

## Formulas

A first wall estimate is n*w for n adjacent lines. Approximate layer count is height/h for uniform layers. Verify the actual slicer paths.

## Examples

Three 0.45 mm lines suggest a 1.35 mm wall. Compare with the sliced perimeter count before changing a functional wall.

## Common mistakes

Nozzle diameter alone does not determine line width. A flat print may load a clip across weak layers.

## Validation

Inspect first-layer swelling, hole size, layer orientation and assembled clearance on the coupon.

## Limitations

Do not guarantee bridge length, strength or dimensional accuracy from CAD alone.
