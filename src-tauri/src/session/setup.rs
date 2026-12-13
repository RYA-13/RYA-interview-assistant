use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};

use crate::answer::{AnswerLanguage, AnswerLength};
use crate::error::AppError;
use crate::storage::sqlite::{CandidateProfile, SessionRepository};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum SessionMode {
    Interview,
    Client,
    Sales,
    Support,
    Presentation,
    Conversation,
    Translate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum AnswerFormat {
    Sentences,
    Bullets,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SessionSetup {
    pub mode: SessionMode,
    pub company: String,
    pub role: String,
    pub answer_language: AnswerLanguage,
    pub answer_length: AnswerLength,
    pub answer_format: AnswerFormat,
    pub custom_instructions: String,
    pub answer_bank: String,
    pub company_research: String,
    pub auto_answer: bool,
    pub auto_translate: bool,
    /// Language to translate into; `None` uses the answer language.
    pub translate_language: Option<AnswerLanguage>,
}

/// The profile is loaded once at startup so changing the draft cannot change a live session.
#[derive(Clone)]
pub struct SessionContext {
    pub setup: SessionSetup,
    pub profile: CandidateProfile,
}

impl SessionSetup {
    pub fn validate(&mut self) -> Result<(), AppError> {
        for (field, limit) in [
            (&mut self.company, 120),
            (&mut self.role, 120),
            (&mut self.custom_instructions, 4_000),
            (&mut self.answer_bank, 24_000),
            (&mut self.company_research, 16_000),
        ] {
            *field = field.trim().to_owned();
            if field.chars().count() > limit {
                return Err(AppError::InvalidInput(format!(
                    "Session context exceeds {limit} characters in one field."
                )));
            }
        }
        if self.mode == SessionMode::Translate {
            self.auto_answer = false;
            self.auto_translate = true;
        }
        Ok(())
    }
}

#[tauri::command]
#[specta::specta]
pub async fn start_configured_session(
    app: AppHandle,
    title: Option<String>,
    interviewer_language: Option<String>,
    microphone_language: Option<String>,
    microphone_id: Option<String>,
    setup: Option<SessionSetup>,
) -> Result<super::SessionStatus, AppError> {
    let context = if let Some(mut setup) = setup {
        setup.validate()?;
        let profile = if setup.mode == SessionMode::Translate {
            CandidateProfile::default()
        } else {
            app.state::<SessionRepository>().get_profile()?
        };
        Some(SessionContext { setup, profile })
    } else {
        None
    };
    super::start_session(
        app,
        title,
        interviewer_language,
        microphone_language,
        microphone_id,
        context,
    )
    .await
}
