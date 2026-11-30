//! Open an installed app (named by its process name) from the interactive Windows server, then verify foreground focus.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{ERROR_SUCCESS, HWND};
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, IsIconic, SetForegroundWindow, ShowWindowAsync, SwitchToThisWindow,
    SW_RESTORE,
};

use super::{input, scope, uia, DesktopError, DesktopResult};

/// Shells, script hosts and system tools stay closed even under a whole-desktop grant: once open, typed text would
/// run as commands or change the system.
const BLOCKED: &[&str] = &[
    "cmd", "powershell", "powershell_ise", "pwsh", "wt", "windowsterminal", "conhost", "bash", "wsl", "wscript",
    "cscript", "mshta", "rundll32", "regsvr32", "msiexec", "regedit", "reg", "mmc", "taskmgr", "control", "schtasks",
    "certutil", "bitsadmin", "msbuild", "installutil",
];

/// Normalizes an app name (`Chrome.exe` -> `chrome`) and rejects paths, odd characters and blocked tools.
pub(crate) fn app_name(input: &str) -> DesktopResult<String> {
    let lower = input.trim().to_ascii_lowercase();
    let name = lower.strip_suffix(".exe").unwrap_or(&lower);
    let valid = (1..=40).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        && !name.starts_with('.');
    if !valid {
        return Err(DesktopError::InvalidInput(
            "Tên ứng dụng là tên tiến trình không có .exe, chỉ gồm chữ, số, '-', '_' hoặc '.', ví dụ chrome hoặc msedge.".into(),
        ));
    }
    if BLOCKED.contains(&name) {
        return Err(DesktopError::InvalidInput(format!(
            "Không cho phép mở {name}: đây là ứng dụng dòng lệnh hoặc công cụ hệ thống."
        )));
    }
    Ok(name.to_owned())
}

/// Brings a window of `app` to the foreground, launching the app first when none is open.
pub(crate) fn open_app(app: &str) -> DesktopResult<()> {
    let app = app_name(app)?;
    scope::check(&app)?;
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut launched = false;
    let mut restored = None;
    let mut attempted = None;
    loop {
        scope::check(&app)?;
        let windows = uia::list_windows()?;
        let mut matching = windows.iter().filter(|window| window.app == app);
        if let Some(window) = matching.clone().find(|window| window.foreground) {
            // Show the AI cursor now so it is on screen while the AI plans the next step; a drawing failure must not
            // turn a successful launch into an error (the next action shows and verifies the cursor again).
            let _ = super::cursor::rest(window.hwnd, &app);
            return Ok(());
        }
        // Windows are listed in z-order, so the first one is the most recently used.
        if let Some(window) = matching.next() {
            let hwnd = window.hwnd as HWND;
            if unsafe { IsIconic(hwnd) } != 0 {
                if restored != Some(window.hwnd) {
                    scope::check(&app)?;
                    unsafe { ShowWindowAsync(hwnd, SW_RESTORE) };
                    restored = Some(window.hwnd);
                }
            } else if attempted != Some(window.hwnd) {
                scope::check(&app)?;
                input::claim_foreground()?;
                unsafe {
                    if SetForegroundWindow(hwnd) == 0 && GetForegroundWindow() != hwnd {
                        // shortcut: use Windows' legacy task switch when a background process
                        // cannot activate the window, until a shell launcher is available.
                        SwitchToThisWindow(hwnd, 0);
                    }
                }
                attempted = Some(window.hwnd);
            }
        } else if !launched && attempted.is_none() {
            let path = installed_path(&app)?;
            scope::check(&app)?;
            let mut command = std::process::Command::new(&path);
            if let Some(folder) = path.parent() {
                command.current_dir(folder);
            }
            command
                .spawn()
                .map_err(|err| DesktopError::Internal(format!("Không mở được {app}: {err}")))?;
            launched = true;
        }
        if Instant::now() >= deadline {
            return Err(if attempted.is_some() || restored.is_some() {
                // Not PERM_DENIED: the skill reads that as an elevated app and gives up.
                DesktopError::Internal(format!(
                    "{app} đã mở nhưng Windows chưa cho đưa lên trước; kiểm tra lại bằng windows hoặc nhờ người dùng bấm vào cửa sổ đó."
                ))
            } else {
                DesktopError::NotFound(format!("Không thấy cửa sổ {app} sau khi khởi chạy."))
            });
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The app's executable from the App Paths registry (where browsers and most installers register) or System32,
/// never from the current or PATH folders, which a project could plant a same-named program in.
fn installed_path(app: &str) -> DesktopResult<PathBuf> {
    let key = format!("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{app}.exe");
    let registered = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .find_map(|root| registry_default(root, &key))
        .map(|value| PathBuf::from(value.trim().trim_matches('"')));
    let system = std::env::var_os("SystemRoot").map(|root| PathBuf::from(root).join("System32").join(format!("{app}.exe")));
    registered
        .into_iter()
        .chain(system)
        .find(|path| path.is_absolute() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe")) && path.is_file())
        .ok_or_else(|| DesktopError::NotFound(format!("Không tìm thấy ứng dụng {app} đã cài trên máy.")))
}

fn registry_default(root: HKEY, key: &str) -> Option<String> {
    let key: Vec<u16> = key.encode_utf16().chain([0]).collect();
    let mut buffer = vec![0u16; 1024];
    let mut size = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(
            root,
            key.as_ptr(),
            std::ptr::null(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..len]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_names_are_normalized_and_tools_are_refused() {
        assert_eq!(app_name(" Chrome.EXE ").unwrap(), "chrome");
        assert_eq!(app_name("msedge").unwrap(), "msedge");
        for bad in ["", "..\\evil", "C:\\x\\chrome", "a b", ".hidden", "cmd", "PowerShell.exe", "regedit"] {
            assert!(matches!(app_name(bad), Err(DesktopError::InvalidInput(_))), "{bad}");
        }
    }

    #[test]
    fn notepad_resolves_to_an_installed_executable() {
        let path = installed_path("notepad").unwrap();
        assert!(path.is_absolute() && path.is_file());
        assert!(installed_path("surely-not-installed-xyz").is_err());
    }
}
