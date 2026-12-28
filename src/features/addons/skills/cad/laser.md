---
id: laser
version: 3
when: laser
---

## Purpose

Prepare flat parts for a measured cutting process.

## When to use

Profiles, slots and tabs are laser cut.

## Design rules

- Ask for stock thickness and measured kerf.
- Apply compensation once.
- Test tab fit on a coupon.
- Check closed contours and duplicate segments.
- Cut internal paths first.
- A presentation drawing is not a production toolpath.

## Technical parameters

Obtain measured kerf k, actual stock thickness t, target total clearance c, grain direction and CAM compensation policy.

## Workflow

1. Choose a single compensation owner.
2. Cut a coupon in the same material.
3. Adjust mating geometry, remove duplicated paths and keep inner cuts before perimeter release.

## Formulas

With no compensation and symmetric kerf, an internal slot finishes at path width + k. For finished slot t+c use path width t+c-k. External dimensions lose k.

## Examples

For t=3.00, c=0.10 and k=0.15 mm, target a 3.10 mm slot. Use 2.95 mm between uncompensated path centers or nominal 3.10 with correct CAM compensation.

## Common mistakes

Never apply both offsets. Kerf varies with setup and may differ by direction.

## Validation

Inspect closed loops, actual slot and tab widths, retained webs and assembled coupon fit.

## Limitations

Only the measured process and material validate the allowance.
