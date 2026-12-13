#[cfg(target_os = "macos")]
mod macos;

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{
    AppHandle, LogicalPosition, Manager, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};
use tauri_specta::Event as _;

use crate::error::AppError;

pub const OVERLAY_LABEL: &str = "overlay";
pub const MAIN_LABEL: &str = "main";
pub const DEFAULT_OVERLAY_WIDTH: u32 = 480;
pub const DEFAULT_OVERLAY_HEIGHT: u32 = 460;
const OVERLAY_MARGIN_X: i32 = 24;
const OVERLAY_MARGIN_TOP: i32 = 48;
const OVERLAY_MARGIN_BOTTOM: i32 = 24;
const MAX_NUDGE_DELTA: i32 = 500;
const GEOMETRY_EVENT_THROTTLE: Duration = Duration::from_millis(120);

/// Live state of the floating overlay window shared with the UI via commands and events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct OverlayState {
    pub visible: bool,
    pub click_through: bool,
    pub content_protected: bool,
    pub always_on_top: bool,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Default for OverlayState {
    fn default() -> Self {
        Self {
            visible: true,
            click_through: false,
            content_protected: true,
            always_on_top: true,
            x: 80,
            y: 80,
            width: DEFAULT_OVERLAY_WIDTH,
            height: DEFAULT_OVERLAY_HEIGHT,
        }
    }
}

/// Typed event emitted whenever overlay visibility, click-through, protection, or bounds change.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct OverlayStateEvent(pub OverlayState);

/// Runtime verification report for Phase 0 Spike 1 (overlay transparency & content protection).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct OverlayDiagnosticReport {
    pub overlay_exists: bool,
    pub visible: bool,
    pub decorated: bool,
    pub always_on_top: bool,
    pub content_protected: bool,
    pub click_through: bool,
    pub os_content_protected: Option<bool>,
    pub os_ignores_mouse_events: Option<bool>,
    pub os_transparent: Option<bool>,
    pub macos_private_api_enabled: bool,
    pub platform: String,
    pub notes: String,
}

/// Thread-safe runtime state for overlay window tracking.
pub struct OverlayManagerState {
    inner: Mutex<OverlayState>,
    last_geometry_emit: Mutex<Option<Instant>>,
    geometry_seq: AtomicU32,
}

impl Default for OverlayManagerState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(OverlayState::default()),
            last_geometry_emit: Mutex::new(None),
            geometry_seq: AtomicU32::new(0),
        }
    }
}

