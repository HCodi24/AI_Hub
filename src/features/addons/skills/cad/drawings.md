---
id: drawings
version: 3
when: ban ve ky thuat|hinh chieu|hinh cat|mat cat|khung ten|pdf|dxf|drawing
---

## Purpose

Produce readable views tied to the current model.

## When to use

A user needs dimensions, sections, a title block or PDF/DXF output.

## Design rules

- Choose the clearest primary view.
- Add side views and sections through holes as needed.
- Dimension rebuilt geometry once.
- Check units, scale and title block.
- After edits, verify updated views and dimensions.
- Use the drawing editor to export PDF/DXF and reopen to check scale.
- Modeling JSON alone cannot export drawings.

## Technical parameters

Confirm revision, projection convention, units, scale, sheet size, cutting plane and critical datums.

## Workflow

1. Select the view showing function.
2. Align projected views.
3. Cut through relevant features.
4. Add dimensions from a common datum.
5. Record part ID, revision and scale in the title block.

## Formulas

At 1:n, plotted length = true length/n. Dimension text reports true model size. Verify DXF units independently.

## Examples

A 1200 mm edge at 1:10 occupies 120 mm on paper. After a change to 1300 mm the dimension must read 1300 and the plotted span 130 mm.

## Common mistakes

Never measure a screenshot to dimension a part. Avoid duplicate dimensions and stale exports.

## Validation

Rebuild after edits. Open PDF and DXF separately and compare a known span, section position and title revision.

## Limitations

Do not claim drafting-standard compliance or production-ready contours from a preview alone.
