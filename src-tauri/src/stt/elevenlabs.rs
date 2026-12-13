use std::time::Duration;

use async_trait::async_trait;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_util::sync::CancellationToken;

use crate::audio::resampler::{f32_to_pcm16_le_bytes, TARGET_SAMPLE_RATE_HZ};
use crate::error::AppError;
use crate::stt::{
    AudioStream, SpeakerRole, StreamConnectionState, SttEvent, SttProvider, SttStreamConfig,
    TranscriptEventStream,
};

pub const ELEVENLABS_REALTIME_URL: &str = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
pub const ELEVENLABS_DEFAULT_MODEL: &str = "scribe_v3_live";

const CHUNK_SAMPLES: usize = 3_200; // 200 ms @ 16 kHz mono
const MAX_RECONNECT_BUFFER_SAMPLES: usize = 16_000; // cap buffered backlog at 1s during drops
#[cfg(not(test))]
const RECONNECT_BACKOFFS_MS: [u64; 5] = [500, 1_000, 2_000, 4_000, 5_000];
#[cfg(test)]
const RECONNECT_BACKOFFS_MS: [u64; 5] = [5, 5, 5, 5, 5];
const COMMIT_DRAIN_TIMEOUT: Duration = Duration::from_millis(600);
const KEEPALIVE_PING_INTERVAL: Duration = Duration::from_secs(15);

#[derive(Serialize)]
struct InputAudioChunkPayload<'a> {
    message_type: &'static str,
    audio_base_64: &'a str,
    commit: bool,
    sample_rate: u32,
}