impl OverlayManagerState {
    pub fn snapshot(&self) -> OverlayState {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

fn sanitize_scale(scale_factor: f64) -> f64 {
    if scale_factor > 0.0 && scale_factor.is_finite() {
        scale_factor
    } else {
        1.0
    }
}

/// Converts physical pixel coordinates to logical points using `scale_factor`.
pub fn to_logical_coords(x: i32, y: i32, scale_factor: f64) -> (i32, i32) {
    let scale = sanitize_scale(scale_factor);
    (
        (f64::from(x) / scale).round() as i32,
        (f64::from(y) / scale).round() as i32,
    )
}

/// Converts physical pixel dimensions to logical dimensions using `scale_factor`.
pub fn to_logical_size(width: u32, height: u32, scale_factor: f64) -> (u32, u32) {
    let scale = sanitize_scale(scale_factor);
    (
        ((f64::from(width) / scale).round() as u32).max(1),
        ((f64::from(height) / scale).round() as u32).max(1),
    )
}

/// Computes the default logical position for the overlay: top centre, next to the camera, so
/// reading it keeps the eyes near the person on the call.
pub fn compute_default_overlay_position(
    monitor_pos: (i32, i32),
    monitor_size: (u32, u32),
    scale_factor: f64,
    overlay_size: (u32, u32),
) -> (i32, i32) {
    let (origin_x, origin_y) = to_logical_coords(monitor_pos.0, monitor_pos.1, scale_factor);
    let (width_logical_u, height_logical_u) =
        to_logical_size(monitor_size.0, monitor_size.1, scale_factor);
    let width_logical = width_logical_u as i32;
    let height_logical = height_logical_u as i32;

    let overlay_w = overlay_size.0 as i32;
    let overlay_h = overlay_size.1 as i32;

    let x_min = origin_x + OVERLAY_MARGIN_X;
    let x_max = (origin_x + width_logical - overlay_w - OVERLAY_MARGIN_X).max(x_min);
    let x_center = (origin_x + (width_logical - overlay_w) / 2).clamp(x_min, x_max);
    let y_min = origin_y + OVERLAY_MARGIN_TOP;
    let y_max = (origin_y + height_logical - overlay_h - OVERLAY_MARGIN_BOTTOM).max(y_min);

    (x_center, y_min.min(y_max))
}

/// Clamps keyboard-driven overlay movement inside logical monitor bounds.
pub fn clamp_nudge_position(
    current: (i32, i32),
    delta: (i32, i32),
    bounds_min: (i32, i32),
    bounds_max: (i32, i32),
) -> (i32, i32) {
    let max_x = bounds_max.0.max(bounds_min.0);
    let max_y = bounds_max.1.max(bounds_min.1);
    let next_x = current.0.saturating_add(delta.0).clamp(bounds_min.0, max_x);
    let next_y = current.1.saturating_add(delta.1).clamp(bounds_min.1, max_y);
    (next_x, next_y)
}

/// Pure helper determining whether a throttled geometry emit can fire immediately.
pub fn can_emit_immediately(last_emit: Option<Instant>, now: Instant, throttle: Duration) -> bool {
    last_emit.is_none_or(|prev| now.duration_since(prev) >= throttle)
}

fn platform_info() -> (&'static str, bool, &'static str) {
    #[cfg(target_os = "macos")]
    {
        (
            "macos",
            macos::MACOS_PRIVATE_API_ENABLED,
            macos::platform_notes(),
        )
    }
    #[cfg(target_os = "windows")]
    {
        (
            "windows",
            false,
            "Windows uses SetWindowDisplayAffinity via set_content_protected(true).",
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        (
            std::env::consts::OS,
            false,
            "Content protection support varies by desktop compositor.",
        )
    }
}

fn overlay_window(app: &AppHandle) -> Result<WebviewWindow, AppError> {
    app.get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| AppError::Window("Overlay window is not initialized".into()))
}

fn emit_overlay_state(app: &AppHandle, state: &OverlayState) {
    let _ = OverlayStateEvent(state.clone()).emit(app);
}

fn resolve_default_position_for_app(app: &AppHandle, width: u32, height: u32) -> (i32, i32) {
    let monitor = app
        .get_webview_window(MAIN_LABEL)
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());

    match monitor {
        Some(m) => {
            let pos = m.position();
            let size = m.size();
            compute_default_overlay_position(
                (pos.x, pos.y),
                (size.width, size.height),
                m.scale_factor(),
                (width, height),
            )
        }
        None => (80, 80),
    }
}

type LogicalBounds = ((i32, i32), (i32, i32));

fn monitor_logical_bounds(
    window: &WebviewWindow,
    overlay_width: u32,
    overlay_height: u32,
) -> Result<LogicalBounds, AppError> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| AppError::Window("No active monitor available to clamp overlay bounds".into()))?;

    let scale = monitor.scale_factor();
    let pos = monitor.position();
    let size = monitor.size();
    let (min_x, min_y) = to_logical_coords(pos.x, pos.y, scale);
    let (mon_w_u, mon_h_u) = to_logical_size(size.width, size.height, scale);
    let max_x = min_x + (mon_w_u as i32) - (overlay_width as i32);
    let max_y = min_y + (mon_h_u as i32) - (overlay_height as i32);
    Ok(((min_x, min_y), (max_x.max(min_x), max_y.max(min_y))))
}

