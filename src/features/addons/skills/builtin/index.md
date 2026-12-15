# MutiS built-in skills

Pick at most the skills the request really needs, then read only those files. A broken API endpoint to fix is fix-bug; testing endpoints is api-test. Paths are relative to this file's folder.
If no row fits, read nothing and answer normally. A skill with the same name in MutiS's shared store replaces the one here.

| Skill | Use when | Do not use when | File |
|---|---|---|---|
| api-test | The user asks to test, check or debug a backend API or endpoint, or you changed a route's behaviour and must prove it works. | Testing screens in a browser, or only reading or explaining code. | api-test/SKILL.md |
| fix-bug | Something is broken: an error, a crash, a failing test or a wrong result the user wants fixed. | Building a new feature, or a question about how code works. | fix-bug/SKILL.md |
| review-code | The user asks to review or check a change, diff, commit or pull request. | The user asks to fix or write code, or to explain it. | review-code/SKILL.md |
| run-tests | You changed code (backend or frontend, any language), or the user asks to run, check or verify the tests. | Calling a running API by hand (api-test), or testing screens in a browser. | run-tests/SKILL.md |
| demo | The user wants to see one UI component or screen of their project on its own, with sample data. | Testing a whole flow, or backend work. | demo/SKILL.md |
| model-eval | The user asks to evaluate, grade or compare an AI model (run as the MutiS worker, graded by the lead). | The user only wants the work done, with no judgement of the model. | model-eval/SKILL.md |

Browser testing (`/web-test`) and desktop testing (`/desktop-test`) are started only by the user. If one would help, suggest the command; do not do it yourself.
