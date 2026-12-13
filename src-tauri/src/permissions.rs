//! macOS privacy permissions a live session depends on, and the helpers that guide the user
//! through fixing them: a read-only status check, a deep link to the right System Settings pane,
//! and a restart (Screen Recording only takes effect for a freshly launched process).
//!
//! Reading a status never shows a prompt.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};

use crate::error::AppError;
use crate::storage::sqlite::SessionRepository;
use crate::stt::apple::AppleSpeechAuthorization;
use crate::stt::SttEngine;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum PermissionState {
    Granted,
    /// Refused, or (for Screen Recording, which macOS does not distinguish) not granted yet.
    Denied,
    NotDetermined,
    /// Blocked by a profile such as parental controls; the user cannot change it.
    Restricted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PermissionStatus {
    pub screen_recording: PermissionState,
    pub microphone: PermissionState,
    pub speech_recognition: PermissionState,
    /// Speech Recognition only matters when Apple Speech is the chosen engine.
    pub speech_required: bool,
}

/// System Settings panes the app may open. A closed set, so the UI cannot ask for any URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum PrivacyPane {
    ScreenRecording,
    Microphone,
    SpeechRecognition,
}

impl PrivacyPane {
    pub const fn settings_url(self) -> &'static str {
        match self {
            Self::ScreenRecording => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
            }
            Self::Microphone => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            Self::SpeechRecognition => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
            }
        }
    }
}

fn from_speech(auth: AppleSpeechAuthorization) -> PermissionState {
    match auth {
        AppleSpeechAuthorization::Authorized => PermissionState::Granted,
        AppleSpeechAuthorization::Denied => PermissionState::Denied,
        AppleSpeechAuthorization::Restricted => PermissionState::Restricted,
        AppleSpeechAuthorization::NotDetermined => PermissionState::NotDetermined,
    }
}

pub fn screen_recording_error() -> AppError {
    AppError::PermissionDenied(
        "Screen Recording permission is required to hear the interviewer (system audio). \
         Turn on RYA in System Settings > Privacy & Security > Screen & System Audio Recording, \
         then restart RYA. macOS only applies this permission to a freshly launched app."
            .into(),
    )
}

/// `None` when the microphone may be used (or macOS will ask on first use).
pub fn microphone_error(state: PermissionState) -> Option<AppError> {
    match state {
        PermissionState::Granted | PermissionState::NotDetermined => None,
        PermissionState::Denied => Some(AppError::PermissionDenied(
            "Microphone permission is required. Turn on RYA in System Settings > Privacy & Security > Microphone, \
             then start the session again."
                .into(),
        )),
        PermissionState::Restricted => Some(AppError::PermissionDenied(
            "The microphone is blocked on this Mac by a restriction (for example Screen Time or a device profile)."
                .into(),
        )),
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::sync::Mutex;
    use std::time::Duration;

    use block2::RcBlock;
    use core_graphics::access::ScreenCaptureAccess;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, Bool};
    use objc2_foundation::NSString;
    use tokio::sync::oneshot;

    use super::PermissionState;

    // `AVCaptureDevice` lives in AVFoundation, which nothing else in the app links.
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    /// `AVMediaTypeAudio`.
    const MEDIA_TYPE_AUDIO: &str = "soun";
    const MICROPHONE_PROMPT_TIMEOUT: Duration = Duration::from_secs(120);

    pub fn screen_recording() -> PermissionState {
        if ScreenCaptureAccess.preflight() {
            PermissionState::Granted
        } else {
            PermissionState::Denied
        }
    }

    /// Asks once; macOS shows the prompt only the first time, afterwards it just returns `false`.
    pub fn request_screen_recording() -> bool {
        ScreenCaptureAccess.preflight() || ScreenCaptureAccess.request()
    }

    pub fn microphone() -> PermissionState {
        let Some(class) = AnyClass::get(c"AVCaptureDevice") else {
            return PermissionState::NotDetermined;
        };
        let media = NSString::from_str(MEDIA_TYPE_AUDIO);
        // SAFETY: Class method taking an NSString and returning an NSInteger (AVAuthorizationStatus).
        let raw: isize = unsafe { msg_send![class, authorizationStatusForMediaType: &*media] };
        match raw {
            3 => PermissionState::Granted,
            2 => PermissionState::Denied,
            1 => PermissionState::Restricted,
            _ => PermissionState::NotDetermined,
        }
    }

    /// Shows the microphone prompt when the choice is still open and waits for the answer.
    /// Doing this before capture starts keeps the audio thread from timing out behind the dialog.
    pub async fn request_microphone() -> PermissionState {
        let current = microphone();
        if current != PermissionState::NotDetermined {
            return current;
        }
        let Some(class) = AnyClass::get(c"AVCaptureDevice") else {
            return current;
        };
        let (tx, rx) = oneshot::channel::<bool>();
        let tx = Mutex::new(Some(tx));
        {
            let media = NSString::from_str(MEDIA_TYPE_AUDIO);
            let handler = RcBlock::new(move |granted: Bool| {
                if let Some(tx) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    let _ = tx.send(granted.as_bool());
                }
            });
            // SAFETY: `NSMicrophoneUsageDescription` is declared in Info.plist; the framework copies
            // the block, so it may be released here. It must not live across an await.
            let _: () = unsafe {
                msg_send![class, requestAccessForMediaType: &*media, completionHandler: &*handler]
            };
        }
        match tokio::time::timeout(MICROPHONE_PROMPT_TIMEOUT, rx).await {
            Ok(Ok(true)) => PermissionState::Granted,
            Ok(Ok(false)) => PermissionState::Denied,
            _ => microphone(),
        }
    }
}