/// Creates and configures the floating transparent overlay window during app setup.
pub fn setup_overlay_window(app: &AppHandle) -> Result<(), AppError> {
    let initial = OverlayState::default();
    let (init_x, init_y) = resolve_default_position_for_app(app, initial.width, initial.height);

    let builder = WebviewWindowBuilder::new(
        app,
        OVERLAY_LABEL,
        WebviewUrl::App("index.html?window=overlay".into()),
    )
    .title("RYA Overlay")
    .inner_size(f64::from(initial.width), f64::from(initial.height))
    .min_inner_size(360.0, 280.0)
    .position(f64::from(init_x), f64::from(init_y))
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .always_on_top(initial.always_on_top)
    .visible_on_all_workspaces(true)
    .content_protected(initial.content_protected)
    .skip_taskbar(true)
    .focused(false)
    .resizable(true)
    .visible(initial.visible);

    let overlay = builder
        .build()
        .map_err(|e| AppError::Window(format!("Failed to build overlay window: {e}")))?;

    overlay
        .set_ignore_cursor_events(initial.click_through)
        .map_err(|e| AppError::Window(format!("Failed to set overlay cursor events: {e}")))?;

    #[cfg(target_os = "macos")]
    macos::allow_over_full_screen(&overlay);

    let state = OverlayState {
        x: init_x,
        y: init_y,
        ..initial
    };

    {
        let manager = app.state::<OverlayManagerState>();
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        *guard = state.clone();
    }

    emit_overlay_state(app, &state);
    Ok(())
}

/// Handles overlay hide-on-close, coordinate/size tracking, and clean shutdown when main closes.
pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    let label = window.label();
    if label == OVERLAY_LABEL {
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = apply_visible(window.app_handle(), false);
            }
            WindowEvent::Moved(phys_pos) => {
                sync_overlay_moved(
                    window.app_handle(),
                    *phys_pos,
                    window.scale_factor().unwrap_or(1.0),
                );
            }
            WindowEvent::Resized(phys_size) => {
                sync_overlay_resized(
                    window.app_handle(),
                    *phys_size,
                    window.scale_factor().unwrap_or(1.0),
                );
            }
            _ => {}
        }
    } else if label == MAIN_LABEL {
        if let WindowEvent::CloseRequested { .. } = event {
            crate::session::stop_session_on_exit_sync(window.app_handle());
            crate::audio::stop_active_capture_sync(window.app_handle());
            window.app_handle().exit(0);
        }
    }
}

fn schedule_geometry_emit(app: &AppHandle, updated: OverlayState) {
    let manager = app.state::<OverlayManagerState>();
    let seq = manager.geometry_seq.fetch_add(1, Ordering::SeqCst).wrapping_add(1);

    let emit_now = {
        let mut last = manager
            .last_geometry_emit
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let ready = can_emit_immediately(*last, now, GEOMETRY_EVENT_THROTTLE);
        if ready {
            *last = Some(now);
        }
        ready
    };

    if emit_now {
        emit_overlay_state(app, &updated);
        return;
    }

    // Trailing emit guarantees the final drag/resize position reaches the UI after throttle settles.
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(GEOMETRY_EVENT_THROTTLE).await;
        let manager = app_clone.state::<OverlayManagerState>();
        if manager.geometry_seq.load(Ordering::SeqCst) == seq {
            {
                let mut last = manager
                    .last_geometry_emit
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                *last = Some(Instant::now());
            }
            let latest = manager.snapshot();
            emit_overlay_state(&app_clone, &latest);
        }
    });
}

fn sync_overlay_moved(app: &AppHandle, phys_pos: PhysicalPosition<i32>, scale_factor: f64) {
    let (logical_x, logical_y) = to_logical_coords(phys_pos.x, phys_pos.y, scale_factor);

    let manager = app.state::<OverlayManagerState>();
    let updated = {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.x == logical_x && guard.y == logical_y {
            return;
        }
        guard.x = logical_x;
        guard.y = logical_y;
        guard.clone()
    };

    schedule_geometry_emit(app, updated);
}

