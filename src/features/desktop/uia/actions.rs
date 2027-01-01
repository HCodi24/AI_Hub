use windows::core::Interface;
use windows::Win32::UI::Accessibility as patterns;
use windows::Win32::UI::Accessibility::IUIAutomationElement;

use super::super::scope;
use super::capture::map_control_type;
use super::worker::UiaWorkerContext;
use super::Element;
use crate::features::desktop::{DesktopError, DesktopResult};

const RECT_MATCH_TOLERANCE_PX: i32 = 8;
const E_ACCESSDENIED_CODE: i32 = 0x8007_0005_u32 as i32;

/// Scrolls an offscreen target into view and records where it settled, so the cursor and the identity check use
/// its new position.
pub(super) fn bring_into_view(
    ctx: &UiaWorkerContext,
    snapshot_id: &str,
    reference: &str,
) -> DesktopResult<()> {
    use patterns::*;
    let mut snapshots = ctx.snapshots.borrow_mut();
    let (snapshot, _, handles) = snapshots
        .entries
        .iter_mut()
        .rev()
        .find(|(snap, _, _)| snap.id == snapshot_id)
        .ok_or(DesktopError::StaleRef)?;
    let element = snapshot
        .elements
        .iter_mut()
        .find(|element| element.ref_id == reference)
        .ok_or(DesktopError::StaleRef)?;
    let handle = handles.get(reference).ok_or(DesktopError::StaleRef)?;
    let read = || {
        unsafe { handle.BuildUpdatedCache(&ctx.verify_cache_request) }
            .map_err(|_| DesktopError::StaleRef)
    };
    let offscreen = |live: &IUIAutomationElement| {
        unsafe { live.CachedIsOffscreen() }
            .map(|b| b.as_bool())
            .unwrap_or(false)
    };
    if !offscreen(&read()?) {
        return Ok(());
    }
    scope::check(&element.app)?;
    let pattern = unsafe { handle.GetCurrentPattern(UIA_ScrollItemPatternId) }
        .and_then(|pattern| pattern.cast::<IUIAutomationScrollItemPattern>())
        .map_err(|_| {
            DesktopError::InvalidInput(
                "Phần tử nằm ngoài màn hình và không tự cuộn tới được; hãy scroll tới nó rồi thử lại.".into(),
            )
        })?;
    unsafe { pattern.ScrollIntoView() }.map_err(map_com_error)?;
    // Browsers scroll smoothly: wait until the element is inside the viewport and has stopped moving.
    let mut last = None;
    for _ in 0..12 {
        std::thread::sleep(std::time::Duration::from_millis(60));
        let live = read()?;
        let rect = unsafe { live.CachedBoundingRectangle() }.map_err(map_com_error)?;
        if offscreen(&live) || rect.right <= rect.left || rect.bottom <= rect.top {
            continue;
        }
        let settled = last == Some((rect.left, rect.top));
        last = Some((rect.left, rect.top));
        (element.x, element.y) = (rect.left, rect.top);
        (element.width, element.height) = (rect.right - rect.left, rect.bottom - rect.top);
        element.offscreen = false;
        if settled {
            break;
        }
    }
    if element.offscreen {
        return Err(DesktopError::InvalidInput(
            "Đã cuộn nhưng phần tử vẫn nằm ngoài màn hình.".into(),
        ));
    }
    Ok(())
}

pub(super) fn verify_target(
    ctx: &UiaWorkerContext,
    stored: &Element,
    handle: &IUIAutomationElement,
) -> DesktopResult<()> {
    let live = unsafe { handle.BuildUpdatedCache(&ctx.verify_cache_request) }.map_err(|err| {
        if is_access_denied(&err) {
            map_com_error(err)
        } else {
            DesktopError::StaleRef
        }
    })?;
    let valid = || {
        if unsafe { live.CachedIsOffscreen() }.ok()?.as_bool()
            || !unsafe { live.CachedIsEnabled() }.ok()?.as_bool()
            || unsafe { live.CachedProcessId() }.ok()? as u32 != stored.pid
        {
            return Some(false);
        }
        let rect = unsafe { live.CachedBoundingRectangle() }.ok()?;
        let control_type = unsafe { live.CachedControlType() }.ok()?;
        let name = unsafe { live.CachedName() }.ok()?.to_string();
        Some(live_element_matches(
            stored,
            map_control_type(control_type).0,
            &name,
            (
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
            ),
            stored.center(),
        ))
    };
    if valid() != Some(true) {
        return Err(DesktopError::StaleRef);
    }
    Ok(())
}

