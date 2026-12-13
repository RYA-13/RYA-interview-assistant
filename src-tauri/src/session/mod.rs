mod echo;
pub mod research;
pub mod setup;

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event as _;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use self::echo::EchoFilter;
use self::setup::SessionContext;

#[cfg(target_os = "macos")]
use crate::audio::macos::{self, MacOsSystemAudioCapture};
use crate::audio::mic::MicCaptureHandle;
use crate::audio::resampler::{RawAudioChunk, StreamingMonoResampler};
use crate::audio::{stop_spike_if_running, AudioCaptureStats};
use crate::answer::AnswerLanguage;
use crate::error::AppError;
use crate::storage::keychain::{CredentialManager, ProviderSecretKey};
use crate::storage::sqlite::{SessionRepository, SessionSummary, TranscriptTurn};
use crate::stt::elevenlabs::{
    ElevenLabsSttProvider, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_REALTIME_URL,
};
use crate::stt::apple::AppleSpeechSttProvider;
use crate::stt::{
    SpeakerRole, StreamConnectionState, SttEngine, SttEvent, SttProvider, SttStreamConfig,
};

const LEVEL_EVENT_INTERVAL_MS: u64 = 60;
const SHUTDOWN_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
/// Closing an audio device can hang on a misbehaving driver; Stop must still finish.
const HARDWARE_STOP_TIMEOUT: Duration = Duration::from_secs(5);
/// ScreenCaptureKit can wait forever behind a permission dialog or a stuck window server;
/// without a limit the session would stay in "Starting" and block Stop as well.
#[cfg(target_os = "macos")]
const SYSTEM_CAPTURE_START_TIMEOUT: Duration = Duration::from_secs(20);

/// Lifecycle phase of the active live interview session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum SessionPhase {
    Idle,
    Starting,
    Active,
    Stopping,
}

/// Live session metadata and dual STT connection health broadcast to both windows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct SessionStatus {
    pub phase: SessionPhase,
    pub session_id: Option<String>,
    pub title: Option<String>,
    pub started_at_ms: Option<f64>,
    pub mic_connection: StreamConnectionState,
    pub system_connection: StreamConnectionState,
    pub error: Option<String>,
    /// Whether a reply is drafted on its own; can be switched while the session runs.
    pub auto_answer: bool,
    /// Language of the interview, when the session was prepared.
    pub answer_language: Option<AnswerLanguage>,
}