fn sync_overlay_resized(app: &AppHandle, phys_size: PhysicalSize<u32>, scale_factor: f64) {
    let (logical_w, logical_h) = to_logical_size(phys_size.width, phys_size.height, scale_factor);

    let manager = app.state::<OverlayManagerState>();
    let updated = {
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.width == logical_w && guard.height == logical_h {
            return;
        }
        guard.width = logical_w;
        guard.height = logical_h;
        guard.clone()
    };

    schedule_geometry_emit(app, updated);
}

pub fn apply_visible(app: &AppHandle, visible: bool) -> Result<OverlayState, AppError> {
    let overlay = overlay_window(app)?;
    let snapshot = app.state::<OverlayManagerState>().snapshot();

    if visible {
        // Apply protection, always-on-top, and click-through flags before showing the window.
        overlay
            .set_content_protected(snapshot.content_protected)
            .map_err(|e| AppError::Window(format!("Failed to apply content protection: {e}")))?;
        overlay
            .set_always_on_top(snapshot.always_on_top)
            .map_err(|e| AppError::Window(format!("Failed to apply always_on_top: {e}")))?;
        overlay
            .set_ignore_cursor_events(snapshot.click_through)
            .map_err(|e| AppError::Window(format!("Failed to apply click-through: {e}")))?;
        overlay
            .show()
            .map_err(|e| AppError::Window(format!("Failed to show overlay: {e}")))?;
    } else {
        overlay
            .hide()
            .map_err(|e| AppError::Window(format!("Failed to hide overlay: {e}")))?;
    }

    let next = {
        let manager = app.state::<OverlayManagerState>();
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.visible = visible;
        guard.clone()
    };

    emit_overlay_state(app, &next);
    Ok(next)
}

pub fn toggle_visible_internal(app: &AppHandle) -> Result<OverlayState, AppError> {
    let current = app.state::<OverlayManagerState>().snapshot();
    apply_visible(app, !current.visible)
}

pub fn apply_click_through(app: &AppHandle, click_through: bool) -> Result<OverlayState, AppError> {
    let overlay = overlay_window(app)?;
    overlay
        .set_ignore_cursor_events(click_through)
        .map_err(|e| AppError::Window(format!("Failed to toggle click-through: {e}")))?;

    let next = {
        let manager = app.state::<OverlayManagerState>();
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.click_through = click_through;
        guard.clone()
    };

    emit_overlay_state(app, &next);
    Ok(next)
}

pub fn toggle_click_through_internal(app: &AppHandle) -> Result<OverlayState, AppError> {
    let current = app.state::<OverlayManagerState>().snapshot();
    apply_click_through(app, !current.click_through)
}

pub fn apply_content_protected(app: &AppHandle, protected: bool) -> Result<OverlayState, AppError> {
    let overlay = overlay_window(app)?;
    overlay
        .set_content_protected(protected)
        .map_err(|e| AppError::Window(format!("Failed to toggle content protection: {e}")))?;

    let next = {
        let manager = app.state::<OverlayManagerState>();
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.content_protected = protected;
        guard.clone()
    };

    emit_overlay_state(app, &next);
    Ok(next)
}

pub fn toggle_content_protected_internal(app: &AppHandle) -> Result<OverlayState, AppError> {
    let current = app.state::<OverlayManagerState>().snapshot();
    apply_content_protected(app, !current.content_protected)
}

