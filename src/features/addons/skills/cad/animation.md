---
id: animation
version: 3
when: animation|hoat hinh|chuyen dong|hanh trinh|quay quanh|video|ban le quay
---

## Purpose

Plan mechanically meaningful motion and camera views.

## When to use

A hinge, slider or assembly sequence must be demonstrated.

## Design rules

- Specify fixed parts, joint axes, pivots, travel, angle units, timing and sequence.
- Check intermediate poses for collisions.
- Distinguish camera motion from joint motion.
- Claim video export only after rendering.

## Technical parameters

Record fixed body, joint frame, travel limits, duration, frame rate, units and stationary obstacles.

## Workflow

1. Define poses in parent coordinates.
2. Transform around the actual pivot.
3. Check extremes and closest approaches.
4. Add camera moves after validating the mechanism.

## Formulas

For constant angular speed use angle(t)=start+(end-start)*t/duration. Rotate a point p around pivot c as c+R*(p-c).

## Examples

A hinge moving 0° to 90° over 2 s reaches 45° at 1 s. Sample intermediate poses around a nearby stop, not just 0° and 90°.

## Common mistakes

A local pivot interpreted as a world point moves the hinge axis. Camera orbit alone does not demonstrate joint motion.

## Validation

Verify pivot invariance, travel limits and gaps across the motion. State sample spacing and missed-collision risk.

## Limitations

A motion plan is not a dynamics simulation or a rendered video.
