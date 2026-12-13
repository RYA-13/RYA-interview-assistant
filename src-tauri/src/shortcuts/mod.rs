use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_specta::Event as _;

use crate::error::AppError;
use crate::windows::{
    nudge_overlay_internal, reset_overlay_position_internal, toggle_click_through_internal,
    toggle_content_protected_internal, toggle_visible_internal,
};

const NUDGE_STEP: i32 = 24;

/// Supported global keyboard shortcut actions for Phase 1 overlay & Phase 4 answer trigger.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Type,
)]
pub enum ShortcutAction {
    ToggleOverlay,
    ToggleClickThrough,
    ToggleContentProtection,
    TriggerAnswer,
    ResetOverlayPosition,
    NudgeUp,
    NudgeDown,
    NudgeLeft,
    NudgeRight,
}

impl ShortcutAction {
    pub const ALL: [Self; 9] = [
        Self::ToggleOverlay,
        Self::ToggleClickThrough,
        Self::ToggleContentProtection,
        Self::TriggerAnswer,
        Self::ResetOverlayPosition,
        Self::NudgeUp,
        Self::NudgeDown,
        Self::NudgeLeft,
        Self::NudgeRight,
    ];

    pub const fn default_accelerator(self) -> &'static str {
        match self {
            Self::ToggleOverlay => "CommandOrControl+Backslash",
            Self::ToggleClickThrough => "CommandOrControl+Shift+I",
            Self::ToggleContentProtection => "CommandOrControl+Shift+H",
            Self::TriggerAnswer => "CommandOrControl+Shift+1",
            Self::ResetOverlayPosition => "CommandOrControl+Shift+0",
            Self::NudgeUp => "CommandOrControl+Alt+ArrowUp",
            Self::NudgeDown => "CommandOrControl+Alt+ArrowDown",
            Self::NudgeLeft => "CommandOrControl+Alt+ArrowLeft",
            Self::NudgeRight => "CommandOrControl+Alt+ArrowRight",
        }
    }
}

/// Registration status for a single shortcut action exposed to the settings UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ShortcutBindingStatus {
    pub action: ShortcutAction,
    pub accelerator: String,
    pub registered: bool,
    pub error: Option<String>,
}

/// Typed event emitted whenever a registered global shortcut is pressed.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct ShortcutTriggeredEvent {
    pub action: ShortcutAction,
    pub accelerator: String,
    pub timestamp_ms: f64,
}

/// Typed event emitted whenever the global shortcut binding table updates.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct ShortcutBindingsEvent(pub Vec<ShortcutBindingStatus>);

/// Thread-safe registry of current shortcut accelerators and OS registration state.
pub struct ShortcutManagerState {
    bindings: Mutex<Vec<ShortcutBindingStatus>>,
    // Only blocking workers take this lock. Shortcut callbacks on the main thread never take it.
    initialized: Mutex<bool>,
}

fn default_bindings() -> Vec<ShortcutBindingStatus> {
    ShortcutAction::ALL
        .into_iter()
        .map(|action| ShortcutBindingStatus {
            action,
            accelerator: action.default_accelerator().into(),
            registered: false,
            error: None,
        })
        .collect()
}

impl Default for ShortcutManagerState {
    fn default() -> Self {
        Self {
            bindings: Mutex::new(default_bindings()),
            initialized: Mutex::new(false),
        }
    }
}

impl ShortcutManagerState {
    pub fn snapshot(&self) -> Vec<ShortcutBindingStatus> {
        self.bindings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

fn has_primary_modifier(mods: Modifiers) -> bool {
    #[allow(deprecated)]
    let super_mod = Modifiers::SUPER;
    mods.contains(Modifiers::CONTROL)
        || mods.contains(Modifiers::ALT)
        || mods.contains(Modifiers::META)
        || mods.contains(super_mod)
}

/// Validates and trims an accelerator string, requiring at least one non-Shift primary modifier.
pub fn validate_accelerator(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Shortcut accelerator cannot be empty".into(),
        ));
    }

    let parsed = Shortcut::from_str(trimmed).map_err(|err| {
        AppError::InvalidInput(format!("Invalid shortcut accelerator '{trimmed}': {err}"))
    })?;

    if !has_primary_modifier(parsed.mods) {
        return Err(AppError::InvalidInput(
            "Global shortcuts must include CommandOrControl, Control, or Alt (Shift alone hijacks typing)".into(),
        ));
    }

    Ok(trimmed.to_string())
}

