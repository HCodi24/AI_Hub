---
id: standard-parts
version: 3
when: standard
---

## Purpose

Represent catalog hardware with traceable dimensions.

## When to use

A design uses screws, washers, bearings, pins or extrusions.

## Design rules

- Identify component, designation, interface dimensions, units and source.
- Distinguish nominal size, clearance bore, tap drill and head diameter.
- Ask for missing fit data or label a concept approximate.
- Model a bearing envelope with a concentric cut.
- Never assume M8 needs an 8 mm clearance hole or invent a catalog code.

## Technical parameters

Request designation, revision, nominal dimensions, tolerance class and mating features. Separate reference geometry from purchased geometry.

## Workflow

1. Locate the datasheet dimensions.
2. Place the shaft or fastener axis.
3. Build only needed envelopes and clearance features.
4. Reserve access for installation and removal.

## Formulas

For coaxial cylinders, radial clearance = (bore diameter - shaft diameter)/2. Use limit sizes for fit checks.

## Examples

For a supplied bearing envelope 8 × 22 × 7 mm, model an outer radius of 11 and cut a through bore of radius 4. Label it as an envelope.

## Common mistakes

Do not use bolt shank size for the head recess. Avoid adding fictitious thread or seal geometry.

## Validation

Check bore, outside diameter, width and seating shoulders against the supplied drawing.

## Limitations

Without a verified designation and source, mark the part provisional.
