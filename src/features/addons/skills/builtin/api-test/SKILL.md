---
name: api-test
description: Test a backend's API on a local server, checking status codes, response bodies, the database and the server log.
---

# /api-test

With `/api-test <endpoint or flow to test>`, test the backend of this project by calling it. Always reply to the user in the user's language.

1. **Find the environment first.** Read the project's README, `.env*` files, `docker-compose*.yml` and the route definitions to learn how the backend runs, its URL, its health address and how to sign in. Use the project's own commands and test accounts; never invent passwords and never print keys or tokens.
2. **Server.** Reuse a server that already listens. Otherwise ask with the question card (`mutis-questions`) before starting one, start it with the project's own command, and stop only what you started.
   - Never call production. When the server uses a shared or staging database, tell the user before writing any data.
   - A shell without network access cannot reach a running server: say so instead of reporting the server as down.
3. **Call.** Use `curl` (`curl.exe` in PowerShell) or the project's own HTTP test files. For each endpoint try the normal case and the failures that apply: missing or wrong input, no sign-in, another user's record, an unknown id.
4. **A step passes only when all of these agree:**
   - **Response:** the status code and the body hold what was expected. A 500 is always a failure.
   - **Database (local only):** a read-only `SELECT` shows the change, or shows no change after a refused request.
   - **Log:** no new error or stack trace for the call.
5. **Test data.** Create fresh records with a unique QA prefix, and ask with the question card before an irreversible action (delete, payment, mail to real addresses).
6. **Final report.** One table: method and path, case, expected, actual status, pass/fail. Then the bugs with their evidence, the data you created, and anything not tested.
