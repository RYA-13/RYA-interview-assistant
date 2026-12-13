//! Apple Speech (`SFSpeechRecognizer`) as an [`SttProvider`]. On-device when the locale supports
//! it, so audio then never leaves the Mac. macOS only; other platforms get a clear error.
//!
//! Apple reports one growing transcript per recognition request. Each stream therefore runs as a
//! series of requests: a pause after speech (see [`Segmenter`]) ends the request, its final text
//! becomes a committed turn, and a new request starts. Audio that arrives while a request is
//! finishing is queued and replayed into the next one so no words are lost.

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;

use super::{AudioStream, SttProvider, SttStreamConfig, TranscriptEventStream};

/// Speech recognition permission, as macOS reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum AppleSpeechAuthorization {
    NotDetermined,
    Denied,
    Restricted,
    Authorized,
}

/// Whether Apple Speech can run for a language, without prompting for anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AppleSpeechStatus {
    pub authorization: AppleSpeechAuthorization,
    /// The recognizer exists for the locale and is currently available.
    pub available: bool,
    /// Recognition runs on this Mac without sending audio to Apple.
    pub on_device: bool,
    /// Locale actually used, such as `id-ID`.
    pub locale: String,
}

/// Maps an app language code (`id`, `en`, `en-GB`) to an Apple locale identifier.
/// `None` means automatic, which Apple Speech cannot detect, so the system locale is used.
pub fn locale_identifier(code: Option<&str>) -> Option<String> {
    let code = code?.trim();
    if code.is_empty() {
        return None;
    }
    let normalized = code.replace('_', "-");
    Some(match normalized.to_ascii_lowercase().as_str() {
        "id" => "id-ID".to_string(),
        "en" => "en-US".to_string(),
        _ => normalized,
    })
}

/// Turns a raw macOS error into something the user can act on.
pub fn friendly_error(message: &str) -> String {
    if message.contains("Siri and Dictation are disabled") {
        "Apple Speech needs Dictation. Turn it on in System Settings > Keyboard > Dictation, then start the session again."
            .to_string()
    } else {
        message.to_string()
    }
}