pub fn nudge_overlay_internal(
    app: &AppHandle,
    dx: i32,
    dy: i32,
) -> Result<OverlayState, AppError> {
    if dx.abs() > MAX_NUDGE_DELTA || dy.abs() > MAX_NUDGE_DELTA {
        return Err(AppError::InvalidInput(format!(
            "Nudge delta must be within -{MAX_NUDGE_DELTA}..={MAX_NUDGE_DELTA} logical pixels"
        )));
    }

    let overlay = overlay_window(app)?;
    let snapshot = app.state::<OverlayManagerState>().snapshot();
    let (actual_w, actual_h) = overlay
        .inner_size()
        .ok()
        .map(|s| to_logical_size(s.width, s.height, overlay.scale_factor().unwrap_or(1.0)))
        .unwrap_or((snapshot.width, snapshot.height));

    let (bounds_min, bounds_max) = monitor_logical_bounds(&overlay, actual_w, actual_h)?;
    let (next_x, next_y) =
        clamp_nudge_position((snapshot.x, snapshot.y), (dx, dy), bounds_min, bounds_max);

    overlay
        .set_position(LogicalPosition::new(f64::from(next_x), f64::from(next_y)))
        .map_err(|e| AppError::Window(format!("Failed to move overlay: {e}")))?;

    let next = {
        let manager = app.state::<OverlayManagerState>();
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.x = next_x;
        guard.y = next_y;
        guard.width = actual_w;
        guard.height = actual_h;
        guard.clone()
    };

    emit_overlay_state(app, &next);
    Ok(next)
}

pub fn reset_overlay_position_internal(app: &AppHandle) -> Result<OverlayState, AppError> {
    let overlay = overlay_window(app)?;
    let snapshot = app.state::<OverlayManagerState>().snapshot();
    let (actual_w, actual_h) = overlay
        .inner_size()
        .ok()
        .map(|s| to_logical_size(s.width, s.height, overlay.scale_factor().unwrap_or(1.0)))
        .unwrap_or((snapshot.width, snapshot.height));
    let (next_x, next_y) = resolve_default_position_for_app(app, actual_w, actual_h);

    overlay
        .set_position(LogicalPosition::new(f64::from(next_x), f64::from(next_y)))
        .map_err(|e| AppError::Window(format!("Failed to reset overlay position: {e}")))?;

    let next = {
        let manager = app.state::<OverlayManagerState>();
        let mut guard = manager.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.x = next_x;
        guard.y = next_y;
        guard.width = actual_w;
        guard.height = actual_h;
        guard.clone()
    };

    emit_overlay_state(app, &next);
    Ok(next)
}

#[tauri::command]
#[specta::specta]
pub fn get_overlay_state(
    state: tauri::State<'_, OverlayManagerState>,
) -> Result<OverlayState, AppError> {
    Ok(state.snapshot())
}

#[tauri::command]
#[specta::specta]
pub fn set_overlay_visible(app: AppHandle, visible: bool) -> Result<OverlayState, AppError> {
    apply_visible(&app, visible)
}

#[tauri::command]
#[specta::specta]
pub fn toggle_overlay_visible(app: AppHandle) -> Result<OverlayState, AppError> {
    toggle_visible_internal(&app)
}

#[tauri::command]
#[specta::specta]
pub fn set_overlay_click_through(
    app: AppHandle,
    click_through: bool,
) -> Result<OverlayState, AppError> {
    apply_click_through(&app, click_through)
}

#[tauri::command]
#[specta::specta]
pub fn toggle_overlay_click_through(app: AppHandle) -> Result<OverlayState, AppError> {
    toggle_click_through_internal(&app)
}

#[tauri::command]
#[specta::specta]
pub fn set_overlay_content_protected(
    app: AppHandle,
    content_protected: bool,
) -> Result<OverlayState, AppError> {
    apply_content_protected(&app, content_protected)
}

#[tauri::command]
#[specta::specta]
pub fn toggle_overlay_content_protected(app: AppHandle) -> Result<OverlayState, AppError> {
    toggle_content_protected_internal(&app)
}

#[tauri::command]
#[specta::specta]
pub fn nudge_overlay(app: AppHandle, dx: i32, dy: i32) -> Result<OverlayState, AppError> {
    nudge_overlay_internal(&app, dx, dy)
}

#[tauri::command]
#[specta::specta]
pub fn reset_overlay_position(app: AppHandle) -> Result<OverlayState, AppError> {
    reset_overlay_position_internal(&app)
}

