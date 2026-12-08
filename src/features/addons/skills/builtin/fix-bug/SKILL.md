---
name: fix-bug
description: Find the root cause of a bug, prove it, then fix it and prove the fix.
---

# /fix-bug

With `/fix-bug <what goes wrong>`, or when the user reports an error, a crash or a wrong result. Always reply to the user in the user's language.

1. **Understand.** Note what happens, what should happen, and the steps. Read the error text and logs before the code. Ask only when you cannot tell which behaviour is wrong.
2. **Reproduce** with the project's own commands and the smallest input that fails. If you cannot reproduce it, say so and treat every cause below as a guess.
3. **Find the root cause.** Follow the failing path and check each guess against evidence (a log, a value, a test). Look at the recent changes. Search for every caller of the function you intend to change.
4. **Write a test that fails** because of this bug, where the project keeps its tests. Add no test framework: if there is none, keep the reproduction steps instead.
5. **Fix the cause once**, in the shared place, not the symptom at one caller. Keep the change small and leave unrelated code alone.
6. **Prove it.** The new test passes, the related tests still pass, and the original steps no longer fail. Never weaken or delete a test to get there.
7. **Report:** the cause with `file:line`, the fix, what you ran and its result, other places with the same flaw, and what you did not check.

Never touch production data to reproduce a bug.
