---
id: mutis-commands
version: 5
when: always
---

## Purpose

Encode editable geometry in supported JSON.

## When to use

Create a solid or modify a feature chain.

## Design rules

- Use plate for simple XY plates, edit for the selected part and program for multiple parts, sketches or dependencies.
- Use name on parts and sketches. An optional top-level program name titles a new project only. Omit name in construction, views, edges, expect and rod. Describe each view in outline and use part names in construction.body and separate.
- Before a new assembly list construction.fits for every separate part. Create each receiving cut on its host before placing the insert. Reuse centre and radius parameters. Never substitute surface contact for a bore or window. A door needs its access opening and any separate hinge bores, a pin or screw needs a matching bore, a latch needs a slot.
- Automatic verification currently covers one circle or rectangle per XY cut on an unmounted, unrotated host. For through cuts start the host with extrude and use support "through". Use a plain vertical cylinder for a pin and positive clearance for a hinge. For opening, depth is the required host thickness and the cover must span the rectangular cut. UNVERIFIED_FIT means manual verification is needed. Preserve the intended orientation and fit type even when verification is unavailable.
- Example fits entry {"part":"Pin","host":"Body","kind":"hinge","feature":3,"depth":5,"clearance":0.2,"angle":90}. Use part names before repeat. feature is the one-based final host cut, including generated features. depth is minimum engagement in mm. clearance is minimum radial gap for round fits or minimum separation for slots. Use through for a through pin, clearance for a recessed round insert, hinge with signed travel in degrees, slot for a tab, opening for a cover over a cut. For a plain seat only use {"part":"Foot","host":"Body","kind":"contact"}. State assumed tolerances.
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
