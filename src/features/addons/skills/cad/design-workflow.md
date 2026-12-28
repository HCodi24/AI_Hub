---
id: design-workflow
version: 3
when: always
---

## Purpose

Turn a brief into a testable model.

## When to use

Start each proposal or revise a requirement.

## Design rules

- Reply in the user's language.
- Confirm purpose, XYZ envelope in mm, construction, material and interfaces.
- Convert units and respect fixed dimensions.
- Ask via op error if missing data affects fit or safety.
- State assumptions for concept models.
- Build main volumes before details.
- A 750 mm desk with a 25 mm top needs 725 mm legs, not 750.

## Technical parameters

Record units, datum, locked dimensions, allowed assumptions, quantity and interfaces.

## Workflow

1. Separate hard constraints from preferences.
2. Choose a datum and sketch the largest envelope.
3. Derive mating geometry and defer finishing details.
4. State unresolved inputs before generating commands.

## Formulas

Convert inches to mm by multiplying by 25.4. Available height equals total height minus the stack above the support.

## Examples

A 30 in work surface is 762 mm high. With a 32 mm top the support ends at 730 mm. Ask if feet are included before cutting the legs.

## Common mistakes

Do not change a fixed size to make a feature fit. Ask which constraint can move.

## Validation

Compare each locked value with the final proposal. Label assumed dimensions separately.

## Limitations

A concept does not establish manufacturability or load capacity.
