---
id: parametric
version: 3
when: always
---

## Purpose

Preserve design intent across edits.

## When to use

A dimension drives multiple sizes or positions.

## Design rules

- Use up to 64 numeric parameters.
- Names start with a Latin letter, then letters, digits or underscores.
- Reserve i for the zero-based repeat index.
- Expressions start with = and allow only numbers, names, + - * / and parentheses within 128 characters.
- repeat: integer 1–100, total parts ≤100.
- pattern count: 2–64.
- For H=750 and T=25 use "=H-T" for both leg height and top base Z.
- Send only changed parameters.
- Check positive dimensions.
- No function calls.

## Technical parameters

Choose independent drivers, units and valid ranges. Identify fixed offsets and fields the user has changed manually.

## Workflow

1. Define drivers once.
2. Write dependent expressions against drivers, not intermediate strings.
3. Check the smallest and largest intended values.
4. Change one driver and trace every dependency.

## Formulas

For N evenly spaced centers over length L with end inset M, pitch = (L-2*M)/(N-1) for N > 1. For one center use L/2.

## Examples

For L=500, M=20 and three instances, set repeat to 3 and X to "=M+i*(L-2*M)/2". Centers must be 20, 250 and 480 mm.

## Common mistakes

Do not divide by N-1 at N=1 or reuse i as a driver. Avoid overwriting a manual override on an unrelated edit.

## Validation

Rebuild at both range limits, verify positive dimensions and inspect positions after undo and reload.

## Limitations

Changing a parameter updates bound fields. It does not automatically change the number of expanded parts.
