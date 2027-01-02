use std::path::Path;

const BUILTIN: &[(&str, &str)] = &[
    ("api-test", include_str!("builtin/api-test/SKILL.md")),
    ("model-eval", include_str!("builtin/model-eval/SKILL.md")),
    ("demo", include_str!("builtin/demo/SKILL.md")),
    ("desktop-test", include_str!("builtin/desktop-test/SKILL.md")),
    ("fix-bug", include_str!("builtin/fix-bug/SKILL.md")),
    ("review-code", include_str!("builtin/review-code/SKILL.md")),
    ("run-tests", include_str!("builtin/run-tests/SKILL.md")),
    ("web-test", include_str!("builtin/web-test/SKILL.md")),
];

/// Files a built-in ships next to its SKILL.md: (skill, file name, content).
const RESOURCES: &[(&str, &str, &str)] =
    &[("model-eval", "bench.js", include_str!("builtin/model-eval/bench.js"))];

/// Writes a built-in's files to disk and returns their folder; None when it ships none.
pub(super) fn builtin_skill_dir(config_path: &Path, name: &str) -> anyhow::Result<Option<std::path::PathBuf>> {
    let mut folder = None;
    for &(_, file, content) in RESOURCES.iter().filter(|resource| resource.0 == name) {
        let root = std::path::absolute(crate::core::paths::data_dir(config_path)?.join("builtin-skills").join(name))?;
        write_if_changed(&root.join(file), content)?;
        folder = Some(root);
    }
    Ok(folder)
}

/// Built-ins the AI may pick by itself. `web-test` and `desktop-test` are the user's to start: typed command only.
const AUTO: &[&str] = &["api-test", "model-eval", "demo", "fix-bug", "review-code", "run-tests"];
/// Says when to use each AUTO skill, so the AI reads this one file instead of every skill. A test keeps it complete.
const INDEX: &str = include_str!("builtin/index.md");

/// Points the AI at the index. The skills are embedded in the binary, so they and the index are written to disk to be readable.
pub(crate) fn builtin_skill_catalogue(config_path: &Path) -> String {
    let written = || -> anyhow::Result<std::path::PathBuf> {
        let root = std::path::absolute(crate::core::paths::data_dir(config_path)?.join("builtin-skills"))?;
        for &name in AUTO {
            let content = builtin_skill(name).ok_or_else(|| anyhow::anyhow!("no built-in skill {name}"))?;
            write_if_changed(&root.join(name).join("SKILL.md"), content)?;
            builtin_skill_dir(config_path, name)?;
        }
        let index = root.join("index.md");
        write_if_changed(&index, INDEX)?;
        Ok(index)
    };
    match written() {
        Ok(index) => format!(
            "MutiS có skill dựng sẵn. Khi yêu cầu là một công việc cần làm (như kiểm thử, gỡ lỗi, xem thử giao diện), hãy tự đọc mục lục «{}» để biết có skill nào khớp rồi mới đọc skill đó; người dùng không cần gõ lệnh. Chỉ hỏi đáp thông thường thì bỏ qua.",
            index.display()
        ),
        Err(error) => {
            eprintln!("Could not write built-in skills: {error:#}");
            String::new()
        }
    }
}

pub(super) fn write_if_changed(file: &Path, content: &str) -> anyhow::Result<()> {
    if std::fs::read_to_string(file).ok().as_deref() == Some(content) {
        return Ok(());
    }
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    crate::core::fs::write_atomic(file, content.as_bytes(), false)
}

pub(crate) fn builtin_skill_names() -> Vec<String> {
    let mut names: Vec<_> = BUILTIN.iter().map(|&(name, _)| name.to_owned()).collect();
    names.sort_unstable();
    names
}

pub(super) fn builtin_skill(name: &str) -> Option<&'static str> {
    BUILTIN
        .iter()
        .find_map(|&(candidate, content)| (candidate == name).then_some(content))
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_index_covers_every_auto_skill_and_no_user_started_one() {
        for name in super::AUTO {
            assert!(super::INDEX.contains(&format!("{name}/SKILL.md")), "add {name} to builtin/index.md");
        }
        assert!(!super::INDEX.contains("web-test/SKILL.md") && !super::INDEX.contains("desktop-test/SKILL.md"));
    }
}
