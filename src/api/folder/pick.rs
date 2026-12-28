use crate::api::{ApiError, ApiResult};
use axum::{http::StatusCode, Json};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum PickMode {
    Folder,
    Document,
    Model,
    /// A model file, or the folder of a STEP assembly, from one dialog.
    ModelOrFolder,
}

/// Native "choose folder" dialog on the machine running the app. `{"path": null}` when the user cancels.
/// shortcut: Windows uses the native Open dialog in folder-picking mode; other platforms remain unsupported.
pub(crate) async fn pick_folder() -> ApiResult<Json<Value>> {
    #[cfg(windows)]
    {
        let path = tokio::task::spawn_blocking(|| pick_windows(PickMode::Folder))
            .await
            .map_err(|_| folder_dialog_error())?
            .map_err(|_| folder_dialog_error())?;
        Ok(Json(json!({ "path": path })))
    }
    #[cfg(not(windows))]
    Err(ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "Chỉ hỗ trợ trên Windows",
    ))
}

/// Native "choose 3D model" dialog on the machine running the app. `{"path": null}` when cancelled.
pub(crate) async fn pick_model() -> ApiResult<Json<Value>> {
    #[cfg(windows)]
    {
        let picked = tokio::task::spawn_blocking(|| pick_windows(PickMode::Model))
            .await
            .map_err(|_| model_dialog_error())?
            .map_err(|_| model_dialog_error())?;
        let Some(raw) = picked else {
            return Ok(Json(json!({ "path": null })));
        };
        let (path, name) = validate_picked_model(Path::new(&raw))?;
        Ok(Json(json!({ "path": path, "name": name })))
    }
    #[cfg(not(windows))]
    Err(ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "Chỉ hỗ trợ trên Windows",
    ))
}

/// Native dialog that opens a model file or a whole folder; `assembly` marks a folder.
pub(crate) async fn pick_cad() -> ApiResult<Json<Value>> {
    #[cfg(windows)]
    {
        let picked = tokio::task::spawn_blocking(|| pick_windows(PickMode::ModelOrFolder))
            .await
            .map_err(|_| model_dialog_error())?
            .map_err(|_| model_dialog_error())?;
        match picked {
            Some(raw) => Ok(Json(resolve_picked_cad(Path::new(&raw))?)),
            None => Ok(Json(json!({ "path": null }))),
        }
    }
    #[cfg(not(windows))]
    Err(ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "Chỉ hỗ trợ trên Windows",
    ))
}

/// A name that does not exist is the dialog's placeholder: the user meant the folder it is showing.
fn resolve_picked_cad(path: &Path) -> ApiResult<Value> {
    let folder = match path.exists() {
        true => Some(path).filter(|p| p.is_dir()),
        false => path.parent().filter(|p| p.is_dir()),
    };
    let Some(folder) = folder else {
        let (path, name) = validate_picked_model(path)?;
        return Ok(json!({ "path": path, "name": name }));
    };
    let real = std::fs::canonicalize(folder)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "Không mở được thư mục"))?;
    let real = crate::core::text::strip_verbatim(real)
        .to_string_lossy()
        .into_owned();
    let name = folder
        .file_name()
        .map_or_else(|| real.clone(), |n| n.to_string_lossy().into_owned());
    Ok(json!({ "path": real, "name": name, "assembly": true }))
}

fn validate_picked_model(path: &Path) -> ApiResult<(String, String)> {
    let bad = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message);
    let supported = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            super::model::MODEL_EXTENSIONS
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        });
    if !supported {
        return Err(bad("Chỉ hỗ trợ file mô hình 3D (.step, .stp, .iges, .igs, .stl, .glb, .obj)"));
    }
    let real = std::fs::canonicalize(path).map_err(|_| bad("Không mở được file mô hình 3D"))?;
    let real = crate::core::text::strip_verbatim(real);
    if !real.is_file() {
        return Err(bad("Không tìm thấy file mô hình 3D"));
    }
    let name = real
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| bad("Tên file mô hình không hợp lệ"))?
        .to_owned();
    Ok((real.to_string_lossy().into_owned(), name))
}

#[cfg(windows)]
fn folder_dialog_error() -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Không mở được hộp thoại chọn thư mục",
    )
}

#[cfg(windows)]
fn model_dialog_error() -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Không mở được hộp thoại chọn mô hình 3D",
    )
}

