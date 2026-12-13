use serde::{Deserialize, Serialize};
use specta::Type;
use thiserror::Error;

/// Structured IPC-safe application error returned across Tauri commands.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Error)]
#[serde(tag = "kind", content = "message")]
pub enum AppError {
    #[error("Window error: {0}")]
    Window(String),

    #[error("Shortcut error: {0}")]
    Shortcut(String),

    #[error("Audio error: {0}")]
    Audio(String),

    #[error("Permission denied: {0}")]
    PermissionDenied(String),

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Storage error: {0}")]
    Storage(String),

    #[error("Parse error: {0}")]
    Parse(String),

    #[error("Network error: {0}")]
    Network(String),

    #[error("Unsupported platform: {0}")]
    UnsupportedPlatform(String),
}