fn current_timestamp_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn execute_shortcut_action(app: &AppHandle, action: ShortcutAction, accelerator: &str) {
    let _ = ShortcutTriggeredEvent {
        action,
        accelerator: accelerator.to_string(),
        timestamp_ms: current_timestamp_ms(),
    }
    .emit(app);

    let result = match action {
        ShortcutAction::ToggleOverlay => toggle_visible_internal(app).map(|_| ()),
        ShortcutAction::ToggleClickThrough => toggle_click_through_internal(app).map(|_| ()),
        ShortcutAction::ToggleContentProtection => {
            toggle_content_protected_internal(app).map(|_| ())
        }
        ShortcutAction::TriggerAnswer => {
            crate::answer::trigger_answer_from_shortcut(app);
            Ok(())
        }
        ShortcutAction::ResetOverlayPosition => reset_overlay_position_internal(app).map(|_| ()),
        ShortcutAction::NudgeUp => nudge_overlay_internal(app, 0, -NUDGE_STEP).map(|_| ()),
        ShortcutAction::NudgeDown => nudge_overlay_internal(app, 0, NUDGE_STEP).map(|_| ()),
        ShortcutAction::NudgeLeft => nudge_overlay_internal(app, -NUDGE_STEP, 0).map(|_| ()),
        ShortcutAction::NudgeRight => nudge_overlay_internal(app, NUDGE_STEP, 0).map(|_| ()),
    };

    if let Err(err) = result {
        eprintln!("RYA shortcut action {action:?} failed: {err}");
    }
}

fn register_single_shortcut(
    app: &AppHandle,
    action: ShortcutAction,
    accelerator: &str,
) -> ShortcutBindingStatus {
    let acc_owned = accelerator.to_string();
    let res =
        app.global_shortcut()
            .on_shortcut(accelerator, move |app_handle, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    execute_shortcut_action(app_handle, action, &acc_owned);
                }
            });

    match res {
        Ok(()) => ShortcutBindingStatus {
            action,
            accelerator: accelerator.to_string(),
            registered: true,
            error: None,
        },
        Err(err) => ShortcutBindingStatus {
            action,
            accelerator: accelerator.to_string(),
            registered: false,
            error: Some(err.to_string()),
        },
    }
}

fn preference_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("shortcuts.json"))
        .map_err(|e| AppError::Storage(format!("Cannot locate shortcut preferences: {e}")))
}

fn validate_bindings(bindings: &[ShortcutBindingStatus]) -> Result<(), AppError> {
    let mut keys = HashSet::new();
    for binding in bindings {
        let value = validate_accelerator(&binding.accelerator)?;
        let shortcut =
            Shortcut::from_str(&value).map_err(|e| AppError::InvalidInput(e.to_string()))?;
        if !keys.insert(shortcut.id()) {
            return Err(AppError::InvalidInput(format!(
                "Shortcut '{value}' is already assigned"
            )));
        }
    }
    Ok(())
}

fn load_preferences(path: &Path) -> Result<Vec<ShortcutBindingStatus>, AppError> {
    let mut bindings = default_bindings();
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(bindings),
        Err(err) => {
            return Err(AppError::Storage(format!(
                "Cannot read shortcut preferences: {err}"
            )))
        }
    };
    let saved: BTreeMap<ShortcutAction, String> = serde_json::from_slice(&bytes)
        .map_err(|e| AppError::Storage(format!("Invalid shortcut preferences: {e}")))?;
    for binding in &mut bindings {
        if let Some(value) = saved.get(&binding.action) {
            binding.accelerator = validate_accelerator(value)?;
        }
    }
    validate_bindings(&bindings)?;
    Ok(bindings)
}

fn save_preferences(path: &Path, bindings: &[ShortcutBindingStatus]) -> Result<(), AppError> {
    let saved: BTreeMap<_, _> = bindings
        .iter()
        .map(|b| (b.action, &b.accelerator))
        .collect();
    let data = serde_json::to_vec_pretty(&saved).map_err(|e| AppError::Storage(e.to_string()))?;
    // Stage in the same directory so replacing a previous valid file is atomic.
    let staging = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&staging, data)?;
        fs::rename(&staging, path)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(staging);
        return Err(AppError::Storage(format!(
            "Cannot save shortcut preferences: {e}"
        )));
    }
    Ok(())
}

fn publish(app: &AppHandle, state: &ShortcutManagerState, bindings: Vec<ShortcutBindingStatus>) {
    *state.bindings.lock().unwrap_or_else(|e| e.into_inner()) = bindings.clone();
    let _ = ShortcutBindingsEvent(bindings).emit(app);
}

