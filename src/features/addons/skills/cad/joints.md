---
id: joints
version: 3
when: lien ket|ban le|ngam|chot|vit|bu long|bulong|han|hinge|joint|bolt|snap fit
---

## Purpose

Design an interface that assembles and carries the intended load.

## When to use

Parts are bolted, pinned, hinged, bonded or welded.

## Design rules

- Define motion and load paths.
- Separate clearance holes from thread engagement.
- Allow for screw heads, tool access and edge distance.
- Check hinge alignment, end play, swept volume and assembly order.
- Describe unsupported joints without inventing constraints.

## Technical parameters

Collect grip stack, washer thicknesses, engagement, head clearance, edge distances and tool envelope.

## Workflow

1. Choose the locating features and separate them from clamps.
2. Place fasteners, reserve access, then check installation sequence.
3. For hinges test full rotation with adjacent parts.

## Formulas

For a non-countersunk screw into a tapped plate, engagement = under-head length - grip - washers. Check usable thread depth separately.

## Examples

An 18 mm screw through 10 mm of material and a 1 mm washer leaves 7 mm nominal engagement. Check bottom clearance and incomplete threads.

## Common mistakes

Do not treat drilled depth as full thread depth or count a clearance hole as threaded.

## Validation

Inspect bearing faces, remaining wall, wrench access and interference during installation.

## Limitations

Engagement arithmetic does not establish torque, fatigue or load rating.
