use std::sync::mpsc as std_mpsc;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat};
use tokio::sync::mpsc;

use crate::error::AppError;

use super::compute_pcm_metrics_from_samples;
use super::resampler::{downmix_interleaved_to_mono, RawAudioChunk};

pub type MicLevelCallback = Arc<dyn Fn(f32, f32) + Send + Sync>;

/// Owns a dedicated OS thread holding the `!Send` `cpal::Stream` for microphone capture.
pub struct MicCaptureHandle {
    stop_tx: Option<std_mpsc::Sender<()>>,
    join: Option<JoinHandle<()>>,
    pub device_name: String,
    pub sample_rate_hz: u32,
    pub channels: u16,
}

impl MicCaptureHandle {
    pub fn start(
        device_id: Option<String>,
        audio_tx: mpsc::Sender<RawAudioChunk>,
        on_level: MicLevelCallback,
        on_error: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<Self, AppError> {
        let (ready_tx, ready_rx) = std_mpsc::channel::<Result<(String, u32, u16), AppError>>();
        let (stop_tx, stop_rx) = std_mpsc::channel::<()>();

        let join = std::thread::Builder::new()
            .name("rya-mic-capture".into())
            .spawn(move || {
                run_mic_thread(ready_tx, stop_rx, device_id, audio_tx, on_level, on_error);
            })
            .map_err(|e| AppError::Audio(format!("Failed to spawn microphone thread: {e}")))?;

        match ready_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok((device_name, sample_rate_hz, channels))) => Ok(Self {
                stop_tx: Some(stop_tx),
                join: Some(join),
                device_name,
                sample_rate_hz,
                channels,
            }),
            Ok(Err(err)) => {
                let _ = stop_tx.send(());
                let _ = join.join();
                Err(err)
            }
            Err(_) => {
                let _ = stop_tx.send(());
                let _ = join.join();
                Err(AppError::Audio(
                    "Timed out initializing microphone input device".into(),
                ))
            }
        }
    }

    pub fn stop(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

impl Drop for MicCaptureHandle {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

fn build_typed_input_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    channels: usize,
    sample_rate_hz: u32,
    audio_tx: mpsc::Sender<RawAudioChunk>,
    on_level: MicLevelCallback,
    on_error: Arc<dyn Fn(String) + Send + Sync>,
) -> Result<cpal::Stream, AppError>
where
    T: Sample + cpal::SizedSample,
    f32: FromSample<T>,
{
    let start_instant = Instant::now();
    let last_level_ms = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let last_level_clone = last_level_ms.clone();

    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                if data.is_empty() {
                    return;
                }
                let floats: Vec<f32> = data.iter().map(|&s| f32::from_sample(s)).collect();
                let mono_samples = downmix_interleaved_to_mono(&floats, channels);
                if mono_samples.is_empty() {
                    return;
                }

                let (rms, _peak, db) = compute_pcm_metrics_from_samples(&mono_samples);
                let _ = audio_tx.try_send(RawAudioChunk {
                    mono_samples,
                    sample_rate_hz,
                });

                let now_ms = start_instant.elapsed().as_millis() as u64;
                let prev = last_level_clone.load(std::sync::atomic::Ordering::Relaxed);
                if now_ms >= prev.saturating_add(60)
                    && last_level_clone
                        .compare_exchange(
                            prev,
                            now_ms,
                            std::sync::atomic::Ordering::SeqCst,
                            std::sync::atomic::Ordering::Relaxed,
                        )
                        .is_ok()
                {
                    (on_level)(rms, db);
                }
            },
            move |err| {
                (on_error)(format!("Microphone stream error: {err}"));
            },
            None,
        )
        .map_err(|e| AppError::Audio(format!("Failed to open microphone input stream: {e}")))
}

fn run_mic_thread(
    ready_tx: std_mpsc::Sender<Result<(String, u32, u16), AppError>>,
    stop_rx: std_mpsc::Receiver<()>,
    device_id: Option<String>,
    audio_tx: mpsc::Sender<RawAudioChunk>,
    on_level: MicLevelCallback,
    on_error: Arc<dyn Fn(String) + Send + Sync>,
) {
    let device = match super::check::resolve_device(device_id.as_deref(), true) {
        Ok(device) => device,
        Err(error) => {
            let _ = ready_tx.send(Err(error));
            return;
        }
    };

    let device_name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| "Default Microphone".to_string());

    let supported = match device.default_input_config() {
        Ok(cfg) => cfg,
        Err(err) => {
            let msg = err.to_string();
            let mapped = if msg.to_lowercase().contains("permission") {
                AppError::PermissionDenied(format!("Microphone permission denied: {msg}"))
            } else {
                AppError::Audio(format!("Failed to inspect microphone config: {msg}"))
            };
            let _ = ready_tx.send(Err(mapped));
            return;
        }
    };

    let sample_format = supported.sample_format();
    let channels = supported.channels().max(1);
    let sample_rate_hz = supported.sample_rate();
    let stream_config: cpal::StreamConfig = supported.into();

    let stream = match sample_format {
        SampleFormat::F32 => build_typed_input_stream::<f32>(
            &device,
            stream_config,
            channels as usize,
            sample_rate_hz,
            audio_tx,
            on_level,
            on_error,
        ),
        SampleFormat::I16 => build_typed_input_stream::<i16>(
            &device,
            stream_config,
            channels as usize,
            sample_rate_hz,
            audio_tx,
            on_level,
            on_error,
        ),
        SampleFormat::I32 => build_typed_input_stream::<i32>(
            &device,
            stream_config,
            channels as usize,
            sample_rate_hz,
            audio_tx,
            on_level,
            on_error,
        ),
        SampleFormat::I8 => build_typed_input_stream::<i8>(
            &device,
            stream_config,
            channels as usize,
            sample_rate_hz,
            audio_tx,
            on_level,
            on_error,
        ),
        SampleFormat::U16 => build_typed_input_stream::<u16>(
            &device,
            stream_config,
            channels as usize,
            sample_rate_hz,
            audio_tx,
            on_level,
            on_error,
        ),
        SampleFormat::F64 => build_typed_input_stream::<f64>(
            &device,
            stream_config,
            channels as usize,
            sample_rate_hz,
            audio_tx,
            on_level,
            on_error,
        ),
        other => Err(AppError::Audio(format!(
            "Unsupported microphone sample format: {other}"
        ))),
    };

    let stream = match stream {
        Ok(s) => s,
        Err(err) => {
            let _ = ready_tx.send(Err(err));
            return;
        }
    };

    if let Err(err) = stream.play() {
        let _ = ready_tx.send(Err(AppError::Audio(format!(
            "Failed to start microphone capture: {err}"
        ))));
        return;
    }

    let _ = ready_tx.send(Ok((device_name, sample_rate_hz, channels)));
    let _ = stop_rx.recv();
    drop(stream);
}
