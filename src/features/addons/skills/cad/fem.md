---
id: fem
version: 3
when: fem|fea|phan tu huu han|mo phong ung suat|dam chiu tai
---

## Purpose

Define a reproducible finite element study.

## When to use

A request needs predicted stress, deflection, contact or safety margin.

## Design rules

- Define material, units, contacts, restraints and load distribution.
- Check reaction balance, mesh convergence, deflection and singularities.
- Distinguish local peaks from structural stress.
- Without solver output, describe the setup only.
- Never invent results.

## Technical parameters

Specify geometry revision, unit system, material law, supports, contacts, preload, load cases, mesh and acceptance criterion.

## Workflow

1. Start with a free-body diagram.
2. Remove unintended rigid motion without overconstraint.
3. Apply realistic load footprints.
4. Refine near gradients and compare independent estimates.

## Formulas

For a nonzero monitored quantity q, relative change = abs(qfine-qcoarse)/abs(qfine). Check force and moment balance separately.

## Examples

Illustrative displacements 1.20 and 1.23 mm differ by about 2.44%. Compare with the agreed criterion and another refinement. These are not solver results.

## Common mistakes

Do not use an unbounded stress at an ideal point support as a converged design stress. Do not invent contact or material data.

## Validation

Report mesh sizes, reactions, deformation scale and convergence of the chosen quantity for each case.

## Limitations

Without a solver run and verified inputs, return only a proposed study and open questions.
