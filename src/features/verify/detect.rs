use std::path::Path;

/// Key of a project folder in `mutis.verify_commands`: forward slashes, no trailing slash, lower-case on Windows.
pub fn folder_key(folder: &Path) -> String {
    let key = folder.to_string_lossy().replace('\\', "/");
    let key = key.trim_end_matches('/');
    if cfg!(windows) { key.to_lowercase() } else { key.to_owned() }
}

/// The command this folder is verified with: its own saved one, else the global one ("" = auto-detect).
pub fn command_for(mutis: &crate::config::MutisConfig, folder: &Path) -> String {
    mutis.verify_commands.get(&folder_key(folder)).filter(|c| !c.trim().is_empty()).cloned().unwrap_or_else(|| mutis.verify_command.clone())
}

/// What auto-detection would run in this folder, as (name, command).
pub fn detected_commands(folder: &Path) -> Vec<(String, String)> {
    detect(folder).into_iter().map(|(name, command)| (name.to_owned(), command)).collect()
}

pub(super) fn detect(folder: &Path) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    let powershell_script = folder.join("scripts/verify.ps1");
    let script = folder.join("scripts/verify/verify.sh");
    if powershell_script.is_file() && command_available("powershell") {
        out.push((
            "verify_script",
            format!(
                "powershell -NoProfile -ExecutionPolicy Bypass -File \"{}\"",
                powershell_script.display()
            ),
        ));
    } else if script.is_file() && command_available("bash") {
        out.push(("verify_script", format!("bash \"{}\"", script.display())));
    } else {
        out = stack_commands(folder);
        // shortcut: one level of subfolders and no language repeated from the root (a workspace root covers its members); a deeper or second same-language project needs scripts/verify.ps1.
        let found: Vec<_> = out.iter().map(|(name, _)| *name).collect();
        for sub in subfolders(folder) {
            let dir = folder.join(&sub);
            out.extend(stack_commands(&dir).into_iter().filter(|(name, _)| !found.contains(name)).map(|(name, command)| (name, format!("cd \"{sub}\" && {command}"))));
        }
    }
    out
}

fn subfolders(folder: &Path) -> Vec<String> {
    const SKIP: [&str; 9] = ["node_modules", "target", "vendor", "dist", "build", "out", "examples", "docs", "venv"];
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.') && !SKIP.contains(&name.as_str()))
        .collect();
    names.sort_unstable();
    names
}

/// Checks of every language whose project file sits directly in `folder`. A missing tool yields nothing ("not verified").
fn stack_commands(folder: &Path) -> Vec<(&'static str, String)> {
    let has = |file: &str| folder.join(file).is_file();
    let mut out: Vec<(&'static str, String)> = Vec::new();
    if has("Cargo.toml") {
        out.push(("cargo build", "cargo build --offline".into()));
        out.push(("cargo test", "cargo test --offline".into()));
        if command_available("cargo-clippy") {
            out.push(("cargo clippy", "cargo clippy --offline --all-targets -- -D warnings".into()));
        }
    }
    if let Ok(text) = std::fs::read_to_string(folder.join("package.json")) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            for key in ["typecheck", "lint", "build", "test"] {
                if value["scripts"][key].is_string() {
                    out.push(("npm script", format!("npm run -s {key}")));
                }
            }
        }
    }
    if has("go.mod") && command_available("go") {
        out.push(("go vet", "go vet ./...".into()));
        out.push(("go test", "go test ./...".into()));
    }
    let dotnet = std::fs::read_dir(folder).into_iter().flatten().flatten().any(|entry| {
        entry.path().extension().is_some_and(|e| e == "sln" || e == "slnx" || e == "csproj")
    });
    if dotnet && command_available("dotnet") {
        out.push(("dotnet test", "dotnet test".into()));
    }
    // A project's own wrapper pins the build tool version, so it wins over the installed one.
    let wrapper = |windows: &str, unix: &str| {
        let file = if cfg!(windows) { windows } else { unix };
        has(file).then(|| if cfg!(windows) { file.to_owned() } else { format!("./{file}") })
    };
    if has("pom.xml") {
        if let Some(tool) = wrapper("mvnw.cmd", "mvnw").or_else(|| command_available("mvn").then(|| "mvn".into())) {
            out.push(("maven test", format!("{tool} -B -q test")));
        }
    }
    if has("build.gradle") || has("build.gradle.kts") {
        if let Some(tool) = wrapper("gradlew.bat", "gradlew").or_else(|| command_available("gradle").then(|| "gradle".into())) {
            out.push(("gradle test", format!("{tool} test")));
        }
    }
    // pytest fails when it finds no test, so ask for a sign that tests exist.
    let python = ["pyproject.toml", "setup.py", "requirements.txt", "pytest.ini"].iter().any(|file| has(file));
    if python && (has("pytest.ini") || has("conftest.py") || folder.join("tests").is_dir()) && command_available("python") {
        out.push(("pytest", "python -m pytest -q".into()));
    }
    if has("composer.json") && has("vendor/bin/phpunit") && command_available("php") {
        out.push(("phpunit", "php vendor/bin/phpunit".into()));
    }
    out
}

pub(super) fn command_available(name: &str) -> bool {
    let extensions: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    std::env::var_os("PATH").is_some_and(|paths| {
        std::env::split_paths(&paths).any(|p| extensions.iter().any(|ext| p.join(format!("{name}{ext}")).is_file()))
    })
}