pub(super) fn invoke(element: &IUIAutomationElement) -> DesktopResult<()> {
    use patterns::*;
    unsafe {
        if let Ok(pattern) = element
            .GetCurrentPattern(UIA_InvokePatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationInvokePattern>())
        {
            return pattern.Invoke().map_err(map_com_error);
        }
        if let Ok(pattern) = element
            .GetCurrentPattern(UIA_SelectionItemPatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationSelectionItemPattern>())
        {
            return pattern.Select().map_err(map_com_error);
        }
        if let Ok(pattern) = element
            .GetCurrentPattern(UIA_TogglePatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationTogglePattern>())
        {
            return pattern.Toggle().map_err(map_com_error);
        }
        if let Ok(pattern) = element
            .GetCurrentPattern(UIA_LegacyIAccessiblePatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationLegacyIAccessiblePattern>())
        {
            if !pattern
                .CurrentDefaultAction()
                .map_err(map_com_error)?
                .is_empty()
            {
                return pattern.DoDefaultAction().map_err(map_com_error);
            }
        }
    }
    Err(DesktopError::InvalidInput(
        "Phần tử này không hỗ trợ bấm qua Windows UI Automation.".into(),
    ))
}

pub(super) fn scroll(
    ctx: &UiaWorkerContext,
    element: &IUIAutomationElement,
    target: &Element,
    dx: i32,
    dy: i32,
) -> DesktopResult<()> {
    use patterns::*;
    let mut element = element.clone();
    for _ in 0..=8 {
        if unsafe { element.CurrentProcessId() }.map_err(map_com_error)? as u32 != target.pid {
            break;
        }
        if let Ok(pattern) = unsafe { element.GetCurrentPattern(UIA_ScrollPatternId) }
            .and_then(|pattern| pattern.cast::<IUIAutomationScrollPattern>())
        {
            for step in 0..dx.unsigned_abs().max(dy.unsigned_abs()) {
                scope::check(&target.app)?;
                let amount = |delta: i32| match delta {
                    _ if step >= delta.unsigned_abs() => ScrollAmount_NoAmount,
                    ..=-1 => ScrollAmount_SmallDecrement,
                    _ => ScrollAmount_SmallIncrement,
                };
                unsafe { pattern.Scroll(amount(dx), amount(dy)) }.map_err(map_com_error)?;
            }
            return Ok(());
        }
        match unsafe { ctx.control_walker.GetParentElement(&element) } {
            Ok(parent) => element = parent,
            Err(_) => break,
        }
    }
    Err(DesktopError::InvalidInput(
        "Phần tử này không hỗ trợ cuộn qua Windows UI Automation.".into(),
    ))
}

/// Checks whether a live UIA candidate still matches the stored snapshot element.
pub(super) fn live_element_matches(
    stored: &Element,
    live_role: &str,
    live_name: &str,
    live_rect: (i32, i32, i32, i32),
    point: (i32, i32),
) -> bool {
    let (lx, ly, lw, lh) = live_rect;
    if lw <= 0 || lh <= 0 {
        return false;
    }
    if stored.role != live_role || stored.name != live_name {
        return false;
    }
    let (px, py) = point;
    let min_x = lx.saturating_sub(RECT_MATCH_TOLERANCE_PX);
    let min_y = ly.saturating_sub(RECT_MATCH_TOLERANCE_PX);
    let max_x = lx.saturating_add(lw).saturating_add(RECT_MATCH_TOLERANCE_PX);
    let max_y = ly.saturating_add(lh).saturating_add(RECT_MATCH_TOLERANCE_PX);
    px >= min_x && px <= max_x && py >= min_y && py <= max_y
}

fn is_access_denied(err: &windows::core::Error) -> bool {
    err.code().0 == E_ACCESSDENIED_CODE
}

pub(super) fn map_com_error(err: windows::core::Error) -> DesktopError {
    if is_access_denied(&err) {
        DesktopError::PermDenied(format!(
            "Hệ điều hành từ chối quyền truy cập UI Automation (0x{:08X}).",
            err.code().0 as u32
        ))
    } else {
        DesktopError::Internal(format!(
            "Lỗi Windows UI Automation (0x{:08X}): {err}",
            err.code().0 as u32
        ))
    }
}
