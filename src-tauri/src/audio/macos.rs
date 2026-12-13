use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use core_graphics::access::ScreenCaptureAccess;
use screencapturekit::prelude::*;
use screencapturekit::stream::configuration::audio::{AudioChannelCount, AudioSampleRate};
use screencapturekit::stream::delegate_trait::SCStreamDelegateTrait;

use crate::error::AppError;

use super::resampler::{
    downmix_interleaved_to_mono, downmix_planar_to_mono, RawAudioChunk, TARGET_CHANNELS,
    TARGET_SAMPLE_RATE_HZ,
};
use super::{compute_pcm_metrics_from_samples, AudioCaptureStats, SystemAudioPermissionStatus};

pub const BACKEND_NAME: &str = "ScreenCaptureKit (macOS)";

pub type AudioChunkCallback = Arc<dyn Fn(RawAudioChunk, f32, f32, f32) + Send + Sync>;
pub type StreamStoppedCallback = Arc<dyn Fn(String) + Send + Sync>;

/// Holds a live macOS `SCStream` session and guarantees `stop_capture()` on drop.
pub struct MacOsSystemAudioCapture {
    stream: SCStream,
    stopped: AtomicBool,
}

impl MacOsSystemAudioCapture {
    pub fn stop(self) -> Result<(), AppError> {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        self.stream
            .stop_capture()
            .map_err(|e| AppError::Audio(format!("Failed to stop ScreenCaptureKit stream: {e}")))
    }
}

impl Drop for MacOsSystemAudioCapture {
    fn drop(&mut self) {
        if !self.stopped.swap(true, Ordering::SeqCst) {
            let _ = self.stream.stop_capture();
        }
    }
}

struct NoopScreenOutput;

impl SCStreamOutputTrait for NoopScreenOutput {
    fn did_output_sample_buffer(&self, _sample: CMSampleBuffer, _of_type: SCStreamOutputType) {}
}

struct CaptureDelegate {
    on_stopped: StreamStoppedCallback,
}

impl SCStreamDelegateTrait for CaptureDelegate {
    fn did_stop_with_error(&self, error: SCError) {
        (self.on_stopped)(map_sc_error(error).to_string());
    }
}

#[derive(Debug, Clone, Copy)]
struct AudioFormatMeta {
    sample_rate_hz: u32,
    channels: u32,
    bits_per_channel: u32,
    is_float: bool,
    is_big_endian: bool,
}

fn read_format_meta(sample: &CMSampleBuffer) -> AudioFormatMeta {
    match sample.format_description() {
        Some(desc) => AudioFormatMeta {
            sample_rate_hz: desc
                .audio_sample_rate()
                .map(|r| r.round() as u32)
                .filter(|&r| r >= 8_000)
                .unwrap_or(TARGET_SAMPLE_RATE_HZ),
            channels: desc.audio_channel_count().unwrap_or(1).max(1),
            bits_per_channel: desc.audio_bits_per_channel().unwrap_or(32),
            is_float: desc.audio_is_float(),
            is_big_endian: desc.audio_is_big_endian(),
        },
        None => AudioFormatMeta {
            sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
            channels: 1,
            bits_per_channel: 32,
            is_float: true,
            is_big_endian: false,
        },
    }
}

fn decode_pcm_bytes(bytes: &[u8], meta: AudioFormatMeta) -> Option<Vec<f32>> {
    match (meta.is_float, meta.bits_per_channel, meta.is_big_endian) {
        (true, 32, false) => Some(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&c| f32::from_le_bytes(c))
                .collect(),
        ),
        (true, 32, true) => Some(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&c| f32::from_be_bytes(c))
                .collect(),
        ),
        (false, 16, false) => Some(
            bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| f32::from(i16::from_le_bytes(c)) / 32768.0)
                .collect(),
        ),
        (false, 16, true) => Some(
            bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| f32::from(i16::from_be_bytes(c)) / 32768.0)
                .collect(),
        ),
        (false, 32, false) => Some(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&c| (i32::from_le_bytes(c) as f64 / 2_147_483_648.0) as f32)
                .collect(),
        ),
        (false, 32, true) => Some(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&c| (i32::from_be_bytes(c) as f64 / 2_147_483_648.0) as f32)
                .collect(),
        ),
        _ => None,
    }
}

struct AudioOutputHandler {
    stats: Arc<AudioCaptureStats>,
    on_chunk: AudioChunkCallback,
    on_stopped: StreamStoppedCallback,
    format_mismatch_reported: AtomicBool,
}