impl Default for SessionStatus {
    fn default() -> Self {
        Self {
            phase: SessionPhase::Idle,
            session_id: None,
            title: None,
            started_at_ms: None,
            mic_connection: StreamConnectionState::Stopped,
            system_connection: StreamConnectionState::Stopped,
            error: None,
            auto_answer: false,
            answer_language: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct SessionStateEvent(pub SessionStatus);

#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct TranscriptPartialEvent {
    pub session_id: String,
    pub speaker: SpeakerRole,
    pub text: String,
    pub updated_at_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct TranscriptTurnCommittedEvent(pub TranscriptTurn);

#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct SessionAudioLevelEvent {
    pub speaker: SpeakerRole,
    pub rms: f32,
    pub db: f32,
}

struct ActiveSessionRuntime {
    session_id: String,
    cancel: CancellationToken,
    mic_handle: Option<MicCaptureHandle>,
    #[cfg(target_os = "macos")]
    sys_handle: Option<MacOsSystemAudioCapture>,
    tasks: Vec<JoinHandle<()>>,
    auto_task: Option<JoinHandle<()>>,
}

/// Coordinates dual-stream capture, resampling, ElevenLabs STT, and SQLite persistence.
pub struct SessionManager {
    op_lock: tokio::sync::Mutex<()>,
    status: Mutex<SessionStatus>,
    runtime: Mutex<Option<ActiveSessionRuntime>>,
    context: Mutex<Option<(String, Arc<SessionContext>)>>,
}

impl Default for SessionManager {
    fn default() -> Self {
        Self {
            op_lock: tokio::sync::Mutex::new(()),
            status: Mutex::new(SessionStatus::default()),
            runtime: Mutex::new(None),
            context: Mutex::new(None),
        }
    }
}

impl SessionManager {
    pub fn context(&self, session_id: &str) -> Option<Arc<SessionContext>> {
        self.context
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .as_ref()
            .filter(|(id, _)| id == session_id)
            .map(|(_, context)| Arc::clone(context))
    }

    pub fn snapshot(&self) -> SessionStatus {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn emit_session_status(app: &AppHandle, status: &SessionStatus) {
    let _ = SessionStateEvent(status.clone()).emit(app);
}

fn update_and_emit_status(
    app: &AppHandle,
    mutator: impl FnOnce(&mut SessionStatus),
) -> SessionStatus {
    let manager = app.state::<SessionManager>();
    let next = {
        let mut guard = manager.status.lock().unwrap_or_else(|e| e.into_inner());
        mutator(&mut guard);
        guard.clone()
    };
    emit_session_status(app, &next);
    next
}

/// Applies a stream's connection change to the shared status.
///
/// A stream reporting `Stopped` while the session is still `Active` was not stopped by the user:
/// its audio source or connection vanished. That is turned into an error so it is never silent.
/// An error is cleared once both streams are connected again.
fn apply_connection_state(
    st: &mut SessionStatus,
    session_id: &str,
    speaker: SpeakerRole,
    conn: StreamConnectionState,
) {
    if st.session_id.as_deref() != Some(session_id) {
        return;
    }
    let (slot, label) = match speaker {
        SpeakerRole::You => (&mut st.mic_connection, "Your microphone"),
        SpeakerRole::Interviewer => (&mut st.system_connection, "The interviewer audio"),
    };
    if conn == StreamConnectionState::Stopped && st.phase == SessionPhase::Active {
        if *slot != StreamConnectionState::Error {
            *slot = StreamConnectionState::Error;
            st.error = Some(format!(
                "{label} stopped transcribing unexpectedly. Stop the session and start it again."
            ));
        }
        return;
    }
    *slot = conn;
    if conn == StreamConnectionState::Connected
        && st.mic_connection == StreamConnectionState::Connected
        && st.system_connection == StreamConnectionState::Connected
    {
        st.error = None;
    }
}

/// Runs a blocking teardown step off the async workers and gives up after `limit`, so a hung
/// device cannot leave the session stuck in "Stopping" with Stop (and Start) locked out.
/// Returns whether the step finished in time.
async fn run_teardown(step: impl FnOnce() + Send + 'static, limit: Duration) -> bool {
    matches!(
        tokio::time::timeout(limit, tokio::task::spawn_blocking(step)).await,
        Ok(Ok(()))
    )
}

/// Rolls back a session that failed while starting and reports why.
fn abort_start(app: &AppHandle, session_id: &str, cancel: &CancellationToken, err: AppError) -> AppError {
    cancel.cancel();
    let _ = app.state::<SessionRepository>().delete_session(session_id);
    update_and_emit_status(app, |st| {
        *st = SessionStatus {
            error: Some(err.to_string()),
            ..SessionStatus::default()
        };
    });
    err
}

fn spawn_resampler_bridge(
    mut raw_rx: mpsc::Receiver<RawAudioChunk>,
    stt_audio_tx: mpsc::Sender<Vec<f32>>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut resampler = StreamingMonoResampler::new();
        while let Some(chunk) = raw_rx.recv().await {
            match resampler.process(&chunk.mono_samples, chunk.sample_rate_hz) {
                Ok(samples) if !samples.is_empty() => {
                    if stt_audio_tx.send(samples).await.is_err() {
                        return;
                    }
                }
                Ok(_) => {}
                Err(err) => {
                    eprintln!("RYA resampler warning: {err}");
                }
            }
        }
        if let Ok(tail) = resampler.flush() {
            if !tail.is_empty() {
                let _ = stt_audio_tx.send(tail).await;
            }
        }
    })
}

/// How long a microphone turn waits before being saved, so the matching interviewer turn
/// (from the system audio) has time to arrive and mark it as an echo. Kept under the
/// shutdown drain timeout so a final turn is not lost when the session stops.
const ECHO_HOLD: Duration = Duration::from_millis(1_500);

type SharedEchoFilter = Arc<Mutex<EchoFilter>>;

fn commit_turn(
    app: &AppHandle,
    session_id: &str,
    seq_counter: &AtomicU32,
    speaker: SpeakerRole,
    text: &str,
    auto_tx: Option<&mpsc::Sender<TranscriptTurn>>,
) {
    let seq = seq_counter.fetch_add(1, Ordering::SeqCst).saturating_add(1);
    let turn_id = Uuid::new_v4().to_string();
    let repo = app.state::<SessionRepository>();
    match repo.append_committed_turn(&turn_id, session_id, seq, speaker, text, now_ms()) {
        Ok(turn) => {
            let _ = TranscriptTurnCommittedEvent(turn.clone()).emit(app);
            if speaker == SpeakerRole::Interviewer && !turn.text.trim().is_empty() {
                if let Some(tx) = auto_tx {
                    let _ = tx.try_send(turn);
                }
            }
        }
        Err(err) => {
            update_and_emit_status(app, |st| {
                st.error = Some(err.to_string());
            });
        }
    }
}

fn spawn_stt_event_consumer(
    app: AppHandle,
    session_id: String,
    speaker: SpeakerRole,
    seq_counter: Arc<AtomicU32>,
    mut stt_rx: mpsc::Receiver<SttEvent>,
    auto_tx: Option<mpsc::Sender<TranscriptTurn>>,
    echo: SharedEchoFilter,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut held = tokio::task::JoinSet::new();
        while let Some(event) = stt_rx.recv().await {
            match event {
                SttEvent::State(conn_state) => {
                    update_and_emit_status(&app, |st| {
                        apply_connection_state(st, &session_id, speaker, conn_state);
                    });
                }
                SttEvent::Partial { speaker, mut text } => {
                    {
                        let mut filter = echo.lock().unwrap_or_else(|e| e.into_inner());
                        if speaker == SpeakerRole::Interviewer {
                            filter.record_interviewer_partial(Instant::now(), &text);
                        } else if filter.is_partial_echo(Instant::now(), &text) {
                            // The speakers, not the candidate: show nothing under "You".
                            text = String::new();
                        }
                    }
                    let _ = TranscriptPartialEvent {
                        session_id: session_id.clone(),
                        speaker,
                        text,
                        updated_at_ms: now_ms(),
                    }
                    .emit(&app);
                }
                SttEvent::Committed { speaker, text } => {
                    let _ = TranscriptPartialEvent {
                        session_id: session_id.clone(),
                        speaker,
                        text: String::new(),
                        updated_at_ms: now_ms(),
                    }
                    .emit(&app);

                    if speaker == SpeakerRole::Interviewer {
                        echo.lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .record_interviewer(Instant::now(), &text);
                        commit_turn(&app, &session_id, &seq_counter, speaker, &text, auto_tx.as_ref());
                    } else {
                        // Hold the microphone turn briefly: if it is just the speakers playing the
                        // interviewer's voice, the system-audio turn will have arrived by then.
                        let (app, session_id, seq_counter, echo) =
                            (app.clone(), session_id.clone(), seq_counter.clone(), echo.clone());
                        held.spawn(async move {
                            tokio::time::sleep(ECHO_HOLD).await;
                            let is_echo = echo
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .is_echo(Instant::now(), &text);
                            if !is_echo {
                                commit_turn(&app, &session_id, &seq_counter, speaker, &text, None);
                            }
                        });
                    }
                }
                SttEvent::Error { message, .. } => {
                    update_and_emit_status(&app, |st| {
                        if st.session_id.as_deref() == Some(&session_id) {
                            st.error = Some(message);
                        }
                    });
                }
            }
        }
        while held.join_next().await.is_some() {}
    })
}