#[derive(Debug, Deserialize)]
struct RawServerMessage {
    message_type: Option<String>,
    text: Option<String>,
    error: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedServerMessage {
    SessionStarted,
    Partial(String),
    Committed(String),
    Error {
        kind: String,
        message: String,
        fatal: bool,
    },
    Ignored,
}

/// Builds the ElevenLabs realtime WebSocket URL with `pcm_16000` and VAD commit strategy.
pub fn build_realtime_ws_url(config: &SttStreamConfig) -> String {
    let trimmed_base = config.endpoint_base_url.trim().trim_end_matches('/');
    let needs_root_slash = trimmed_base
        .split_once("://")
        .is_some_and(|(_, after_scheme)| !after_scheme.contains('/'));
    let base = if needs_root_slash {
        format!("{trimmed_base}/")
    } else {
        trimmed_base.to_string()
    };
    let mut url = format!(
        "{base}?model_id={}&audio_format=pcm_16000&commit_strategy=vad",
        config.model_id.trim()
    );
    if let Some(lang) = &config.language_code {
        let trimmed = lang.trim();
        if !trimmed.is_empty() {
            url.push_str("&language_code=");
            url.push_str(trimmed);
        }
    }
    url
}

/// Serializes an `input_audio_chunk` JSON message for ElevenLabs Scribe realtime WebSocket.
pub fn build_audio_chunk_json(pcm16_le_bytes: &[u8], commit: bool) -> Result<String, AppError> {
    let encoded = if pcm16_le_bytes.is_empty() {
        String::new()
    } else {
        BASE64.encode(pcm16_le_bytes)
    };
    let payload = InputAudioChunkPayload {
        message_type: "input_audio_chunk",
        audio_base_64: &encoded,
        commit,
        sample_rate: TARGET_SAMPLE_RATE_HZ,
    };
    serde_json::to_string(&payload)
        .map_err(|e| AppError::Network(format!("Failed to serialize ElevenLabs audio chunk: {e}")))
}

/// Parses an incoming ElevenLabs realtime WebSocket text frame.
pub fn parse_server_message(raw_json: &str) -> Result<ParsedServerMessage, AppError> {
    let parsed: RawServerMessage = serde_json::from_str(raw_json)
        .map_err(|e| AppError::Network(format!("Invalid ElevenLabs JSON payload: {e}")))?;

    let msg_type = parsed.message_type.unwrap_or_default();
    match msg_type.as_str() {
        "session_started" => Ok(ParsedServerMessage::SessionStarted),
        "partial_transcript" => Ok(ParsedServerMessage::Partial(
            parsed.text.unwrap_or_default(),
        )),
        "committed_transcript" | "committed_transcript_with_timestamps" => Ok(
            ParsedServerMessage::Committed(parsed.text.unwrap_or_default()),
        ),
        "auth_error" | "quota_exceeded" => Ok(ParsedServerMessage::Error {
            kind: msg_type,
            message: parsed
                .error
                .or(parsed.message)
                .unwrap_or_else(|| "Authentication or quota error".into()),
            fatal: true,
        }),
        "error" | "input_error" | "rate_limited" | "transcriber_error" | "commit_throttled" => {
            Ok(ParsedServerMessage::Error {
                kind: msg_type,
                message: parsed
                    .error
                    .or(parsed.message)
                    .unwrap_or_else(|| "ElevenLabs STT stream error".into()),
                fatal: false,
            })
        }
        _ => Ok(ParsedServerMessage::Ignored),
    }
}

/// Streaming ElevenLabs WebSocket STT adapter (`scribe_v3_live` / `scribe_v2_realtime`).
#[derive(Default)]
pub struct ElevenLabsSttProvider;

#[async_trait]
impl SttProvider for ElevenLabsSttProvider {
    async fn start(
        &self,
        config: SttStreamConfig,
        audio: AudioStream,
        cancel: CancellationToken,
    ) -> Result<TranscriptEventStream, AppError> {
        if config.api_key.trim().is_empty() {
            return Err(AppError::PermissionDenied(
                "ElevenLabs API key cannot be empty".into(),
            ));
        }

        let (event_tx, event_rx) = mpsc::channel(64);
        tokio::spawn(async move {
            run_elevenlabs_loop(config, audio, cancel, event_tx).await;
        });

        Ok(event_rx)
    }
}

/// Delay before reconnect attempt number `attempt` (0-based); stays at the last step afterwards.
fn reconnect_delay(attempt: usize) -> Duration {
    let last = RECONNECT_BACKOFFS_MS.len() - 1;
    Duration::from_millis(RECONNECT_BACKOFFS_MS[attempt.min(last)])
}

/// A handshake refusal that retrying cannot fix: a rejected key, or a request ElevenLabs will
/// never accept (bad model or language). Rate limits (429), timeouts (408) and server errors
/// (5xx) are transient and keep retrying.
fn is_fatal_ws_handshake_error(err: &WsError) -> Option<String> {
    let WsError::Http(resp) = err else {
        return None;
    };
    let status = resp.status().as_u16();
    match status {
        401 | 403 => Some(format!("ElevenLabs rejected API key (HTTP {status})")),
        408 | 429 => None,
        400..=499 => {
            let detail = resp
                .body()
                .as_deref()
                .map(|body| String::from_utf8_lossy(body).trim().chars().take(200).collect::<String>())
                .filter(|text| !text.is_empty());
            Some(match detail {
                Some(detail) => format!("ElevenLabs refused the stream (HTTP {status}): {detail}"),
                None => format!("ElevenLabs refused the stream (HTTP {status})"),
            })
        }
        _ => None,
    }
}

/// Explains a server-initiated close so a dropped stream is never a mystery. Normal closures
/// (1000 / 1001) are not worth a message.
fn describe_close(frame: Option<&CloseFrame>) -> Option<String> {
    let frame = frame?;
    if matches!(frame.code, CloseCode::Normal | CloseCode::Away) {
        return None;
    }
    let reason = frame.reason.trim();
    Some(if reason.is_empty() {
        format!("ElevenLabs closed the stream (code {})", u16::from(frame.code))
    } else {
        format!("ElevenLabs closed the stream (code {}): {reason}", u16::from(frame.code))
    })
}

async fn run_elevenlabs_loop(
    config: SttStreamConfig,
    mut audio_rx: mpsc::Receiver<Vec<f32>>,
    cancel: CancellationToken,
    event_tx: mpsc::Sender<SttEvent>,
) {
    let speaker = config.speaker;
    let url = build_realtime_ws_url(&config);
    let mut pcm_buffer: Vec<f32> = Vec::with_capacity(CHUNK_SAMPLES * 2);
    // Consecutive failures to reach ElevenLabs at all; reset by a completed handshake.
    let mut reconnect_attempt: usize = 0;
    // Connections accepted and then closed before a stream started; reset by `session_started`.
    let mut early_drops: usize = 0;
    let mut first_connect = true;

    loop {
        if cancel.is_cancelled() {
            break;
        }

        let _ = event_tx
            .send(SttEvent::State(if first_connect {
                StreamConnectionState::Connecting
            } else {
                StreamConnectionState::Reconnecting
            }))
            .await;
        first_connect = false;

        let mut request = match url.as_str().into_client_request() {
            Ok(req) => req,
            Err(err) => {
                let _ = event_tx
                    .send(SttEvent::Error {
                        speaker,
                        message: format!("Invalid WebSocket URL: {err}"),
                    })
                    .await;
                let _ = event_tx
                    .send(SttEvent::State(StreamConnectionState::Error))
                    .await;
                return;
            }
        };

        let header_val = match HeaderValue::from_str(config.api_key.trim()) {
            Ok(val) => val,
            Err(err) => {
                let _ = event_tx
                    .send(SttEvent::Error {
                        speaker,
                        message: format!("Invalid ElevenLabs API key header characters: {err}"),
                    })
                    .await;
                let _ = event_tx
                    .send(SttEvent::State(StreamConnectionState::Error))
                    .await;
                return;
            }
        };
        request.headers_mut().insert("xi-api-key", header_val);

        let ws_stream = match connect_async(request).await {
            Ok((stream, _)) => stream,
            Err(err) => {
                if let Some(fatal_msg) = is_fatal_ws_handshake_error(&err) {
                    let _ = event_tx
                        .send(SttEvent::Error {
                            speaker,
                            message: fatal_msg,
                        })
                        .await;
                    let _ = event_tx
                        .send(SttEvent::State(StreamConnectionState::Error))
                        .await;
                    return;
                }

                // Network trouble (offline, DNS, Wi-Fi roaming) can outlast any fixed number of
                // attempts, and giving up would leave the rest of the interview without
                // transcription. Keep trying at the slowest step, and say so once.
                if reconnect_attempt == RECONNECT_BACKOFFS_MS.len() {
                    let _ = event_tx
                        .send(SttEvent::Error {
                            speaker,
                            message: format!(
                                "Cannot reach ElevenLabs, still retrying: {err}"
                            ),
                        })
                        .await;
                }
                let delay = reconnect_delay(reconnect_attempt);
                reconnect_attempt = reconnect_attempt.saturating_add(1);
                tokio::select! {
                    _ = cancel.cancelled() => break,
                    _ = tokio::time::sleep(delay) => continue,
                }
            }
        };

        reconnect_attempt = 0;
        let (mut ws_write, mut ws_read) = ws_stream.split();
        let mut ping_interval = tokio::time::interval(KEEPALIVE_PING_INTERVAL);
        ping_interval.tick().await;

        let mut last_partial = String::new();
        let mut connected_this_session = false;
        let mut should_reconnect = false;
        let mut fatal_error: Option<String> = None;

        // Flush any buffered samples captured while reconnecting.
        if !pcm_buffer.is_empty() && flush_audio_chunks(&mut ws_write, &mut pcm_buffer, false).await.is_err() {
            should_reconnect = true;
        }

        while !should_reconnect && fatal_error.is_none() {
            tokio::select! {
                _ = cancel.cancelled() => {
                    let _ = flush_audio_chunks(&mut ws_write, &mut pcm_buffer, true).await;
                    let _ = send_final_commit_and_drain(&mut ws_write, &mut ws_read, speaker, &event_tx).await;
                    let _ = event_tx.send(SttEvent::State(StreamConnectionState::Stopped)).await;
                    return;
                }
                _ = ping_interval.tick() => {
                    if ws_write.send(Message::Ping(Vec::new().into())).await.is_err() {
                        should_reconnect = true;
                    }
                }
                maybe_samples = audio_rx.recv() => {
                    match maybe_samples {
                        Some(samples) => {
                            if !samples.is_empty() {
                                pcm_buffer.extend_from_slice(&samples);
                                if pcm_buffer.len() >= CHUNK_SAMPLES
                                    && flush_audio_chunks(&mut ws_write, &mut pcm_buffer, false).await.is_err()
                                {
                                    should_reconnect = true;
                                }
                            }
                        }
                        None => {
                            let _ = flush_audio_chunks(&mut ws_write, &mut pcm_buffer, true).await;
                            let _ = send_final_commit_and_drain(&mut ws_write, &mut ws_read, speaker, &event_tx).await;
                            let _ = event_tx.send(SttEvent::State(StreamConnectionState::Stopped)).await;
                            return;
                        }
                    }
                }
                ws_msg = ws_read.next() => {
                    match ws_msg {
                        Some(Ok(Message::Text(text))) => {
                            if let Ok(parsed) = parse_server_message(&text) {
                                match parsed {
                                    ParsedServerMessage::SessionStarted => {
                                        connected_this_session = true;
                                        early_drops = 0;
                                        let _ = event_tx
                                            .send(SttEvent::State(StreamConnectionState::Connected))
                                            .await;
                                    }
                                    ParsedServerMessage::Partial(text) => {
                                        // Suppress empty keepalive partials if nothing uncommitted is shown.
                                        if !(text.is_empty() && last_partial.is_empty()) {
                                            last_partial = text.clone();
                                            let _ = event_tx
                                                .send(SttEvent::Partial { speaker, text })
                                                .await;
                                        }
                                    }
                                    ParsedServerMessage::Committed(text) => {
                                        last_partial.clear();
                                        let trimmed = text.trim().to_string();
                                        if !trimmed.is_empty() {
                                            let _ = event_tx
                                                .send(SttEvent::Committed { speaker, text: trimmed })
                                                .await;
                                        }
                                    }
                                    ParsedServerMessage::Error { kind, message, fatal } => {
                                        let full = format!("{kind}: {message}");
                                        if fatal {
                                            fatal_error = Some(full);
                                        } else {
                                            let _ = event_tx
                                                .send(SttEvent::Error { speaker, message: full })
                                                .await;
                                        }
                                    }
                                    ParsedServerMessage::Ignored => {}
                                }
                            }
                        }
                        Some(Ok(Message::Ping(payload))) => {
                            let _ = ws_write.send(Message::Pong(payload)).await;
                        }
                        Some(Ok(Message::Close(frame))) => {
                            if let Some(message) = describe_close(frame.as_ref()) {
                                let _ = event_tx.send(SttEvent::Error { speaker, message }).await;
                            }
                            should_reconnect = true;
                        }
                        None => {
                            should_reconnect = true;
                        }
                        Some(Err(err)) => {
                            if !connected_this_session && is_fatal_ws_handshake_error(&err).is_some() {
                                fatal_error = Some(err.to_string());
                            } else {
                                should_reconnect = true;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }

        if let Some(msg) = fatal_error {
            let _ = event_tx.send(SttEvent::Error { speaker, message: msg }).await;
            let _ = event_tx
                .send(SttEvent::State(StreamConnectionState::Error))
                .await;
            return;
        }

        if should_reconnect {
            if pcm_buffer.len() > MAX_RECONNECT_BUFFER_SAMPLES {
                let drain_len = pcm_buffer.len() - MAX_RECONNECT_BUFFER_SAMPLES;
                pcm_buffer.drain(..drain_len);
            }
            if !connected_this_session {
                early_drops += 1;
            }
            // Reaching the limit means ElevenLabs accepted the connection but closed it again,
            // repeatedly, before starting a stream. Retrying forever would not help, and the
            // close reason (if any) was already reported.
            if early_drops >= RECONNECT_BACKOFFS_MS.len() {
                let _ = event_tx
                    .send(SttEvent::Error {
                        speaker,
                        message: "ElevenLabs closed the connection repeatedly before starting a stream"
                            .into(),
                    })
                    .await;
                let _ = event_tx
                    .send(SttEvent::State(StreamConnectionState::Error))
                    .await;
                return;
            }
            let delay = reconnect_delay(early_drops);
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(delay) => {}
            }
        }
    }

    let _ = event_tx
        .send(SttEvent::State(StreamConnectionState::Stopped))
        .await;
}

async fn flush_audio_chunks<S>(
    ws_write: &mut S,
    pcm_buffer: &mut Vec<f32>,
    flush_remainder: bool,
) -> Result<(), ()>
where
    S: futures_util::Sink<Message> + Unpin,
{
    let mut pcm16_bytes = Vec::new();
    while pcm_buffer.len() >= CHUNK_SAMPLES || (flush_remainder && !pcm_buffer.is_empty()) {
        let take = pcm_buffer.len().min(CHUNK_SAMPLES);
        pcm16_bytes.clear();
        f32_to_pcm16_le_bytes(&pcm_buffer[..take], &mut pcm16_bytes);
        pcm_buffer.drain(..take);

        let Ok(json) = build_audio_chunk_json(&pcm16_bytes, false) else {
            return Err(());
        };
        if ws_write.send(Message::Text(json.into())).await.is_err() {
            return Err(());
        }
    }
    Ok(())
}

async fn send_final_commit_and_drain<W, R>(
    ws_write: &mut W,
    ws_read: &mut R,
    speaker: SpeakerRole,
    event_tx: &mpsc::Sender<SttEvent>,
) where
    W: futures_util::Sink<Message> + Unpin,
    R: futures_util::Stream<Item = Result<Message, WsError>> + Unpin,
{
    if let Ok(commit_json) = build_audio_chunk_json(&[], true) {
        let _ = ws_write.send(Message::Text(commit_json.into())).await;
    }

    let deadline = tokio::time::Instant::now() + COMMIT_DRAIN_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match tokio::time::timeout(remaining, ws_read.next()).await {
            Ok(Some(Ok(Message::Text(text)))) => {
                if let Ok(ParsedServerMessage::Committed(committed)) = parse_server_message(&text) {
                    let trimmed = committed.trim().to_string();
                    if !trimmed.is_empty() {
                        let _ = event_tx
                            .send(SttEvent::Committed {
                                speaker,
                                text: trimmed,
                            })
                            .await;
                    }
                    break;
                }
            }
            Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Err(_) => break,
            _ => {}
        }
    }

    let _ = ws_write.send(Message::Close(None)).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_hdr_async;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    #[test]
    fn builds_ws_url_and_chunk_json_correctly() {
        let cfg = SttStreamConfig {
            speaker: SpeakerRole::Interviewer,
            endpoint_base_url: ELEVENLABS_REALTIME_URL.into(),
            model_id: ELEVENLABS_DEFAULT_MODEL.into(),
            language_code: Some("id".into()),
            api_key: "secret".into(),
        };
        assert_eq!(
            build_realtime_ws_url(&cfg),
            "wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&commit_strategy=vad&language_code=id"
        );

        let payload = build_audio_chunk_json(&[0x00, 0x01], false).unwrap();
        assert!(payload.contains("\"message_type\":\"input_audio_chunk\""));
        assert!(payload.contains("\"commit\":false"));
        assert!(payload.contains("\"sample_rate\":16000"));
        assert!(payload.contains("\"audio_base_64\":\"AAE=\""));
    }

    #[test]
    fn parses_partial_committed_and_auth_error_messages() {
        assert_eq!(
            parse_server_message(r#"{"message_type":"session_started"}"#).unwrap(),
            ParsedServerMessage::SessionStarted
        );
        assert_eq!(
            parse_server_message(r#"{"message_type":"partial_transcript","text":"Halo"}"#).unwrap(),
            ParsedServerMessage::Partial("Halo".into())
        );
        assert_eq!(
            parse_server_message(
                r#"{"message_type":"committed_transcript","text":"Halo dunia"}"#
            )
            .unwrap(),
            ParsedServerMessage::Committed("Halo dunia".into())
        );
        assert_eq!(
            parse_server_message(
                r#"{"message_type":"auth_error","error":"Invalid xi-api-key"}"#
            )
            .unwrap(),
            ParsedServerMessage::Error {
                kind: "auth_error".into(),
                message: "Invalid xi-api-key".into(),
                fatal: true,
            }
        );
    }

    #[tokio::test]
    async fn streams_audio_reconnects_and_commits_against_loopback_ws_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            // Connection 1: verify header, emit session_started + partial, then abruptly drop to test reconnect.
            let (stream1, _) = listener.accept().await.unwrap();
            let ws1 = accept_hdr_async(stream1, |req: &Request, resp: Response| {
                let header = req
                    .headers()
                    .get("xi-api-key")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                assert_eq!(header, "test-eleven-key");
                assert!(req.uri().to_string().contains("audio_format=pcm_16000"));
                Ok(resp)
            })
            .await
            .unwrap();
            let (mut w1, mut r1) = ws1.split();
            w1.send(Message::Text(
                r#"{"message_type":"session_started"}"#.into(),
            ))
            .await
            .unwrap();
            let _ = r1.next().await;
            w1.send(Message::Text(
                r#"{"message_type":"partial_transcript","text":"Tell me about"}"#.into(),
            ))
            .await
            .unwrap();
            drop(w1);
            drop(r1);

            // Connection 2: accept reconnect, wait for commit=true, emit committed_transcript.
            let (stream2, _) = listener.accept().await.unwrap();
            let ws2 = accept_hdr_async(stream2, |_req: &Request, resp: Response| Ok(resp))
                .await
                .unwrap();
            let (mut w2, mut r2) = ws2.split();
            w2.send(Message::Text(
                r#"{"message_type":"session_started"}"#.into(),
            ))
            .await
            .unwrap();

            while let Some(Ok(Message::Text(txt))) = r2.next().await {
                if txt.contains("\"commit\":true") {
                    w2.send(Message::Text(
                        r#"{"message_type":"committed_transcript","text":"Tell me about Rust."}"#
                            .into(),
                    ))
                    .await
                    .unwrap();
                    break;
                }
            }
        });

        let provider = ElevenLabsSttProvider;
        let (audio_tx, audio_rx) = mpsc::channel(16);
        let cancel = CancellationToken::new();

        let mut events_rx = provider
            .start(
                SttStreamConfig {
                    speaker: SpeakerRole::Interviewer,
                    endpoint_base_url: format!("ws://{addr}/v1/speech-to-text/realtime"),
                    model_id: ELEVENLABS_DEFAULT_MODEL.into(),
                    language_code: None,
                    api_key: "test-eleven-key".into(),
                },
                audio_rx,
                cancel.clone(),
            )
            .await
            .unwrap();

        // Feed one 200ms chunk (3200 samples).
        audio_tx.send(vec![0.1_f32; 3200]).await.unwrap();
        let mut audio_tx_opt = Some(audio_tx);

        let mut saw_partial = false;
        let mut saw_reconnecting = false;
        let mut reconnect_count = 0usize;
        let mut saw_committed = false;

        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(500), events_rx.recv()).await {
                Ok(Some(SttEvent::State(StreamConnectionState::Connected))) => {
                    reconnect_count += 1;
                    if reconnect_count == 2 {
                        // Drop sender to signal EOF so provider sends commit: true and reads final committed transcript.
                        audio_tx_opt.take();
                    }
                }
                Ok(Some(SttEvent::State(StreamConnectionState::Reconnecting))) => {
                    saw_reconnecting = true;
                }
                Ok(Some(SttEvent::Partial { text, .. })) => {
                    if text == "Tell me about" {
                        saw_partial = true;
                    }
                }
                Ok(Some(SttEvent::Committed { text, .. })) if text == "Tell me about Rust." => {
                    saw_committed = true;
                    break;
                }
                _ => {}
            }
        }

        audio_tx_opt.take();
        while let Ok(Some(ev)) = tokio::time::timeout(Duration::from_secs(2), events_rx.recv()).await {
            match ev {
                SttEvent::Committed { text, .. } if text == "Tell me about Rust." => {
                    saw_committed = true;
                }
                SttEvent::State(StreamConnectionState::Stopped) => break,
                _ => {}
            }
        }

        server_task.await.unwrap();
        assert!(saw_partial);
        assert!(saw_reconnecting);
        assert!(saw_committed);
    }

    fn http_error(status: u16, body: Option<&str>) -> WsError {
        let response = tokio_tungstenite::tungstenite::http::Response::builder()
            .status(status)
            .body(body.map(|b| b.as_bytes().to_vec()))
            .unwrap();
        WsError::Http(Box::new(response))
    }

    #[test]
    fn reconnect_delay_grows_then_stays_at_the_last_step() {
        assert_eq!(reconnect_delay(0), Duration::from_millis(RECONNECT_BACKOFFS_MS[0]));
        assert_eq!(reconnect_delay(4), Duration::from_millis(RECONNECT_BACKOFFS_MS[4]));
        assert_eq!(reconnect_delay(500), reconnect_delay(4));
    }

    #[test]
    fn only_permanent_handshake_refusals_stop_the_stream() {
        let key = is_fatal_ws_handshake_error(&http_error(401, None)).unwrap();
        assert!(key.contains("API key"), "{key}");
        assert!(is_fatal_ws_handshake_error(&http_error(403, None)).is_some());
        let bad = is_fatal_ws_handshake_error(&http_error(422, Some("unsupported language_code"))).unwrap();
        assert!(bad.contains("422") && bad.contains("unsupported language_code"), "{bad}");
        // Transient conditions keep retrying.
        assert!(is_fatal_ws_handshake_error(&http_error(429, None)).is_none());
        assert!(is_fatal_ws_handshake_error(&http_error(408, None)).is_none());
        assert!(is_fatal_ws_handshake_error(&http_error(503, None)).is_none());
        assert!(is_fatal_ws_handshake_error(&WsError::ConnectionClosed).is_none());
    }

    #[test]
    fn server_close_reasons_are_described_but_normal_closes_are_not() {
        let frame = |code: CloseCode, reason: &str| CloseFrame {
            code,
            reason: reason.to_string().into(),
        };
        let policy = describe_close(Some(&frame(CloseCode::Policy, "quota exceeded"))).unwrap();
        assert!(policy.contains("1008") && policy.contains("quota exceeded"), "{policy}");
        assert!(describe_close(Some(&frame(CloseCode::Error, ""))).unwrap().contains("1011"));
        assert!(describe_close(Some(&frame(CloseCode::Normal, "bye"))).is_none());
        assert!(describe_close(None).is_none());
    }

    #[tokio::test]
    async fn a_close_frame_is_surfaced_and_repeated_early_closes_end_with_the_reason() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        // Accepts every connection and closes it at once with a reason, before any session starts.
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let Ok(mut ws) = accept_hdr_async(stream, |_: &Request, r: Response| Ok(r)).await else {
                    continue;
                };
                let _ = ws
                    .send(Message::Close(Some(CloseFrame {
                        code: CloseCode::Policy,
                        reason: "unsupported language".into(),
                    })))
                    .await;
            }
        });

        let (_audio_tx, audio_rx) = mpsc::channel(4);
        let mut events = ElevenLabsSttProvider
            .start(
                SttStreamConfig {
                    speaker: SpeakerRole::You,
                    endpoint_base_url: format!("ws://{addr}/v1/speech-to-text/realtime"),
                    model_id: ELEVENLABS_DEFAULT_MODEL.into(),
                    language_code: None,
                    api_key: "k".into(),
                },
                audio_rx,
                CancellationToken::new(),
            )
            .await
            .unwrap();

        let mut reasons = 0;
        let mut ended_in_error = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(500), events.recv()).await {
                Ok(Some(SttEvent::Error { message, .. })) if message.contains("unsupported language") => {
                    reasons += 1;
                }
                Ok(Some(SttEvent::State(StreamConnectionState::Error))) => {
                    ended_in_error = true;
                    break;
                }
                Ok(Some(_)) => {}
                _ => break,
            }
        }
        server.abort();
        assert!(reasons >= 1, "the close reason must reach the UI");
        assert!(ended_in_error, "endless early closes must end in an error, not spin forever");
    }

    #[tokio::test]
    async fn an_unreachable_server_is_retried_and_reported_once_instead_of_giving_up() {
        // Bind then drop, so the port refuses connections.
        let addr = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
        let (_audio_tx, audio_rx) = mpsc::channel(4);
        let cancel = CancellationToken::new();
        let mut events = ElevenLabsSttProvider
            .start(
                SttStreamConfig {
                    speaker: SpeakerRole::Interviewer,
                    endpoint_base_url: format!("ws://{addr}/v1/speech-to-text/realtime"),
                    model_id: ELEVENLABS_DEFAULT_MODEL.into(),
                    language_code: None,
                    api_key: "k".into(),
                },
                audio_rx,
                cancel.clone(),
            )
            .await
            .unwrap();

        let mut retry_notices = 0;
        let mut reconnecting = 0;
        let end = tokio::time::Instant::now() + Duration::from_millis(600);
        while let Ok(Some(event)) = tokio::time::timeout_at(end, events.recv()).await {
            match event {
                SttEvent::Error { message, .. } if message.contains("still retrying") => retry_notices += 1,
                SttEvent::State(StreamConnectionState::Reconnecting) => reconnecting += 1,
                SttEvent::State(StreamConnectionState::Error) => panic!("must not give up on network errors"),
                _ => {}
            }
        }
        assert_eq!(retry_notices, 1, "reported once, not on every attempt");
        assert!(reconnecting > RECONNECT_BACKOFFS_MS.len(), "keeps retrying past the old limit");

        cancel.cancel();
        let stopped = tokio::time::timeout(Duration::from_secs(2), async {
            while let Some(event) = events.recv().await {
                if event == SttEvent::State(StreamConnectionState::Stopped) {
                    return true;
                }
            }
            false
        })
        .await;
        assert_eq!(stopped, Ok(true));
    }
}
