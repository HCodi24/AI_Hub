---
id: environment
version: 3
when: loi dung|khong dung duoc|occt|backend|loi tep
---

## Purpose

Find the earliest reproducible CAD failure.

## When to use

A build, preview or archive fails.

## Design rules

- Separate parsing errors, broken references, OCCT failures and display issues.
- Isolate the first failing part and feature.
- Simplify one step at a time.
- Preserve requested dimensions during outages.
- Native CAD needs no Python setup.

## Technical parameters

Collect operation, error text, failing part ID, feature step, backend availability and last known good revision.

## Workflow

1. Check syntax and references first.
2. Reproduce with the smallest failing chain.
3. Separate service errors from invalid geometry.
4. If geometry exists, inspect visibility, transforms and camera fit.

## Formulas

Diagnostic order is request → validated project → native solid → mesh → viewport. Check each boundary in order.

## Examples

A tree lists 606 parts but measures 0 × 0 × 0. Check valid mesh packets and finite bounds before changing colors or lighting.

## Common mistakes

A busy backend should not trigger a redesign. Never delete the only working draft during diagnosis.

## Validation

Repeat the failing operation on a copy and confirm nonempty bounds plus the expected part count.

## Limitations

Report the last verified step when logs or the running application are unavailable.