#[tauri::command]
#[specta::specta]
pub async fn probe_overlay_capabilities(
    app: AppHandle,
    state: tauri::State<'_, OverlayManagerState>,
) -> Result<OverlayDiagnosticReport, AppError> {
    let snapshot = state.snapshot();
    let (platform, macos_private_api_enabled, notes) = platform_info();

    let Some(overlay) = app.get_webview_window(OVERLAY_LABEL) else {
        return Ok(OverlayDiagnosticReport {
            overlay_exists: false,
            visible: false,
            decorated: false,
            always_on_top: false,
            content_protected: snapshot.content_protected,
            click_through: snapshot.click_through,
            os_content_protected: None,
            os_ignores_mouse_events: None,
            os_transparent: None,
            macos_private_api_enabled,
            platform: platform.into(),
            notes: notes.into(),
        });
    };

    let visible = overlay.is_visible().unwrap_or(snapshot.visible);
    let decorated = overlay.is_decorated().unwrap_or(false);
    let always_on_top = overlay.is_always_on_top().unwrap_or(snapshot.always_on_top);

    #[cfg(target_os = "macos")]
    let os_inspection = macos::inspect_ns_window(&app, &overlay).await;
    #[cfg(not(target_os = "macos"))]
    let os_inspection: Option<()> = None;

    #[cfg(target_os = "macos")]
    let (os_content_protected, os_ignores_mouse_events, os_transparent) = match os_inspection {
        Some(info) => (
            Some(info.os_content_protected),
            Some(info.os_ignores_mouse_events),
            Some(info.os_transparent),
        ),
        None => (None, None, None),
    };
    #[cfg(not(target_os = "macos"))]
    let (os_content_protected, os_ignores_mouse_events, os_transparent) = {
        let _ = os_inspection;
        (None, None, None)
    };

    Ok(OverlayDiagnosticReport {
        overlay_exists: true,
        visible,
        decorated,
        always_on_top,
        content_protected: snapshot.content_protected,
        click_through: snapshot.click_through,
        os_content_protected,
        os_ignores_mouse_events,
        os_transparent,
        macos_private_api_enabled,
        platform: platform.into(),
        notes: notes.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_overlay_position_places_top_centre_on_retina() {
        let (x, y) = compute_default_overlay_position((0, 0), (2880, 1800), 2.0, (440, 300));
        assert_eq!(x, (1440 - 440) / 2);
        assert_eq!(y, OVERLAY_MARGIN_TOP);
    }

    #[test]
    fn default_overlay_position_handles_secondary_monitor_offset_and_zero_scale() {
        let (x, y) = compute_default_overlay_position((-1920, 0), (1920, 1080), 0.0, (440, 300));
        assert_eq!(x, -1920 + (1920 - 440) / 2);
        assert_eq!(y, OVERLAY_MARGIN_TOP);
    }

    #[test]
    fn nudge_clamps_inside_monitor_bounds() {
        assert_eq!(
            clamp_nudge_position((20, 30), (-100, -100), (0, 0), (1000, 600)),
            (0, 0)
        );
        assert_eq!(
            clamp_nudge_position((980, 590), (50, 50), (0, 0), (1000, 600)),
            (1000, 600)
        );
        assert_eq!(
            clamp_nudge_position((500, 300), (24, -12), (0, 0), (1000, 600)),
            (524, 288)
        );
    }

    #[test]
    fn throttle_helper_allows_first_and_respects_interval() {
        let t0 = Instant::now();
        assert!(can_emit_immediately(None, t0, GEOMETRY_EVENT_THROTTLE));
        assert!(!can_emit_immediately(
            Some(t0),
            t0 + Duration::from_millis(40),
            GEOMETRY_EVENT_THROTTLE
        ));
        assert!(can_emit_immediately(
            Some(t0),
            t0 + Duration::from_millis(120),
            GEOMETRY_EVENT_THROTTLE
        ));
    }

    #[test]
    fn default_overlay_state_starts_protected_and_interactive() {
        let state = OverlayState::default();
        assert!(state.visible);
        assert!(state.content_protected);
        assert!(state.always_on_top);
        assert!(!state.click_through);
    }
}
