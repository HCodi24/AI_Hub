//! Projects whose tests need containers (a database, a cache...) cannot be checked while no engine runs.
use std::path::{Path, PathBuf};

/// Folder a detected command runs in: detection writes `cd "sub" && ...` for a project one level down.
pub(super) fn command_dir(folder: &Path, command: &str) -> PathBuf {
    command
        .strip_prefix("cd \"")
        .and_then(|rest| rest.split_once("\" && "))
        .map_or_else(|| folder.to_path_buf(), |(sub, _)| folder.join(sub))
}

/// A compose file, a Testcontainers dependency, or CI that starts service containers or `docker run`.
pub(super) fn needs_containers(dir: &Path) -> bool {
    let has = |file: &str| dir.join(file).is_file();
    if ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"].iter().any(|file| has(file)) {
        return true;
    }
    let mentions = |path: PathBuf, word: &str| std::fs::read_to_string(path).is_ok_and(|text| text.to_ascii_lowercase().contains(word));
    if ["pom.xml", "build.gradle", "build.gradle.kts", "requirements.txt", "pyproject.toml"].iter().any(|file| mentions(dir.join(file), "testcontainers")) {
        return true;
    }
    std::fs::read_dir(dir.join(".github/workflows")).into_iter().flatten().flatten().any(|entry| {
        std::fs::read_to_string(entry.path()).is_ok_and(|text| {
            let text = text.to_ascii_lowercase();
            (text.contains("services:") && text.contains("image:")) || text.contains("docker run")
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn container_projects_are_recognised_in_their_own_folder() {
        let root = std::env::temp_dir().join(format!("mutis-containers-{}", std::process::id()));
        let workflows = root.join("be/.github/workflows");
        std::fs::create_dir_all(&workflows).unwrap();
        std::fs::create_dir_all(root.join("fe")).unwrap();
        std::fs::write(workflows.join("ci.yml"), "jobs:\n  test:\n    services:\n      db:\n        image: postgres:17\n").unwrap();
        std::fs::write(root.join("fe/package.json"), "{}").unwrap();
        assert!(needs_containers(&root.join("be")) && !needs_containers(&root.join("fe")) && !needs_containers(&root));
        std::fs::write(root.join("fe/compose.yaml"), "services: {}").unwrap();
        assert!(needs_containers(&root.join("fe")));
        assert_eq!(command_dir(&root, "cd \"fe\" && npm test"), root.join("fe"));
        assert_eq!(command_dir(&root, "mvnw.cmd -B -q test"), root);
        std::fs::remove_dir_all(root).unwrap();
    }
}
