pub mod apple;
pub mod elevenlabs;
pub mod segmenter;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;

/// Identifies who spoke a transcribed segment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
pub enum SpeakerRole {
    You,
    Interviewer,
}

impl SpeakerRole {
    pub const fn as_db_str(self) -> &'static str {
        match self {
            Self::You => "you",
            Self::Interviewer => "interviewer",
        }
    }

    pub fn from_db_str(raw: &str) -> Result<Self, AppError> {
        match raw {
            "you" => Ok(Self::You),
            "interviewer" => Ok(Self::Interviewer),
            other => Err(AppError::Storage(format!(
                "Unknown speaker role in database: '{other}'"
            ))),
        }
    }
}

/// Live connection state of a single audio-to-STT stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum StreamConnectionState {
    Connecting,
    Connected,
    Reconnecting,
    Error,
    Stopped,
}

/// Configuration passed into an [`SttProvider`] stream.
#[derive(Debug, Clone)]
pub struct SttStreamConfig {
    pub speaker: SpeakerRole,
    pub endpoint_base_url: String,
    pub model_id: String,
    pub language_code: Option<String>,
    pub api_key: String,
}

/// 16 kHz mono `f32` PCM frame stream fed into an STT provider.
pub type AudioStream = mpsc::Receiver<Vec<f32>>;

/// Live or committed events emitted by an [`SttProvider`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SttEvent {
    State(StreamConnectionState),
    Partial { speaker: SpeakerRole, text: String },
    Committed { speaker: SpeakerRole, text: String },
    Error { speaker: SpeakerRole, message: String },
}

/// Streaming transcript event receiver returned by an [`SttProvider`].
pub type TranscriptEventStream = mpsc::Receiver<SttEvent>;

/// Speech-to-text provider contract (implemented by [`elevenlabs::ElevenLabsSttProvider`]).
#[async_trait]
pub trait SttProvider: Send + Sync {
    async fn start(
        &self,
        config: SttStreamConfig,
        audio: AudioStream,
        cancel: CancellationToken,
    ) -> Result<TranscriptEventStream, AppError>;
}

/// Which speech-to-text engine transcribes live sessions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum SttEngine {
    ElevenLabs,
    AppleSpeech,
}

impl SttEngine {
    /// Stable name stored with each session.
    pub const fn db_name(self) -> &'static str {
        match self {
            Self::ElevenLabs => "elevenlabs",
            Self::AppleSpeech => "apple_speech",
        }
    }
}

/// Persisted speech-to-text choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SttSettings {
    pub engine: SttEngine,
}

impl Default for SttSettings {
    fn default() -> Self {
        Self {
            engine: SttEngine::ElevenLabs,
        }
    }
}

const STT_SETTINGS_KEY: &str = "stt_settings";

impl crate::storage::sqlite::SessionRepository {
    /// Falls back to the default when nothing is saved or the stored value is unreadable.
    pub fn get_stt_settings(&self) -> Result<SttSettings, AppError> {
        Ok(self
            .get_setting(STT_SETTINGS_KEY)?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default())
    }
}

#[tauri::command]
#[specta::specta]
pub fn get_stt_settings(
    repo: tauri::State<'_, crate::storage::sqlite::SessionRepository>,
) -> Result<SttSettings, AppError> {
    repo.get_stt_settings()
}

#[tauri::command]
#[specta::specta]
pub fn save_stt_settings(
    repo: tauri::State<'_, crate::storage::sqlite::SessionRepository>,
    settings: SttSettings,
) -> Result<SttSettings, AppError> {
    let raw = serde_json::to_string(&settings)
        .map_err(|e| AppError::Storage(format!("Failed to encode speech settings: {e}")))?;
    repo.set_setting(STT_SETTINGS_KEY, &raw)?;
    Ok(settings)
}

/// Reports whether Apple Speech can run for a language. Never shows a permission prompt.
#[tauri::command]
#[specta::specta]
pub fn get_apple_speech_status(
    language_code: Option<String>,
) -> Result<apple::AppleSpeechStatus, AppError> {
    apple::apple_speech_status(language_code.as_deref())
}

/// Shows the macOS speech recognition prompt if the choice has not been made yet.
#[tauri::command]
#[specta::specta]
pub async fn request_apple_speech_permission() -> Result<apple::AppleSpeechAuthorization, AppError> {
    apple::request_apple_speech_authorization().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::sqlite::SessionRepository;

    #[test]
    fn engine_choice_defaults_to_elevenlabs_and_persists() {
        let repo = SessionRepository::open_in_memory().unwrap();
        assert_eq!(repo.get_stt_settings().unwrap().engine, SttEngine::ElevenLabs);
        repo.set_setting(
            STT_SETTINGS_KEY,
            &serde_json::to_string(&SttSettings { engine: SttEngine::AppleSpeech }).unwrap(),
        )
        .unwrap();
        assert_eq!(repo.get_stt_settings().unwrap().engine, SttEngine::AppleSpeech);
        repo.set_setting(STT_SETTINGS_KEY, "not json").unwrap();
        assert_eq!(repo.get_stt_settings().unwrap().engine, SttEngine::ElevenLabs);
    }

    #[test]
    fn engine_names_are_stable_for_stored_sessions() {
        assert_eq!(SttEngine::ElevenLabs.db_name(), "elevenlabs");
        assert_eq!(SttEngine::AppleSpeech.db_name(), "apple_speech");
    }
}
