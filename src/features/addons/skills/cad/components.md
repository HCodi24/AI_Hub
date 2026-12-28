---
id: components
version: 3
when: cum con|tai su dung|ban sao|component|module|chen tu
---

## Purpose

Reuse a subassembly without corrupting references.

## When to use

Insert a copy or update repeated components.

## Design rules

- Identify the source assembly, anchor and target axes.
- When copying, assign new IDs and remap sketches, features and internal links.
- Preserve the original.
- Do not imply live updates without a working link.

## Technical parameters

Record source revision, anchor frame, target frame, units, instance count and any shared parameters.

## Workflow

1. Select the complete dependency set.
2. Map IDs before copying references.
3. Transform in the target parent frame.
4. Check each copied instance independently.

## Formulas

With column vectors, placement = target frame × inverse(source anchor frame). Apply the placement once.

## Examples

For an unrotated anchor at (10,0,0) and a target at (90,20,0), translate by (80,20,0). The anchor now coincides with the target.

## Common mistakes

Reusing IDs can make edits affect the wrong instance. Avoid copying derived meshes as source features.

## Validation

Verify reference resolution, instance count, anchor alignment and behavior after changing one copy.

## Limitations

If linking is unavailable, label the insertion as an independent copy.
