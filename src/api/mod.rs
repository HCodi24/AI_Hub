pub mod addons;
pub mod attachments;
pub mod chat;
pub mod config;
pub mod debate;
mod component_preview;
mod demo;
#[cfg(windows)]
pub mod desktop;
pub mod dev;
pub mod extensions;
pub mod folder;
pub mod mcp;
pub mod memory;
pub mod mutis;
pub mod pets;
pub mod providers;
pub mod static_ui;
pub mod cad;
pub mod system;
pub mod terminal;
pub mod verify;
pub mod webtest;

mod error;
mod local_host;
mod preview_proxy;
mod router;

pub(crate) use error::{ApiError, ApiResult};
pub use router::router;

#[cfg(test)]
mod tests;
