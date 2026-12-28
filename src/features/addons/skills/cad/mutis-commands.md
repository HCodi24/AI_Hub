---
id: mutis-commands
version: 3
when: always
---

## Purpose

Encode editable geometry in supported JSON.

## When to use

Create a solid or modify a feature chain.

## Design rules

- Use plate for simple XY plates, edit for the selected part and program for multiple parts, sketches or dependencies.
- Shapes: box, cylinder, cone, sphere.
- Start custom solids with a closed sketch for extrude or revolve, two profiles for loft, or profile and path for sweep.
- Then cut, fuse, common, shell, fillet, chamfer, mirror or pattern.
- Use local sketch keys for creation and real IDs for edits.
- Avoid double translation via sketch and xyz.
- Limit 32 features per part.
- No Python or shell commands.

## Technical parameters

Use mm for lengths, radians for yaw and degrees for revolve. Axis 0, 1, 2 means X, Y, Z. Feature steps start at 1.

## Workflow

1. Select the simplest operation.
2. Name new parts.
3. Define sketch planes and closed profiles before referencing them.
4. Apply cuts before finishing edges.
5. Use append to extend a chain without replacing prior features.

## Formulas

For a cylinder use radius = diameter / 2. For a box at zero yaw, max XYZ = xyz + [length,width,height].

## Examples

A Ø20 post 45 mm high can use {"op":"program","parts":[{"name":"Post","shape":{"kind":"cylinder","radius":10,"height":45}}]}. Its base center defaults to the origin.

## Common mistakes

A local sketch key cannot replace an existing UUID. Supplying features replaces the list. Do not repeat the base extrusion in append.

## Validation

Resolve all sketch references. Check positive dimensions, valid feature order and a nonempty solid after each Boolean.

## Limitations

Only use fields in the current protocol. A request for an unavailable operation needs an explicit limitation.
