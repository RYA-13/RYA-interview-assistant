pub mod answer;
pub mod audio;
pub mod error;
pub mod llm;
pub mod permissions;
pub mod profile;
pub mod session;
pub mod shortcuts;
pub mod storage;
pub mod stt;
pub mod windows;

use std::path::PathBuf;

use specta_typescript::Typescript;
use tauri::{Manager, RunEvent};
use tauri_specta::{collect_commands, collect_events, Builder};

use crate::answer::account::{get_account_status, login_account, logout_account};
use crate::answer::{
    cancel_answer, get_answer_settings, get_answer_state, list_session_answers,
    list_provider_models, save_answer_settings, start_answer, AnswerManager, AnswerStateEvent,
};
use crate::audio::check::{
    list_audio_devices, microphone_check_reading, start_microphone_check, stop_microphone_check,
    test_speaker, AudioCheckManager,
};
use crate::audio::{
    get_system_audio_spike_status, probe_system_audio_permission, request_system_audio_permission,
    start_system_audio_spike, stop_active_capture_sync, stop_system_audio_spike, AudioSpikeManager,
    SystemAudioLevelEvent, SystemAudioStateEvent,
};
use crate::permissions::{
    get_permission_status, open_privacy_settings, request_microphone_permission, restart_app,
};
use crate::profile::{
    clear_candidate_profile, get_candidate_profile, get_profile_limits, import_resume_file,
    save_candidate_profile,
};
use crate::session::{
    delete_saved_session, get_session_status, get_session_transcript, list_saved_sessions,
    set_auto_answer, start_interview_session, stop_interview_session, stop_session_on_exit_sync,
    SessionAudioLevelEvent, SessionManager, SessionStateEvent, TranscriptPartialEvent,
    TranscriptTurnCommittedEvent,
};
use crate::session::{research::research_company, setup::start_configured_session};
use crate::shortcuts::{
    get_shortcut_bindings, reset_shortcut_bindings, spawn_initial_shortcut_registration,
    update_shortcut_binding, ShortcutBindingsEvent, ShortcutManagerState, ShortcutTriggeredEvent,
};
use crate::storage::keychain::{
    delete_secret_key, get_secret_key_status, save_secret_key, CredentialManager,
};
use crate::storage::sqlite::SessionRepository;
use crate::stt::{
    get_apple_speech_status, get_stt_settings, request_apple_speech_permission, save_stt_settings,
};
use crate::windows::{
    get_overlay_state, handle_window_event, nudge_overlay, probe_overlay_capabilities,
    reset_overlay_position, set_overlay_click_through, set_overlay_content_protected,
    set_overlay_visible, setup_overlay_window, toggle_overlay_click_through,
    toggle_overlay_content_protected, toggle_overlay_visible, OverlayManagerState,
    OverlayStateEvent,
};

/// Builds the typed `tauri-specta` command and event bridge shared between runtime and binding export.
pub fn create_specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            get_overlay_state,
            set_overlay_visible,
            toggle_overlay_visible,
            set_overlay_click_through,
            toggle_overlay_click_through,
            set_overlay_content_protected,
            toggle_overlay_content_protected,
            nudge_overlay,
            reset_overlay_position,
            probe_overlay_capabilities,
            get_shortcut_bindings,
            update_shortcut_binding,
            reset_shortcut_bindings,
            probe_system_audio_permission,
            request_system_audio_permission,
            start_system_audio_spike,
            stop_system_audio_spike,
            get_system_audio_spike_status,
            get_secret_key_status,
            save_secret_key,
            delete_secret_key,
            start_interview_session,
            start_configured_session,
            list_audio_devices,
            start_microphone_check,
            microphone_check_reading,
            stop_microphone_check,
            test_speaker,
            research_company,
            stop_interview_session,
            set_auto_answer,
            get_session_status,
            get_session_transcript,
            list_saved_sessions,
            delete_saved_session,
            import_resume_file,
            get_candidate_profile,
            save_candidate_profile,
            clear_candidate_profile,
            get_profile_limits,
            get_answer_state,
            start_answer,
            cancel_answer,
            get_answer_settings,
            save_answer_settings,
            list_provider_models,
            list_session_answers,
            get_account_status,
            login_account,
            logout_account,
            get_stt_settings,
            save_stt_settings,
            get_apple_speech_status,
            request_apple_speech_permission,
            get_permission_status,
            request_microphone_permission,
            open_privacy_settings,
            restart_app,
        ])
        .events(collect_events![
            OverlayStateEvent,
            ShortcutBindingsEvent,
            ShortcutTriggeredEvent,
            SystemAudioStateEvent,
            SystemAudioLevelEvent,
            SessionStateEvent,
            TranscriptPartialEvent,
            TranscriptTurnCommittedEvent,
            SessionAudioLevelEvent,
            AnswerStateEvent,
        ])
        .mocks()
}