/// Synchronously tears down any running session when the application exits via `⌘Q` or main window close.
pub fn stop_session_on_exit_sync(app: &AppHandle) {
    let runtime = {
        let manager = app.state::<SessionManager>();
        let mut guard = manager.runtime.lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };

    if let Some(mut rt) = runtime {
        rt.cancel.cancel();
        if let Some(task) = rt.auto_task.take() {
            task.abort();
        }
        if let Some(mic) = rt.mic_handle.take() {
            mic.stop();
        }
        #[cfg(target_os = "macos")]
        if let Some(sys) = rt.sys_handle.take() {
            let _ = sys.stop();
        }
        for handle in rt.tasks {
            handle.abort();
        }
        let _ = app
            .state::<SessionRepository>()
            .finish_session(&rt.session_id, now_ms());
    }
}

#[tauri::command]
#[specta::specta]
pub async fn start_interview_session(
    app: AppHandle,
    title: Option<String>,
    language_code: Option<String>,
) -> Result<SessionStatus, AppError> {
    start_session(app, title, language_code.clone(), language_code, None, None).await
}

pub(crate) async fn start_session(
    app: AppHandle,
    title: Option<String>,
    interviewer_language: Option<String>,
    microphone_language: Option<String>,
    microphone_id: Option<String>,
    context: Option<SessionContext>,
) -> Result<SessionStatus, AppError> {
    let manager = app.state::<SessionManager>();
    let _op_guard = manager.op_lock.lock().await;

    if manager.snapshot().phase != SessionPhase::Idle {
        return Ok(manager.snapshot());
    }

    stop_spike_if_running(&app).await?;

    let engine = app.state::<SessionRepository>().get_stt_settings()?.engine;
    let api_key = match engine {
        SttEngine::ElevenLabs => {
            app.state::<CredentialManager>()
                .resolve_secret(ProviderSecretKey::ElevenLabs)?
                .ok_or_else(|| {
                    AppError::PermissionDenied(
                        "ElevenLabs API key is not configured. Save it in Settings, or switch to Apple Speech, before starting a live session."
                            .into(),
                    )
                })?
                .0
        }
        // Apple Speech authenticates through the macOS permission, not an API key.
        SttEngine::AppleSpeech => String::new(),
    };
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (
            title,
            interviewer_language,
            microphone_language,
            microphone_id,
            context,
            api_key,
        );
        return Err(AppError::UnsupportedPlatform(
            "Dual-stream live transcription currently supports macOS only".into(),
        ));
    }

    #[cfg(target_os = "macos")]
    {
        // Settle every permission before anything starts, so a refusal is one clear message and
        // no microphone indicator flashes for a session that cannot capture the other side.
        crate::permissions::ensure_live_session_permissions().await?;

        let session_id = Uuid::new_v4().to_string();
        let started_at_ms = now_ms();
        let clean_title = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| "Interview Session".into());

        update_and_emit_status(&app, |st| {
            st.phase = SessionPhase::Starting;
            st.session_id = Some(session_id.clone());
            st.title = Some(clean_title.clone());
            st.started_at_ms = Some(started_at_ms);
            st.mic_connection = StreamConnectionState::Connecting;
            st.system_connection = StreamConnectionState::Connecting;
            st.error = None;
        });

        let repo = app.state::<SessionRepository>();
        if let Err(err) =
            repo.create_session(&session_id, &clean_title, started_at_ms, engine.db_name())
        {
            update_and_emit_status(&app, |st| {
                *st = SessionStatus {
                    error: Some(err.to_string()),
                    ..SessionStatus::default()
                };
            });
            return Err(err);
        }

        let cancel = CancellationToken::new();
        let seq_counter = Arc::new(AtomicU32::new(0));
        let stt_provider: Arc<dyn SttProvider> = match engine {
            SttEngine::ElevenLabs => Arc::new(ElevenLabsSttProvider),
            SttEngine::AppleSpeech => Arc::new(AppleSpeechSttProvider),
        };

        // 1) Microphone channel & STT stream ("You")
        let (mic_raw_tx, mic_raw_rx) = mpsc::channel::<RawAudioChunk>(64);
        let (mic_16k_tx, mic_16k_rx) = mpsc::channel::<Vec<f32>>(64);
        let mic_stt_rx = match stt_provider
            .start(
                SttStreamConfig {
                    speaker: SpeakerRole::You,
                    endpoint_base_url: ELEVENLABS_REALTIME_URL.into(),
                    model_id: ELEVENLABS_DEFAULT_MODEL.into(),
                    language_code: microphone_language,
                    api_key: api_key.clone(),
                },
                mic_16k_rx,
                cancel.clone(),
            )
            .await
        {
            Ok(rx) => rx,
            Err(err) => return Err(abort_start(&app, &session_id, &cancel, err)),
        };

        // 2) System audio channel & STT stream ("Interviewer")
        let (sys_raw_tx, sys_raw_rx) = mpsc::channel::<RawAudioChunk>(64);
        let (sys_16k_tx, sys_16k_rx) = mpsc::channel::<Vec<f32>>(64);
        let sys_stt_rx = match stt_provider
            .start(
                SttStreamConfig {
                    speaker: SpeakerRole::Interviewer,
                    endpoint_base_url: ELEVENLABS_REALTIME_URL.into(),
                    model_id: ELEVENLABS_DEFAULT_MODEL.into(),
                    language_code: interviewer_language,
                    api_key,
                },
                sys_16k_rx,
                cancel.clone(),
            )
            .await
        {
            Ok(rx) => rx,
            Err(err) => return Err(abort_start(&app, &session_id, &cancel, err)),
        };

        // 3) Start hardware captures (Mic + ScreenCaptureKit)
        let app_mic_lvl = app.clone();
        let app_mic_err = app.clone();
        // Opening the device can block (a stuck driver, a pending dialog), so it must not run on
        // an async worker.
        let mic_start = tokio::task::spawn_blocking(move || {
            MicCaptureHandle::start(
                microphone_id,
                mic_raw_tx,
                Arc::new(move |rms, db| {
                    let _ = SessionAudioLevelEvent {
                        speaker: SpeakerRole::You,
                        rms,
                        db,
                    }
                    .emit(&app_mic_lvl);
                }),
                Arc::new(move |err_msg| {
                    update_and_emit_status(&app_mic_err, |st| {
                        st.mic_connection = StreamConnectionState::Error;
                        st.error = Some(err_msg);
                    });
                }),
            )
        })
        .await;
        let mic_handle = match mic_start {
            Ok(Ok(handle)) => handle,
            Ok(Err(err)) => return Err(abort_start(&app, &session_id, &cancel, err)),
            Err(join_err) => {
                let err = AppError::Audio(format!("Microphone startup task failed: {join_err}"));
                return Err(abort_start(&app, &session_id, &cancel, err));
            }
        };

        let sys_stats = Arc::new(AudioCaptureStats::default());
        let sys_stats_cb = sys_stats.clone();
        let app_sys_lvl = app.clone();
        let app_sys_err = app.clone();
        let sys_start_instant = Instant::now();

        let on_sys_chunk: macos::AudioChunkCallback = Arc::new(move |chunk, rms, _peak, db| {
            let _ = sys_raw_tx.try_send(chunk);

            let now_ms = sys_start_instant.elapsed().as_millis() as u64;
            let prev = sys_stats_cb.last_emit_ms.load(Ordering::Relaxed);
            if now_ms >= prev.saturating_add(LEVEL_EVENT_INTERVAL_MS)
                && sys_stats_cb
                    .last_emit_ms
                    .compare_exchange(prev, now_ms, Ordering::SeqCst, Ordering::Relaxed)
                    .is_ok()
            {
                let _ = SessionAudioLevelEvent {
                    speaker: SpeakerRole::Interviewer,
                    rms,
                    db,
                }
                .emit(&app_sys_lvl);
            }
        });

        let on_sys_stopped: macos::StreamStoppedCallback = Arc::new(move |err_msg| {
            update_and_emit_status(&app_sys_err, |st| {
                st.system_connection = StreamConnectionState::Error;
                st.error = Some(err_msg);
            });
        });

        let sys_start = tokio::time::timeout(
            SYSTEM_CAPTURE_START_TIMEOUT,
            tokio::task::spawn_blocking(move || {
                macos::start_capture(sys_stats, on_sys_chunk, on_sys_stopped)
            }),
        )
        .await;
        let sys_handle = match sys_start {
            Ok(Ok(Ok(handle))) => handle,
            Ok(Ok(Err(err))) => {
                mic_handle.stop();
                return Err(abort_start(&app, &session_id, &cancel, err));
            }
            Ok(Err(join_err)) => {
                mic_handle.stop();
                let err = AppError::Audio(format!("System audio startup task failed: {join_err}"));
                return Err(abort_start(&app, &session_id, &cancel, err));
            }
            // A capture that finishes later is dropped by the abandoned task, which stops it.
            Err(_) => {
                mic_handle.stop();
                let err = AppError::Audio(
                    "System audio capture did not start within 20 seconds. Check that Screen Recording is allowed for RYA \
                     in System Settings, then try again."
                        .into(),
                );
                return Err(abort_start(&app, &session_id, &cancel, err));
            }
        };

        let auto_answer = context.as_ref().is_some_and(|context| context.setup.auto_answer);
        let answer_language = context.as_ref().map(|context| context.setup.answer_language);
        *manager
            .context
            .lock()
            .unwrap_or_else(|err| err.into_inner()) =
            context.map(|context| (session_id.clone(), Arc::new(context)));
        let (auto_tx, auto_rx) = mpsc::channel(32);
        let echo_filter: SharedEchoFilter = Arc::new(Mutex::new(EchoFilter::default()));
        let tasks = vec![
            spawn_resampler_bridge(mic_raw_rx, mic_16k_tx),
            spawn_resampler_bridge(sys_raw_rx, sys_16k_tx),
            spawn_stt_event_consumer(
                app.clone(),
                session_id.clone(),
                SpeakerRole::You,
                seq_counter.clone(),
                mic_stt_rx,
                None,
                echo_filter.clone(),
            ),
            spawn_stt_event_consumer(
                app.clone(),
                session_id.clone(),
                SpeakerRole::Interviewer,
                seq_counter,
                sys_stt_rx,
                Some(auto_tx),
                echo_filter,
            ),
        ];

        {
            let mut rt_guard = manager.runtime.lock().unwrap_or_else(|e| e.into_inner());
            *rt_guard = Some(ActiveSessionRuntime {
                session_id,
                cancel,
                mic_handle: Some(mic_handle),
                sys_handle: Some(sys_handle),
                tasks,
                auto_task: None,
            });
        }

        let active = update_and_emit_status(&app, |st| {
            st.phase = SessionPhase::Active;
            st.auto_answer = auto_answer;
            st.answer_language = answer_language;
        });
        // The live transcript and answers exist only in the overlay, so bring it up even if it
        // was hidden earlier. A failure here must not end a session that is already recording.
        if let Err(err) = crate::windows::apply_visible(&app, true) {
            eprintln!("RYA could not show the overlay: {err}");
        }
        // Always running, so automatic replies can be switched on in the middle of a session.
        let task = tokio::spawn(crate::answer::run_automatic(app.clone(), auto_rx));
        if let Some(runtime) = manager
            .runtime
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .as_mut()
        {
            runtime.auto_task = Some(task);
        }
        Ok(active)
    }
}

