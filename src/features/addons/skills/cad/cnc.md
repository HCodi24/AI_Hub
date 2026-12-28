---
id: cnc
version: 3
when: cnc|phay|tien truc|dao cat|mill|lathe
---

## Purpose

Check whether a machined shape is accessible with the proposed setup.

## When to use

A part requires milling, drilling or turning.

## Design rules

- Define stock, datums and tool access per setup.
- Allow for cutter radius and toolpath clearance in pockets.
- Ask about corner relief if square corners matter.
- Check flute reach and holder collisions.
- Do not promise machine code.

## Technical parameters

Ask for stock, material, setup faces, cutter diameter, flute length, holder dimensions, tool reach and allowed corner relief.

## Workflow

1. Choose datums and clamping surfaces.
2. Map each pocket to an approach direction.
3. Check internal corners, tool entry, reach and chip evacuation.
4. For turning, check axisymmetric access and chuck clearance.

## Formulas

For a cylindrical end mill of diameter D, an ideal internal planar radius cannot be smaller than D/2 in that setup. Allow additional clearance for the path.

## Examples

A Ø6 end mill cannot directly form an R2 inside corner. Consider a smaller cutter, larger radius or approved relief. A 20 mm pocket still needs a reach check.

## Common mistakes

Tool stick-out is not usable flute length. A fitting cutter may still collide at the shank or holder.

## Validation

Sweep the full tool and holder envelope against stock, part and fixture at maximum depth.

## Limitations

Geometry checks do not select feeds, speeds or prove a collision-free machine program.
