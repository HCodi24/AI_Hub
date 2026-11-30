//! Low-level Windows keyboard input synthesis helpers.

use std::time::{Duration, Instant};

use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, VIRTUAL_KEY,
    VK_BACK, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_F10, VK_F11, VK_F12,
    VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_HOME, VK_INSERT, VK_LEFT, VK_MENU,
    VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
use crate::features::desktop::{stop_requested, DesktopError, DesktopResult};

const CHAR_DELAY_MS: u64 = 15;
const STOP_POLL_SLICE_MS: u64 = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Modifier {
    Ctrl,
    Shift,
    Alt,
}

impl Modifier {
    fn vk(self) -> VIRTUAL_KEY {
        match self {
            Self::Ctrl => VK_CONTROL,
            Self::Shift => VK_SHIFT,
            Self::Alt => VK_MENU,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct KeySpec {
    vk: VIRTUAL_KEY,
    extended: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedCombo {
    modifiers: Vec<Modifier>,
    key: KeySpec,
}

/// Types UTF-8 text via `KEYEVENTF_UNICODE` (including Vietnamese and emoji
/// surrogate pairs), mapping newlines to `Enter` with a short delay per char.
pub fn type_text(text: &str) -> DesktopResult<()> {
    check_stop()?;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        check_stop()?;
        if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            send_vk_tap(VK_RETURN, false)?;
        } else if ch == '\n' {
            send_vk_tap(VK_RETURN, false)?;
        } else {
            send_unicode_char(ch)?;
        }
        if chars.peek().is_some() {
            sleep_interruptible(Duration::from_millis(CHAR_DELAY_MS))?;
        }
    }
    Ok(())
}

/// Parses and executes a key or modifier+key combination (e.g. `Ctrl+Shift+T`).
/// Combos containing `Win`/`Meta`/`Super` or unknown tokens are rejected.
/// Rejects a key or combo that `press_key` would refuse, before anything moves on screen.
pub(crate) fn validate_key(combo: &str) -> DesktopResult<()> {
    parse_key_combo(combo).map(|_| ())
}

pub fn press_key(combo: &str) -> DesktopResult<()> {
    check_stop()?;
    let parsed = parse_key_combo(combo)?;
    let mut inputs = Vec::with_capacity(parsed.modifiers.len() * 2 + 2);

    for &modifier in &parsed.modifiers {
        inputs.push(vk_key_input(modifier.vk(), false, false));
    }
    inputs.push(vk_key_input(parsed.key.vk, parsed.key.extended, false));
    inputs.push(vk_key_input(parsed.key.vk, parsed.key.extended, true));
    for &modifier in parsed.modifiers.iter().rev() {
        inputs.push(vk_key_input(modifier.vk(), false, true));
    }

    send_inputs(&inputs)
}

/// Sends an empty mouse input so this process owns the last input event, which
/// Windows requires before it lets `SetForegroundWindow` succeed. The pointer does not move.
pub(crate) fn claim_foreground() -> DesktopResult<()> {
    send_inputs(&[INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: unsafe { std::mem::zeroed() },
    }])
}

fn check_stop() -> DesktopResult<()> {
    if stop_requested() {
        return Err(DesktopError::Stopped);
    }
    Ok(())
}

fn sleep_interruptible(duration: Duration) -> DesktopResult<()> {
    if duration.is_zero() {
        return check_stop();
    }
    let deadline = Instant::now() + duration;
    loop {
        check_stop()?;
        let now = Instant::now();
        if now >= deadline {
            return Ok(());
        }
        let remaining = deadline - now;
        std::thread::sleep(remaining.min(Duration::from_millis(STOP_POLL_SLICE_MS)));
    }
}

fn send_inputs(inputs: &[INPUT]) -> DesktopResult<()> {
    check_stop()?;
    if inputs.is_empty() {
        return Ok(());
    }
    let expected = u32::try_from(inputs.len()).map_err(|_| {
        DesktopError::InvalidInput("Quá nhiều sự kiện đầu vào trong một lần gửi.".into())
    })?;
    let inserted = unsafe {
        SendInput(
            expected,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    if inserted < expected {
        return Err(DesktopError::PermDenied(format!(
            "SendInput chỉ chèn được {inserted}/{expected} sự kiện (có thể do cửa sổ đang chạy với quyền cao hơn/UIPI)."
        )));
    }
    Ok(())
}

fn send_vk_tap(vk: VIRTUAL_KEY, extended: bool) -> DesktopResult<()> {
    let inputs = [
        vk_key_input(vk, extended, false),
        vk_key_input(vk, extended, true),
    ];
    send_inputs(&inputs)
}

fn send_unicode_char(ch: char) -> DesktopResult<()> {
    let mut buf = [0u16; 2];
    let units = ch.encode_utf16(&mut buf);
    let mut inputs = Vec::with_capacity(units.len() * 2);
    for &mut unit in units {
        inputs.push(unicode_key_input(unit, false));
        inputs.push(unicode_key_input(unit, true));
    }
    send_inputs(&inputs)
}

fn vk_key_input(vk: VIRTUAL_KEY, extended: bool, key_up: bool) -> INPUT {
    let mut flags: KEYBD_EVENT_FLAGS = 0;
    if extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if key_up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn unicode_key_input(code_unit: u16, key_up: bool) -> INPUT {
    let mut flags: KEYBD_EVENT_FLAGS = KEYEVENTF_UNICODE;
    if key_up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: 0,
                wScan: code_unit,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// Clamps cursor movement duration to `0..=2000` ms.
fn parse_key_combo(combo: &str) -> DesktopResult<ParsedCombo> {
    let trimmed = combo.trim();
    if trimmed.is_empty() {
        return Err(DesktopError::InvalidInput(
            "Tổ hợp phím không được để trống.".into(),
        ));
    }

    let mut modifiers = Vec::new();
    let mut primary: Option<KeySpec> = None;

    for raw_token in trimmed.split('+') {
        let token = raw_token.trim();
        if token.is_empty() {
            return Err(DesktopError::InvalidInput(format!(
                "Tổ hợp phím chứa phần tử rỗng: {combo}"
            )));
        }

        let lower = token.to_ascii_lowercase();
        if is_forbidden_modifier(&lower) {
            return Err(DesktopError::InvalidInput(format!(
                "Không cho phép tổ hợp phím chứa phím hệ thống ({token})."
            )));
        }

        if let Some(modifier) = parse_modifier(&lower) {
            if primary.is_some() {
                return Err(DesktopError::InvalidInput(format!(
                    "Phím bổ trợ phải đứng trước phím chính: {combo}"
                )));
            }
            if modifiers.contains(&modifier) {
                return Err(DesktopError::InvalidInput(format!(
                    "Phím bổ trợ bị lặp trong tổ hợp phím: {combo}"
                )));
            }
            modifiers.push(modifier);
            continue;
        }

        if primary.is_some() {
            return Err(DesktopError::InvalidInput(format!(
                "Chỉ hỗ trợ một phím chính trong tổ hợp phím: {combo}"
            )));
        }
        primary = Some(parse_primary_key(&lower, token)?);
    }

    let key = primary.ok_or_else(|| {
        DesktopError::InvalidInput(format!("Thiếu phím chính trong tổ hợp phím: {combo}"))
    })?;

    Ok(ParsedCombo { modifiers, key })
}

fn is_forbidden_modifier(lower: &str) -> bool {
    matches!(
        lower,
        "win" | "windows" | "lwin" | "rwin" | "meta" | "super" | "cmd" | "command" | "os"
    )
}

fn parse_modifier(lower: &str) -> Option<Modifier> {
    match lower {
        "ctrl" | "control" => Some(Modifier::Ctrl),
        "shift" => Some(Modifier::Shift),
        "alt" => Some(Modifier::Alt),
        _ => None,
    }
}

fn parse_primary_key(lower: &str, original: &str) -> DesktopResult<KeySpec> {
    let spec = match lower {
        "enter" | "return" => KeySpec {
            vk: VK_RETURN,
            extended: false,
        },
        "escape" | "esc" => KeySpec {
            vk: VK_ESCAPE,
            extended: false,
        },
        "tab" => KeySpec {
            vk: VK_TAB,
            extended: false,
        },
        "backspace" | "back" => KeySpec {
            vk: VK_BACK,
            extended: false,
        },
        "delete" | "del" => KeySpec {
            vk: VK_DELETE,
            extended: true,
        },
        "insert" | "ins" => KeySpec {
            vk: VK_INSERT,
            extended: true,
        },
        "space" | "spacebar" => KeySpec {
            vk: VK_SPACE,
            extended: false,
        },
        "up" | "arrowup" => KeySpec {
            vk: VK_UP,
            extended: true,
        },
        "down" | "arrowdown" => KeySpec {
            vk: VK_DOWN,
            extended: true,
        },
        "left" | "arrowleft" => KeySpec {
            vk: VK_LEFT,
            extended: true,
        },
        "right" | "arrowright" => KeySpec {
            vk: VK_RIGHT,
            extended: true,
        },
        "home" => KeySpec {
            vk: VK_HOME,
            extended: true,
        },
        "end" => KeySpec {
            vk: VK_END,
            extended: true,
        },
        "pageup" | "pgup" => KeySpec {
            vk: VK_PRIOR,
            extended: true,
        },
        "pagedown" | "pgdn" | "pgdown" => KeySpec {
            vk: VK_NEXT,
            extended: true,
        },
        "f1" => KeySpec {
            vk: VK_F1,
            extended: false,
        },
        "f2" => KeySpec {
            vk: VK_F2,
            extended: false,
        },
        "f3" => KeySpec {
            vk: VK_F3,
            extended: false,
        },
        "f4" => KeySpec {
            vk: VK_F4,
            extended: false,
        },
        "f5" => KeySpec {
            vk: VK_F5,
            extended: false,
        },
        "f6" => KeySpec {
            vk: VK_F6,
            extended: false,
        },
        "f7" => KeySpec {
            vk: VK_F7,
            extended: false,
        },
        "f8" => KeySpec {
            vk: VK_F8,
            extended: false,
        },
        "f9" => KeySpec {
            vk: VK_F9,
            extended: false,
        },
        "f10" => KeySpec {
            vk: VK_F10,
            extended: false,
        },
        "f11" => KeySpec {
            vk: VK_F11,
            extended: false,
        },
        "f12" => KeySpec {
            vk: VK_F12,
            extended: false,
        },
        _ => {
            let bytes = lower.as_bytes();
            if bytes.len() == 1 && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
                KeySpec {
                    vk: bytes[0].to_ascii_uppercase() as VIRTUAL_KEY,
                    extended: false,
                }
            } else {
                return Err(DesktopError::InvalidInput(format!(
                    "Phím không hợp lệ hoặc không được hỗ trợ: {original}"
                )));
            }
        }
    };
    Ok(spec)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_single_named_and_alphanumeric_keys() {
        let enter = parse_key_combo("Enter").unwrap();
        assert!(enter.modifiers.is_empty());
        assert_eq!(enter.key.vk, VK_RETURN);
        assert!(!enter.key.extended);

        let del = parse_key_combo("delete").unwrap();
        assert_eq!(del.key.vk, VK_DELETE);
        assert!(del.key.extended);

        let pgup = parse_key_combo("PageUp").unwrap();
        assert_eq!(pgup.key.vk, VK_PRIOR);
        assert!(pgup.key.extended);

        let f12 = parse_key_combo("F12").unwrap();
        assert_eq!(f12.key.vk, VK_F12);
        assert!(!f12.key.extended);

        let letter = parse_key_combo("a").unwrap();
        assert_eq!(letter.key.vk, b'A' as VIRTUAL_KEY);

        let digit = parse_key_combo("7").unwrap();
        assert_eq!(digit.key.vk, b'7' as VIRTUAL_KEY);
    }

    #[test]
    fn parse_modifier_combos_preserves_order() {
        let combo = parse_key_combo("Ctrl+Shift+T").unwrap();
        assert_eq!(combo.modifiers, vec![Modifier::Ctrl, Modifier::Shift]);
        assert_eq!(combo.key.vk, b'T' as VIRTUAL_KEY);

        let alt_f4 = parse_key_combo(" Alt + F4 ").unwrap();
        assert_eq!(alt_f4.modifiers, vec![Modifier::Alt]);
        assert_eq!(alt_f4.key.vk, VK_F4);
    }

    #[test]
    fn reject_win_meta_super_combos() {
        for forbidden in [
            "Win+D",
            "Meta+L",
            "Super+Space",
            "Ctrl+Win+Right",
            "Windows+R",
            "Win",
        ] {
            let err = parse_key_combo(forbidden).unwrap_err();
            assert_eq!(err.code(), "INVALID_INPUT", "failed for {forbidden}");
        }
    }

    #[test]
    fn reject_unknown_and_malformed_combos() {
        for invalid in [
            "",
            "   ",
            "UnknownKey",
            "Ctrl+UnknownKey",
            "Ctrl+",
            "+A",
            "Ctrl+Shift",
            "A+B",
            "Ctrl+Ctrl+A",
            "A+Ctrl",
            "F0",
            "F13",
        ] {
            let err = parse_key_combo(invalid).unwrap_err();
            assert_eq!(err.code(), "INVALID_INPUT", "failed for {invalid}");
        }
    }
}
