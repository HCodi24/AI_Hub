use super::catalog::CATALOG;
use super::*;

#[tokio::test]
async fn first_request_rules_say_whether_the_index_is_current() {
    let rules = crate::core::rule::first_request_rules(true, false);
    assert!(rules.contains("may be out of date"));
    assert!(crate::core::rule::first_request_rules(true, true).contains("just synced"));
    assert!(crate::core::rule::first_request_rules(false, false).contains("could not"));
}

#[test]
fn first_request_rules_keep_the_ai_inside_the_project_folder() {
    for indexed in [true, false] {
        assert!(crate::core::rule::first_request_rules(indexed, indexed).contains(crate::core::rule::stay_in_folder::RULE));
    }
    assert!(!crate::core::rule::worker_defaults().contains(crate::core::rule::stay_in_folder::RULE));
}

#[tokio::test]
async fn prepare_never_fails_for_a_missing_folder() {
    let out = prepare(std::path::Path::new("Z:/does/not/exist")).await;
    assert!(!out.indexed && out.notes.is_empty());
}

#[test]
fn catalog_actions_are_fixed_and_resolvable() {
    let (definition, install) = action("codegraph", "install").expect("catalog install action");
    assert_eq!(definition.executable, "codegraph");
    assert_eq!(install.args, ["i", "-g", "@colbymchenry/codegraph"]);
    assert_eq!(install.label, "Cài đặt");
    assert!(action("codegraph", "arbitrary-command").is_none());
}

#[test]
fn the_docker_card_only_offers_fixed_desktop_commands() {
    let (definition, start) = action("docker", "start").expect("docker start");
    assert_eq!((definition.executable, start.args), ("docker", ["desktop", "start"].as_slice()));
    assert_eq!(action("docker", "stop").unwrap().1.args, ["desktop", "stop"]);
    assert!(action("docker", "run").is_none() && action("docker", "install").is_none());
}

#[tokio::test]
async fn only_the_codegraph_card_reports_codegraph_state() {
    let folder = std::env::temp_dir().to_string_lossy().into_owned();
    for card in status(Some(&folder)).await.into_iter().filter(|card| card.id != "codegraph") {
        assert!(!card.codex && !card.claude && card.folder_indexed.is_none(), "{}", card.id);
    }
}

#[test]
fn catalog_strings_do_not_contain_mojibake() {
    for definition in CATALOG {
        assert!(!definition.name.contains('\u{00c3}'));
        assert!(!definition.description.contains('\u{00c3}'));
        for action in definition.actions {
            assert!(!action.label.contains('\u{00c3}'));
        }
    }
}

#[test]
fn the_docsift_card_follows_the_app_mcp_entry() {
    let missing = super::status::docsift_card_from_parts(None, false, None, None);
    assert!(!missing.installed && missing.enabled.is_none());
    assert_eq!(missing.homepage, super::docsift::HOMEPAGE);
    assert!(missing.actions.iter().any(|a| a.id == "install"));
    assert!(missing.actions.iter().any(|a| a.id == "upgrade"));

    let mut server = crate::config::McpServerConfig {
        name: "docsift".into(),
        command: "C:/MutiS/tools/docsift/docsift.exe".into(),
        args: vec![],
        env: Default::default(),
        enabled: false,
    };
    let off = super::status::docsift_card_from_parts(
        Some(&server),
        true,
        Some("0.1.3".into()),
        Some("0.1.4".into()),
    );
    assert!(off.installed && off.enabled == Some(false) && !off.codex);
    assert_eq!(off.version.as_deref(), Some("0.1.3"));
    assert_eq!(off.update_version.as_deref(), Some("0.1.4"));

    server.enabled = true;
    let on = super::status::docsift_card_from_parts(Some(&server), true, Some("0.1.3".into()), None);
    assert!(on.claude && on.codex && on.update_version.is_none());

    let broken = super::status::docsift_card_from_parts(Some(&server), false, None, None);
    assert!(!broken.installed && broken.enabled.is_none());
}