/// Switches automatic replies for the running session. Does nothing when no session is running.
#[tauri::command]
#[specta::specta]
pub fn set_auto_answer(app: AppHandle, enabled: bool) -> SessionStatus {
    update_and_emit_status(&app, |st| {
        if st.phase != SessionPhase::Idle {
            st.auto_answer = enabled;
        }
    })
}

#[tauri::command]
#[specta::specta]
pub async fn stop_interview_session(app: AppHandle) -> Result<SessionStatus, AppError> {
    let manager = app.state::<SessionManager>();
    let _op_guard = manager.op_lock.lock().await;

    let runtime = {
        let mut rt_guard = manager.runtime.lock().unwrap_or_else(|e| e.into_inner());
        rt_guard.take()
    };

    let Some(mut rt) = runtime else {
        let idle = update_and_emit_status(&app, |st| {
            *st = SessionStatus::default();
        });
        return Ok(idle);
    };

    update_and_emit_status(&app, |st| {
        st.phase = SessionPhase::Stopping;
    });

    if let Some(task) = rt.auto_task.take() {
        task.abort();
    }

    // Stop hardware streams first so raw channels close, resamplers flush, and STT commits cleanly.
    if let Some(mic) = rt.mic_handle.take() {
        if !run_teardown(move || mic.stop(), HARDWARE_STOP_TIMEOUT).await {
            eprintln!("RYA: the microphone did not stop in time; continuing shutdown");
        }
    }

    #[cfg(target_os = "macos")]
    if let Some(sys) = rt.sys_handle.take() {
        let stopped = run_teardown(
            move || {
                let _ = sys.stop();
            },
            HARDWARE_STOP_TIMEOUT,
        )
        .await;
        if !stopped {
            eprintln!("RYA: system audio capture did not stop in time; continuing shutdown");
        }
    }

    let drain = async {
        for handle in rt.tasks.drain(..) {
            let _ = handle.await;
        }
    };
    if tokio::time::timeout(SHUTDOWN_DRAIN_TIMEOUT, drain)
        .await
        .is_err()
    {
        rt.cancel.cancel();
    }

    let _ = app
        .state::<SessionRepository>()
        .finish_session(&rt.session_id, now_ms());

    let idle = update_and_emit_status(&app, |st| {
        *st = SessionStatus::default();
    });
    Ok(idle)
}