fn initialize(app: &AppHandle, state: &ShortcutManagerState, initialized: &mut bool) {
    if *initialized {
        return;
    }
    let bindings = match preference_path(app).and_then(|path| load_preferences(&path)) {
        Ok(saved) => saved
            .iter()
            .map(|b| register_single_shortcut(app, b.action, &b.accelerator))
            .collect(),
        Err(err) => {
            // Keep an unreadable file intact. Reset from settings can recover it.
            default_bindings()
                .into_iter()
                .map(|mut b| {
                    b.error = Some(err.to_string());
                    b
                })
                .collect()
        }
    };
    publish(app, state, bindings);
    *initialized = true;
}

pub fn spawn_initial_shortcut_registration(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ShortcutManagerState>();
        let mut initialized = state.initialized.lock().unwrap_or_else(|e| e.into_inner());
        initialize(&app, &state, &mut initialized);
    });
}

#[tauri::command]
#[specta::specta]
pub async fn get_shortcut_bindings(app: AppHandle) -> Result<Vec<ShortcutBindingStatus>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ShortcutManagerState>();
        let mut initialized = state.initialized.lock().unwrap_or_else(|e| e.into_inner());
        initialize(&app, &state, &mut initialized);
        state.snapshot()
    })
    .await
    .map_err(|e| AppError::Shortcut(format!("Cannot load shortcut settings: {e}")))
}

// Rebind only actions touched by the user. Unregister the whole affected set first so a reset
// also works when custom accelerators are swapped. On error, restore the exact previous set.
fn apply_preferences(
    live: &mut [ShortcutBindingStatus],
    desired: &[ShortcutBindingStatus],
    edited: Option<ShortcutAction>,
    register: impl Fn(ShortcutAction, &str) -> ShortcutBindingStatus,
    unregister: impl Fn(&str) -> Result<(), AppError>,
    persist: impl FnOnce(&[ShortcutBindingStatus]) -> Result<(), AppError>,
) -> Result<(), AppError> {
    validate_bindings(desired)?;
    let previous = live.to_vec();
    let affected: Vec<usize> = live
        .iter()
        .enumerate()
        .filter(|(i, b)| {
            edited.is_none_or(|action| action == b.action)
                && (!b.registered || b.accelerator != desired[*i].accelerator)
        })
        .map(|(i, _)| i)
        .collect();
    let result = (|| {
        for &i in &affected {
            if live[i].registered {
                unregister(&live[i].accelerator)?;
                live[i].registered = false;
            }
        }
        for &i in &affected {
            live[i] = register(desired[i].action, &desired[i].accelerator);
            if let Some(reason) = &live[i].error {
                return Err(AppError::Shortcut(reason.clone()));
            }
        }
        persist(live)
    })();
    if result.is_err() {
        for &i in &affected {
            let before = &previous[i];
            if live[i].registered
                && (!before.registered || live[i].accelerator != before.accelerator)
            {
                match unregister(&live[i].accelerator) {
                    Ok(()) => live[i].registered = false,
                    Err(e) => live[i].error = Some(e.to_string()),
                }
            }
        }
        for &i in &affected {
            if !live[i].registered {
                let before = &previous[i];
                live[i] = if before.registered {
                    register(before.action, &before.accelerator)
                } else {
                    before.clone()
                };
            }
        }
    }
    result
}

async fn change_preferences(
    app: AppHandle,
    change: Option<(ShortcutAction, String)>,
) -> Result<Vec<ShortcutBindingStatus>, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ShortcutManagerState>();
        let mut initialized = state.initialized.lock().unwrap_or_else(|e| e.into_inner());
        initialize(&app, &state, &mut initialized);
        let path = preference_path(&app)?;
        let mut live = state.snapshot();
        let mut desired = live.clone();
        let edited = match change {
            Some((action, accelerator)) => {
                let slot = desired
                    .iter_mut()
                    .find(|b| b.action == action)
                    .ok_or_else(|| AppError::Shortcut("Shortcut action not found".into()))?;
                slot.accelerator = validate_accelerator(&accelerator)?;
                Some(action)
            }
            None => {
                desired = default_bindings();
                None
            }
        };
        let result = apply_preferences(
            &mut live,
            &desired,
            edited,
            |action, accelerator| register_single_shortcut(&app, action, accelerator),
            |accelerator| {
                app.global_shortcut().unregister(accelerator).map_err(|e| {
                    AppError::Shortcut(format!("Cannot unregister '{accelerator}': {e}"))
                })
            },
            |bindings| save_preferences(&path, bindings),
        );
        publish(&app, &state, live.clone());
        result.map(|()| live)
    })
    .await
    .map_err(|e| AppError::Shortcut(format!("Shortcut settings task failed: {e}")))?
}