impl SCStreamOutputTrait for AudioOutputHandler {
    fn did_output_sample_buffer(&self, sample: CMSampleBuffer, of_type: SCStreamOutputType) {
        if !matches!(of_type, SCStreamOutputType::Audio) {
            return;
        }

        let meta = read_format_meta(&sample);
        self.stats
            .actual_sample_rate_hz
            .store(meta.sample_rate_hz, Ordering::Relaxed);
        self.stats
            .actual_channels
            .store(meta.channels, Ordering::Relaxed);

        let Ok(audio_buffer_list) = sample.audio_buffer_list() else {
            return;
        };

        let mut planes: Vec<Vec<f32>> = Vec::with_capacity(audio_buffer_list.num_buffers());
        let mut single_buffer_channels: usize = meta.channels as usize;

        for buffer in &audio_buffer_list {
            let data = buffer.data();
            if data.is_empty() {
                continue;
            }
            let Some(decoded) = decode_pcm_bytes(data, meta) else {
                if !self.format_mismatch_reported.swap(true, Ordering::SeqCst) {
                    (self.on_stopped)(format!(
                        "Unsupported ScreenCaptureKit PCM format (float={}, bits={}, big_endian={})",
                        meta.is_float, meta.bits_per_channel, meta.is_big_endian
                    ));
                }
                return;
            };
            if audio_buffer_list.num_buffers() == 1 {
                single_buffer_channels = usize::try_from(buffer.number_channels)
                    .unwrap_or(1)
                    .max(meta.channels as usize)
                    .max(1);
            }
            if !decoded.is_empty() {
                planes.push(decoded);
            }
        }

        if planes.is_empty() {
            return;
        }

        let mono_samples = if planes.len() > 1 {
            downmix_planar_to_mono(&planes)
        } else {
            downmix_interleaved_to_mono(&planes[0], single_buffer_channels)
        };

        if mono_samples.is_empty() {
            return;
        }

        let (rms, peak, db) = compute_pcm_metrics_from_samples(&mono_samples);
        let added = u32::try_from(mono_samples.len()).unwrap_or(u32::MAX);
        self.stats.buffers_received.fetch_add(1, Ordering::Relaxed);
        self.stats.samples_received.fetch_add(added, Ordering::Relaxed);
        self.stats
            .last_rms_bits
            .store(rms.to_bits(), Ordering::Relaxed);
        self.stats
            .last_peak_bits
            .store(peak.to_bits(), Ordering::Relaxed);

        (self.on_chunk)(
            RawAudioChunk {
                mono_samples,
                sample_rate_hz: meta.sample_rate_hz,
            },
            rms,
            peak,
            db,
        );
    }
}

fn map_sc_error(err: SCError) -> AppError {
    match err {
        SCError::PermissionDenied(msg) | SCError::NoShareableContent(msg) => {
            AppError::PermissionDenied(format!(
                "Screen Recording permission is required to capture system audio: {msg}"
            ))
        }
        other => {
            let text = other.to_string();
            let lower = text.to_lowercase();
            if lower.contains("declined") || lower.contains("permission") || lower.contains("tcc") {
                AppError::PermissionDenied(text)
            } else {
                AppError::Audio(text)
            }
        }
    }
}

/// Checks macOS Screen Recording permission silently without triggering a TCC prompt.
pub fn probe_permission() -> SystemAudioPermissionStatus {
    let granted = ScreenCaptureAccess.preflight();
    let display_count = if granted {
        SCShareableContent::get()
            .map(|c| u32::try_from(c.displays().len()).unwrap_or(u32::MAX))
            .unwrap_or(0)
    } else {
        0
    };

    SystemAudioPermissionStatus {
        supported: true,
        granted,
        display_count,
        target_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
        target_channels: TARGET_CHANNELS,
        backend: BACKEND_NAME.into(),
        detail: if granted {
            format!(
                "CGPreflightScreenCaptureAccess granted ({display_count} display(s) visible; targeting {TARGET_SAMPLE_RATE_HZ} Hz mono)."
            )
        } else {
            "Screen Recording permission has not been granted yet (silent preflight check).".into()
        },
    }
}

