use std::collections::VecDeque;
use std::ffi::c_void;

use windows::core::Interface;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Accessibility::{
    IUIAutomationElement, IUIAutomationValuePattern, UIA_AppBarControlTypeId,
    UIA_ButtonControlTypeId, UIA_CalendarControlTypeId, UIA_CheckBoxControlTypeId,
    UIA_ComboBoxControlTypeId, UIA_CustomControlTypeId, UIA_DataGridControlTypeId,
    UIA_DataItemControlTypeId, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
    UIA_GroupControlTypeId, UIA_HeaderControlTypeId, UIA_HeaderItemControlTypeId,
    UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId, UIA_ListControlTypeId,
    UIA_ListItemControlTypeId, UIA_MenuBarControlTypeId, UIA_MenuControlTypeId,
    UIA_MenuItemControlTypeId, UIA_PaneControlTypeId, UIA_ProgressBarControlTypeId,
    UIA_RadioButtonControlTypeId, UIA_ScrollBarControlTypeId, UIA_SemanticZoomControlTypeId,
    UIA_SeparatorControlTypeId, UIA_SliderControlTypeId, UIA_SpinnerControlTypeId,
    UIA_SplitButtonControlTypeId, UIA_StatusBarControlTypeId, UIA_TabControlTypeId,
    UIA_TabItemControlTypeId, UIA_TableControlTypeId, UIA_TextControlTypeId,
    UIA_ThumbControlTypeId, UIA_TitleBarControlTypeId, UIA_ToolBarControlTypeId,
    UIA_ToolTipControlTypeId, UIA_TreeControlTypeId, UIA_TreeItemControlTypeId,
    UIA_ValuePatternId, UIA_WindowControlTypeId, UIA_CONTROLTYPE_ID,
};

use super::super::scope;
use super::actions::map_com_error;
use super::win32::process_app_name;
use super::worker::{ElementHandles, UiaWorkerContext};
use super::{compact_element_line, Element};
use crate::features::desktop::{stop_requested, DesktopError, DesktopResult};

const MIN_VISITED_BUDGET: usize = 2000;
const VISITED_MULTIPLIER: usize = 10;

#[allow(clippy::too_many_arguments)]
pub(super) fn capture_window_elements(
    ctx: &UiaWorkerContext,
    hwnd_raw: isize,
    app: &str,
    fallback_pid: u32,
    interactive_only: bool,
    max_elements: usize,
    include_offscreen: bool,
    handles: &mut ElementHandles,
) -> DesktopResult<Vec<Element>> {
    if max_elements == 0 {
        return Ok(Vec::new());
    }

    let hwnd = HWND(hwnd_raw as *mut c_void);
    let root = unsafe {
        ctx.automation
            .ElementFromHandleBuildCache(hwnd, &ctx.tree_cache_request)
    }
    .map_err(map_com_error)?;

    let visit_budget = max_elements
        .saturating_mul(VISITED_MULTIPLIER)
        .max(MIN_VISITED_BUDGET);
    let mut elements = Vec::with_capacity(max_elements.min(512));
    let mut queue: VecDeque<(IUIAutomationElement, bool)> = VecDeque::new();
    queue.push_back((root, true));
    let mut visited = 0usize;

    while elements.len() < max_elements && visited < visit_budget {
        if stop_requested() {
            return Err(DesktopError::Stopped);
        }
        let Some((elem, has_cached_children)) = queue.pop_front() else {
            break;
        };
        visited += 1;

        let is_offscreen = unsafe { elem.CachedIsOffscreen() }
            .map(|b| b.as_bool())
            .unwrap_or(false);

        if !is_offscreen || include_offscreen {
            if let Ok(rect) = unsafe { elem.CachedBoundingRectangle() } {
                let width = rect.right - rect.left;
                let height = rect.bottom - rect.top;
                if width > 0 && height > 0 {
                    let control_type =
                        unsafe { elem.CachedControlType() }.unwrap_or(UIA_CustomControlTypeId);
                    let (role, interactive) = map_control_type(control_type);

                    if !interactive_only || interactive {
                        let name = unsafe { elem.CachedName() }
                            .map(|b| b.to_string())
                            .unwrap_or_default();
                        let enabled = unsafe { elem.CachedIsEnabled() }
                            .map(|b| b.as_bool())
                            .unwrap_or(true);
                        let pid = unsafe { elem.CachedProcessId() }
                            .ok()
                            .filter(|&p| p > 0)
                            .map(|p| p as u32)
                            .unwrap_or(fallback_pid);
                        let value = read_cached_value(&elem);
                        let ref_id = format_ref_id(elements.len() + 1);
                        handles.insert(ref_id.clone(), elem.clone());

                        elements.push(Element {
                            ref_id,
                            role: role.to_string(),
                            name,
                            value,
                            x: rect.left,
                            y: rect.top,
                            width,
                            height,
                            enabled,
                            interactive,
                            app: app.to_string(),
                            pid,
                            offscreen: is_offscreen,
                        });
                    }
                }
            }
        }

        if elements.len() >= max_elements
            || visited >= visit_budget
            || (is_offscreen && !include_offscreen)
        {
            continue;
        }

        let children_res = if has_cached_children {
            unsafe { elem.GetCachedChildren() }
        } else {
            unsafe { elem.BuildUpdatedCache(&ctx.tree_cache_request) }
                .and_then(|updated| unsafe { updated.GetCachedChildren() })
        };

        if let Ok(children) = children_res {
            let count = unsafe { children.Length() }.unwrap_or(0).max(0);
            for idx in 0..count {
                if let Ok(child) = unsafe { children.GetElement(idx) } {
                    queue.push_back((child, false));
                }
            }
        }
    }

    Ok(elements)
}

