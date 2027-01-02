use super::local_host::enforce_local_host;
use super::memory;
use crate::app::AppState;
use axum::{
    extract::DefaultBodyLimit,
    middleware,
    routing::{get, post, put},
    Router,
};

pub fn router(state: AppState) -> Router {
    let port = state.port;
    let router = Router::new()
        // Static UI routes.
        .route("/app", get(crate::api::static_ui::web_index))
        .route("/app/", get(crate::api::static_ui::web_index))
        .route("/app/{*path}", get(crate::api::static_ui::web_asset))
        .route("/", get(crate::api::static_ui::index))
        // Development routes.
        .route(
            "/api/preview-proxy/open/{port}",
            get(crate::api::preview_proxy::open),
        )
        .route("/api/webtest/frame", get(crate::api::webtest::frame))
        .route("/api/dev/status", get(crate::api::dev::dev_status))
        .route("/api/system/memory", get(crate::api::system::memory))
        .route("/api/cad/solidcraft/open", post(crate::api::cad::open_solidcraft))
        .route("/api/cad/soma/open", post(crate::api::cad::open_soma))
        .route("/api/window/snap-layouts", post(crate::api::cad::show_snap_layouts))
        .route("/api/apps", get(crate::api::cad::list_apps))
        .route("/api/cad/dimensions", post(crate::api::cad::dimensions::check).layer(DefaultBodyLimit::max(128 * 1024)))
        .route("/api/cad/session", post(crate::api::cad::session::handle).layer(DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/api/cad/selection", get(crate::api::cad::selection))
        .route("/api/dev/repo", get(crate::api::dev::dev_repo_info))
        .route("/api/dev/git/diff", get(crate::api::dev::dev_git_diff))
        .route(
            "/api/dev/git/checkpoint",
            post(crate::api::dev::dev_git_checkpoint),
        )
        .route("/api/dev/git/reset", post(crate::api::dev::dev_git_reset))
        .route("/api/dev/git/commit", post(crate::api::dev::dev_git_commit))
        .route("/api/dev/test", post(crate::api::dev::dev_test))
        .route("/api/dev/release", post(crate::api::dev::dev_release))
        .route("/api/dev/desktop-build", post(crate::api::dev::dev_desktop_build))
        .route(
            "/api/dev/settings",
            get(crate::api::dev::dev_settings).put(crate::api::dev::put_dev_settings),
        )
        .route("/api/dev/events", get(crate::api::dev::dev_events))
        .route("/api/dev/rebuild", post(crate::api::dev::dev_rebuild))
        .route("/api/dev/web-build", post(crate::api::dev::dev_web_build))
        .route(
            "/api/dev/preview-server",
            get(crate::api::dev::dev_preview_status).post(crate::api::dev::dev_preview_action),
        )
        .route("/api/terminal", get(crate::api::terminal::terminal))
        // Plugin & Skill: add-ons loaded by Claude Code and Codex.
        .route(
            "/api/addons",
            get(crate::api::addons::overview).post(crate::api::addons::change),
        )
        .route("/api/addons/codex", get(crate::api::addons::codex_plugins))
        .route("/api/addons/antigravity", get(crate::api::addons::antigravity_plugins))
        .route(
            "/api/addons/link/inspect",
            post(crate::api::addons::inspect_link),
        )
        .route(
            "/api/addons/link/install",
            post(crate::api::addons::install_link),
        )
        .route(
            "/api/addons/link/install-skill",
            post(crate::api::addons::install_link_skill),
        )
        // Configuration routes.
        .route(
            "/api/config",
            get(crate::api::config::get_config).put(crate::api::config::put_config),
        )
        .route("/api/memory", get(memory::list))
        .route("/api/memory/projects", get(memory::projects))
        .route("/api/memory/recall", get(memory::recall))
        .route(
            "/api/memory/{scope}",
            get(memory::get).put(memory::put).delete(memory::delete),
        )
        .route("/api/memory/{scope}/archive", post(memory::archive))
        .route("/api/memory/{scope}/restore", post(memory::restore))
        // MutiS routes.
        .route(
            "/api/mutis",
            get(crate::api::mutis::get_mutis).put(crate::api::mutis::put_mutis),
        )
        .route(
            "/api/mutis/roles/resolve",
            get(crate::api::mutis::resolve_mutis_roles),
        )
        .route("/api/mutis/stats", get(crate::api::mutis::mutis_stats))
        .route(
            "/api/mutis/diagnose",
            post(crate::api::mutis::mutis_diagnose),
        )
        .route(
            "/api/mutis/apply",
            post(crate::api::mutis::mutis_setting_change),
        )
        .route(
            "/api/mutis/setting-change",
            post(crate::api::mutis::mutis_setting_change),
        )
        .route(
            "/api/mutis/diagnoses",
            get(crate::api::mutis::mutis_diagnoses),
        )
        .route(
            "/api/mutis/events",
            get(crate::api::mutis::mutis_events).post(crate::api::mutis::record_mutis_event),
        )
        // Provider management and discovery routes.
        .route(
            "/api/providers/{id}/limits",
            get(crate::api::providers::provider_limits),
        )
        .route(
            "/api/providers",
            post(crate::api::providers::create_provider),
        )
        .route(
            "/api/providers/{id}",
            put(crate::api::providers::update_provider)
                .delete(crate::api::providers::remove_provider),
        )
        .route(
            "/api/providers/{id}/models",
            get(crate::api::providers::provider_models),
        )
        .route(
            "/api/providers/{id}/test",
            post(crate::api::providers::test_provider),
        )
        .route(
            "/api/providers/{id}/antigravity/action",
            post(crate::api::providers::antigravity_action),
        )
        .route(
            "/api/providers/{id}/login/start",
            post(crate::api::providers::login_provider_start),
        )
        .route(
            "/api/providers/{id}/login/code",
            post(crate::api::providers::login_provider_code),
        )
        .route(
            "/api/providers/{id}/login/cancel",
            post(crate::api::providers::login_provider_cancel),
        )
        .route(
            "/api/cli-discover/{name}",
            get(crate::api::providers::discover_cli),
        )
        // Chat and saved conversation routes.
        // The client sends the whole conversation each turn; a long MutiS chat passes axum's 2 MB default.
        .route("/api/chat", post(crate::api::chat::chat_handler).layer(DefaultBodyLimit::max(64 * 1024 * 1024)))
        .route(
            "/api/attachments",
            post(crate::api::attachments::upload).layer(DefaultBodyLimit::max(crate::api::attachments::UPLOAD_BODY_LIMIT)),
        )
        .route("/api/pdf-upload", post(crate::api::attachments::upload_pdf).layer(DefaultBodyLimit::disable()))
        .route("/api/doc-upload", post(crate::api::attachments::upload_document).layer(DefaultBodyLimit::disable()))
        .route(
            "/api/attachments/{chat}/{file}",
            get(crate::api::attachments::serve),
        )
        .route(
            "/api/chat/{chat_id}/stop",
            post(crate::api::chat::stop_chat),
        )
        .route("/api/approvals/{id}", post(crate::api::chat::answer_approval))
        .route(
            "/api/chats/{chat_id}/compact",
            post(crate::api::chat::compact_chat),
        )
        .route("/api/chats/{chat_id}/undo", post(crate::api::chat::undo_changes))
        .route("/api/folder-tree", get(crate::api::folder::list_dir))
        .route("/api/folder-file", get(crate::api::folder::read_file))
        .route("/api/folder-image", get(crate::api::folder::read_image))
        .route("/api/folder-model", get(crate::api::folder::read_model))
        .route("/api/cad/mscad/pack", post(crate::api::cad::mscad::pack).layer(DefaultBodyLimit::max(128 * 1024 * 1024)))
        .route("/api/cad/mscad/open", post(crate::api::cad::mscad::open).layer(DefaultBodyLimit::max(64 * 1024 * 1024)))
        .route("/api/cad/sketch/solve", post(crate::api::cad::solve_sketch).layer(DefaultBodyLimit::max(1024*1024)))
        .route("/api/cad/export-step", post(crate::api::cad::step_export::export).layer(DefaultBodyLimit::max(256 * 1024 * 1024)))
        .route("/api/cad/drawing", post(crate::api::cad::drawing::draw).layer(DefaultBodyLimit::max(128 * 1024 * 1024)))
        .route("/api/cad/drawing/pdf", post(crate::api::cad::drawing::pdf).layer(DefaultBodyLimit::max(32 * 1024 * 1024)))
        .route("/api/cad/drawing/dxf", post(crate::api::cad::drawing::dxf).layer(DefaultBodyLimit::max(96 * 1024 * 1024)))
        .route("/api/cad/assembly", post(crate::api::cad::project_build::inspect).layer(DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/api/cad/group-travel", post(crate::api::cad::project_build::group_travel).layer(DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/api/cad/collisions", post(crate::api::cad::project_build::collisions).layer(DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/api/cad/compare-views", post(crate::api::cad::project_build::compare_views).layer(DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/api/cad/build-project", post(crate::api::cad::project_build::build).layer(DefaultBodyLimit::max(16 * 1024 * 1024)))
        .route("/api/cad/build-plan", post(crate::api::cad::build_plan::plan).layer(DefaultBodyLimit::max(64 * 1024)))
        .route("/api/cad/preview-step", post(crate::api::cad::native_step::preview_step))
        .route("/api/cad/primitive", post(crate::api::cad::native_step::create))
        .route("/api/cad/overlap", post(crate::api::cad::native_step::overlap).layer(DefaultBodyLimit::max(5 * 1024 * 1024)))
        .route("/api/step-engine", get(crate::api::cad::native_step::available)
            .post(crate::api::cad::native_step::parse)
            .layer(DefaultBodyLimit::max(500 * 1024 * 1024)))
        .route("/api/component-preview", post(crate::api::component_preview::build))
        .route("/api/component-preview/entry", axum::routing::put(crate::api::component_preview::save_entry))
        .route("/api/component-preview/entry/get", post(crate::api::component_preview::get_entry))
        .route("/api/component-preview/entry/delete", post(crate::api::component_preview::delete_entry))
        .route("/api/component-preview/file", post(crate::api::component_preview::build_saved))
        .route("/api/component-preview/author", post(crate::api::component_preview::author))
        .route(
            "/api/folder/git-branch",
            get(crate::api::folder::git_branch).post(crate::api::folder::switch_git_branch),
        )
        .route(
            "/api/folder/git-branch/fetch",
            post(crate::api::folder::fetch_git_branch),
        )
        .route(
            "/api/folder/git-branch/pull",
            post(crate::api::folder::pull_git_branch),
        )
        .route(
            "/api/folder/git-branch/merge/continue",
            post(crate::api::folder::continue_git_merge),
        )
        .route(
            "/api/folder/git-branch/push",
            post(crate::api::folder::push_git_branch),
        )
        .route(
            "/api/folder/git-commit/status",
            get(crate::api::folder::git_commit_status),
        )
        .route(
            "/api/folder/git-commit/diff",
            get(crate::api::folder::git_commit_diff),
        )
        .route(
            "/api/folder/git-commit/history",
            get(crate::api::folder::git_commit_history),
        )
        .route(
            "/api/folder/git-commit/commit-files",
            get(crate::api::folder::git_commit_files),
        )
        .route(
            "/api/folder/git-commit",
            post(crate::api::folder::git_commit),
        )
        .route(
            "/api/demo",
            get(crate::api::demo::list).delete(crate::api::demo::delete),
        )
        .route("/api/pick-pdf", post(crate::api::attachments::pick_pdf))
        .route("/api/pick-doc", post(crate::api::attachments::pick_document))
        .route("/api/pick-folder", post(crate::api::folder::pick_folder))
        .route("/api/pick-model", post(crate::api::folder::pick_model))
        .route("/api/pick-cad", post(crate::api::folder::pick_cad))
        .route("/api/mcp/test", post(crate::api::mcp::test))
        .route("/api/pets", get(crate::api::pets::list))
        .route("/api/pets/import", post(crate::api::pets::import))
        .route(
            "/api/pets/upload",
            post(crate::api::pets::upload).layer(DefaultBodyLimit::max(5 * 1024 * 1024)),
        )
        .route(
            "/api/pets/{name}",
            get(crate::api::pets::sprite).delete(crate::api::pets::remove),
        )
        .route("/api/chats", get(crate::api::chat::list_chats))
        .route(
            "/api/chats/{chat_id}",
            get(crate::api::chat::get_chat).delete(crate::api::chat::delete_chat),
        )
        .route(
            "/api/chats/{chat_id}/token-history",
            get(crate::api::chat::token_history),
        )
        // Codex vs Claude debate ("⚖ Tranh luận").
        .route(
            "/api/debates",
            get(crate::api::debate::list_debates).post(crate::api::debate::start_debate),
        )
        .route("/api/debates/{id}", get(crate::api::debate::get_debate))
        .route(
            "/api/debates/{id}/chat",
            post(crate::api::debate::attach_chat),
        )
        // Verification and plan diff routes.
        .route("/api/verify", post(crate::api::verify::verify_handler))
        .route(
            "/api/verify/commands",
            get(crate::api::verify::verify_commands_get)
                .put(crate::api::verify::verify_commands_put),
        )
        .route(
            "/api/plan-diff",
            post(crate::api::verify::plan_diff_handler),
        )
        .route("/api/cli-status", get(crate::api::providers::cli_status))
        .route(
            "/api/providers/{id}/claude",
            get(crate::api::providers::claude_status)
                .post(crate::api::providers::claude_action)
                .put(crate::api::providers::claude_settings),
        )
        .route(
            "/api/providers/{id}/codex",
            get(crate::api::providers::codex_status)
                .post(crate::api::providers::codex_action)
                .put(crate::api::providers::codex_settings),
        )
        // Extension catalog and actions.
        .route(
            "/api/extensions",
            get(crate::api::extensions::extension_list),
        )
        .route(
            "/api/extensions/{id}/actions/{action}",
            post(crate::api::extensions::extension_action),
        )
        .route(
            "/api/extensions/{id}/stop",
            post(crate::api::extensions::extension_stop),
        );

    #[cfg(windows)]
    let router = crate::api::desktop::mount(router);

    router
        .layer(middleware::from_fn_with_state(port, enforce_local_host))
        .with_state(state)
}
