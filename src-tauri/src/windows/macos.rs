//! macOS-specific overlay window inspection and notes.

use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior, NSWindowSharingType};
use tauri::{AppHandle, WebviewWindow};

/// Indicates `app.macOSPrivateApi` is enabled in `tauri.conf.json` for transparent WKWebView support.
pub const MACOS_PRIVATE_API_ENABLED: bool = true;

/// Real OS-level `NSWindow` flags queried directly on the AppKit main thread.
#[derive(Debug, Clone, Copy)]
pub struct MacOsWindowInspection {
    pub os_content_protected: bool,
    pub os_ignores_mouse_events: bool,
    pub os_transparent: bool,
}

/// Lets the overlay appear above an app running in full screen (a meeting or browser window),
/// which "visible on all workspaces" alone does not cover. Call on the main thread.
pub fn allow_over_full_screen(overlay: &WebviewWindow) {
    let Ok(ptr) = overlay.ns_window() else {
        return;
    };
    if ptr.is_null() {
        return;
    }
    // SAFETY: Called from app setup on the AppKit main thread while `overlay` is live;
    // `WebviewWindow::ns_window()` yields a valid `NSWindow` pointer.
    let ns_window = unsafe { &*(ptr.cast::<NSWindow>()) };
    ns_window.setCollectionBehavior(
        ns_window.collectionBehavior()
            | NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
}

/// Queries `NSWindow` sharing type, mouse-event pass-through, and transparency on the main thread.
pub async fn inspect_ns_window(
    app: &AppHandle,
    overlay: &WebviewWindow,
) -> Option<MacOsWindowInspection> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let overlay_for_main = overlay.clone();

    if app
        .run_on_main_thread(move || {
            let inspection = overlay_for_main.ns_window().ok().and_then(|ptr| {
                if ptr.is_null() {
                    return None;
                }
                // SAFETY: Executed on the macOS AppKit main thread while `overlay_for_main` is live;
                // `WebviewWindow::ns_window()` yields a valid `NSWindow` pointer.
                let ns_window = unsafe { &*(ptr.cast::<NSWindow>()) };
                Some(MacOsWindowInspection {
                    os_content_protected: ns_window.sharingType() == NSWindowSharingType::None,
                    os_ignores_mouse_events: ns_window.ignoresMouseEvents(),
                    os_transparent: !ns_window.isOpaque(),
                })
            });
            let _ = tx.send(inspection);
        })
        .is_err()
    {
        return None;
    }

    rx.await.ok().flatten()
}

/// Human-readable macOS overlay capability notes for Spike 1 verification.
pub fn platform_notes() -> &'static str {
    "macOS uses NSWindowSharingNone via set_content_protected(true) and transparent WKWebView via macOSPrivateApi."
}
