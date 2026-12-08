---
name: review-code
description: Review a change for real defects and report them ranked, without editing.
---

# /review-code

With `/review-code <what to review>`, or when the user asks to check a change, a diff, a commit or a pull request. Always reply to the user in the user's language. **Do not edit files**: report, and fix only when the user then asks.

1. **Scope.** Default to the uncommitted changes (`git status`, `git diff`, plus untracked files). Say what you reviewed.
2. **Read around the change**, not only the diff: the callers, the data it handles and the tests.
3. **Look for, in this order:** wrong results and crashes; lost or exposed data, missing input checks and permissions; broken callers or removed behaviour; errors that are swallowed; races; logic with no test; slow paths that matter; needless code.
4. **Verify each finding** before reporting it: name the input or state that breaks, and run the check when a command can settle it. Label what you could not confirm.
5. **Report** most severe first: `file:line`, what goes wrong, when, and the suggested fix. Skip style preferences. If nothing is wrong, say so and name what you did not check.
