---
name: run-tests
description: Detect the project's language and build tool, then run its own automated tests (unit and integration) and report the result.
---

# /run-tests

Run the project's automated tests yourself after you change code, or when asked. Always reply to the user in the user's language. A change is not done until its tests ran.

1. **Detect the stack from marker files** in the folder you changed (and its parents), and use the project's own wrapper first (`./mvnw`, `./gradlew`, a `test` script in `package.json`, a `Makefile` or README target):
   - `pom.xml` → `mvn test`; `build.gradle*` → `gradle test`
   - `package.json` → `npm test` (or the lockfile's pnpm / yarn)
   - `Cargo.toml` → `cargo test`; `go.mod` → `go test ./...`
   - `pyproject.toml`, `pytest.ini` → `pytest`; `*.csproj` → `dotnet test`; `composer.json` → `phpunit`
   - A monorepo has one stack per folder: run the stack of every folder you touched.
2. **Use the toolchain the project asks for.** Read the required version (`pom.xml` `java.version` / `release`, `.java-version`, `.nvmrc`, `rust-toolchain`, README). If the default `java` / `node` is another version, find an installed one and set it for this command only (`JAVA_HOME`, PATH); never change system settings or install anything without asking.
3. **Run only the tests, not the app.** Tests that start their own embedded or test database are fine. Never start the dev server, and never run a command that writes to a shared or production database; if a test needs one, say so instead.
4. **Read the result, not the exit code alone.** Zero tests run is not a pass. On a failure, fix it when it is your change's fault, then rerun; a failure you did not cause is reported, not hidden.
5. **Report in one table or line per stack:** command, toolchain version, passed / failed / skipped. Then say what could not be run and why. Steps that need a running server, a UI or a restart (for example applying a database migration) are listed for the user, not done.
