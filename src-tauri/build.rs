fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            // Overlay commands
            "get_overlay_state",
            "set_overlay_visible",
            "toggle_overlay_visible",
            "set_overlay_click_through",
            "toggle_overlay_click_through",
            "set_overlay_content_protected",
            "toggle_overlay_content_protected",
            "nudge_overlay",
            "reset_overlay_position",
            "probe_overlay_capabilities",
            // Shortcut commands
            "get_shortcut_bindings",
            "update_shortcut_binding",
            "reset_shortcut_bindings",
            // Spike 2 system audio commands
            "probe_system_audio_permission",
            "request_system_audio_permission",
            "start_system_audio_spike",
            "stop_system_audio_spike",
            "get_system_audio_spike_status",
            // Keychain secret commands
            "get_secret_key_status",
            "save_secret_key",
            "delete_secret_key",
            // Phase 2 live session & SQLite history commands
            "start_interview_session",
            "start_configured_session",
            "list_audio_devices",
            "start_microphone_check",
            "microphone_check_reading",
            "stop_microphone_check",
            "test_speaker",
            "research_company",
            "stop_interview_session",
            "set_auto_answer",
            "get_session_status",
            "get_session_transcript",
            "list_saved_sessions",
            "delete_saved_session",
            // Phase 3 candidate profile commands
            "import_resume_file",
            "get_candidate_profile",
            "save_candidate_profile",
            "clear_candidate_profile",
            "get_profile_limits",
            // Phase 4 answer, settings and account commands
            "get_answer_state",
            "start_answer",
            "cancel_answer",
            "get_answer_settings",
            "save_answer_settings",
            "list_provider_models",
            "list_session_answers",
            "get_account_status",
            "login_account",
            "logout_account",
            // Speech engine choice and Apple Speech permission
            "get_stt_settings",
            "save_stt_settings",
            "get_apple_speech_status",
            "request_apple_speech_permission",
            // Privacy permission guidance
            "get_permission_status",
            "request_microphone_permission",
            "open_privacy_settings",
            "restart_app",
        ]),
    );

    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
