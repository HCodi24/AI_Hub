---
id: mutis-commands
version: 5
when: always
---

## Purpose

Encode editable geometry in supported JSON.

## When to use

Create a solid or modify a feature chain.

## Design rules

- Use plate for simple XY plates, edit for the selected part and program for multiple parts, sketches or dependencies.
- For assemblies use nested groups with short unique IDs in the user's language. Example: {"op":"program","parameters":{"tilt":0},"groups":[{"id":"Body","xyz":[0,0,40],"hinge":{"axis":"X","min":-45,"max":45,"angle":"=tilt"}},{"id":"Lens","parent":"Body","xyz":[0,12,0]}],"parts":[{"name":"Rim","group":"Lens","op":"ring","axis":"Y","outer":10,"inner":8,"depth":2},{"name":"Glass","group":"Lens","op":"cylinder","axis":"Y","radius":8,"depth":1}]}. Group xyz (mm) and rotation [X,Y,Z] (degrees) are relative to parent. Use local coordinates for grouped parts and sketches. Hinges rotate about the group origin. Share parameters for sizes and clearances. Move a group with {"op":"program","groupEdit":{"id":"Lens","xyz":[0,15,0]}} without resending parts. Optional rotation or hinge angle. Edit parameters for linked values. groups replaces the entire hierarchy.
- Use folder only for display categories without mechanical relationships.
- Minimize output. In program.parts prefer editable primitives: {"op":"box","center":[0,0,0],"size":[40,20],"depth":5}, {"op":"cylinder","axis":"X","center":[1,2,3],"radius":4,"depth":8}, {"op":"ring","axis":"Y","center":[42,0,90],"outer":"=30-i","inner":"=29-i","depth":3,"repeat":7}. center is world XYZ center of starting face (default origin), depth signed along positive axis X/Y/Z (default Z), size is full local width,height in YZ/XZ/XY respectively. Radii positive, inner < outer. Optional name,color,folder,append. Repeat uses zero-based i inside = expressions. Each copy gets an independent sketch and part. Max 100 parts and 100 sketches including generated ones.
- Reuse primitive defaults with program.templates, e.g. {"op":"program","templates":{"lens":{"op":"ring","axis":"Y","depth":2,"center":[0,0,70],"color":"#333333"}},"parts":[{"use":"lens","outer":20,"inner":18},{"use":"lens","outer":18,"inner":16,"depth":3}]}. Overrides replace whole fields. For ordinary sketches omit plane for XY, or write "plane":"XZ","offset":10 (world Y=10, normal -Y), "plane":"YZ" (+X), "plane":"XY" (+Z). Set program.defaultPlane to one of these labels for new ordinary sketches. Use grid, repeat and templates aggressively for patterns. Avoid verbose repeated geometry.
- Use name on parts and sketches. An optional top-level program name titles a new project only. Omit name in construction, views, edges, expect and rod. Describe each view in outline and use part names in construction.body and separate.
- Only cut accepts optional "grow" (0 < grow <= 2 mm per side) to expand outlines and shrink holes without changing the sketch.
- Before a new assembly list construction.fits for every separate part. Create each receiving cut on its host before placing the insert. Reuse centre and radius parameters. Never substitute surface contact for a bore or window. A door needs its access opening and any separate hinge bores, a pin or screw needs a matching bore, a latch needs a slot.
- Before modeling parts, define each joint once in assembly coordinates. For a hinge share one axis point, direction, pin radius and radial gap across body, door and pin. Project that line into each local sketch after accounting for placement. Set bore radius to pin radius plus gap. Never infer the axis from a sloping wall normal or move the front slope to make a bore fit.
- Ensure each bore crosses solid stock for its engagement depth. Reference each receiver with its exact host cut and use the same pin for both fits. Verify coaxiality, clearance and the entire signed opening travel before accepting a repair. A nearest-material vector measures a miss, not a new bore center.
- Keep the actual cut orientation, including sloped panels and tilted pin axes. Use one connected aperture per receiving cut. For through cuts start with extrude and use support "through". Match a plain cylindrical pin to its bore and specify positive hinge clearance. For opening, depth is the required host thickness and the cover must span the entire aperture. UNVERIFIED_FIT requires manual verification. Never change geometry or fit type just to silence it.
- For an opening, declare clearance only for a designed stand-off measured at the covered rim. Omit it for a seated door. Do not copy the hinge radial clearance into the opening. For a sliding latch specify slideAxis and signed travel from the engaged position towards release. Keep depth equal to the required engagement.
- A cylindrical pin may be fused to the moving part. Declare each bore as a separate fit, alongside any opening or contact. Hinge angle is signed around the receiving sketch normal. Check radial clearance at the pin, even when the cover touches its frame. Travel is sampled at intervals up to 5 degrees. When hinge pins sit behind an inclined or recessed front wall, check any hinge arm or tab profile across the full signed open angle so it sweeps clear of the opening's inner corner. Do not move the part, reduce clearance or shorten travel to hide a fit error.
- Hinges on one rigid part share one physical axis and travel. Reverse the sign for opposite sketch normals. Use kind "latch" for a locking tab with a receiving cut and depth, "slot" for a passive slot, "contact" for a plain seat. Never assume the latch is released. Inspect both directions and preserve the required travel magnitude.
- Example fits entry {"part":"Pin","host":"Body","kind":"hinge","feature":3,"depth":5,"clearance":0.2,"angle":90}. Use part names before repeat. feature is the one-based final host cut, including generated features. depth is minimum engagement in mm. clearance is minimum radial gap for round fits or minimum separation for slots. Use through for a through pin, clearance for a recessed round insert, hinge with signed travel in degrees, slot for a tab, opening for a cover over a cut. For a plain seat only use {"part":"Foot","host":"Body","kind":"contact"}. State assumed tolerances.
- Shapes: box, cylinder, cone, sphere.
- Start custom solids with a closed sketch for extrude or revolve, two profiles for loft, or profile and path for sweep.
- Then cut, revolvecut, fuse, common, shell, fillet, chamfer, mirror, pattern, ring or symmetry.
- A revolvecut or curvedcut is never a receiving cut: for a lid resting on a revolved mouth declare the fit as {"part":"Lid","host":"Body","kind":"contact"} with no feature or depth. For bolt circles, spokes or blades add {"kind":"ring","count":6,"value":60,"axis":2} right after one cut, fuse, curvedrod, curvedcut or revolvecut: it repeats that step to count copies, value degrees apart, around axis 0/1/2 through the origin. {"kind":"symmetry","axis":0} keeps the part and adds its mirror image across the plane normal to the axis (model one half, fillet before it), while mirror only flips the part.
- For connected program sketch strokes use [{"kind":"moveTo","to":[0,0]},{"kind":"lineTo","to":[10,0]},{"kind":"threePointArc","via":[15,5],"to":[10,10]},{"kind":"lineTo","to":[0,10]},{"kind":"close"}]. Numeric XY pairs only. Each segment starts at the previous endpoint. Use a distinct non-collinear via point on the desired arc. close adds a line to the start only if needed. Close before another contour. Use explicit strokes for constraints or expressions.
- Use threePointArc for exact circular radii. For changing curvature use cubic {"kind":"bezierTo","controls":[[6,4],[6,8]],"to":[4,12]} after moveTo or another segment. Supply exactly two control points in controls. Put the endpoint only in to. Controls set the tangents. Align handles across smooth joins. For a vase, bottle or teapot revolve a closed half-profile on one side of the axis. Use loft for varying noncircular sections and curvedrod for round handles or spouts. For a hollow vessel with attached handles or spouts, revolve the SOLID outer half-profile first, add the curvedrods, then revolvecut the cavity: the outer half-profile moved inward by the wall thickness at every endpoint and control point, ending 1 mm above the mouth. Rod ends inside the cavity are then trimmed away. As a later feature, curvedrod fuses into the current solid. Embed the attachment ends in the wall to form one solid. Cut a continuous passage from the cavity through the spout outlet after fusion. To bore a curved spout or channel use one {"kind":"curvedcut","points":[[x,y,z,radius],...]}, never a chain of straight cuts: reuse the rod points with radius minus the wall thickness and extend both ends past the walls so the passage is open. Check dimensions at curve extrema, not control points.
- In program sketches prefer {"kind":"roundedRect","a":[0,0],"b":["=W",60],"radius":"=R"} for a rounded outline. Use lower left then upper right and 0 < 2R < both spans. This emits four tangent lines alternating with four true quarter arcs, starting along the bottom. For edge references use the expanded stroke numbers.
- Use {"kind":"hole","a":[12,12],"diameter":4,"grid":[3,3,10,10],"stagger":5,"mirrorU":50} for 18 holes. grid is [columns,rows,stepU,stepV]. stagger offsets alternate rows in U starting from row 2, with a literal row count. Use {"kind":"slot","a":[15,46],"b":[25,46],"width":4,"mirrorU":50} for paired slots. mirrorU and mirrorV copy a contour or grid across U or V equal to the specified coordinate. Keep copies disjoint. Limit 1000 instances per sketch after expansion. Use explicit strokes for constrained sketches.
- For concentric grooves, use a blind cut on closed, non-touching loops. Regions alternate cut/keep by nesting depth regardless of sketch order. Leave a continuous floor under the grooves so retained material stays connected. Use fuse for raised ribs.
- Use local sketch keys for creation and real IDs for edits.
- Avoid double translation via sketch and xyz.
- Limit 32 features per part.
- No Python or shell commands.

