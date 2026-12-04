---
name: web-test
description: Test a web app flow in MutiS's own hidden browser with Playwright, checking the UI, the API calls and the database.
---

# /web-test

With `/web-test <flow to test>`, test a web application in the hidden browser MutiS opened for this chat. It never touches the user's mouse, keyboard or screen, so no permission card is needed; the user can watch it live in the chat's **Xem test** panel. Always reply to the user in the user's language.

1. **Tools.** Use the MCP tools of the `playwright` server (client prefixes vary, e.g. `mcp__playwright__browser_navigate`). Never open the user's own browser, never use desktop-control tools, and never install Playwright yourself. If the tools are missing, say so and stop.
2. **Find the environment first.** Read the project's README, `.env*` files and `docker-compose*.yml` to learn the web URL, the backend URL and how the backend runs.
   - Check whether the web app is up by opening it with `browser_navigate`, not with shell commands: your shell may run in a sandbox without network or Docker access, so a failed `curl` or `docker` call does not mean the app is down.
   - Prefer a local backend: if the project has a dev compose file or start script and it is not running, ask with the question card (`mutis-questions`) before starting it, then start it with the project's own command and wait until its health URL answers.
   - Never point a test at production. When the web app talks to a shared or staging backend, tell the user before writing any data.
3. **Act.** `browser_navigate` to the page, then `browser_snapshot` and act on its refs (`browser_click`, `browser_type`, `browser_fill_form`, `browser_select_option`, `browser_file_upload`, `browser_press_key`). Use `browser_wait_for` with the expected text after a step that loads a page instead of sleeping. Fill a whole form in one `browser_fill_form` call. Log in with the accounts the user gave or the project's documented test accounts; never invent passwords.
4. **Check three layers for every step that saves data.** A step passes only when all of them agree:
   - **UI:** the expected text or state after reloading the page.
   - **API:** `browser_network_requests` right after the step: the request went out, returned 2xx, and the response body holds the values you entered. A 4xx/5xx or a mismatch fails the step even when the page looks fine.
   - **Database (when the backend runs locally):** a read-only `SELECT` through the project's own database container or client (e.g. `docker compose exec <db> psql -U <user> -d <db> -c "SELECT ..."`). Never run INSERT, UPDATE, DELETE or schema changes. When a step fails, read the backend log (`docker compose logs --tail 200 <service>`) for the cause.
5. **Test data.** Create fresh data with a unique QA prefix instead of editing existing records, and ask with the question card before an irreversible action (delete, payment, sending mail to real addresses).
6. **Final report.** In the user's language, one table: step, role, result (pass/fail), what the UI, the API (method, path, status) and the database showed. Then list the bugs found with the evidence, the data you created, and anything not tested.