#[tauri::command]
#[specta::specta]
pub async fn update_shortcut_binding(
    app: AppHandle,
    action: ShortcutAction,
    accelerator: String,
) -> Result<Vec<ShortcutBindingStatus>, AppError> {
    change_preferences(app, Some((action, accelerator))).await
}

#[tauri::command]
#[specta::specta]
pub async fn reset_shortcut_bindings(
    app: AppHandle,
) -> Result<Vec<ShortcutBindingStatus>, AppError> {
    change_preferences(app, None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_default_accelerators_are_valid_and_distinct() {
        let mut ids = std::collections::HashSet::new();
        for action in ShortcutAction::ALL {
            let normalized = validate_accelerator(action.default_accelerator())
                .expect("default accelerator must be valid");
            let shortcut = Shortcut::from_str(&normalized).expect("parses cleanly");
            assert!(
                ids.insert(shortcut.id()),
                "duplicate default shortcut for {action:?}"
            );
        }
    }

    #[test]
    fn validator_rejects_empty_bare_key_shift_only_and_garbage() {
        assert!(validate_accelerator("").is_err());
        assert!(validate_accelerator("   ").is_err());
        assert!(validate_accelerator("KeyA").is_err());
        assert!(validate_accelerator("A").is_err());
        assert!(validate_accelerator("Shift+A").is_err());
        assert!(validate_accelerator("Shift+KeyA").is_err());
        assert!(validate_accelerator("CommandOrControl+NotARealKeyName").is_err());
        assert_eq!(
            validate_accelerator("  CommandOrControl+1 ").unwrap(),
            "CommandOrControl+1"
        );
    }

    #[test]
    fn custom_bindings_survive_restart_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shortcuts.json");
        let defaults = load_preferences(&path).unwrap();
        let mut custom = defaults.clone();
        custom[0].accelerator = "Control+Shift+Q".to_string();
        custom[0].registered = true;
        save_preferences(&path, &custom).unwrap();

        let restored = load_preferences(&path).unwrap();
        assert_eq!(restored[0].accelerator, custom[0].accelerator);
        assert!(!restored[0].registered);
        assert_eq!(restored[1..], defaults[1..]);
        save_preferences(&path, &defaults).unwrap();
        assert_eq!(load_preferences(&path).unwrap(), defaults);
    }

    #[test]
    fn partial_settings_merge_new_actions_and_reject_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shortcuts.json");
        fs::write(&path, br#"{"ToggleOverlay":"Control+Shift+Q"}"#).unwrap();
        let values = load_preferences(&path).unwrap();
        assert_eq!(values.len(), ShortcutAction::ALL.len());
        assert_eq!(values[0].accelerator, "Control+Shift+Q");
        fs::write(&path, br#"{"ToggleOverlay":"CommandOrControl+Shift+1"}"#).unwrap();
        assert!(matches!(
            load_preferences(&path),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn failed_rebind_and_failed_save_restore_registered_shortcuts() {
        use std::cell::RefCell;
        let mut old = default_bindings();
        for entry in &mut old {
            entry.registered = true;
        }
        let mut desired = old.clone();
        // Includes a swap so recovery must release all new bindings before restoring old ones.
        desired.swap(0, 1);
        desired[0].action = old[0].action;
        desired[1].action = old[1].action;
        for fail_register in [true, false] {
            let mut live = old.clone();
            let os: RefCell<BTreeMap<_, _>> = RefCell::new(
                old.iter()
                    .map(|b| (b.accelerator.clone(), b.action))
                    .collect(),
            );
            let result = apply_preferences(
                &mut live,
                &desired,
                None,
                |action, accelerator| {
                    let mut active = os.borrow_mut();
                    let conflict = active.contains_key(accelerator)
                        || (fail_register
                            && action == desired[1].action
                            && accelerator == desired[1].accelerator);
                    if !conflict {
                        active.insert(accelerator.to_owned(), action);
                    }
                    ShortcutBindingStatus {
                        action,
                        accelerator: accelerator.into(),
                        registered: !conflict,
                        error: conflict.then(|| "in use".into()),
                    }
                },
                |accelerator| {
                    assert!(os.borrow_mut().remove(accelerator).is_some());
                    Ok(())
                },
                |_| Err(AppError::Storage("read-only directory".into())),
            );
            assert!(result.is_err());
            assert_eq!(live, old);
            let active = os.borrow();
            assert_eq!(active.len(), old.len());
            for entry in &old {
                assert_eq!(active.get(&entry.accelerator), Some(&entry.action));
            }
        }
    }
}
