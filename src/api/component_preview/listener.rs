//! Built pages get an origin of their own. The panel loads them through the preview proxy, which drops the CSP
//! sandbox, so the page must not share a server with the app's API: this one only has the build files.
use super::{failure, serve, ApiResult};
use axum::{http::StatusCode, routing::get, Router};
use std::{collections::HashMap, net::Ipv4Addr, path::PathBuf, sync::LazyLock};
use tokio::{net::TcpListener, sync::Mutex, task::JoinHandle};

type Listeners = HashMap<PathBuf, (u16, JoinHandle<()>)>;
static LISTENERS: LazyLock<Mutex<Listeners>> = LazyLock::new(Default::default);

/// The loopback port serving `builds`, started on the first build.
// shortcut: the port changes when the app restarts, so a preview left open needs "view" again.
pub(super) async fn port(builds: PathBuf) -> ApiResult<u16> {
    let error = |_: std::io::Error| failure(StatusCode::INTERNAL_SERVER_ERROR, "Không thể mở cổng cho trang xem giao diện");
    let mut listeners = LISTENERS.lock().await;
    if let Some((port, _)) = listeners.get(&builds).filter(|(_, task)| !task.is_finished()) {
        return Ok(*port);
    }
    let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(error)?;
    let port = socket.local_addr().map_err(error)?.port();
    let app = Router::new().route("/{id}/{file}", get(serve)).with_state(builds.clone());
    let task = tokio::spawn(async move {
        let _ = axum::serve(socket, app).await;
    });
    listeners.insert(builds, (port, task));
    Ok(port)
}
