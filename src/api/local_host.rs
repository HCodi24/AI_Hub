use axum::{
    extract::{Request, State},
    http::{Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
#[cfg(windows)]
use axum::http::{
    header::{HOST, ORIGIN},
    HeaderMap,
};

pub(super) async fn enforce_local_host(
    State(port): State<u16>,
    request: Request,
    next: Next,
) -> Response {
    let host = request
        .headers()
        .get("host")
        .and_then(|value| value.to_str().ok());
    let origin = request
        .headers()
        .get("origin")
        .map(|value| value.to_str().unwrap_or_default());
    if !request_allowed(port, host, request.method(), origin) {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    next.run(request).await
}

pub(super) fn request_allowed(
    port: u16,
    host: Option<&str>,
    method: &Method,
    origin: Option<&str>,
) -> bool {
    let ipv4 = format!("127.0.0.1:{port}");
    let localhost = format!("localhost:{port}");
    if !host.is_some_and(|host| host == ipv4 || host.eq_ignore_ascii_case(&localhost)) {
        return false;
    }
    method == Method::GET
        || origin.is_none_or(|origin| {
            origin.eq_ignore_ascii_case(&format!("http://{ipv4}"))
                || origin.eq_ignore_ascii_case(&format!("http://{localhost}"))
        })
}

/// Verifies that a browser `Origin` header is present and its authority matches `Host`.
#[cfg(windows)]
pub(crate) fn origin_matches_host(headers: &HeaderMap) -> bool {
    let host = headers.get(HOST).and_then(|value| value.to_str().ok());
    let origin = headers.get(ORIGIN).and_then(|value| value.to_str().ok());
    origin_authority_matches_host(host, origin)
}

#[cfg(windows)]
pub(crate) fn origin_authority_matches_host(host: Option<&str>, origin: Option<&str>) -> bool {
    let (Some(host), Some(origin)) = (host, origin) else {
        return false;
    };
    let host = host.trim();
    let origin = origin.trim();
    if host.is_empty() || origin.is_empty() {
        return false;
    }
    let Some((scheme, authority)) = origin.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    if authority.is_empty() || authority.contains(['/', '?', '#', '@']) {
        return false;
    }
    authority.eq_ignore_ascii_case(host)
}