#[cfg(windows)]
pub(crate) fn pick_windows(mode: PickMode) -> Result<Option<String>, ()> {
    use std::{ffi::c_void, ptr};
    use windows_sys::{
        core::GUID,
        Win32::{
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            },
            UI::{
                HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
                Shell::{
                    FOS_FILEMUSTEXIST, FOS_FORCEFILESYSTEM, FOS_NOVALIDATE, FOS_PICKFOLDERS,
                    SIGDN_FILESYSPATH,
                },
                WindowsAndMessaging::{
                    CreateWindowExW, DestroyWindow, ShowWindow, SW_SHOWNOACTIVATE,
                    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
                },
            },
        },
    };

    const CLSID_FILE_OPEN_DIALOG: GUID = GUID {
        data1: 0xdc1c5a9c,
        data2: 0xe88a,
        data3: 0x4dde,
        data4: [0xa5, 0xa1, 0x60, 0xf8, 0x2a, 0x20, 0xae, 0xf7],
    };
    const IID_FILE_OPEN_DIALOG: GUID = GUID {
        data1: 0xd57c7288,
        data2: 0xd4ad,
        data3: 0x4768,
        data4: [0xbe, 0x02, 0x9d, 0x96, 0x95, 0x32, 0xd9, 0x60],
    };
    const HRESULT_CANCELLED: i32 = 0x8007_04c7u32 as i32;
    // IFileDialog inherits IModalWindow; these are its stable COM vtable slots.
    const SHOW: usize = 3;
    const SET_FILE_TYPES: usize = 4;
    const SET_OPTIONS: usize = 9;
    const GET_OPTIONS: usize = 10;
    const SET_FILE_NAME: usize = 15;
    const SET_TITLE: usize = 17;
    const GET_RESULT: usize = 20;
    // IShellItem inherits IUnknown; GetDisplayName is its fourth method.
    const GET_DISPLAY_NAME: usize = 5;

    struct ComApartment;
    impl Drop for ComApartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    // Retain the thread's previous DPI context until all COM and HWND resources are gone.
    struct ThreadDpiAwarenessContext(Option<windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT>);
    impl ThreadDpiAwarenessContext {
        fn per_monitor_v2() -> Self {
            let previous =
                unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
            Self((!previous.is_null()).then_some(previous))
        }
    }
    impl Drop for ThreadDpiAwarenessContext {
        fn drop(&mut self) {
            if let Some(previous) = self.0 {
                unsafe { SetThreadDpiAwarenessContext(previous) };
            }
        }
    }

    struct TemporaryOwnerWindow(windows_sys::Win32::Foundation::HWND);
    impl TemporaryOwnerWindow {
        fn create() -> Result<Self, ()> {
            const STATIC_CLASS: [u16; 7] = [83, 84, 65, 84, 73, 67, 0];
            let hwnd = unsafe {
                CreateWindowExW(
                    WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    STATIC_CLASS.as_ptr(),
                    ptr::null(),
                    WS_POPUP,
                    -32_000,
                    -32_000,
                    1,
                    1,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null(),
                )
            };
            if hwnd.is_null() {
                return Err(());
            }
            unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
            Ok(Self(hwnd))
        }
    }
    impl Drop for TemporaryOwnerWindow {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    struct ComObject(*mut c_void);
    impl Drop for ComObject {
        fn drop(&mut self) {
            unsafe {
                let vtable = *(self.0.cast::<*const *const c_void>());
                let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                    std::mem::transmute(*vtable.add(2));
                release(self.0);
            }
        }
    }

    unsafe fn method<T: Copy>(object: *mut c_void, index: usize) -> T {
        let vtable = *(object.cast::<*const *const c_void>());
        std::mem::transmute_copy(&*vtable.add(index))
    }

    let _dpi_context = ThreadDpiAwarenessContext::per_monitor_v2();
    let initialized = unsafe {
        CoInitializeEx(
            ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    };
    if initialized < 0 {
        return Err(());
    }
    let _apartment = ComApartment;
    let owner = TemporaryOwnerWindow::create()?;

    unsafe {
        let mut raw_dialog: *mut c_void = ptr::null_mut();
        let result = CoCreateInstance(
            &CLSID_FILE_OPEN_DIALOG,
            ptr::null_mut(),
            CLSCTX_INPROC_SERVER,
            &IID_FILE_OPEN_DIALOG,
            &mut raw_dialog,
        );
        if result < 0 || raw_dialog.is_null() {
            return Err(());
        }
        let dialog = ComObject(raw_dialog);

        let mut options = 0u32;
        let get_options: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32 =
            method(dialog.0, GET_OPTIONS);
        if get_options(dialog.0, &mut options) < 0 {
            return Err(());
        }
        let set_options: unsafe extern "system" fn(*mut c_void, u32) -> i32 =
            method(dialog.0, SET_OPTIONS);
        let flags = if mode == PickMode::Folder { FOS_PICKFOLDERS } else { 0 };
        let mut options = options | flags | FOS_FORCEFILESYSTEM;
        // shortcut: Windows has no file-or-folder dialog. A placeholder name lets "Open" accept the
        // shown folder; add an IFileDialogCustomize button if users miss that.
        if mode == PickMode::ModelOrFolder {
            options = options & !FOS_FILEMUSTEXIST | FOS_NOVALIDATE;
        }
        if set_options(dialog.0, options) < 0 {
            return Err(());
        }
        if mode == PickMode::ModelOrFolder {
            let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
            for (index, text) in [
                (SET_FILE_NAME, "(cả thư mục này)"),
                (SET_TITLE, "Chọn file mô hình, hoặc vào thư mục cụm STEP rồi bấm Open"),
            ] {
                let set_text: unsafe extern "system" fn(*mut c_void, *const u16) -> i32 =
                    method(dialog.0, index);
                if set_text(dialog.0, wide(text).as_ptr()) < 0 {
                    return Err(());
                }
            }
        }
        if mode != PickMode::Folder {
            // COMDLG_FILTERSPEC: a label and a pattern, both NUL-terminated UTF-16.
            #[repr(C)]
            struct Filter(*const u16, *const u16);
            let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
            let specs: Vec<(Vec<u16>, Vec<u16>)> = match mode {
                PickMode::Document => vec![
                    (wide("PDF & Word (*.pdf;*.docx)"), wide("*.pdf;*.docx")),
                    (wide("PDF (*.pdf)"), wide("*.pdf")),
                    (wide("Word (*.docx)"), wide("*.docx")),
                ],
                PickMode::Model | PickMode::ModelOrFolder => vec![
                    (
                        wide("Mô hình 3D (*.step;*.stp;*.iges;*.igs;*.stl;*.glb;*.obj)"),
                        wide("*.step;*.stp;*.iges;*.igs;*.stl;*.glb;*.obj"),
                    ),
                    (wide("STEP (*.step;*.stp)"), wide("*.step;*.stp")),
                    (wide("IGES (*.iges;*.igs)"), wide("*.iges;*.igs")),
                    (wide("Mesh 3D (*.stl;*.glb;*.obj)"), wide("*.stl;*.glb;*.obj")),
                ],
                PickMode::Folder => Vec::new(),
            };
            let filters: Vec<Filter> = specs
                .iter()
                .map(|(label, pattern)| Filter(label.as_ptr(), pattern.as_ptr()))
                .collect();
            let set_file_types: unsafe extern "system" fn(*mut c_void, u32, *const Filter) -> i32 =
                method(dialog.0, SET_FILE_TYPES);
            if set_file_types(dialog.0, filters.len() as u32, filters.as_ptr()) < 0 {
                return Err(());
            }
        }
        let show: unsafe extern "system" fn(
            *mut c_void,
            windows_sys::Win32::Foundation::HWND,
        ) -> i32 = method(dialog.0, SHOW);
        let shown = show(dialog.0, owner.0);
        if shown == HRESULT_CANCELLED {
            return Ok(None);
        }
        if shown < 0 {
            return Err(());
        }

        let get_result: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 =
            method(dialog.0, GET_RESULT);
        let mut raw_item = ptr::null_mut();
        if get_result(dialog.0, &mut raw_item) < 0 || raw_item.is_null() {
            return Err(());
        }
        let item = ComObject(raw_item);
        let get_display_name: unsafe extern "system" fn(
            *mut c_void,
            windows_sys::Win32::UI::Shell::SIGDN,
            *mut *mut u16,
        ) -> i32 = method(item.0, GET_DISPLAY_NAME);
        let mut raw_path: *mut u16 = ptr::null_mut();
        if get_display_name(item.0, SIGDN_FILESYSPATH, &mut raw_path) < 0 || raw_path.is_null() {
            return Err(());
        }
        let mut length = 0usize;
        while *raw_path.add(length) != 0 {
            length += 1;
        }
        let wide_path = std::slice::from_raw_parts(raw_path, length);
        let wide_path = wide_path.to_vec();
        CoTaskMemFree(raw_path.cast());
        let path = String::from_utf16(&wide_path).map_err(|_| ())?;
        Ok(Some(path))
    }
}

#[cfg(test)]
mod tests {
    use super::{resolve_picked_cad, validate_picked_model};

    #[test]
    fn validates_picked_model_paths() {
        let dir = std::env::temp_dir().join(format!("ai-hub-pick-model-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let step = dir.join("bracket.STEP");
        let txt = dir.join("readme.txt");
        std::fs::write(&step, "ISO-10303-21;").unwrap();
        std::fs::write(&txt, "hello").unwrap();

        let (path, name) = validate_picked_model(&step).unwrap();
        assert_eq!(name, "bracket.STEP");
        assert!(path.ends_with("bracket.STEP"));
        assert!(validate_picked_model(&txt).is_err());
        assert!(validate_picked_model(&dir).is_err());
        assert!(validate_picked_model(&dir.join("missing.stl")).is_err());

        assert!(resolve_picked_cad(&step).unwrap()["assembly"].is_null());
        assert!(resolve_picked_cad(&txt).is_err());
        for whole in [dir.clone(), dir.join("(cả thư mục này)")] {
            let picked = resolve_picked_cad(&whole).unwrap();
            assert_eq!(picked["assembly"], true);
            assert_eq!(picked["name"], dir.file_name().unwrap().to_str().unwrap());
        }

        std::fs::remove_dir_all(dir).unwrap();
    }
}
