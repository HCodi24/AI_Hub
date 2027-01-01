use super::*;
use super::actions::{live_element_matches};
use super::capture::{format_ref_id, map_control_type};
use super::win32::{exe_path_to_app_name, normalize_app_query, select_target_window};
use super::worker::SnapshotStore;
use windows::Win32::UI::Accessibility::{
    UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId,
    UIA_EditControlTypeId, UIA_HyperlinkControlTypeId, UIA_ListItemControlTypeId,
    UIA_MenuItemControlTypeId, UIA_PaneControlTypeId, UIA_RadioButtonControlTypeId,
    UIA_SliderControlTypeId, UIA_TabItemControlTypeId, UIA_TextControlTypeId,
    UIA_WindowControlTypeId, UIA_CONTROLTYPE_ID,
};

fn sample_element(ref_id: &str, role: &str, name: &str) -> Element {
    Element {
        ref_id: ref_id.to_string(),
        role: role.to_string(),
        name: name.to_string(),
        value: None,
        x: 100,
        y: 200,
        width: 80,
        height: 40,
        enabled: true,
        interactive: true,
        app: "notepad".to_string(),
        pid: 4242,
        offscreen: false,
    }
}

fn sample_window(hwnd: isize, title: &str, app: &str, foreground: bool) -> WindowInfo {
    WindowInfo {
        hwnd,
        title: title.to_string(),
        app: app.to_string(),
        pid: hwnd as u32,
        foreground,
    }
}

#[test]
fn compact_line_escapes_truncates_and_marks_state() {
    let long = "ệ".repeat(80);
    let name = format!("Lưu \"tệp\"\r\n{long}");
    let value = format!("{long}!");
    assert_eq!(
        compact_element_line(Some("e12"), "text", &name, Some(&value), false, false),
        format!(
            r#"e12 text "Lưu \"tệp\"\r\n{}…" value="{long}…" disabled static"#,
            "ệ".repeat(69)
        )
    );
    assert_eq!(
        compact_element_line(None, "edit", "Text editor", Some("hello"), true, true),
        r#"edit "Text editor" value="hello""#
    );
    assert_eq!(
        compact_element_line(Some("e3"), "button", "Lưu", Some(""), true, true),
        r#"e3 button "Lưu""#
    );
}

#[test]
fn role_mapping_identifies_interactive_and_static_controls() {
    assert_eq!(map_control_type(UIA_ButtonControlTypeId), ("button", true));
    assert_eq!(map_control_type(UIA_EditControlTypeId), ("edit", true));
    assert_eq!(
        map_control_type(UIA_CheckBoxControlTypeId),
        ("checkbox", true)
    );
    assert_eq!(
        map_control_type(UIA_RadioButtonControlTypeId),
        ("radio", true)
    );
    assert_eq!(
        map_control_type(UIA_ComboBoxControlTypeId),
        ("combobox", true)
    );
    assert_eq!(
        map_control_type(UIA_ListItemControlTypeId),
        ("list_item", true)
    );
    assert_eq!(
        map_control_type(UIA_MenuItemControlTypeId),
        ("menu_item", true)
    );
    assert_eq!(
        map_control_type(UIA_TabItemControlTypeId),
        ("tab_item", true)
    );
    assert_eq!(
        map_control_type(UIA_HyperlinkControlTypeId),
        ("hyperlink", true)
    );
    assert_eq!(map_control_type(UIA_SliderControlTypeId), ("slider", true));

    assert_eq!(map_control_type(UIA_TextControlTypeId), ("text", false));
    assert_eq!(map_control_type(UIA_PaneControlTypeId), ("pane", false));
    assert_eq!(map_control_type(UIA_WindowControlTypeId), ("window", false));
    assert_eq!(map_control_type(UIA_CONTROLTYPE_ID(99999)), ("unknown", false));
}

#[test]
fn ref_numbering_and_element_center() {
    assert_eq!(format_ref_id(1), "e1");
    assert_eq!(format_ref_id(2), "e2");
    assert_eq!(format_ref_id(400), "e400");

    let el = sample_element("e1", "button", "Save");
    assert_eq!(el.center(), (140, 220));
}

#[test]
fn snapshot_store_retains_last_five_and_evicts_oldest() {
    let mut store = SnapshotStore::new();
    for i in 1..=7 {
        store.insert(
            Snapshot {
                id: format!("snap{i}"),
                app: "notepad".to_string(),
                window_title: format!("Doc {i}"),
                elements: vec![sample_element("e1", "button", &format!("Btn {i}"))],
            },
            0,
            HashMap::new(),
        );
    }

    assert_eq!(store.entries.len(), 5);
    assert!(store.find("snap1").is_none());
    assert!(store.find("snap2").is_none());
    assert!(matches!(store.target("snap7", "e1"), Err(DesktopError::StaleRef)));

    for i in 3..=7 {
        let found = store
            .find(&format!("snap{i}"))
            .map(|(snap, _, _)| &snap.elements[0])
            .expect("recent snapshot must exist");
        assert_eq!(found.name, format!("Btn {i}"));
    }
}

#[test]
fn target_matching_handles_foreground_app_window_and_ambiguity() {
    let windows = vec![
        sample_window(1, "Untitled - Notepad", "notepad", false),
        sample_window(2, "Notes - Notepad", "notepad", true),
        sample_window(3, "AI Hub - Google Chrome", "chrome", false),
    ];

    let fg = select_target_window(&windows, &Target::Foreground).unwrap();
    assert_eq!(fg.hwnd, 2);

    // App match prefers foreground window of that app.
    let app = select_target_window(&windows, &Target::App("Notepad.EXE".into())).unwrap();
    assert_eq!(app.hwnd, 2);

    // Unique case-insensitive window title match.
    let unique = select_target_window(&windows, &Target::Window("google chrome".into())).unwrap();
    assert_eq!(unique.hwnd, 3);

    // Multiple matching window titles yield AmbiguousTarget listing both titles.
    let err = select_target_window(&windows, &Target::Window("notepad".into())).unwrap_err();
    assert_eq!(err.code(), "AMBIGUOUS_TARGET");
    let msg = err.to_string();
    assert!(msg.contains("Untitled - Notepad"));
    assert!(msg.contains("Notes - Notepad"));

    // Missing window yields NotFound.
    let missing = select_target_window(&windows, &Target::Window("Firefox".into())).unwrap_err();
    assert_eq!(missing.code(), "NOT_FOUND");
}

#[test]
fn exe_path_normalisation_and_live_element_matching() {
    assert_eq!(
        exe_path_to_app_name(r"C:\Program Files\Google\Chrome\Application\Chrome.EXE"),
        "chrome"
    );
    assert_eq!(exe_path_to_app_name("notepad.exe"), "notepad");
    assert_eq!(normalize_app_query("  Code.EXE "), "code");

    let el = sample_element("e1", "button", "Save");
    let center = el.center();
    assert!(live_element_matches(
        &el,
        "button",
        "Save",
        (102, 198, 80, 40),
        center
    ));
    assert!(!live_element_matches(
        &el,
        "button",
        "Cancel",
        (100, 200, 80, 40),
        center
    ));
    assert!(!live_element_matches(
        &el,
        "text",
        "Save",
        (100, 200, 80, 40),
        center
    ));
    assert!(!live_element_matches(
        &el,
        "button",
        "Save",
        (500, 500, 80, 40),
        center
    ));
    assert!(!live_element_matches(
        &el,
        "button",
        "Save",
        (100, 200, 0, 40),
        center
    ));
}