/// Explicitly requests macOS Screen Recording permission and refreshes display visibility.
pub fn request_permission() -> SystemAudioPermissionStatus {
    let requested = ScreenCaptureAccess.request();
    if !requested {
        return probe_permission();
    }

    match SCShareableContent::get() {
        Ok(content) => {
            let display_count = u32::try_from(content.displays().len()).unwrap_or(u32::MAX);
            SystemAudioPermissionStatus {
                supported: true,
                granted: display_count > 0,
                display_count,
                target_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
                target_channels: TARGET_CHANNELS,
                backend: BACKEND_NAME.into(),
                detail: format!(
                    "ScreenCaptureKit granted ({display_count} display(s) visible; targeting {TARGET_SAMPLE_RATE_HZ} Hz mono)."
                ),
            }
        }
        Err(err) => SystemAudioPermissionStatus {
            supported: true,
            granted: false,
            display_count: 0,
            target_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
            target_channels: TARGET_CHANNELS,
            backend: BACKEND_NAME.into(),
            detail: map_sc_error(err).to_string(),
        },
    }
}

pub fn start_capture(
    stats: Arc<AudioCaptureStats>,
    on_chunk: AudioChunkCallback,
    on_stopped: StreamStoppedCallback,
) -> Result<MacOsSystemAudioCapture, AppError> {
    if !ScreenCaptureAccess.preflight() {
        // Trigger explicit request once when starting capture if preflight is false.
        if !ScreenCaptureAccess.request() {
            return Err(AppError::PermissionDenied(
                "Screen Recording permission is required to capture system audio. Enable it in System Settings → Privacy & Security → Screen & System Audio Recording.".into(),
            ));
        }
    }

    let content = SCShareableContent::get().map_err(map_sc_error)?;
    let display = content
        .displays()
        .into_iter()
        .next()
        .ok_or_else(|| AppError::Audio("No active display available for ScreenCaptureKit".into()))?;

    let filter = SCContentFilter::create()
        .with_display(&display)
        .with_excluding_windows(&[])
        .build()
        .map_err(map_sc_error)?;

    // Minimal 2x2 @ 1 FPS video stream suppresses dropped-frame noise while capturing 16 kHz mono audio.
    let config = SCStreamConfiguration::new()
        .with_width(2)
        .with_height(2)
        .with_minimum_frame_interval(&CMTime::new(1, 1))
        .with_captures_audio(true)
        .with_excludes_current_process_audio(true)
        .with_sample_rate(AudioSampleRate::Rate16000)
        .with_channel_count(AudioChannelCount::Mono);

    let delegate = CaptureDelegate {
        on_stopped: on_stopped.clone(),
    };

    let mut stream = SCStream::new_with_delegate(&filter, &config, delegate).map_err(map_sc_error)?;
    stream
        .add_output_handler(NoopScreenOutput, SCStreamOutputType::Screen)
        .map_err(map_sc_error)?;
    stream
        .add_output_handler(
            AudioOutputHandler {
                stats,
                on_chunk,
                on_stopped,
                format_mismatch_reported: AtomicBool::new(false),
            },
            SCStreamOutputType::Audio,
        )
        .map_err(map_sc_error)?;

    stream.start_capture().map_err(map_sc_error)?;
    Ok(MacOsSystemAudioCapture {
        stream,
        stopped: AtomicBool::new(false),
    })
}

#[cfg(test)]
mod live_tests {
    use super::*;
    use std::sync::Mutex;

    /// Plays speech through the speakers and checks system capture hears it. Needs Screen
    /// Recording permission for the terminal; run with `RYA_PLAY_AUDIO=1 cargo test -- --ignored system_capture_live`.
    #[test]
    #[ignore]
    fn system_capture_live_hears_played_speech() {
        // It speaks through the speakers, so a broad `--ignored` run must not be enough.
        if std::env::var_os("RYA_PLAY_AUDIO").is_none() {
            eprintln!("skipped: set RYA_PLAY_AUDIO=1 to let this test play speech");
            return;
        }
        let seen = Arc::new(Mutex::new((0_u32, 0_u64, 0.0_f32, 0_u32)));
        let sink = seen.clone();
        let capture = start_capture(
            Arc::new(AudioCaptureStats::default()),
            Arc::new(move |chunk, rms, _, _| {
                let mut s = sink.lock().unwrap();
                s.0 += 1;
                s.1 += chunk.mono_samples.len() as u64;
                s.2 = s.2.max(rms);
                s.3 = chunk.sample_rate_hz;
            }),
            Arc::new(|err| eprintln!("stopped: {err}")),
        )
        .expect("start capture");
        std::thread::sleep(std::time::Duration::from_millis(500));
        std::process::Command::new("say")
            .args(["-v", "Samantha", "Testing the system audio capture."])
            .status()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        capture.stop().unwrap();
        let s = seen.lock().unwrap();
        println!("CAPTURE chunks={} samples={} max_rms={} rate={}", s.0, s.1, s.2, s.3);
        assert!(s.2 > 0.01, "system capture was silent");
    }
}
