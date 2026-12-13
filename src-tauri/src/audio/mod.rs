pub mod check;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod mic;
pub mod resampler;
#[cfg(target_os = "windows")]
mod windows;

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event as _;

use crate::error::AppError;

pub use resampler::{TARGET_CHANNELS, TARGET_SAMPLE_RATE_HZ};

const SPIKE_EMIT_INTERVAL_MS: u64 = 60;

/// Screen Recording & system audio capture capability check result (Spike 2).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SystemAudioPermissionStatus {
    pub supported: bool,
    pub granted: bool,
    pub display_count: u32,
    pub target_sample_rate_hz: u32,
    pub target_channels: u32,
    pub backend: String,
    pub detail: String,
}

/// Current state of the Spike 2 system audio capture pipeline.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SystemAudioSpikeStatus {
    pub capturing: bool,
    pub buffers_received: u32,
    pub samples_received: u32,
    pub last_rms: f32,
    pub last_peak: f32,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub backend: String,
    pub error: Option<String>,
}

/// Explicit state-change event emitted when Spike 2 starts, stops, or encounters a stream error.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct SystemAudioStateEvent(pub SystemAudioSpikeStatus);

/// Real-time audio level event emitted while system audio capture is running.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct SystemAudioLevelEvent {
    pub rms: f32,
    pub peak: f32,
    pub db: f32,
    pub buffers_received: u32,
    pub samples_received: u32,
    pub sample_rate_hz: u32,
}

/// Shared lock-free capture metrics updated on audio callbacks.
pub struct AudioCaptureStats {
    pub buffers_received: AtomicU32,
    pub samples_received: AtomicU32,
    pub last_rms_bits: AtomicU32,
    pub last_peak_bits: AtomicU32,
    pub actual_sample_rate_hz: AtomicU32,
    pub actual_channels: AtomicU32,
    pub last_emit_ms: AtomicU64,
}

impl Default for AudioCaptureStats {
    fn default() -> Self {
        Self {
            buffers_received: AtomicU32::new(0),
            samples_received: AtomicU32::new(0),
            last_rms_bits: AtomicU32::new(0.0_f32.to_bits()),
            last_peak_bits: AtomicU32::new(0.0_f32.to_bits()),
            actual_sample_rate_hz: AtomicU32::new(TARGET_SAMPLE_RATE_HZ),
            actual_channels: AtomicU32::new(TARGET_CHANNELS),
            last_emit_ms: AtomicU64::new(0),
        }
    }
}

impl AudioCaptureStats {
    pub fn reset(&self) {
        self.buffers_received.store(0, Ordering::Relaxed);
        self.samples_received.store(0, Ordering::Relaxed);
        self.last_rms_bits.store(0.0_f32.to_bits(), Ordering::Relaxed);
        self.last_peak_bits.store(0.0_f32.to_bits(), Ordering::Relaxed);
        self.actual_sample_rate_hz
            .store(TARGET_SAMPLE_RATE_HZ, Ordering::Relaxed);
        self.actual_channels.store(TARGET_CHANNELS, Ordering::Relaxed);
        self.last_emit_ms.store(0, Ordering::Relaxed);
    }
}

#[cfg(target_os = "macos")]
type PlatformCaptureHandle = macos::MacOsSystemAudioCapture;
#[cfg(not(target_os = "macos"))]
type PlatformCaptureHandle = ();

/// Managed runtime state for the Phase 0 Spike 2 system audio stream.
pub struct AudioSpikeManager {
    active: Mutex<Option<PlatformCaptureHandle>>,
    stats: Arc<AudioCaptureStats>,
    capturing: AtomicBool,
    last_error: Mutex<Option<String>>,
    /// Serializes start and stop transitions so concurrent clicks cannot leak streams.
    op_lock: tokio::sync::Mutex<()>,
}

impl Default for AudioSpikeManager {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            stats: Arc::new(AudioCaptureStats::default()),
            capturing: AtomicBool::new(false),
            last_error: Mutex::new(None),
            op_lock: tokio::sync::Mutex::new(()),
        }
    }
}

impl AudioSpikeManager {
    pub fn snapshot(&self) -> SystemAudioSpikeStatus {
        let error = self
            .last_error
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        SystemAudioSpikeStatus {
            capturing: self.capturing.load(Ordering::SeqCst),
            buffers_received: self.stats.buffers_received.load(Ordering::Relaxed),
            samples_received: self.stats.samples_received.load(Ordering::Relaxed),
            last_rms: f32::from_bits(self.stats.last_rms_bits.load(Ordering::Relaxed)),
            last_peak: f32::from_bits(self.stats.last_peak_bits.load(Ordering::Relaxed)),
            sample_rate_hz: self.stats.actual_sample_rate_hz.load(Ordering::Relaxed),
            channels: self.stats.actual_channels.load(Ordering::Relaxed),
            backend: backend_name().into(),
            error,
        }
    }
}

