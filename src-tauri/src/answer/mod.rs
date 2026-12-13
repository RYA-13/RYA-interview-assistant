//! Interview answers: pick the latest question, build the prompt, stream the answer, and persist it.

pub mod account;
pub mod prompt;

use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;
use crate::llm::{
    self, ChatRequest, ClaudeCliProvider, CodexCliProvider, HttpProvider, LlmProvider,
};
use crate::session::setup::{AnswerFormat, SessionSetup};
use crate::session::{setup::SessionMode, SessionManager, SessionPhase};
use crate::storage::keychain::{CredentialManager, ProviderSecretKey};
use crate::storage::sqlite::{SessionRepository, TranscriptTurn};
use crate::stt::SpeakerRole;

const SETTINGS_KEY: &str = "answer_settings";
const FLUSH_INTERVAL: Duration = Duration::from_millis(40);
const MAX_MODEL_CHARS: usize = 100;
const MAX_BASE_URL_CHARS: usize = 300;

/// LLM backend that answers questions. `Codex` and `ClaudeCode` answer through their official
/// command-line tools; `Antigravity` has no supported route and is not offered in the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
pub enum Provider {
    OpenAi,
    Anthropic,
    Gemini,
    Codex,
    ClaudeCode,
    Antigravity,
}

impl Provider {
    pub const fn label(self) -> &'static str {
        match self {
            Self::OpenAi => "OpenAI",
            Self::Anthropic => "Anthropic",
            Self::Gemini => "Gemini",
            Self::Codex => "ChatGPT/Codex",
            Self::ClaudeCode => "Claude Code",
            Self::Antigravity => "Antigravity",
        }
    }

    pub const fn secret_key(self) -> Option<ProviderSecretKey> {
        match self {
            Self::OpenAi => Some(ProviderSecretKey::OpenAi),
            Self::Anthropic => Some(ProviderSecretKey::Anthropic),
            Self::Gemini => Some(ProviderSecretKey::Gemini),
            Self::Codex | Self::ClaudeCode | Self::Antigravity => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum AnswerLanguage {
    Auto,
    Id,
    En,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum AnswerLength {
    Short,
    Standard,
    Detailed,
}

/// A one-off reshaping of the answer on screen, asked for from the overlay during a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum AnswerStyle {
    Short,
    Bullets,
}

fn restyled(setup: &SessionSetup, style: AnswerStyle) -> SessionSetup {
    let mut setup = setup.clone();
    match style {
        AnswerStyle::Short => setup.answer_length = AnswerLength::Short,
        AnswerStyle::Bullets => setup.answer_format = AnswerFormat::Bullets,
    }
    setup
}

/// User-chosen answer preferences, persisted in SQLite. Secrets never live here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AnswerSettings {
    pub provider: Provider,
    /// Empty selects the provider default.
    pub model: String,
    /// OpenAI-compatible base URL. Empty selects the OpenAI default; ignored by other providers.
    pub base_url: String,
    pub language: AnswerLanguage,
    pub length: AnswerLength,
}

impl Default for AnswerSettings {
    fn default() -> Self {
        Self {
            provider: Provider::OpenAi,
            model: String::new(),
            base_url: String::new(),
            language: AnswerLanguage::Auto,
            length: AnswerLength::Standard,
        }
    }
}

impl AnswerSettings {
    /// Trims, bounds and validates user input so a bad value never reaches a request.
    pub fn sanitized(mut self) -> Result<Self, AppError> {
        self.model = self.model.trim().to_string();
        self.base_url = self.base_url.trim().to_string();
        if self.model.chars().count() > MAX_MODEL_CHARS
            || !self
                .model
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/'))
        {
            return Err(AppError::InvalidInput(
                "Model ID may only contain letters, digits and - _ . : / (max 100 characters)."
                    .into(),
            ));
        }
        if self.provider != Provider::OpenAi {
            self.base_url.clear();
        } else if self.base_url.chars().count() > MAX_BASE_URL_CHARS {
            return Err(AppError::InvalidInput("API base URL is too long.".into()));
        }
        if self.provider.secret_key().is_some() {
            // Builds the endpoint only to reject an unsafe model ID or base URL early.
            HttpProvider::new(self.provider, &self.model, &self.base_url, String::new())?;
        }
        Ok(self)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum AnswerPhase {
    Idle,
    Streaming,
    Complete,
    Cancelled,
    Failed,
}

/// Snapshot of the current answer. `revision` increases on every change within one `id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AnswerState {
    pub id: String,
    pub session_id: String,
    pub question: String,
    pub text: String,
    pub phase: AnswerPhase,
    pub error: Option<String>,
    pub revision: u32,
}

impl Default for AnswerState {
    fn default() -> Self {
        Self {
            id: String::new(),
            session_id: String::new(),
            question: String::new(),
            text: String::new(),
            phase: AnswerPhase::Idle,
            error: None,
            revision: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct AnswerStateEvent(pub AnswerState);

/// A finished answer stored with its session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SavedAnswer {
    pub id: String,
    pub session_id: String,
    pub question: String,
    pub text: String,
    pub provider: String,
    pub first_token_ms: Option<u32>,
}

#[derive(Default)]
pub struct AnswerManager {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    state: AnswerState,
    cancel: Option<CancellationToken>,
    last_request: Option<ChatRequest>,
}

impl AnswerManager {
    pub fn snapshot(&self) -> AnswerState {
        self.lock().state.clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Applies `change` only while `id` is still the streaming answer, so a cancelled or
    /// replaced run can never overwrite newer state. Returns the new snapshot to broadcast.
    fn update_run(&self, id: &str, change: impl FnOnce(&mut AnswerState)) -> Option<AnswerState> {
        let mut inner = self.lock();
        if inner.state.id != id || inner.state.phase != AnswerPhase::Streaming {
            return None;
        }
        change(&mut inner.state);
        inner.state.revision += 1;
        if inner.state.phase != AnswerPhase::Streaming {
            inner.cancel = None;
        }
        Some(inner.state.clone())
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn emit(app: &AppHandle, state: &AnswerState) {
    let _ = AnswerStateEvent(state.clone()).emit(app);
}

pub(crate) enum StreamOutcome {
    Complete { text: String, first_token_ms: u32 },
    Cancelled,
    Failed { error: String },
}

/// Reads one answer from `provider`, reporting the cumulative text at most every 40 ms.
/// Cancellation wins over pending tokens so a cancelled answer never grows afterwards.
pub(crate) async fn drive_stream(
    provider: &dyn LlmProvider,
    request: ChatRequest,
    cancel: &CancellationToken,
    started: Instant,
    mut on_text: impl FnMut(&str),
) -> StreamOutcome {
    let mut rx = match provider.stream(request, cancel.clone()).await {
        Ok(rx) => rx,
        Err(err) => {
            return StreamOutcome::Failed {
                error: err.to_string(),
            }
        }
    };
    let mut text = String::new();
    let mut first_token_ms = None;
    let mut dirty = false;
    let mut tick = tokio::time::interval(FLUSH_INTERVAL);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            biased;
            () = cancel.cancelled() => return StreamOutcome::Cancelled,
            _ = tick.tick() => {
                if std::mem::take(&mut dirty) {
                    on_text(&text);
                }
            }
            item = rx.recv() => match item {
                Some(Ok(token)) => {
                    if first_token_ms.is_none() && !token.trim().is_empty() {
                        first_token_ms = Some(u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX));
                        text.push_str(token.trim_start());
                        on_text(&text);
                        continue;
                    }
                    text.push_str(&token);
                    dirty = true;
                }
                Some(Err(err)) => return StreamOutcome::Failed { error: err.to_string() },
                None => {
                    if cancel.is_cancelled() {
                        return StreamOutcome::Cancelled;
                    }
                    let text = text.trim().to_string();
                    return match first_token_ms {
                        Some(first_token_ms) if !text.is_empty() => StreamOutcome::Complete { text, first_token_ms },
                        _ => StreamOutcome::Failed { error: "The provider returned an empty answer.".into() },
                    };
                }
            }
        }
    }
}

fn build_provider(
    app: &AppHandle,
    settings: &AnswerSettings,
) -> Result<Box<dyn LlmProvider>, AppError> {
    match settings.provider {
        Provider::Codex => return Ok(Box::new(CodexCliProvider::new(&settings.model)?)),
        Provider::ClaudeCode => return Ok(Box::new(ClaudeCliProvider::new(&settings.model)?)),
        _ => {}
    }
    let key = settings.provider.secret_key().ok_or_else(|| {
        AppError::InvalidInput(format!(
            "{} sign-in is not available yet. Choose another provider in Settings.",
            settings.provider.label()
        ))
    })?;
    let secret = app
        .state::<CredentialManager>()
        .resolve_secret(key)?
        .map(|(secret, _)| secret)
        .ok_or_else(|| {
            AppError::InvalidInput(format!(
                "Add the {} API key in Settings before asking for an answer.",
                settings.provider.label()
            ))
        })?;
    Ok(Box::new(HttpProvider::new(
        settings.provider,
        &settings.model,
        &settings.base_url,
        secret,
    )?))
}

struct Prepared {
    session_id: String,
    question: String,
    provider: Box<dyn LlmProvider>,
    request: ChatRequest,
    provider_label: String,
}

fn prepare(
    app: &AppHandle,
    retry: bool,
    turn: Option<&TranscriptTurn>,
    style: Option<AnswerStyle>,
) -> Result<Prepared, AppError> {
    let repo = app.state::<SessionRepository>();
    let mut settings = repo.get_answer_settings()?;
    let manager = app.state::<AnswerManager>();
    // A restyle answers the same question again, with a new request.
    let again = retry || style.is_some();
    let (previous, previous_request) = {
        let inner = manager.lock();
        (
            inner.state.clone(),
            (retry && style.is_none())
                .then(|| inner.last_request.clone())
                .flatten(),
        )
    };

    let session_id = if again {
        previous.session_id.clone()
    } else {
        let status = app.state::<SessionManager>().snapshot();
        match (status.phase, status.session_id) {
            (SessionPhase::Active, Some(id)) => id,
            _ => {
                return Err(AppError::InvalidInput(
                    "Start an interview session so there is a question to answer.".into(),
                ))
            }
        }
    };
    if style.is_some() && app.state::<SessionManager>().context(&session_id).is_none() {
        return Err(AppError::InvalidInput(
            "Answers can only be reshaped while their session is running.".into(),
        ));
    }
    if session_id.is_empty() {
        return Err(AppError::InvalidInput(
            "There is no previous answer to retry.".into(),
        ));
    }

    if turn.is_some_and(|turn| turn.session_id != session_id) {
        return Err(AppError::InvalidInput(
            "This speech belongs to another session.".into(),
        ));
    }
    let request_and_question = if let Some(request) = previous_request {
        (request, previous.question)
    } else {
        let mut turns = repo.get_session_turns(&session_id)?;
        if let Some(turn) = turn {
            turns.retain(|entry| entry.seq <= turn.seq);
        }
        let context = app.state::<SessionManager>().context(&session_id);
        let auto_answer = app.state::<SessionManager>().snapshot().auto_answer;
        let (answer, translate) = context.as_ref().map_or((true, false), |ctx| {
            let answer = ctx.setup.mode != SessionMode::Translate
                && (turn.is_none() || auto_answer);
            let translate = ctx.setup.mode == SessionMode::Translate
                || (turn.is_some() && ctx.setup.auto_translate);
            (answer, translate)
        });
        let speech = turns
            .iter()
            .rev()
            .find(|t| t.speaker == SpeakerRole::Interviewer)
            .map(|t| t.text.trim())
            .filter(|text| !text.is_empty());
        let question = if again && !previous.question.trim().is_empty() {
            Some(previous.question)
        } else if answer {
            prompt::detect_question(&turns)
        } else {
            speech.map(str::to_owned)
        }
        .ok_or_else(|| {
            AppError::InvalidInput("No interviewer speech has been transcribed yet.".into())
        })?;
        let request = if let Some(ctx) = context {
            let setup = style.map_or_else(|| ctx.setup.clone(), |style| restyled(&ctx.setup, style));
            settings.language = setup.answer_language;
            settings.length = setup.answer_length;
            prompt::build_session_request(
                &ctx.profile,
                &turns,
                &question,
                &settings,
                &setup,
                if translate { speech } else { None },
                answer,
            )
        } else {
            prompt::build_request(&repo.get_profile()?, &turns, &question, &settings)
        };
        (request, question)
    };
    let (request, question) = request_and_question;
    let provider = build_provider(app, &settings)?;
    let model = if settings.model.is_empty() {
        String::new()
    } else {
        format!(" · {}", settings.model)
    };
    Ok(Prepared {
        session_id,
        question,
        provider,
        request,
        provider_label: format!("{}{model}", settings.provider.label()),
    })
}

/// Starts streaming an answer, or returns the running one. `retry` re-asks the previous question.
pub async fn start_answer_internal(app: &AppHandle, retry: bool) -> Result<AnswerState, AppError> {
    start_answer_for_turn(app, retry, None, None)
}

fn start_answer_for_turn(
    app: &AppHandle,
    retry: bool,
    turn: Option<&TranscriptTurn>,
    style: Option<AnswerStyle>,
) -> Result<AnswerState, AppError> {
    let manager = app.state::<AnswerManager>();
    if manager.snapshot().phase == AnswerPhase::Streaming {
        return Ok(manager.snapshot());
    }
    let prepared = prepare(app, retry, turn, style)?;

    let id = uuid::Uuid::new_v4().to_string();
    let cancel = CancellationToken::new();
    let initial = {
        let mut inner = manager.lock();
        if inner.state.phase == AnswerPhase::Streaming {
            return Ok(inner.state.clone());
        }
        inner.state = AnswerState {
            id: id.clone(),
            session_id: prepared.session_id.clone(),
            question: prepared.question.clone(),
            text: String::new(),
            phase: AnswerPhase::Streaming,
            error: None,
            revision: 1,
        };
        inner.cancel = Some(cancel.clone());
        inner.last_request = Some(prepared.request.clone());
        inner.state.clone()
    };
    emit(app, &initial);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let manager = app.state::<AnswerManager>();
        let outcome = drive_stream(
            prepared.provider.as_ref(),
            prepared.request,
            &cancel,
            started,
            |text| {
                if let Some(state) = manager.update_run(&id, |s| s.text = text.to_string()) {
                    emit(&app, &state);
                }
            },
        )
        .await;

        match outcome {
            StreamOutcome::Cancelled => {}
            StreamOutcome::Failed { error } => {
                let updated = manager.update_run(&id, |s| {
                    s.phase = AnswerPhase::Failed;
                    s.error = Some(error);
                });
                if let Some(state) = updated {
                    emit(&app, &state);
                }
            }
            StreamOutcome::Complete {
                text,
                first_token_ms,
            } => {
                let updated = manager.update_run(&id, |s| {
                    s.phase = AnswerPhase::Complete;
                    s.text = text.clone();
                });
                if let Some(state) = updated {
                    let saved = app.state::<SessionRepository>().save_answer(
                        &SavedAnswer {
                            id: id.clone(),
                            session_id: prepared.session_id.clone(),
                            question: prepared.question.clone(),
                            text,
                            provider: prepared.provider_label.clone(),
                            first_token_ms: Some(first_token_ms),
                        },
                        now_ms(),
                    );
                    if let Err(err) = saved {
                        eprintln!("RYA could not save the answer: {err}");
                    }
                    emit(&app, &state);
                }
            }
        }
    });

    Ok(initial)
}

/// Process completed utterances in order while sharing the same streaming answer slot.
pub async fn run_automatic(
    app: AppHandle,
    mut pending: tokio::sync::mpsc::Receiver<TranscriptTurn>,
) {
    while let Some(first) = pending.recv().await {
        while app.state::<AnswerManager>().snapshot().phase == AnswerPhase::Streaming {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let session = app.state::<SessionManager>();
        let status = session.snapshot();
        if status.phase != SessionPhase::Active {
            continue;
        }
        let translating = session
            .context(&first.session_id)
            .is_some_and(|context| context.setup.auto_translate);
        // Translation needs every utterance. A reply only needs the newest question, so what
        // piled up while the previous one was being written is skipped.
        let turn = if translating {
            first
        } else {
            let mut waiting = vec![first];
            while let Ok(next) = pending.try_recv() {
                waiting.push(next);
            }
            match latest_question(waiting) {
                Some(turn) if status.auto_answer => turn,
                _ => continue,
            }
        };
        if let Err(error) = start_answer_for_turn(&app, false, Some(&turn), None) {
            let manager = app.state::<AnswerManager>();
            let state = {
                let mut inner = manager.lock();
                if inner.state.phase == AnswerPhase::Streaming {
                    continue;
                }
                inner.state = AnswerState {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: turn.session_id,
                    question: turn.text,
                    phase: AnswerPhase::Failed,
                    error: Some(error.to_string()),
                    revision: 1,
                    ..AnswerState::default()
                };
                inner.last_request = None;
                inner.state.clone()
            };
            emit(&app, &state);
        }
    }
}

/// Words that on their own are an acknowledgement, not something to reply to.
const FILLERS: [&str; 22] = [
    "okay", "ok", "right", "mm-hm", "mhm", "mm", "uh", "um", "hmm", "yeah", "yes", "great", "good",
    "nice", "cool", "sure", "alright", "thanks", "oke", "baik", "sip", "iya",
];

fn is_filler(text: &str) -> bool {
    text.split_whitespace()
        .map(|word| {
            word.trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .filter(|word| !word.is_empty())
        .all(|word| FILLERS.contains(&word.as_str()))
}

fn latest_question(turns: Vec<TranscriptTurn>) -> Option<TranscriptTurn> {
    turns.into_iter().rev().find(|turn| !is_filler(&turn.text))
}

/// Shortcut entry point: errors have nowhere to go but the UI state, so they become `Failed`.
pub fn trigger_answer_from_shortcut(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = start_answer_internal(&app, false).await {
            let manager = app.state::<AnswerManager>();
            let state = {
                let mut inner = manager.lock();
                if inner.state.phase == AnswerPhase::Streaming {
                    return;
                }
                inner.state.id = uuid::Uuid::new_v4().to_string();
                inner.state.phase = AnswerPhase::Failed;
                inner.state.error = Some(err.to_string());
                inner.state.revision = 1;
                inner.state.clone()
            };
            emit(&app, &state);
        }
    });
}

#[tauri::command]
#[specta::specta]
pub fn get_answer_state(state: tauri::State<'_, AnswerManager>) -> AnswerState {
    state.snapshot()
}

#[tauri::command]
#[specta::specta]
pub async fn start_answer(
    app: AppHandle,
    retry: bool,
    style: Option<AnswerStyle>,
) -> Result<AnswerState, AppError> {
    start_answer_for_turn(&app, retry, None, style)
}

#[tauri::command]
#[specta::specta]
pub fn cancel_answer(app: AppHandle) -> AnswerState {
    let manager = app.state::<AnswerManager>();
    let cancelled = {
        let mut inner = manager.lock();
        if inner.state.phase != AnswerPhase::Streaming {
            return inner.state.clone();
        }
        if let Some(token) = inner.cancel.take() {
            token.cancel();
        }
        inner.state.phase = AnswerPhase::Cancelled;
        inner.state.revision += 1;
        inner.state.clone()
    };
    emit(&app, &cancelled);
    cancelled
}

#[tauri::command]
#[specta::specta]
pub fn get_answer_settings(
    repo: tauri::State<'_, SessionRepository>,
) -> Result<AnswerSettings, AppError> {
    repo.get_answer_settings()
}

/// Lists the models the chosen provider offers for the saved API key, so the settings form
/// can suggest valid model IDs. `base_url` only applies to the OpenAI-compatible provider.
#[tauri::command]
#[specta::specta]
pub async fn list_provider_models(
    app: AppHandle,
    provider: Provider,
    base_url: String,
) -> Result<Vec<String>, AppError> {
    match provider {
        Provider::Codex => return llm::codex::list_models().await,
        Provider::ClaudeCode => return llm::claude_code::list_models().await,
        _ => {}
    }
    let key = provider.secret_key().ok_or_else(|| {
        AppError::InvalidInput(format!("{} does not offer a model list.", provider.label()))
    })?;
    let base_url = if provider == Provider::OpenAi {
        base_url.trim().to_string()
    } else {
        String::new()
    };
    let secret = app
        .state::<CredentialManager>()
        .resolve_secret(key)?
        .map(|(secret, _)| secret)
        .ok_or_else(|| {
            AppError::InvalidInput(format!(
                "Save the {} API key first to load its models.",
                provider.label()
            ))
        })?;
    llm::http::list_models(provider, &base_url, &secret).await
}

#[tauri::command]
#[specta::specta]
pub fn save_answer_settings(
    repo: tauri::State<'_, SessionRepository>,
    settings: AnswerSettings,
) -> Result<AnswerSettings, AppError> {
    let settings = settings.sanitized()?;
    repo.set_setting(
        SETTINGS_KEY,
        &serde_json::to_string(&settings)
            .map_err(|e| AppError::Storage(format!("Failed to encode answer settings: {e}")))?,
    )?;
    Ok(settings)
}

#[tauri::command]
#[specta::specta]
pub fn list_session_answers(
    repo: tauri::State<'_, SessionRepository>,
    session_id: String,
) -> Result<Vec<SavedAnswer>, AppError> {
    let id = session_id.trim();
    if id.is_empty() {
        return Err(AppError::InvalidInput("session_id cannot be empty".into()));
    }
    repo.list_session_answers(id)
}

impl SessionRepository {
    pub fn get_answer_settings(&self) -> Result<AnswerSettings, AppError> {
        Ok(self
            .get_setting(SETTINGS_KEY)?
            .and_then(|raw| serde_json::from_str::<AnswerSettings>(&raw).ok())
            .unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::TokenStream;
    use async_trait::async_trait;
    use tokio::sync::mpsc;

    #[test]
    fn a_restyle_changes_only_what_was_asked() {
        let setup = SessionSetup {
            mode: SessionMode::Interview,
            company: "Studio RYA".into(),
            role: "Engineer".into(),
            answer_language: AnswerLanguage::En,
            answer_length: AnswerLength::Detailed,
            answer_format: AnswerFormat::Sentences,
            custom_instructions: String::new(),
            answer_bank: String::new(),
            company_research: String::new(),
            auto_answer: true,
            auto_translate: false,
            translate_language: None,
        };
        let short = restyled(&setup, AnswerStyle::Short);
        assert_eq!(short.answer_length, AnswerLength::Short);
        assert_eq!(short.answer_format, AnswerFormat::Sentences);
        let points = restyled(&setup, AnswerStyle::Bullets);
        assert_eq!(points.answer_length, AnswerLength::Detailed);
        assert_eq!(points.answer_format, AnswerFormat::Bullets);
    }

    enum Script {
        Tokens(Vec<&'static str>),
        Error(&'static str),
        Hang,
    }

    struct Scripted(Script);

    #[async_trait]
    impl LlmProvider for Scripted {
        async fn stream(
            &self,
            _req: ChatRequest,
            cancel: CancellationToken,
        ) -> Result<TokenStream, AppError> {
            let (tx, rx) = mpsc::channel(8);
            match &self.0 {
                Script::Tokens(tokens) => {
                    let tokens = tokens.clone();
                    tokio::spawn(async move {
                        for token in tokens {
                            if tx.send(Ok(token.to_string())).await.is_err() {
                                return;
                            }
                        }
                    });
                }
                Script::Error(message) => {
                    let message = (*message).to_string();
                    tokio::spawn(async move {
                        let _ = tx.send(Ok("partial".into())).await;
                        let _ = tx.send(Err(AppError::Network(message))).await;
                    });
                }
                Script::Hang => {
                    tokio::spawn(async move {
                        cancel.cancelled().await;
                        drop(tx);
                    });
                }
            }
            Ok(rx)
        }
    }

    fn request() -> ChatRequest {
        ChatRequest {
            system_prompt: String::new(),
            messages: vec![],
            max_tokens: None,
        }
    }

    #[tokio::test]
    async fn completes_with_trimmed_text_and_first_token_time() {
        let cancel = CancellationToken::new();
        let mut seen = Vec::new();
        let outcome = drive_stream(
            &Scripted(Script::Tokens(vec!["  I led", " the", " migration. "])),
            request(),
            &cancel,
            Instant::now(),
            |t| seen.push(t.to_string()),
        )
        .await;
        let StreamOutcome::Complete { text, .. } = outcome else {
            panic!("expected completion")
        };
        assert_eq!(text, "I led the migration.");
        assert_eq!(
            seen.first().unwrap(),
            "I led",
            "first token is reported immediately"
        );
    }

    #[tokio::test]
    async fn provider_error_fails_without_a_completion() {
        let outcome = drive_stream(
            &Scripted(Script::Error("HTTP 429. Quota reached.")),
            request(),
            &CancellationToken::new(),
            Instant::now(),
            |_| {},
        )
        .await;
        let StreamOutcome::Failed { error } = outcome else {
            panic!("expected failure")
        };
        assert!(error.contains("429"));
    }

    #[tokio::test]
    async fn empty_stream_is_a_failure() {
        let outcome = drive_stream(
            &Scripted(Script::Tokens(vec![" ", "\n"])),
            request(),
            &CancellationToken::new(),
            Instant::now(),
            |_| {},
        )
        .await;
        assert!(matches!(outcome, StreamOutcome::Failed { .. }));
    }

    #[tokio::test]
    async fn cancellation_ends_a_stalled_stream_promptly() {
        let cancel = CancellationToken::new();
        let trigger = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            trigger.cancel();
        });
        let outcome = tokio::time::timeout(
            Duration::from_secs(2),
            drive_stream(
                &Scripted(Script::Hang),
                request(),
                &cancel,
                Instant::now(),
                |_| {},
            ),
        )
        .await
        .expect("cancel must not hang");
        assert!(matches!(outcome, StreamOutcome::Cancelled));
    }

    #[test]
    fn stale_runs_cannot_overwrite_a_newer_answer() {
        let manager = AnswerManager::default();
        manager.lock().state = AnswerState {
            id: "new".into(),
            phase: AnswerPhase::Streaming,
            revision: 1,
            ..AnswerState::default()
        };
        assert!(manager
            .update_run("old", |s| s.text = "late".into())
            .is_none());
        let state = manager
            .update_run("new", |s| s.phase = AnswerPhase::Complete)
            .unwrap();
        assert_eq!((state.revision, state.phase), (2, AnswerPhase::Complete));
        assert!(manager
            .update_run("new", |s| s.text = "after".into())
            .is_none());
    }

    #[test]
    fn settings_are_sanitized_and_validated() {
        let ok = AnswerSettings {
            provider: Provider::Anthropic,
            model: "  claude-haiku-5-5 ".into(),
            base_url: "https://ignored.example".into(),
            ..AnswerSettings::default()
        }
        .sanitized()
        .unwrap();
        assert_eq!(ok.model, "claude-haiku-5-5");
        assert!(
            ok.base_url.is_empty(),
            "base URL only applies to OpenAI-compatible endpoints"
        );

        for bad in [
            AnswerSettings {
                model: "bad model!".into(),
                ..AnswerSettings::default()
            },
            AnswerSettings {
                base_url: "http://example.org".into(),
                ..AnswerSettings::default()
            },
            AnswerSettings {
                base_url: "https://user:pw@example.org".into(),
                ..AnswerSettings::default()
            },
        ] {
            assert!(bad.sanitized().is_err());
        }
    }

    #[test]
    fn only_the_newest_real_question_is_answered() {
        let turn = |seq: u32, text: &str| TranscriptTurn {
            id: seq.to_string(),
            session_id: "s".into(),
            seq,
            speaker: SpeakerRole::Interviewer,
            text: text.into(),
            created_at_ms: 0.0,
        };
        let picked = latest_question(vec![
            turn(1, "Why this role?"),
            turn(2, "Can you give an example?"),
            turn(3, "Okay, great. Thanks."),
        ]);
        assert_eq!(picked.unwrap().seq, 2);
        assert!(latest_question(vec![turn(1, "Mm-hm."), turn(2, "Oke, sip.")]).is_none());
        assert!(!is_filler("Thanks. Next question."));
    }
}