#[tauri::command]
#[specta::specta]
pub fn get_session_status(
    state: tauri::State<'_, SessionManager>,
) -> Result<SessionStatus, AppError> {
    Ok(state.snapshot())
}

#[tauri::command]
#[specta::specta]
pub fn get_session_transcript(
    repo: tauri::State<'_, SessionRepository>,
    session_id: String,
) -> Result<Vec<TranscriptTurn>, AppError> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("session_id cannot be empty".into()));
    }
    repo.get_session_turns(trimmed)
}

#[tauri::command]
#[specta::specta]
pub fn list_saved_sessions(
    repo: tauri::State<'_, SessionRepository>,
) -> Result<Vec<SessionSummary>, AppError> {
    repo.list_sessions()
}

#[tauri::command]
#[specta::specta]
pub fn delete_saved_session(
    repo: tauri::State<'_, SessionRepository>,
    session_id: String,
) -> Result<bool, AppError> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("session_id cannot be empty".into()));
    }
    repo.delete_session(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn active() -> SessionStatus {
        SessionStatus {
            phase: SessionPhase::Active,
            session_id: Some("s1".into()),
            mic_connection: StreamConnectionState::Connected,
            system_connection: StreamConnectionState::Connected,
            ..SessionStatus::default()
        }
    }

    #[tokio::test]
    async fn a_hung_teardown_step_is_abandoned_instead_of_blocking_stop() {
        let started = Instant::now();
        let finished = run_teardown(
            || std::thread::sleep(Duration::from_millis(400)),
            Duration::from_millis(30),
        )
        .await;
        assert!(!finished);
        assert!(started.elapsed() < Duration::from_millis(300));
        assert!(run_teardown(|| {}, Duration::from_secs(2)).await);
    }

    #[test]
    fn a_stream_that_stops_during_an_active_session_is_reported_as_an_error() {
        let mut st = active();
        apply_connection_state(&mut st, "s1", SpeakerRole::Interviewer, StreamConnectionState::Stopped);
        assert_eq!(st.system_connection, StreamConnectionState::Error);
        assert_eq!(st.mic_connection, StreamConnectionState::Connected);
        let message = st.error.expect("a silent stop must produce a message");
        assert!(message.contains("interviewer"), "{message}");
    }

    #[test]
    fn stopping_on_purpose_is_not_an_error() {
        let mut st = active();
        st.phase = SessionPhase::Stopping;
        apply_connection_state(&mut st, "s1", SpeakerRole::You, StreamConnectionState::Stopped);
        assert_eq!(st.mic_connection, StreamConnectionState::Stopped);
        assert!(st.error.is_none());
    }

    #[test]
    fn a_stop_after_a_real_error_keeps_the_original_message() {
        let mut st = active();
        st.mic_connection = StreamConnectionState::Error;
        st.error = Some("ElevenLabs rejected API key (HTTP 401)".into());
        apply_connection_state(&mut st, "s1", SpeakerRole::You, StreamConnectionState::Stopped);
        assert_eq!(st.error.as_deref(), Some("ElevenLabs rejected API key (HTTP 401)"));
    }

    #[test]
    fn events_from_a_finished_session_are_ignored() {
        let mut st = active();
        apply_connection_state(&mut st, "old", SpeakerRole::You, StreamConnectionState::Error);
        assert_eq!(st.mic_connection, StreamConnectionState::Connected);
    }

    #[test]
    fn the_error_clears_only_when_both_streams_are_connected_again() {
        let mut st = active();
        st.error = Some("transient".into());
        st.system_connection = StreamConnectionState::Reconnecting;
        apply_connection_state(&mut st, "s1", SpeakerRole::You, StreamConnectionState::Connected);
        assert!(st.error.is_some(), "one stream is still reconnecting");
        apply_connection_state(&mut st, "s1", SpeakerRole::Interviewer, StreamConnectionState::Connected);
        assert!(st.error.is_none());
    }
}