pub fn bindings_output_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/bindings.ts")
}

fn render_bindings_to_string(builder: &Builder<tauri::Wry>) -> Result<String, String> {
    let temp_dir = std::env::temp_dir();
    let temp_path = temp_dir.join(format!("rya-bindings-{}.ts", std::process::id()));
    builder
        .export(
            Typescript::default().header("/* eslint-disable */\n"),
            &temp_path,
        )
        .map_err(|e| format!("Failed to render TypeScript bindings: {e}"))?;
    let content = std::fs::read_to_string(&temp_path)
        .map_err(|e| format!("Failed to read rendered bindings: {e}"))?;
    let _ = std::fs::remove_file(&temp_path);
    Ok(content)
}

pub fn export_bindings(builder: &Builder<tauri::Wry>) -> Result<PathBuf, String> {
    let out_path = bindings_output_path();
    let rendered = render_bindings_to_string(builder)?;
    let existing = std::fs::read_to_string(&out_path).ok();
    if existing.as_deref() != Some(rendered.as_str()) {
        std::fs::write(&out_path, rendered)
            .map_err(|e| format!("Failed to write TypeScript bindings: {e}"))?;
    }
    Ok(out_path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = create_specta_builder();

    #[cfg(debug_assertions)]
    export_bindings(&builder).expect("Failed to export TypeScript bindings");

    let app = tauri::Builder::default()
        .manage(OverlayManagerState::default())
        .manage(ShortcutManagerState::default())
        .manage(AudioSpikeManager::default())
        .manage(AudioCheckManager::default())
        .manage(CredentialManager::default())
        .manage(SessionManager::default())
        .manage(AnswerManager::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Used only from Rust (`import_resume_file`); no dialog permission is granted to webviews.
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(builder.invoke_handler())
        .on_window_event(handle_window_event)
        .setup(move |app| {
            builder.mount_events(app);

            let db_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
            let repo = SessionRepository::open(&db_dir.join("rya.sqlite3"))?;
            // No session can be live yet, so any still marked open was cut off by a crash.
            if let Err(err) = repo.close_orphaned_sessions() {
                eprintln!("RYA could not repair unfinished sessions: {err}");
            }
            app.manage(repo);

            setup_overlay_window(app.handle())?;
            spawn_initial_shortcut_registration(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building RYA Interview Assistant");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            crate::audio::check::stop_on_exit(app_handle);
            stop_session_on_exit_sync(app_handle);
            stop_active_capture_sync(app_handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_typescript_bindings() {
        let builder = create_specta_builder();
        let path = export_bindings(&builder).expect("bindings export must succeed");
        let generated = std::fs::read_to_string(&path).expect("generated bindings.ts must exist");
        assert!(!generated.contains("@ts-nocheck"));

        for expected in [
            "getOverlayState",
            "setOverlayVisible",
            "setOverlayClickThrough",
            "setOverlayContentProtected",
            "probeOverlayCapabilities",
            "getShortcutBindings",
            "updateShortcutBinding",
            "probeSystemAudioPermission",
            "requestSystemAudioPermission",
            "startSystemAudioSpike",
            "stopSystemAudioSpike",
            "getSecretKeyStatus",
            "saveSecretKey",
            "deleteSecretKey",
            "startInterviewSession",
            "stopInterviewSession",
            "setAutoAnswer",
            "getSessionStatus",
            "getSessionTranscript",
            "listSavedSessions",
            "deleteSavedSession",
            "importResumeFile",
            "getCandidateProfile",
            "saveCandidateProfile",
            "clearCandidateProfile",
            "getProfileLimits",
            "getAnswerState",
            "startAnswer",
            "cancelAnswer",
            "getAnswerSettings",
            "saveAnswerSettings",
            "listSessionAnswers",
            "getAccountStatus",
            "loginAccount",
            "logoutAccount",
            "getSttSettings",
            "saveSttSettings",
            "getAppleSpeechStatus",
            "requestAppleSpeechPermission",
            "getPermissionStatus",
            "requestMicrophonePermission",
            "openPrivacySettings",
            "restartApp",
            "answerStateEvent",
            "overlayStateEvent",
            "shortcutBindingsEvent",
            "shortcutTriggeredEvent",
            "systemAudioStateEvent",
            "systemAudioLevelEvent",
            "sessionStateEvent",
            "transcriptPartialEvent",
            "transcriptTurnCommittedEvent",
            "sessionAudioLevelEvent",
            "mockCommands",
        ] {
            assert!(
                generated.contains(expected),
                "generated bindings.ts is missing '{expected}'"
            );
        }
    }

    /// The three places a command must be listed drift apart silently: the runtime handler
    /// (`collect_commands!`), the build manifest that generates `allow-*` permissions, and the
    /// window capabilities. A command missing from any of them only fails in the built app.
    mod acl {
        use std::collections::BTreeSet;

        const LIB_RS: &str = include_str!("lib.rs");
        const BUILD_RS: &str = include_str!("../build.rs");
        const MAIN_CAPABILITY: &str = include_str!("../capabilities/main.json");
        const OVERLAY_CAPABILITY: &str = include_str!("../capabilities/overlay.json");

        /// Command names listed in the `collect_commands!` block of `lib.rs`.
        fn handler_commands() -> BTreeSet<String> {
            let block = LIB_RS
                .split("collect_commands![")
                .nth(1)
                .and_then(|rest| rest.split(']').next())
                .expect("collect_commands! block");
            block
                .split(',')
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect()
        }

        fn manifest_commands() -> BTreeSet<String> {
            let block = BUILD_RS
                .split(".commands(&[")
                .nth(1)
                .and_then(|rest| rest.split("])").next())
                .expect("commands manifest");
            block
                .lines()
                .map(str::trim)
                .filter(|line| line.starts_with('"'))
                .map(|line| line.trim_end_matches(',').trim_matches('"').to_owned())
                .collect()
        }

        fn granted(capability: &str) -> BTreeSet<String> {
            let json: serde_json::Value = serde_json::from_str(capability).unwrap();
            json["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|p| p.as_str()?.strip_prefix("allow-"))
                .map(|name| name.replace('-', "_"))
                .collect()
        }

        #[test]
        fn handler_manifest_and_main_window_list_the_same_commands() {
            let handler = handler_commands();
            assert!(handler.len() > 40, "parsed too few commands: {handler:?}");
            assert_eq!(handler, manifest_commands(), "lib.rs and build.rs disagree");
            assert_eq!(handler, granted(MAIN_CAPABILITY), "main.json does not grant exactly the commands");
        }

        #[test]
        fn the_overlay_only_gets_read_answer_and_end_session_commands() {
            let all = manifest_commands();
            let overlay = granted(OVERLAY_CAPABILITY);
            assert!(overlay.is_subset(&all), "overlay grants unknown commands: {:?}", overlay.difference(&all));
            // The user may end a session from the window they are looking at, but never start one.
            assert!(overlay.contains("stop_interview_session"));
            for forbidden in [
                "save_secret_key",
                "delete_secret_key",
                "start_interview_session",
                "start_configured_session",
                "import_resume_file",
                "save_candidate_profile",
                "update_shortcut_binding",
                "request_microphone_permission",
                "open_privacy_settings",
                "restart_app",
                "login_account",
            ] {
                assert!(!overlay.contains(forbidden), "overlay must not be able to call {forbidden}");
            }
        }
    }
}
