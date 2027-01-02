use super::*;

fn state() -> AppState {
    let root = std::env::temp_dir().join(format!("mutis-component-preview-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    AppState::new(crate::config::Config::seeded(), root.join("config.json"), root.join("chats"), None, 0)
}

#[test]
fn serves_only_the_files_a_build_produces() {
    let names: Vec<&str> = SERVED.iter().map(|(name, _)| *name).collect();
    assert_eq!(names, ["index.html", "entry.js", "entry.css"]);
    assert!(!names.contains(&"entry.tsx"));
}

#[test]
fn tail_keeps_the_end_of_long_output() {
    let long = format!("{}END", "x".repeat(5000));
    let text = tail(long.as_bytes());
    assert!(text.ends_with("END"));
    assert!(text.chars().count() <= 2003);
}

#[test]
fn prune_keeps_only_the_newest_builds() {
    let root = std::env::temp_dir().join(format!("mutis-builds-{}", uuid::Uuid::new_v4()));
    for index in 0..KEPT_BUILDS + 3 {
        std::fs::create_dir_all(root.join(index.to_string())).unwrap();
        std::thread::sleep(Duration::from_millis(15));
    }
    prune(&root);
    let left: Vec<_> = std::fs::read_dir(&root).unwrap().flatten().collect();
    assert_eq!(left.len(), KEPT_BUILDS);
    assert!(!root.join("0").exists() && root.join(format!("{}", KEPT_BUILDS + 2)).exists());
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn build_rejects_a_missing_folder_and_an_empty_entry() {
    let state = state();
    let missing = build(State(state.clone()), Json(BuildRequest { folder: "Z:/does/not/exist".into(), entry: "x".into(), root: None })).await;
    assert_eq!(missing.unwrap_err().status, StatusCode::BAD_REQUEST);
    let empty = build(State(state), Json(BuildRequest { folder: std::env::temp_dir().to_string_lossy().into(), entry: "  ".into(), root: None })).await;
    assert_eq!(empty.unwrap_err().status, StatusCode::BAD_REQUEST);
}

fn project(dir: &Path) {
    std::fs::create_dir_all(dir.join("node_modules")).unwrap();
    std::fs::write(dir.join("package.json"), "{}").unwrap();
}

#[test]
fn project_root_finds_the_only_project_below_the_chat_folder() {
    let root = std::env::temp_dir().join(format!("mutis-cp-root-{}", uuid::Uuid::new_v4()));
    project(&root.join("apps/web"));
    std::fs::create_dir_all(root.join("docs")).unwrap();
    let folder = project_folder(root.to_str().unwrap()).unwrap();
    assert_eq!(project_root(&folder, None).unwrap(), folder.join("apps/web"));
    // A named root wins, and cannot leave the chat folder.
    project(&root.join("apps/admin"));
    assert_eq!(project_root(&folder, Some("apps/admin")).unwrap(), folder.join("apps/admin"));
    assert_eq!(project_root(&folder, None).unwrap_err().status, StatusCode::BAD_REQUEST);
    assert_eq!(project_root(&folder, Some("..")).unwrap_err().status, StatusCode::BAD_REQUEST);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn project_root_uses_the_chat_folder_when_it_is_the_project_or_none_is_found() {
    let root = std::env::temp_dir().join(format!("mutis-cp-self-{}", uuid::Uuid::new_v4()));
    project(&root);
    let folder = project_folder(root.to_str().unwrap()).unwrap();
    assert_eq!(project_root(&folder, None).unwrap(), folder);
    let empty = std::env::temp_dir().join(format!("mutis-cp-none-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&empty).unwrap();
    let empty = project_folder(empty.to_str().unwrap()).unwrap();
    assert_eq!(project_root(&empty, None).unwrap(), empty);
    let _ = std::fs::remove_dir_all(root);
    let _ = std::fs::remove_dir_all(empty);
}

#[tokio::test]
async fn the_saved_key_ignores_slash_style_and_case() {
    let state = state();
    let folder = std::env::temp_dir();
    let a = saved_path(&state, &folder, "C:\\Repo\\src\\Page.tsx").unwrap();
    let b = saved_path(&state, &folder, "c:/repo/src/page.tsx").unwrap();
    assert_eq!(a, b);
    assert_ne!(a, saved_path(&state, &folder, "c:/repo/src/other.tsx").unwrap());
    assert_eq!(saved_path(&state, &folder, "  ").unwrap_err().status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_saved_entry_is_found_by_file_and_a_missing_one_is_404() {
    let state = state();
    let folder = std::env::temp_dir().to_string_lossy().into_owned();
    // No saved entry and no such source file: nothing to render.
    let missing = build_saved(State(state.clone()), Json(FileRequest { folder: folder.clone(), file: "src/a.tsx".into() })).await;
    assert_eq!(missing.unwrap_err().status, StatusCode::NOT_FOUND);
    let request = SaveRequest { folder: folder.clone(), file: "src/a.tsx".into(), entry: "export {}".into(), root: Some("web".into()) };
    let _ = save_entry(State(state.clone()), Json(request)).await.unwrap();
    let path = saved_path(&state, &project_folder(&folder).unwrap(), "SRC\\a.tsx").unwrap();
    let saved: Saved = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!((saved.entry.as_str(), saved.root.as_deref()), ("export {}", Some("web")));
    let empty = SaveRequest { folder, file: "src/a.tsx".into(), entry: " ".into(), root: None };
    assert_eq!(save_entry(State(state), Json(empty)).await.unwrap_err().status, StatusCode::BAD_REQUEST);
}

#[test]
fn find_entry_takes_the_first_complete_block_and_its_root() {
    let reply = "Đây:\n```mutis-preview apps/web\n// preview-for: a.tsx\nrender();\n```\nxong";
    assert_eq!(author::find_entry(reply), Some(("apps/web".into(), "// preview-for: a.tsx\nrender();".into())));
    assert_eq!(author::find_entry("```mutis-preview\nx\n```").unwrap().0, "");
    // A longer fence inside the entry does not close it; other blocks, empty or unclosed blocks give nothing.
    assert_eq!(author::find_entry("```mutis-preview\na\n````\nb\n```").unwrap().1, "a\n````\nb");
    for reply in ["```tsx\nx\n```", "```mutis-preview\n\n```", "```mutis-preview\nx", "```mutis-previews\nx\n```", "không có gì"] {
        assert_eq!(author::find_entry(reply), None, "{reply}");
    }
}

/// Needs Node and the network (installs esbuild once).
#[tokio::test]
#[ignore]
async fn a_component_file_renders_without_an_entry() {
    let state = state();
    let project = std::env::temp_dir().join(format!("mutis-cp-auto-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(project.join("src/components")).unwrap();
    std::fs::create_dir_all(project.join("node_modules")).unwrap();
    std::fs::write(project.join("package.json"), "{}").unwrap();
    let file = project.join("src/components/hello.tsx");
    std::fs::write(&file, "export function Hello() { return <p>xin chào</p>; }").unwrap();
    let request = FileRequest { folder: project.to_string_lossy().into(), file: file.to_string_lossy().into() };
    // react is not installed in this stand-in project, so the build fails on it: the error must name the import.
    let error = build_saved(State(state), Json(request)).await.unwrap_err();
    assert_eq!(error.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(error.message.contains("react"), "{}", error.message);
    let _ = std::fs::remove_dir_all(project);
}

/// Needs Node and the network (installs esbuild once): run with `cargo test component_preview -- --ignored`.
#[tokio::test]
#[ignore]
async fn builds_a_project_page_with_an_alias_and_serves_it() {
    let state = state();
    let project = std::env::temp_dir().join(format!("mutis-cp-project-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::write(project.join("tsconfig.json"), "{\n // comment\n \"compilerOptions\": { \"paths\": { \"@/*\": [\"./src/*\"], }, },\n \"include\": [\"**/*.ts\"]\n}").unwrap();
    std::fs::write(project.join("src/label.ts"), "export const label = 'hóa đơn';").unwrap();
    // Server-only code that requires a Node built-in must not break the browser bundle.
    std::fs::write(project.join("src/server.js"), "module.exports = typeof window === 'undefined' ? require('fs') : null;").unwrap();
    let entry = "import { label } from '@/label';\nimport '@/server';\ndocument.getElementById('root')!.textContent = label;";
    let Json(built) = build(State(state.clone()), Json(BuildRequest { folder: project.to_string_lossy().into(), entry: entry.into(), root: None })).await.unwrap();
    let id = built["id"].as_str().unwrap().to_owned();
    let url = built["url"].as_str().unwrap();
    let base = url.strip_suffix(&format!("/{id}/index.html")).unwrap();
    for file in ["index.html", "entry.js", "entry.css"] {
        let response = reqwest::get(format!("{base}/{id}/{file}")).await.unwrap();
        assert_eq!(response.status().as_u16(), 200);
        assert!(response.headers()["content-security-policy"].to_str().unwrap().starts_with("sandbox"));
    }
    // Neither the source entry nor the app's API exists on the preview port.
    for path in [format!("/{id}/entry.tsx"), "/api/config".to_owned()] {
        assert_eq!(reqwest::get(format!("{base}{path}")).await.unwrap().status().as_u16(), 404, "{path}");
    }
    let _ = std::fs::remove_dir_all(project);
}

#[tokio::test]
async fn a_file_outside_the_chat_folder_is_never_read() {
    let base = std::env::temp_dir().join(format!("mutis-cp-outside-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(base.join("chat")).unwrap();
    std::fs::write(base.join("secret.tsx"), "export const secret = 1;").unwrap();
    let folder = base.join("chat").to_string_lossy().into_owned();
    for file in [base.join("secret.tsx").to_string_lossy().into_owned(), "../secret.tsx".to_owned()] {
        let built = build_saved(State(state()), Json(FileRequest { folder: folder.clone(), file: file.clone() })).await;
        assert_eq!(built.unwrap_err().status, StatusCode::FORBIDDEN, "{file}");
        let request = serde_json::from_value(json!({ "folder": folder, "file": file })).unwrap();
        let authored = author(State(state()), Json(request)).await;
        assert_eq!(authored.unwrap_err().status, StatusCode::FORBIDDEN, "{file}");
    }
    let _ = std::fs::remove_dir_all(base);
}

#[tokio::test]
async fn a_relative_preview_for_path_is_found_by_the_full_path() {
    let state = state();
    let chat = std::env::temp_dir().join(format!("mutis-cp-relative-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(chat.join("web/src")).unwrap();
    std::fs::write(chat.join("web/src/a.tsx"), "").unwrap();
    let folder = project_folder(chat.to_str().unwrap()).unwrap();
    // Relative to the chat folder, and relative to the project named by `root`.
    for (file, root) in [("./web/src/a.tsx", None), ("src/a.tsx", Some("web"))] {
        let request = SaveRequest { folder: folder.to_string_lossy().into(), file: file.into(), entry: file.into(), root: root.map(str::to_owned) };
        let _ = save_entry(State(state.clone()), Json(request)).await.unwrap();
        let full = folder.join("web").join("src").join("a.tsx");
        let path = saved_path(&state, &folder, full.to_str().unwrap()).unwrap();
        let saved: Saved = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(saved.entry, file);
    }
    let _ = std::fs::remove_dir_all(chat);
}

/// Needs Node and the network (installs esbuild once).
#[tokio::test]
#[ignore]
async fn the_project_postcss_config_processes_imported_css() {
    let state = state();
    let project = std::env::temp_dir().join(format!("mutis-cp-postcss-{}", uuid::Uuid::new_v4()));
    for (file, content) in [
        // A stand-in postcss: it runs the configured plugins over the text, which is all the bundler relies on.
        ("node_modules/postcss/index.js", "module.exports = plugins => ({ process: async css => ({ css: plugins.reduce((text, plugin) => plugin.run(text), css) }) });"),
        ("node_modules/paint/index.js", "module.exports = options => ({ run: text => text.replace('__color__', options.color) });"),
        ("postcss.config.mjs", "export default { plugins: { paint: { color: 'rebeccapurple' } } };"),
        ("src/a.css", "body { color: __color__ }"),
        ("src/a.module.css", ".box { background: __color__ }"),
    ] {
        let path = project.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
    let entry = format!("import '{0}/src/a.css';\nimport s from '{0}/src/a.module.css';\nconsole.log(s.box);", project.to_string_lossy().replace('\\', "/"));
    let Json(built) = build(State(state), Json(BuildRequest { folder: project.to_string_lossy().into(), entry, root: None })).await.unwrap();
    let base = built["url"].as_str().unwrap().trim_end_matches("index.html").to_owned();
    let css = reqwest::get(format!("{base}entry.css")).await.unwrap().text().await.unwrap();
    assert_eq!(css.matches("rebeccapurple").count(), 2, "{css}");
    let _ = std::fs::remove_dir_all(project);
}


#[test]
fn fix_prompt_includes_file_and_truncates_long_errors() {
    let long_err = "E".repeat(6_000);
    let msg = author::fix_prompt("src/App.tsx", &long_err);
    assert!(msg.contains("src/App.tsx"));
    assert!(msg.contains("// preview-for: src/App.tsx"));
    assert!(msg.len() < 4_500);
}


#[tokio::test]
async fn get_and_delete_entry_roundtrip() {
    let state = state();
    let folder = std::env::temp_dir().to_string_lossy().into_owned();
    let file = "src/roundtrip.tsx".to_owned();

    let Json(before) = get_entry(State(state.clone()), Json(FileRequest { folder: folder.clone(), file: file.clone() })).await.unwrap();
    assert_eq!(before["exists"], false);

    let _ = save_entry(
        State(state.clone()),
        Json(SaveRequest { folder: folder.clone(), file: file.clone(), entry: "export const x = 1;".into(), root: Some("web".into()) }),
    )
    .await
    .unwrap();

    let Json(after_save) = get_entry(State(state.clone()), Json(FileRequest { folder: folder.clone(), file: file.clone() })).await.unwrap();
    assert_eq!(after_save["exists"], true);
    assert_eq!(after_save["entry"], "export const x = 1;");
    assert_eq!(after_save["root"], "web");

    let Json(deleted) = delete_entry(State(state.clone()), Json(FileRequest { folder: folder.clone(), file: file.clone() })).await.unwrap();
    assert_eq!(deleted["deleted"], true);

    let Json(after_delete) = get_entry(State(state.clone()), Json(FileRequest { folder: folder.clone(), file: file.clone() })).await.unwrap();
    assert_eq!(after_delete["exists"], false);

    let Json(deleted_again) = delete_entry(State(state), Json(FileRequest { folder, file })).await.unwrap();
    assert_eq!(deleted_again["deleted"], false);
}


#[test]
fn resolve_build_root_picks_project_containing_file_in_monorepo() {
    let root = std::env::temp_dir().join(format!("mutis-cp-mono-{}", uuid::Uuid::new_v4()));
    project(&root.join("desktop"));
    project(&root.join("web"));
    let file_path = root.join("web/src/components/card.tsx");
    std::fs::create_dir_all(file_path.parent().unwrap()).unwrap();
    std::fs::write(&file_path, "export function Card() { return null; }").unwrap();

    let folder = project_folder(root.to_str().unwrap()).unwrap();
    let file = source_file(&folder, "web/src/components/card.tsx").unwrap();

    assert_eq!(resolve_build_root(&folder, None, &Source::File(&file)).unwrap(), folder.join("web"));
    assert_eq!(project_rel_for_file(&folder, &file).as_deref(), Some("web"));
    // Without a file or explicit root, multiple projects still require naming one.
    assert_eq!(resolve_build_root(&folder, None, &Source::Entry("x")).unwrap_err().status, StatusCode::BAD_REQUEST);
    // An explicit root still overrides.
    assert_eq!(resolve_build_root(&folder, Some("desktop"), &Source::File(&file)).unwrap(), folder.join("desktop"));
    let _ = std::fs::remove_dir_all(root);
}


#[test]
fn tail_strips_ansi_escape_sequences() {
    let raw = b"\x1b[1m\x1b[33mwarn\x1b[39m\x1b[22m - sample message\n";
    assert_eq!(tail(raw), "warn - sample message");
}


#[test]
fn find_entry_falls_back_to_tsx_block_when_it_looks_like_preview_entry() {
    let with_marker = "Đây là mã:\n```tsx\n// preview-for: src/card.tsx\nexport const ok = true;\n```";
    assert_eq!(
        author::find_entry(with_marker),
        Some(("".into(), "// preview-for: src/card.tsx\nexport const ok = true;".into()))
    );
    let with_root = "```tsx\nimport { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')!).render(<App />);\n```";
    assert!(author::find_entry(with_root).is_some());
    // Explicit mutis-preview always wins over an earlier tsx block.
    let both = "```tsx\n// preview-for: wrong.tsx\n```\n```mutis-preview web\n// preview-for: right.tsx\n```";
    assert_eq!(author::find_entry(both), Some(("web".into(), "// preview-for: right.tsx".into())));
    // Plain tsx snippet without preview markers is still rejected.
    assert_eq!(author::find_entry("```tsx\nconst x = 1;\n```"), None);
    let retry_msg = author::format_fix_prompt("src/card.tsx");
    assert!(retry_msg.contains("mutis-preview"));
    assert!(retry_msg.contains("// preview-for: src/card.tsx"));
}