/// Edge-trimmed text, or `None` when there is nothing worth showing.
fn clean(text: &str) -> Option<String> {
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[cfg(target_os = "macos")]
pub use platform::{
    apple_speech_status, authorization as speech_authorization, request_apple_speech_authorization,
};

/// Speech recognition permission as macOS reports it; never prompts.
#[cfg(not(target_os = "macos"))]
pub fn speech_authorization() -> AppleSpeechAuthorization {
    AppleSpeechAuthorization::NotDetermined
}

#[cfg(not(target_os = "macos"))]
pub fn apple_speech_status(_language_code: Option<&str>) -> Result<AppleSpeechStatus, AppError> {
    Err(unsupported())
}

#[cfg(not(target_os = "macos"))]
pub async fn request_apple_speech_authorization() -> Result<AppleSpeechAuthorization, AppError> {
    Err(unsupported())
}

#[cfg(not(target_os = "macos"))]
fn unsupported() -> AppError {
    AppError::UnsupportedPlatform("Apple Speech is only available on macOS.".into())
}

/// Streaming Apple Speech adapter.
pub struct AppleSpeechSttProvider;

#[async_trait]
impl SttProvider for AppleSpeechSttProvider {
    async fn start(
        &self,
        config: SttStreamConfig,
        audio: AudioStream,
        cancel: CancellationToken,
    ) -> Result<TranscriptEventStream, AppError> {
        #[cfg(target_os = "macos")]
        {
            platform::start(config, audio, cancel).await
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (config, audio, cancel);
            Err(unsupported())
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::AllocAnyThread;
    use objc2_avf_audio::{AVAudioCommonFormat, AVAudioFormat, AVAudioPCMBuffer};
    use objc2_foundation::{NSError, NSLocale, NSOperationQueue, NSString};
    use objc2_speech::{
        SFSpeechAudioBufferRecognitionRequest, SFSpeechRecognitionResult, SFSpeechRecognitionTask,
        SFSpeechRecognizer, SFSpeechRecognizerAuthorizationStatus,
    };
    use tokio::sync::{mpsc, oneshot};
    use tokio_util::sync::CancellationToken;

    use super::{
        clean, friendly_error, locale_identifier, AppleSpeechAuthorization, AppleSpeechStatus,
    };
    use crate::error::AppError;
    use crate::stt::segmenter::{Decision, Segmenter};
    use crate::stt::{
        AudioStream, SpeakerRole, StreamConnectionState, SttEvent, SttStreamConfig,
        TranscriptEventStream,
    };

    const EVENT_BUFFER: usize = 64;
    /// How long the final words may take to arrive after a request is ended.
    const FINALIZE_TIMEOUT: Duration = Duration::from_secs(3);
    const MAX_CONSECUTIVE_FAILURES: u32 = 6;
    /// `kAFAssistantErrorDomain` codes that only mean "nothing was said" or "we cancelled".
    const BENIGN_ERROR_CODES: [isize; 3] = [1110, 216, 301];

    fn map_authorization(status: SFSpeechRecognizerAuthorizationStatus) -> AppleSpeechAuthorization {
        match status {
            SFSpeechRecognizerAuthorizationStatus::Authorized => AppleSpeechAuthorization::Authorized,
            SFSpeechRecognizerAuthorizationStatus::Denied => AppleSpeechAuthorization::Denied,
            SFSpeechRecognizerAuthorizationStatus::Restricted => AppleSpeechAuthorization::Restricted,
            _ => AppleSpeechAuthorization::NotDetermined,
        }
    }

    pub fn authorization() -> AppleSpeechAuthorization {
        // SAFETY: Class method with no preconditions.
        map_authorization(unsafe { SFSpeechRecognizer::authorizationStatus() })
    }

    fn make_recognizer(code: Option<&str>) -> Result<Retained<SFSpeechRecognizer>, AppError> {
        // SAFETY: Plain Objective-C object construction; `initWithLocale:` returns nil for an
        // unsupported locale, which is handled below.
        let recognizer = unsafe {
            match locale_identifier(code) {
                Some(id) => {
                    let locale = NSLocale::localeWithLocaleIdentifier(&NSString::from_str(&id));
                    SFSpeechRecognizer::initWithLocale(SFSpeechRecognizer::alloc(), &locale)
                }
                None => SFSpeechRecognizer::init(SFSpeechRecognizer::alloc()),
            }
        };
        recognizer.ok_or_else(|| {
            AppError::InvalidInput(format!(
                "Apple Speech does not support the language '{}'. Pick another language or use ElevenLabs.",
                code.unwrap_or("system default")
            ))
        })
    }

    pub fn apple_speech_status(code: Option<&str>) -> Result<AppleSpeechStatus, AppError> {
        let authorization = authorization();
        let recognizer = make_recognizer(code)?;
        // SAFETY: Read-only property accessors on a live recognizer.
        let (available, on_device, locale) = unsafe {
            (
                recognizer.isAvailable(),
                recognizer.supportsOnDeviceRecognition(),
                recognizer.locale().localeIdentifier().to_string(),
            )
        };
        Ok(AppleSpeechStatus {
            authorization,
            available,
            on_device,
            locale,
        })
    }

    /// Shows the macOS permission prompt when the choice has not been made yet.
    pub async fn request_apple_speech_authorization() -> Result<AppleSpeechAuthorization, AppError> {
        let current = authorization();
        if current != AppleSpeechAuthorization::NotDetermined {
            return Ok(current);
        }
        let (tx, rx) = oneshot::channel();
        let tx = Mutex::new(Some(tx));
        {
            let handler = RcBlock::new(move |status: SFSpeechRecognizerAuthorizationStatus| {
                if let Some(tx) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    let _ = tx.send(status.0);
                }
            });
            // SAFETY: `NSSpeechRecognitionUsageDescription` is declared in Info.plist; the framework
            // copies the block, so it may be released here. It must not live across an await.
            unsafe { SFSpeechRecognizer::requestAuthorization(&handler) };
        }
        let raw = rx
            .await
            .map_err(|_| AppError::PermissionDenied("Speech recognition permission was not answered.".into()))?;
        Ok(map_authorization(SFSpeechRecognizerAuthorizationStatus(raw)))
    }

    fn ensure_authorized(state: AppleSpeechAuthorization) -> Result<(), AppError> {
        match state {
            AppleSpeechAuthorization::Authorized => Ok(()),
            _ => Err(AppError::PermissionDenied(
                "Speech recognition is not allowed. Enable RYA in System Settings > Privacy & Security > Speech Recognition."
                    .into(),
            )),
        }
    }

    pub async fn start(
        config: SttStreamConfig,
        audio: AudioStream,
        cancel: CancellationToken,
    ) -> Result<TranscriptEventStream, AppError> {
        ensure_authorized(request_apple_speech_authorization().await?)?;

        let (events_tx, events_rx) = mpsc::channel(EVENT_BUFFER);
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), AppError>>();
        let handle = tokio::runtime::Handle::current();

        // Objective-C objects are not `Send`, so one OS thread owns them for the whole stream.
        std::thread::Builder::new()
            .name(format!("rya-apple-stt-{:?}", config.speaker).to_lowercase())
            .spawn(move || {
                let recognizer = match make_recognizer(config.language_code.as_deref()) {
                    Ok(r) => r,
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        return;
                    }
                };
                // SAFETY: Read-only property on a live recognizer.
                if !unsafe { recognizer.isAvailable() } {
                    let _ = ready_tx.send(Err(AppError::Network(
                        "Apple Speech is not available right now for this language. Check the connection or download the language in System Settings > Keyboard > Dictation."
                            .into(),
                    )));
                    return;
                }
                let _ = ready_tx.send(Ok(()));
                handle.block_on(run_stream(recognizer, config.speaker, audio, events_tx, cancel));
            })
            .map_err(|e| AppError::Audio(format!("Failed to start the Apple Speech thread: {e}")))?;

        ready_rx
            .await
            .map_err(|_| AppError::Audio("The Apple Speech thread stopped unexpectedly.".into()))??;
        Ok(events_rx)
    }

    /// State shared between one request's result handler and the stream loop.
    #[derive(Default)]
    struct SegmentState {
        last_text: String,
        committed: bool,
        done: bool,
    }

    struct Segment {
        id: u64,
        request: Retained<SFSpeechAudioBufferRecognitionRequest>,
        task: Retained<SFSpeechRecognitionTask>,
        ending: bool,
    }

    struct Finished {
        id: u64,
        error: Option<String>,
    }

    struct Streamer {
        recognizer: Retained<SFSpeechRecognizer>,
        queue: Retained<NSOperationQueue>,
        format: Retained<AVAudioFormat>,
        on_device: bool,
        speaker: SpeakerRole,
        events: mpsc::Sender<SttEvent>,
        done_tx: mpsc::UnboundedSender<Finished>,
        cancelled: Arc<AtomicBool>,
        next_id: u64,
    }

    impl Streamer {
        fn begin_segment(&mut self) -> Segment {
            self.next_id += 1;
            let id = self.next_id;
            let state = Arc::new(Mutex::new(SegmentState::default()));

            let events = self.events.clone();
            let done_tx = self.done_tx.clone();
            let cancelled = self.cancelled.clone();
            let speaker = self.speaker;

            let handler = RcBlock::new(
                move |result: *mut SFSpeechRecognitionResult, error: *mut NSError| {
                    let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
                    let mut is_final = false;
                    // SAFETY: Apple passes either nil or a valid object that lives for this call.
                    if let Some(result) = unsafe { result.as_ref() } {
                        let text = unsafe { result.bestTranscription().formattedString().to_string() };
                        is_final = unsafe { result.isFinal() };
                        if let Some(text) = clean(&text) {
                            if is_final {
                                st.committed = true;
                                st.last_text.clear();
                                if !cancelled.load(Ordering::SeqCst) {
                                    let _ = events.try_send(SttEvent::Committed { speaker, text });
                                }
                            } else {
                                st.last_text = text.clone();
                                if !cancelled.load(Ordering::SeqCst) {
                                    let _ = events.try_send(SttEvent::Partial { speaker, text });
                                }
                            }
                        }
                    }
                    // SAFETY: As above.
                    let error = unsafe { error.as_ref() }.map(|e| (e.code(), e.localizedDescription().to_string()));
                    if (error.is_some() || is_final) && !st.done {
                        st.done = true;
                        // A request that ended early (error or limit) still keeps what it heard.
                        if !st.committed && !cancelled.load(Ordering::SeqCst) {
                            if let Some(text) = clean(&st.last_text) {
                                let _ = events.try_send(SttEvent::Committed { speaker, text });
                            }
                        }
                        let message = error
                            .filter(|(code, _)| !BENIGN_ERROR_CODES.contains(code))
                            .map(|(_, message)| friendly_error(&message));
                        let _ = done_tx.send(Finished {
                            id,
                            error: message,
                        });
                    }
                },
            );

            // SAFETY: Fresh objects configured before use; the handler block is copied by the
            // framework. Results are delivered on `self.queue`, a serial queue.
            let (request, task) = unsafe {
                let request = SFSpeechAudioBufferRecognitionRequest::new();
                request.setShouldReportPartialResults(true);
                request.setAddsPunctuation(true);
                if self.on_device {
                    request.setRequiresOnDeviceRecognition(true);
                }
                let task = self
                    .recognizer
                    .recognitionTaskWithRequest_resultHandler(&request, &handler);
                (request, task)
            };
            Segment {
                id,
                request,
                task,
                ending: false,
            }
        }

        fn append(&self, segment: &Segment, samples: &[f32]) {
            let Ok(frames) = u32::try_from(samples.len()) else {
                return;
            };
            if frames == 0 {
                return;
            }
            // SAFETY: The buffer is created with capacity for `frames` samples in a mono float
            // format, and exactly `frames` samples are copied into its single channel.
            unsafe {
                let Some(buffer) = AVAudioPCMBuffer::initWithPCMFormat_frameCapacity(
                    AVAudioPCMBuffer::alloc(),
                    &self.format,
                    frames,
                ) else {
                    return;
                };
                buffer.setFrameLength(frames);
                let channels = buffer.floatChannelData();
                if channels.is_null() {
                    return;
                }
                std::ptr::copy_nonoverlapping(
                    samples.as_ptr(),
                    (*channels).as_ptr(),
                    samples.len(),
                );
                segment.request.appendAudioPCMBuffer(&buffer);
            }
        }
    }

    async fn run_stream(
        recognizer: Retained<SFSpeechRecognizer>,
        speaker: SpeakerRole,
        mut audio: AudioStream,
        events: mpsc::Sender<SttEvent>,
        cancel: CancellationToken,
    ) {
        // SAFETY: Plain construction and configuration of owned Objective-C objects.
        let (queue, format, on_device) = unsafe {
            let queue = NSOperationQueue::new();
            queue.setMaxConcurrentOperationCount(1);
            recognizer.setQueue(&queue);
            let format = AVAudioFormat::initWithCommonFormat_sampleRate_channels_interleaved(
                AVAudioFormat::alloc(),
                AVAudioCommonFormat::PCMFormatFloat32,
                16_000.0,
                1,
                false,
            );
            (queue, format, recognizer.supportsOnDeviceRecognition())
        };
        let Some(format) = format else {
            let _ = events
                .send(SttEvent::Error {
                    speaker,
                    message: "Could not create the audio format for Apple Speech.".into(),
                })
                .await;
            let _ = events.send(SttEvent::State(StreamConnectionState::Error)).await;
            return;
        };

        let (done_tx, mut done_rx) = mpsc::unbounded_channel();
        let mut streamer = Streamer {
            recognizer,
            queue,
            format,
            on_device,
            speaker,
            events: events.clone(),
            done_tx,
            cancelled: Arc::new(AtomicBool::new(false)),
            next_id: 0,
        };
        let _ = events.send(SttEvent::State(StreamConnectionState::Connected)).await;

        let mut segmenter = Segmenter::default();
        let mut pending: VecDeque<Vec<f32>> = VecDeque::new();
        let mut segment: Option<Segment> = None;
        let mut failures = 0_u32;
        let mut audio_open = true;
        let mut fatal = false;

        loop {
            if segment.is_none() && audio_open {
                let mut fresh = streamer.begin_segment();
                segmenter.reset();
                while let Some(chunk) = pending.pop_front() {
                    streamer.append(&fresh, &chunk);
                    if segmenter.push(&chunk) == Decision::EndSegment {
                        // SAFETY: Ends audio on a live request; leftover chunks go to the next one.
                        unsafe { fresh.request.endAudio() };
                        fresh.ending = true;
                        break;
                    }
                }
                segment = Some(fresh);
            }

            tokio::select! {
                biased;
                () = cancel.cancelled() => break,
                Some(finished) = done_rx.recv() => {
                    if segment.as_ref().is_some_and(|s| s.id == finished.id) {
                        segment = None;
                    }
                    if let Some(message) = finished.error {
                        failures += 1;
                        let _ = events.send(SttEvent::Error { speaker, message }).await;
                    } else {
                        failures = 0;
                    }
                    if failures >= MAX_CONSECUTIVE_FAILURES {
                        let _ = events.send(SttEvent::State(StreamConnectionState::Error)).await;
                        fatal = true;
                        break;
                    }
                    if failures > 0 {
                        let backoff = Duration::from_millis(400 * u64::from(failures.min(8)));
                        tokio::select! { () = cancel.cancelled() => break, () = tokio::time::sleep(backoff) => {} }
                    }
                }
                chunk = audio.recv() => match chunk {
                    None => audio_open = false,
                    Some(chunk) => match segment.as_mut() {
                        Some(active) if !active.ending => {
                            streamer.append(active, &chunk);
                            if segmenter.push(&chunk) == Decision::EndSegment {
                                // SAFETY: Ends audio on a live request; the final result then arrives.
                                unsafe { active.request.endAudio() };
                                active.ending = true;
                            }
                        }
                        _ => pending.push_back(chunk),
                    },
                },
            }

            if !audio_open {
                break;
            }
        }

        // Let the last words land unless the stream was cancelled.
        if !cancel.is_cancelled() {
            if let Some(active) = segment.as_mut() {
                if !active.ending {
                    // SAFETY: As above.
                    unsafe { active.request.endAudio() };
                }
                let _ = tokio::time::timeout(FINALIZE_TIMEOUT, async {
                    while let Some(finished) = done_rx.recv().await {
                        if finished.id == active.id {
                            break;
                        }
                    }
                })
                .await;
            }
        }
        streamer.cancelled.store(true, Ordering::SeqCst);
        if let Some(active) = segment.take() {
            // SAFETY: Cancelling a task is always allowed and idempotent.
            unsafe { active.task.cancel() };
        }
        // A fatal failure keeps its Error state visible instead of being overwritten.
        if !fatal {
            let _ = events.send(SttEvent::State(StreamConnectionState::Stopped)).await;
        }
        drop(streamer.queue);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_app_languages_to_apple_locales() {
        assert_eq!(locale_identifier(Some("id")).as_deref(), Some("id-ID"));
        assert_eq!(locale_identifier(Some(" EN ")).as_deref(), Some("en-US"));
        assert_eq!(locale_identifier(Some("en_GB")).as_deref(), Some("en-GB"));
        assert_eq!(locale_identifier(Some("ja-JP")).as_deref(), Some("ja-JP"));
        assert_eq!(locale_identifier(Some("  ")), None);
        assert_eq!(locale_identifier(None), None);
    }

    #[test]
    fn dictation_disabled_error_explains_how_to_fix_it() {
        let text = friendly_error("Siri and Dictation are disabled");
        assert!(text.contains("System Settings > Keyboard > Dictation"));
        assert_eq!(friendly_error("Network lost"), "Network lost");
    }

    #[test]
    fn clean_drops_blank_text() {
        assert_eq!(clean("  hello \n").as_deref(), Some("hello"));
        assert_eq!(clean(" \t"), None);
    }
}
