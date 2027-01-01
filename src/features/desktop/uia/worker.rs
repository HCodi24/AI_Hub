use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;

use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement,
    IUIAutomationTreeWalker, TreeScope, TreeScope_Children, TreeScope_Element,
    UIA_BoundingRectanglePropertyId, UIA_ControlTypePropertyId, UIA_IsEnabledPropertyId,
    UIA_IsOffscreenPropertyId, UIA_NamePropertyId, UIA_ProcessIdPropertyId, UIA_ValuePatternId,
    UIA_ValueValuePropertyId,
};

use super::super::cursor::CursorDpiContext;
use super::actions::map_com_error;
use super::{Element, Snapshot};
use crate::features::desktop::{DesktopError, DesktopResult};

pub(super) const MAX_STORED_SNAPSHOTS: usize = 5;

pub(super) type ElementHandles = HashMap<String, IUIAutomationElement>;

/// The COM worker owns the live handles for the most recent snapshots.
pub(super) struct SnapshotStore {
    pub(super) entries: VecDeque<(Snapshot, isize, ElementHandles)>,
}

impl SnapshotStore {
    pub(super) fn new() -> Self {
        Self {
            entries: VecDeque::with_capacity(MAX_STORED_SNAPSHOTS),
        }
    }

    pub(super) fn insert(&mut self, snapshot: Snapshot, hwnd: isize, handles: ElementHandles) {
        if self.entries.len() == MAX_STORED_SNAPSHOTS {
            self.entries.pop_front();
        }
        self.entries.push_back((snapshot, hwnd, handles));
    }

    pub(super) fn find(&self, snapshot_id: &str) -> Option<&(Snapshot, isize, ElementHandles)> {
        self.entries
            .iter()
            .rev()
            .find(|(snap, _, _)| snap.id == snapshot_id)
    }

    pub(super) fn target(
        &self,
        snapshot_id: &str,
        reference: &str,
    ) -> DesktopResult<(&Element, isize, &IUIAutomationElement)> {
        let (snapshot, hwnd, handles) = self.find(snapshot_id).ok_or(DesktopError::StaleRef)?;
        let element = snapshot
            .elements
            .iter()
            .find(|element| element.ref_id == reference)
            .ok_or(DesktopError::StaleRef)?;
        let handle = handles.get(reference).ok_or(DesktopError::StaleRef)?;
        Ok((element, *hwnd, handle))
    }
}

pub(super) fn generate_snapshot_id() -> String {
    let full = uuid::Uuid::new_v4().simple().to_string();
    full[..8].to_string()
}

pub(super) struct UiaWorkerContext {
    pub(super) automation: IUIAutomation,
    pub(super) control_walker: IUIAutomationTreeWalker,
    pub(super) tree_cache_request: IUIAutomationCacheRequest,
    pub(super) verify_cache_request: IUIAutomationCacheRequest,
    pub(super) snapshots: RefCell<SnapshotStore>,
}

type WorkerJob = Box<dyn FnOnce(&UiaWorkerContext) + Send + 'static>;

static WORKER_TX: Mutex<Option<Sender<WorkerJob>>> = Mutex::new(None);

pub(super) fn run_on_worker<T, F>(f: F) -> DesktopResult<T>
where
    T: Send + 'static,
    F: FnOnce(&UiaWorkerContext) -> DesktopResult<T> + Send + 'static,
{
    let tx = get_or_spawn_worker()?;
    let (reply_tx, reply_rx) = mpsc::sync_channel::<DesktopResult<T>>(1);
    let job: WorkerJob = Box::new(move |ctx| {
        let _ = reply_tx.send(f(ctx));
    });

    tx.send(job).map_err(|_| {
        DesktopError::Internal("Luồng nền Windows UI Automation không còn phản hồi.".into())
    })?;

    reply_rx.recv().map_err(|_| {
        DesktopError::Internal("Không nhận được kết quả từ luồng nền Windows UI Automation.".into())
    })?
}

fn get_or_spawn_worker() -> DesktopResult<Sender<WorkerJob>> {
    let mut guard = WORKER_TX
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(tx) = guard.as_ref() {
        return Ok(tx.clone());
    }

    let (job_tx, job_rx) = mpsc::channel::<WorkerJob>();
    let (init_tx, init_rx) = mpsc::sync_channel::<DesktopResult<()>>(1);

    std::thread::Builder::new()
        .name("desktop-uia".into())
        .spawn(move || {
            let _dpi = match CursorDpiContext::enter() {
                Ok(context) => context,
                Err(err) => {
                    let _ = init_tx.send(Err(err));
                    return;
                }
            };
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if hr.is_err() {
                let _ = init_tx.send(Err(DesktopError::Internal(format!(
                    "Không thể khởi tạo COM MTA cho UI Automation (0x{:08X}).",
                    hr.0 as u32
                ))));
                return;
            }

            let ctx = match init_worker_context() {
                Ok(ctx) => {
                    let _ = init_tx.send(Ok(()));
                    ctx
                }
                Err(err) => {
                    let _ = init_tx.send(Err(err));
                    return;
                }
            };

            while let Ok(job) = job_rx.recv() {
                job(&ctx);
            }
        })
        .map_err(|err| {
            DesktopError::Internal(format!(
                "Không thể tạo luồng nền Windows UI Automation: {err}"
            ))
        })?;

    let init_res = init_rx.recv().map_err(|_| {
        DesktopError::Internal("Luồng nền Windows UI Automation dừng đột ngột khi khởi tạo.".into())
    })?;
    init_res?;

    *guard = Some(job_tx.clone());
    Ok(job_tx)
}

fn init_worker_context() -> DesktopResult<UiaWorkerContext> {
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .map_err(map_com_error)?;

    let control_condition = unsafe { automation.ControlViewCondition() }.map_err(map_com_error)?;
    let control_walker = unsafe { automation.ControlViewWalker() }.map_err(map_com_error)?;

    let tree_cache_request = unsafe { automation.CreateCacheRequest() }.map_err(map_com_error)?;
    unsafe {
        tree_cache_request
            .AddProperty(UIA_NamePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_ControlTypePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_BoundingRectanglePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_IsEnabledPropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_IsOffscreenPropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_ProcessIdPropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_ValueValuePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddPattern(UIA_ValuePatternId)
            .map_err(map_com_error)?;
        tree_cache_request
            .SetTreeFilter(&control_condition)
            .map_err(map_com_error)?;
        tree_cache_request
            .SetTreeScope(TreeScope(TreeScope_Element.0 | TreeScope_Children.0))
            .map_err(map_com_error)?;
    }

    let verify_cache_request = unsafe { automation.CreateCacheRequest() }.map_err(map_com_error)?;
    unsafe {
        verify_cache_request
            .AddProperty(UIA_NamePropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_ControlTypePropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_BoundingRectanglePropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_IsOffscreenPropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_ProcessIdPropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_IsEnabledPropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .SetTreeScope(TreeScope_Element)
            .map_err(map_com_error)?;
    }

    Ok(UiaWorkerContext {
        automation,
        control_walker,
        tree_cache_request,
        verify_cache_request,
        snapshots: RefCell::new(SnapshotStore::new()),
    })
}
