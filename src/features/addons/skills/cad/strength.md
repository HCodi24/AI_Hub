---
id: strength
version: 3
when: do ben|do cung|chiu tai|tai trong|kg|ung suat|strength|load|bien dang
---

## Purpose

Screen a proposed load path before detailed analysis.

## When to use

A user requests load capacity, stiffness, deflection or reinforcement.

## Design rules

- Ask for material, section, span, supports, load type and position, and deflection limit.
- Convert static mass to force with F=m×g and state g.
- Check load path, bending, buckling and joints separately.
- Never certify a 200 kg desk from dimensions alone.
- Distinguish estimates from simulation.

## Technical parameters

State units, material properties, section orientation, supports, span, load distribution, allowable deflection and failure modes.

## Workflow

1. Draw the load path.
2. Resolve reactions.
3. Choose a justified idealization.
4. Compare stresses and displacement against supplied limits.
5. Check connections and stability separately.

## Formulas

For a simply supported prismatic beam with central point load F, Mmax=F*L/4 and midspan deflection=F*L³/(48*E*I) in linear small-deflection bending. For a rectangle I=b*h³/12 about its centroidal bending axis.

## Examples

A static 200 kg mass gives about 1962 N at g=9.81 m/s². Without support and load positions, do not divide this evenly across four legs or approve the desk.

## Common mistakes

Do not mix metres with mm or apply the point-load equation to distributed loads.

## Validation

Check reaction balance, units and sensitivity to the actual load position. State assumptions and unresolved failure modes.

## Limitations

Preliminary elastic estimates do not certify safety or cover impacts, buckling and fatigue.