fn backend_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        macos::BACKEND_NAME
    }
    #[cfg(target_os = "windows")]
    {
        windows::BACKEND_NAME
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        "Unsupported"
    }
}

/// Computes RMS, peak amplitude, and clamped dBFS (`[-60.0, 0.0]`) from `f32` samples.
pub fn compute_pcm_metrics_from_samples(samples: &[f32]) -> (f32, f32, f32) {
    let mut sum_sq: f64 = 0.0;
    let mut peak: f32 = 0.0;
    let mut valid_count: usize = 0;

    for &sample in samples {
        if !sample.is_finite() {
            continue;
        }
        let abs = sample.abs();
        if abs > peak {
            peak = abs;
        }
        sum_sq += f64::from(sample) * f64::from(sample);
        valid_count += 1;
    }

    if valid_count == 0 {
        return (0.0, 0.0, -60.0);
    }

    let rms = (sum_sq / valid_count as f64).sqrt() as f32;
    let db = if rms > 1e-6 {
        (20.0 * rms.log10()).clamp(-60.0, 0.0)
    } else {
        -60.0
    };

    (rms, peak, db)
}

/// Computes sample count, RMS, peak amplitude, and clamped dBFS from little-endian f32 PCM bytes.
pub fn compute_pcm_metrics_from_le_f32_bytes(bytes: &[u8]) -> (usize, f32, f32, f32) {
    let samples: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|&chunk| f32::from_le_bytes(chunk))
        .filter(|s| s.is_finite())
        .collect();
    let (rms, peak, db) = compute_pcm_metrics_from_samples(&samples);
    (samples.len(), rms, peak, db)
}

/// Stops any active Spike 2 stream synchronously during window/app exit.
pub fn stop_active_capture_sync(app: &AppHandle) {
    let manager = app.state::<AudioSpikeManager>();
    let handle = {
        let mut guard = manager.active.lock().unwrap_or_else(|e| e.into_inner());
        manager.capturing.store(false, Ordering::SeqCst);
        guard.take()
    };

    #[cfg(target_os = "macos")]
    if let Some(capture) = handle {
        let _ = capture.stop();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = handle;
}

/// Ensures Spike 2 capture is stopped cleanly before starting a full interview session.
pub async fn stop_spike_if_running(app: &AppHandle) -> Result<(), AppError> {
    if app.state::<AudioSpikeManager>().capturing.load(Ordering::SeqCst) {
        let _ = stop_system_audio_spike(app.clone()).await?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn probe_system_audio_permission() -> Result<SystemAudioPermissionStatus, AppError> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            macos::probe_permission()
        }
        #[cfg(target_os = "windows")]
        {
            windows::probe_permission()
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            SystemAudioPermissionStatus {
                supported: false,
                granted: false,
                display_count: 0,
                target_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
                target_channels: TARGET_CHANNELS,
                backend: backend_name().into(),
                detail: format!(
                    "System audio capture is not supported on {}.",
                    std::env::consts::OS
                ),
            }
        }
    })
    .await
    .map_err(|e| AppError::Audio(format!("Permission probe task failed: {e}")))
}

#[tauri::command]
#[specta::specta]
pub async fn request_system_audio_permission() -> Result<SystemAudioPermissionStatus, AppError> {
    tokio::task::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            macos::request_permission()
        }
        #[cfg(target_os = "windows")]
        {
            windows::probe_permission()
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            SystemAudioPermissionStatus {
                supported: false,
                granted: false,
                display_count: 0,
                target_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
                target_channels: TARGET_CHANNELS,
                backend: backend_name().into(),
                detail: format!(
                    "System audio capture is not supported on {}.",
                    std::env::consts::OS
                ),
            }
        }
    })
    .await
    .map_err(|e| AppError::Audio(format!("Permission request task failed: {e}")))
}