pub(super) fn focused_line(ctx: &UiaWorkerContext, foreground_pid: u32) -> Option<String> {
    let element = unsafe { ctx.automation.GetFocusedElement() }.ok()?;
    let pid = unsafe { element.CurrentProcessId() }.ok()? as u32;
    if pid != foreground_pid {
        scope::check(&process_app_name(pid).ok()?).ok()?;
    }
    let control_type = unsafe { element.CurrentControlType() }.ok()?;
    let (role, interactive) = map_control_type(control_type);
    let name = unsafe { element.CurrentName() }.ok()?.to_string();
    let enabled = unsafe { element.CurrentIsEnabled() }.ok()?.as_bool();
    let value = if unsafe { element.CurrentIsPassword() }.ok()?.as_bool() {
        None
    } else {
        unsafe { element.GetCurrentPattern(UIA_ValuePatternId) }
            .ok()
            .and_then(|pattern| pattern.cast::<IUIAutomationValuePattern>().ok())
            .and_then(|pattern| unsafe { pattern.CurrentValue() }.ok())
            .map(|value| value.to_string())
    };
    Some(compact_element_line(
        None,
        role,
        &name,
        value.as_deref(),
        enabled,
        interactive,
    ))
}

fn read_cached_value(elem: &IUIAutomationElement) -> Option<String> {
    let unk = unsafe { elem.GetCachedPattern(UIA_ValuePatternId) }.ok()?;
    let pattern: IUIAutomationValuePattern = unk.cast().ok()?;
    let value = unsafe { pattern.CachedValue() }.ok()?;
    Some(value.to_string())
}

/// Formats 1-based sequential element references (`"e1"`, `"e2"`, ...).
pub(super) fn format_ref_id(index: usize) -> String {
    format!("e{index}")
}

/// Maps a Win32 UI Automation control type ID to `(role_name, is_interactive)`.
// Tên các hằng số UIA do crate `windows` định nghĩa.
#[allow(non_upper_case_globals)]
pub(super) fn map_control_type(control_type: UIA_CONTROLTYPE_ID) -> (&'static str, bool) {
    match control_type {
        UIA_ButtonControlTypeId => ("button", true),
        UIA_EditControlTypeId => ("edit", true),
        UIA_CheckBoxControlTypeId => ("checkbox", true),
        UIA_RadioButtonControlTypeId => ("radio", true),
        UIA_ComboBoxControlTypeId => ("combobox", true),
        UIA_ListItemControlTypeId => ("list_item", true),
        UIA_MenuItemControlTypeId => ("menu_item", true),
        UIA_TabItemControlTypeId => ("tab_item", true),
        UIA_HyperlinkControlTypeId => ("hyperlink", true),
        UIA_SliderControlTypeId => ("slider", true),
        UIA_SpinnerControlTypeId => ("spinner", true),
        UIA_SplitButtonControlTypeId => ("split_button", true),
        UIA_TreeItemControlTypeId => ("tree_item", true),
        UIA_DataItemControlTypeId => ("data_item", true),
        UIA_CalendarControlTypeId => ("calendar", true),
        UIA_ThumbControlTypeId => ("thumb", true),
        UIA_TextControlTypeId => ("text", false),
        UIA_ImageControlTypeId => ("image", false),
        UIA_DocumentControlTypeId => ("document", false),
        UIA_WindowControlTypeId => ("window", false),
        UIA_PaneControlTypeId => ("pane", false),
        UIA_GroupControlTypeId => ("group", false),
        UIA_ListControlTypeId => ("list", false),
        UIA_MenuControlTypeId => ("menu", false),
        UIA_MenuBarControlTypeId => ("menu_bar", false),
        UIA_ProgressBarControlTypeId => ("progress_bar", false),
        UIA_ScrollBarControlTypeId => ("scroll_bar", false),
        UIA_StatusBarControlTypeId => ("status_bar", false),
        UIA_TabControlTypeId => ("tab", false),
        UIA_ToolBarControlTypeId => ("toolbar", false),
        UIA_ToolTipControlTypeId => ("tooltip", false),
        UIA_TreeControlTypeId => ("tree", false),
        UIA_CustomControlTypeId => ("custom", false),
        UIA_DataGridControlTypeId => ("data_grid", false),
        UIA_TableControlTypeId => ("table", false),
        UIA_HeaderControlTypeId => ("header", false),
        UIA_HeaderItemControlTypeId => ("header_item", false),
        UIA_TitleBarControlTypeId => ("title_bar", false),
        UIA_SeparatorControlTypeId => ("separator", false),
        UIA_SemanticZoomControlTypeId => ("semantic_zoom", false),
        UIA_AppBarControlTypeId => ("app_bar", false),
        _ => ("unknown", false),
    }
}