/// Current permissions, without prompting.
pub fn current_status(speech_required: bool) -> PermissionStatus {
    #[cfg(target_os = "macos")]
    {
        PermissionStatus {
            screen_recording: platform::screen_recording(),
            microphone: platform::microphone(),
            speech_recognition: from_speech(crate::stt::apple::speech_authorization()),
            speech_required,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = from_speech;
        PermissionStatus {
            screen_recording: PermissionState::Granted,
            microphone: PermissionState::Granted,
            speech_recognition: PermissionState::Granted,
            speech_required,
        }
    }
}

/// Makes sure a live session can capture both sides of the conversation before anything is
/// started, so a refusal is reported as one clear message instead of a half-started session.
/// May show the macOS prompts for microphone and Screen Recording the first time.
pub async fn ensure_live_session_permissions() -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        let microphone = platform::request_microphone().await;
        if let Some(error) = microphone_error(microphone) {
            return Err(error);
        }
        let screen = tokio::task::spawn_blocking(platform::request_screen_recording)
            .await
            .map_err(|e| AppError::Audio(format!("Permission check task failed: {e}")))?;
        if !screen {
            return Err(screen_recording_error());
        }
    }
    Ok(())
}

fn speech_required(app: &AppHandle) -> bool {
    app.state::<SessionRepository>()
        .get_stt_settings()
        .map(|settings| settings.engine == SttEngine::AppleSpeech)
        .unwrap_or(false)
}

/// Reports the privacy permissions without ever showing a prompt.
#[tauri::command]
#[specta::specta]
pub fn get_permission_status(app: AppHandle) -> Result<PermissionStatus, AppError> {
    Ok(current_status(speech_required(&app)))
}

#[tauri::command]
#[specta::specta]
pub async fn request_microphone_permission() -> Result<PermissionState, AppError> {
    #[cfg(target_os = "macos")]
    {
        Ok(platform::request_microphone().await)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(PermissionState::Granted)
    }
}

/// Opens the System Settings pane where the user can grant the permission.
#[tauri::command]
#[specta::specta]
pub fn open_privacy_settings(pane: PrivacyPane) -> Result<(), AppError> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg(pane.settings_url())
            .spawn()
            .map(|_| ())
            .map_err(|e| AppError::Window(format!("Could not open System Settings: {e}")))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = pane;
        Err(AppError::UnsupportedPlatform(
            "Privacy settings shortcuts are only available on macOS.".into(),
        ))
    }
}

/// Relaunches the app after the user granted Screen Recording. A running live session is
/// finished and saved first, exactly as on quit.
#[tauri::command]
#[specta::specta]
pub fn restart_app(app: AppHandle) -> Result<(), AppError> {
    crate::audio::check::stop_on_exit(&app);
    crate::session::stop_session_on_exit_sync(&app);
    crate::audio::stop_active_capture_sync(&app);
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_pane_links_to_its_own_privacy_section() {
        let urls: Vec<_> = [
            PrivacyPane::ScreenRecording,
            PrivacyPane::Microphone,
            PrivacyPane::SpeechRecognition,
        ]
        .map(PrivacyPane::settings_url)
        .into();
        assert!(urls.iter().all(|u| u.starts_with("x-apple.systempreferences:")));
        assert!(urls[0].ends_with("Privacy_ScreenCapture"));
        assert!(urls[1].ends_with("Privacy_Microphone"));
        assert!(urls[2].ends_with("Privacy_SpeechRecognition"));
    }

    #[test]
    fn microphone_refusals_explain_where_to_fix_them() {
        assert!(microphone_error(PermissionState::Granted).is_none());
        // Undetermined is not an error: the prompt is shown on first use.
        assert!(microphone_error(PermissionState::NotDetermined).is_none());
        let denied = microphone_error(PermissionState::Denied).unwrap().to_string();
        assert!(denied.contains("Microphone"), "{denied}");
        assert!(denied.contains("System Settings"), "{denied}");
        let restricted = microphone_error(PermissionState::Restricted).unwrap().to_string();
        assert!(restricted.contains("restriction"), "{restricted}");
    }

    #[test]
    fn screen_recording_error_says_restart_is_needed() {
        let message = screen_recording_error().to_string();
        assert!(message.contains("Screen & System Audio Recording"), "{message}");
        assert!(message.contains("restart"), "{message}");
        assert!(matches!(screen_recording_error(), AppError::PermissionDenied(_)));
    }

    #[test]
    fn speech_authorization_maps_to_permission_state() {
        assert_eq!(from_speech(AppleSpeechAuthorization::Authorized), PermissionState::Granted);
        assert_eq!(from_speech(AppleSpeechAuthorization::Denied), PermissionState::Denied);
        assert_eq!(from_speech(AppleSpeechAuthorization::Restricted), PermissionState::Restricted);
        assert_eq!(
            from_speech(AppleSpeechAuthorization::NotDetermined),
            PermissionState::NotDetermined
        );
    }

    /// Reading the status is allowed in any process and must never prompt or panic.
    #[cfg(target_os = "macos")]
    #[test]
    fn status_can_be_read_without_prompting() {
        let status = current_status(true);
        assert!(status.speech_required);
        assert!(!current_status(false).speech_required);
    }
}