#[tauri::command]
#[specta::specta]
pub async fn start_system_audio_spike(app: AppHandle) -> Result<SystemAudioSpikeStatus, AppError> {
    let manager = app.state::<AudioSpikeManager>();
    let _op_guard = manager.op_lock.lock().await;

    if manager.capturing.load(Ordering::SeqCst) {
        return Ok(manager.snapshot());
    }

    manager.stats.reset();
    *manager
        .last_error
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;

    #[cfg(target_os = "macos")]
    {
        let stats = manager.stats.clone();
        let stats_for_cb = stats.clone();
        let app_for_chunk = app.clone();
        let start_instant = Instant::now();

        let on_chunk: macos::AudioChunkCallback = Arc::new(move |chunk, rms, peak, db| {
            let now_ms = start_instant.elapsed().as_millis() as u64;
            let prev = stats_for_cb.last_emit_ms.load(Ordering::Relaxed);
            if now_ms >= prev.saturating_add(SPIKE_EMIT_INTERVAL_MS)
                && stats_for_cb
                    .last_emit_ms
                    .compare_exchange(prev, now_ms, Ordering::SeqCst, Ordering::Relaxed)
                    .is_ok()
            {
                let manager = app_for_chunk.state::<AudioSpikeManager>();
                if !manager.capturing.load(Ordering::Relaxed) {
                    return;
                }
                let _ = SystemAudioLevelEvent {
                    rms,
                    peak,
                    db,
                    buffers_received: stats_for_cb.buffers_received.load(Ordering::Relaxed),
                    samples_received: stats_for_cb.samples_received.load(Ordering::Relaxed),
                    sample_rate_hz: chunk.sample_rate_hz,
                }
                .emit(&app_for_chunk);
            }
        });

        let app_for_stop = app.clone();
        let on_stopped: macos::StreamStoppedCallback = Arc::new(move |reason| {
            let manager = app_for_stop.state::<AudioSpikeManager>();
            manager.capturing.store(false, Ordering::SeqCst);
            *manager
                .last_error
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(reason);
            let _ = SystemAudioStateEvent(manager.snapshot()).emit(&app_for_stop);
        });

        let capture =
            tokio::task::spawn_blocking(move || macos::start_capture(stats, on_chunk, on_stopped))
                .await
                .map_err(|e| AppError::Audio(format!("System audio start task failed: {e}")))??;

        {
            let mut guard = manager.active.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(capture);
            manager.capturing.store(true, Ordering::SeqCst);
        }

        let status = manager.snapshot();
        let _ = SystemAudioStateEvent(status.clone()).emit(&app);
        Ok(status)
    }

    #[cfg(target_os = "windows")]
    {
        let _ = app;
        Err(windows::unsupported_error())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Err(AppError::UnsupportedPlatform(format!(
            "System audio capture is unsupported on {}",
            std::env::consts::OS
        )))
    }
}

#[tauri::command]
#[specta::specta]
pub async fn stop_system_audio_spike(app: AppHandle) -> Result<SystemAudioSpikeStatus, AppError> {
    let manager = app.state::<AudioSpikeManager>();
    let _op_guard = manager.op_lock.lock().await;

    let handle = {
        let mut guard = manager.active.lock().unwrap_or_else(|e| e.into_inner());
        manager.capturing.store(false, Ordering::SeqCst);
        guard.take()
    };

    #[cfg(target_os = "macos")]
    if let Some(capture) = handle {
        tokio::task::spawn_blocking(move || capture.stop())
            .await
            .map_err(|e| AppError::Audio(format!("System audio stop task failed: {e}")))??;
    }

    #[cfg(not(target_os = "macos"))]
    let _ = handle;

    let status = manager.snapshot();
    let _ = SystemAudioStateEvent(status.clone()).emit(&app);
    Ok(status)
}

#[tauri::command]
#[specta::specta]
pub fn get_system_audio_spike_status(
    state: tauri::State<'_, AudioSpikeManager>,
) -> Result<SystemAudioSpikeStatus, AppError> {
    Ok(state.snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_buffer_reports_zero_rms_and_floor_db() {
        let mut bytes = Vec::new();
        for _ in 0..8 {
            bytes.extend_from_slice(&0.0_f32.to_le_bytes());
        }
        let (count, rms, peak, db) = compute_pcm_metrics_from_le_f32_bytes(&bytes);
        assert_eq!(count, 8);
        assert_eq!(rms, 0.0);
        assert_eq!(peak, 0.0);
        assert_eq!(db, -60.0);
    }

    #[test]
    fn constant_half_scale_signal_reports_exact_rms_and_db() {
        let mut bytes = Vec::new();
        for i in 0..4 {
            let val = if i % 2 == 0 { 0.5_f32 } else { -0.5_f32 };
            bytes.extend_from_slice(&val.to_le_bytes());
        }
        let (count, rms, peak, db) = compute_pcm_metrics_from_le_f32_bytes(&bytes);
        assert_eq!(count, 4);
        assert!((rms - 0.5).abs() < 1e-5);
        assert!((peak - 0.5).abs() < 1e-5);
        assert!((db - (-6.0206)).abs() < 0.01);
    }

    #[test]
    fn ignores_non_finite_samples_and_trailing_partial_bytes() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&f32::NAN.to_le_bytes());
        bytes.extend_from_slice(&f32::INFINITY.to_le_bytes());
        bytes.extend_from_slice(&0.25_f32.to_le_bytes());
        bytes.extend_from_slice(&[0xAA, 0xBB]);
        let (count, rms, peak, _db) = compute_pcm_metrics_from_le_f32_bytes(&bytes);
        assert_eq!(count, 1);
        assert!((rms - 0.25).abs() < 1e-5);
        assert!((peak - 0.25).abs() < 1e-5);
    }
}
