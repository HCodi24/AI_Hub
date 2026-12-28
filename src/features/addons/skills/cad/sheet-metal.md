---
id: sheet-metal
version: 3
when: kim loai tam|chan gap|uon tam|trai phang|sheet metal|ga chu l
---

## Purpose

Relate folded geometry to flat stock.

## When to use

A design contains formed flanges, tabs or bend reliefs.

## Design rules

- Confirm uniform thickness t, inside radius R, bend angle, grain and process-specific K.
- Bend allowance = angle in radians × (R + K × t).
- Measure straight lengths to tangency.
- Check reliefs and hole setbacks.
- A projection is not a flat pattern.

## Technical parameters

Collect thickness t, inside radius R, bend rotation, grain, tooling, K factor, hole locations and dimension convention.

## Workflow

1. Separate straight lengths at tangent points.
2. Calculate each bend allowance.
3. Add relief and check bend order, springback and access.
4. Reconstruct folded dimensions before release.

## Formulas

For bend rotation θ in radians, BA=θ*(R+K*t). Flat length equals straight tangent lengths plus all allowances. Outside flange dimensions require setback conversion first.

## Examples

For a 90° bend, R=2, t=2 and assumed K=0.4, BA≈4.398 mm. Tangent lengths 30 and 50 give a flat length of 84.398 mm.

## Common mistakes

Do not substitute the included angle for rotation or add allowances directly to outside dimensions.

## Validation

Compare the developed length with a shop coupon. Check holes near bends, relief and flange collisions.

## Limitations

A calculated blank is provisional until tooling and bend data are verified.
