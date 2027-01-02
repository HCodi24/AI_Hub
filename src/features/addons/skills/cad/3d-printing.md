---
id: 3d-printing
version: 7
when: in 3d|in3d|fdm|fff|3d print|3d printing|3d printed|soi nhua|vo in rong|tach mau
---

## Purpose

Shape a model so it prints well on a filament (FDM) printer.

## When to use

The user means to print the parts with filament.

## Design rules

- Apply these only when the part will be printed: "in 3D" may just mean a 3D view. Resin and powder printing follow other rules.
- The printer settings under Technical parameters are given inputs. Do not ask for them; use the user's values when stated. Say which settings and print orientation you assumed.
- Choose the print orientation first: a large flat face on the bed, and loads that do not pull layers apart.
- Unsupported overhangs up to 45 degrees from vertical, bridges up to 10 mm. Otherwise split the part or say where it needs support.
- Walls at least 1.2 mm, small features at least 0.8 mm, pins at least 2 mm, gaps at least 0.5 mm.
- For bed-facing edges, add a 0.5 to 1 mm chamfer after all steps that shape the outline. If you add it for printing, set `"optional": true` so the app can drop it if it cannot be built. A user-requested chamfer stays mandatory.
- Clearance per side: 0.3 mm sliding or turning (PETG 0.4 mm), 0.1 mm or less for a press fit. Seating faces may touch; the side walls around them need the clearance.
- Large horizontal holes get a teardrop top. Model screw holes 0.2 mm larger.
- No printed metric threads below M6. Text at least 5 mm tall and 0.6 mm raised or sunk.
- Split parts larger than the bed and add alignment pins.
- For food or hot drinks, warn that PLA softens from about 55 °C and that layer lines are hard to clean.

Only when asked to print colours separately and assemble:
- When converting an existing design, keep the part IDs and restate each insert's contact fit in construction.fits.
- Make each colour a separate part on flat faces only. Cut each recess in its immediate host, including when the host is another insert. Declare {"part":"Insert","host":"Base","kind":"contact"} in construction.fits using the actual names.
- Use the same xyz and yaw for the host and insert. Define one program.sketches entry with key "mark" on the recess floor, normal pointing out. Reference it in both parts: host {"kind":"cut","sketch":"mark","value":1.5,"grow":0.15}, insert {"kind":"extrude","sketch":"mark","value":2.1}. Use a unique key per profile.
- Recess depth defaults to 1.5 mm, never below 1.2 mm. Leave at least 1 mm under the floor. Start the insert on that floor and extrude by depth plus raised height (default 0.6 mm, 0 for flush).
- Enlarge details until each insert is at least 2 mm at its narrowest and say what changed. Print each insert flat face down. Explain that the 0.15 mm gap per side is a starting point and suggest testing 0.1 to 0.3 mm on a test piece.

## Technical parameters

Defaults: PLA, nozzle 0.4 mm, line width 0.45 mm, layer height 0.2 mm, build volume 220 × 220 × 250 mm.

## Workflow

1. Choose the print orientation.
2. Split the part if it needs support that cannot be removed or does not fit the bed.
3. Set walls and clearances.
4. Chamfer the bed edges.
5. Run the checks under Validation.

## Formulas

Wall = number of lines × line width, so three lines are 1.35 mm. Layer count = height / layer height.

## Examples

A box with a lid: 1.35 mm walls, a lid rim with 0.3 mm clearance per side, a 0.6 mm chamfer around the bottom.

## Common mistakes

A fillet on the bottom edge. A lid or plug with no side clearance. Walls thinner than two lines. Clips or pins printed upright, across the layers.

## Validation

Before answering, check and report: print orientation, places that need support, thinnest wall, smallest clearance, and fit inside the build volume.

## Limitations

These numbers are starting points; print a test piece for fits. CAD shape alone does not guarantee strength or accuracy, and the app does not yet check overhangs or wall thickness.