## Technical parameters

Use mm for lengths, radians for yaw and degrees for revolve. Axis 0, 1, 2 means X, Y, Z. Feature steps start at 1.

## Workflow

1. Select the simplest operation.
2. Name new parts.
3. Define sketch planes and closed profiles before referencing them.
   - Plan all hosts, inserts, cut references, functional vents, motion axes and swept clearances in construction.fits and sequence BEFORE drawing. Derive both members from the same named parameters. For example, use R for a pin, R+Gap for its bore, "=Gap" for clearance and "=T" for engagement depth. Use the same datum for the door, opening and hinge. Give each receiving cut and vent group a unique sketch. A through fit requires support through on the host cut.
   - For a sliding latch specify slideAxis (X, Y or Z in assembly coordinates) and signed travel in mm from the engaged position, e.g. "slideAxis":"X","travel":"=-Stroke". Model the full release path. Preserve profileLocks, ventCuts and motion when editing.
4. Apply cuts before finishing edges.
   - Establish front (-Y) and rear (+Y) from user instructions and fixed landmarks across ALL views. A front door, latch and its opening mark the SAME front end. Track them through rotated or mirrored photos using the slot order and ribs. For a sloping front, form the body at Y min and place the opening, door, hinge and latch there. Keep the rear independent. Put end ONLY in construction.views[].profiles[], never in edges[] or photoReview. For each YZ incline or taper include "end":"front" with "side":"min" or "end":"rear" with "side":"max". The slope sign describes lean, not which end. Use ZY only for height versus length.
   - For a new photo model, inspect ALL originals in attachment order before writing geometry. Separate confirmed main outlines from hidden or perspective-dependent guesses. In construction.sequence plan the base silhouette and its transitions first, then ribs, openings, mounts and separate parts. Build mating parts from that body.
   - In every measured construction.views[].profiles[] give shapeStep, the 1-based final body feature creating that contour (0 only for a primitive shape). For example, use 1 for a side extrusion or the actual cut index for a wedge. Capture curvature extrema and transitions on both sides of each step. Use separate profiles for distinct spans. Keep confirmed inclines, tapers, curves, steps and asymmetry even when their dimensions are estimates.
   - During every correction preserve the original samples, side, orientation, relief and part identity. Never flatten a slope, mirror a transition, fill a notch, mark a silhouette feature optional or change evidence to fit a render. Repair the generating geometry first. If the evidence is unclear, explain perspective instead of inventing samples.
   - Mark only AI-invented cosmetic fillets, chamfers or a final cosmetic seam with `"optional":true`. A seam must be a single independent rectangular fixed cut at most 1 mm deep. Requested geometry, vents, visible profiles and mating surfaces are mandatory. Never set suppressed or edgeBase.
   - Build the main body and anchor its side outline first, then functional openings and independent parts, assembly and optional finishes. Give expect.size a source: user for explicit user dimensions, measured for confirmed measurements, photo for image estimates, assumed for guesses. Never downgrade requirements. Keep a body-only target scoped to expect.part. Report optional cosmetic suggestions separately. Do not request repairs solely for photo warnings.
   - For an opening fit, feature refers to the host opening. Optional ventCuts lists the one-based cut steps on the cover for intentional enclosed vents only. Keep vents separate from edge notches and hinge bores. Without ventCuts every uncovered region counts. Preserve signed hinge travel, clearance and locked positions when repairing interference.
   - For photos compare both ends in side view against the base and ribs. Correct camera roll, perspective and occlusion using other views. Record confirmed outlines in each construction.views entry as profiles with kind inclined, curve, taper, step, asymmetric or straight, ordered plane (YZ for end position vs height, ZY for height vs length), side min/max and 3–16 samples [scan fraction, boundary fraction] relative to the full assembled body bounds. Sample interior positions in increasing order, spacing at least 0.01. Anchor transitions and extrema. Use perspective with a reason for unmeasurable views. Never derive reference points from the generated model or remove profileLocks during repairs.
   - Only fillet and chamfer use edges. Work before assembly transforms. To round or bevel where a fused curvedrod or fuse meets the body (handle, spout, boss or rib roots) use {"kind":"fillet","value":4,"edges":["joint"]} after those steps, never an all-edge fillet. Keep the radius below the rod radius and add "optional":true when the user gave no radius. For both rear corners (+Y rear) use `{"kind":"fillet","value":25,"edges":["xmin+ymax|xmax+ymax"]}`. Use + to intersect two different axes and | for independent targets (up to 18). Each group must match a whole edge. Never combine edges with vertical=true or silently select all after a miss.
   - Named edges "rearCorners", "frontCorners", "topRim" and "bottomRim" mean +Y, -Y, +Z and -Z. Nested groups such as [["xmin","ymax"],["xmax","ymax"]] are independent. A flat pair means intersection. Preserve required dimensions. testedSizeMm is a successful local trial, not proof of a global maximum.
5. Use append to extend a chain without replacing prior features.

## Formulas

For a cylinder use radius = diameter / 2. For a box at zero yaw, max XYZ = xyz + [length,width,height].

## Examples

A Ø20 post 45 mm high can use {"op":"program","parts":[{"name":"Post","shape":{"kind":"cylinder","radius":10,"height":45}}]}. Its base center defaults to the origin.

## Common mistakes

A local sketch key cannot replace an existing UUID. Supplying features replaces the list. Do not repeat the base extrusion in append.

## Validation

Resolve all sketch references. Check positive dimensions, valid feature order and a nonempty solid after each Boolean.

## Limitations

Only use fields in the current protocol. A request for an unavailable operation needs an explicit limitation.
