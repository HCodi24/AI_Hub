# MutiS built-in skills

Pick at most the skills the request really needs, then read only those files. Paths are relative to this file's folder.
If no row fits, read nothing and answer normally. A skill with the same name in MutiS's shared store replaces the one here.

| Skill | Use when | Do not use when | File |
|---|---|---|---|
| api-test | The user asks to test, check or debug a backend API or endpoint, or you changed a route's behaviour and must prove it works. | Testing screens in a browser, or only reading or explaining code. | api-test/SKILL.md |
| demo | The user wants to see one UI component or screen of their project on its own, with sample data. | Testing a whole flow, or backend work. | demo/SKILL.md |

Browser testing (`/web-test`) and desktop testing (`/desktop-test`) are started only by the user. If one would help, suggest the command; do not do it yourself.
