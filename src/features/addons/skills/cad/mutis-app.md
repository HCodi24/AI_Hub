---
id: mutis-app
version: 3
when: mscad|mo lai|xem truoc|luu tep|ap dung|hoan tac
---

## Purpose

Keep a recoverable, editable project.

## When to use

A user asks about preview, applying, saving or reopening.

## Design rules

- Review the AI CAD preview, apply changes, then save .mscad to retain history.
- Reopen a valid creation proposal from its chat message.
- Use STEP for geometry exchange.
- A preview is not a saved project.

## Technical parameters

Identify chat, creation turn, active project, revision and whether edits have been applied.

## Workflow

1. Focus any open tab first.
2. Otherwise use the saved draft if available.
3. Replay a complete creation reply only when starting from an empty project.
4. Review, apply and save a separate revision.

## Formulas

Apply only when the preview base still matches the current revision. A stale draft needs a fresh review.

## Examples

For a reopened desk changed to 800 mm, recover the applied draft before considering the original 750 mm proposal.

## Common mistakes

Never replay an edit against an empty file or replace a newer draft with a creation message.

## Validation

Reopen the saved file, compare part count and dimensions, then verify editable parameters.

## Limitations

Recovery depends on available history or local data. An exported STEP cannot restore the complete edit history.
