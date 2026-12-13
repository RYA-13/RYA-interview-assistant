use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};

use super::mic::MicCaptureHandle;
use crate::error::AppError;

#[derive(Serialize, Deserialize, Type)]
pub struct AudioDevice {
    id: String,
    name: String,
}

#[derive(Serialize, Deserialize, Type)]
pub struct AudioDevices {
    inputs: Vec<AudioDevice>,
    outputs: Vec<AudioDevice>,
}

#[derive(Clone, Default, Serialize, Deserialize, Type)]
pub struct MicrophoneReading {
    rms: f32,
    error: Option<String>,
}

struct MicrophoneCheck {
    id: String,
    _capture: MicCaptureHandle,
    reading: Arc<Mutex<MicrophoneReading>>,
}

#[derive(Default)]
pub struct AudioCheckManager(Mutex<Option<MicrophoneCheck>>);

pub(crate) fn stop_on_exit(app: &AppHandle) {
    let manager = app.state::<AudioCheckManager>();
    let check = manager
        .0
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .take();
    drop(check);
}

fn audio_error(error: impl std::fmt::Display) -> AppError {
    AppError::Audio(error.to_string())
}

fn describe(device: cpal::Device) -> Option<AudioDevice> {
    Some(AudioDevice {
        id: device.id().ok()?.to_string(),
        name: device.description().ok()?.name().to_owned(),
    })
}

pub fn resolve_device(id: Option<&str>, input: bool) -> Result<cpal::Device, AppError> {
    let host = cpal::default_host();
    if let Some(id) = id {
        let id: cpal::DeviceId = id.parse().map_err(audio_error)?;
        return host
            .device_by_id(&id)
            .ok_or_else(|| audio_error("Selected audio device is no longer available"));
    }
    let default = if input {
        host.default_input_device()
    } else {
        host.default_output_device()
    };
    default.ok_or_else(|| audio_error("No default audio device is available"))
}

#[tauri::command]
#[specta::specta]
pub fn list_audio_devices() -> Result<AudioDevices, AppError> {
    let host = cpal::default_host();
    Ok(AudioDevices {
        inputs: host
            .input_devices()
            .map_err(audio_error)?
            .filter_map(describe)
            .collect(),
        outputs: host
            .output_devices()
            .map_err(audio_error)?
            .filter_map(describe)
            .collect(),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn start_microphone_check(
    app: AppHandle,
    id: String,
    microphone_id: Option<String>,
) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AudioCheckManager>();
        let mut current = state.0.lock().unwrap_or_else(|err| err.into_inner());
        *current = None;
        let reading = Arc::new(Mutex::new(MicrophoneReading::default()));
        let levels = Arc::clone(&reading);
        let errors = Arc::clone(&reading);
        let (audio_tx, _audio_rx) = tokio::sync::mpsc::channel(1);
        let capture = MicCaptureHandle::start(
            microphone_id,
            audio_tx,
            Arc::new(move |rms, _| levels.lock().unwrap_or_else(|err| err.into_inner()).rms = rms),
            Arc::new(move |error| {
                errors.lock().unwrap_or_else(|err| err.into_inner()).error = Some(error);
            }),
        )?;
        *current = Some(MicrophoneCheck {
            id,
            _capture: capture,
            reading,
        });
        Ok(())
    })
    .await
    .map_err(audio_error)?
}

#[tauri::command]
#[specta::specta]
pub fn microphone_check_reading(
    state: tauri::State<'_, AudioCheckManager>,
    id: String,
) -> Option<MicrophoneReading> {
    let current = state.0.lock().unwrap_or_else(|err| err.into_inner());
    let check = current.as_ref().filter(|check| check.id == id)?;
    let reading = check.reading.lock().unwrap_or_else(|err| err.into_inner());
    Some(reading.clone())
}

#[tauri::command]
#[specta::specta]
pub async fn stop_microphone_check(app: AppHandle, id: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AudioCheckManager>();
        let mut current = state.0.lock().unwrap_or_else(|err| err.into_inner());
        if current.as_ref().is_some_and(|check| check.id == id) {
            *current = None;
        }
    })
    .await
    .map_err(audio_error)
}

fn tone_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    done: std::sync::mpsc::SyncSender<Result<(), cpal::Error>>,
) -> Result<cpal::Stream, AppError>
where
    T: SizedSample + FromSample<f32>,
{
    let rate = config.sample_rate as f32;
    let channels = usize::from(config.channels);
    let frames = (rate * 0.42) as u32;
    let mut frame = 0_u32;
    let error = done.clone();
    device
        .build_output_stream(
            config,
            move |data: &mut [T], _| {
                for samples in data.chunks_mut(channels) {
                    if frame > frames {
                        break;
                    }
                    let seconds = frame as f32 / rate;
                    let frequency = if seconds < 0.21 { 523.25 } else { 659.25 };
                    let beat = seconds % 0.21;
                    let envelope = (beat / 0.02).min((0.21 - beat) / 0.03).clamp(0.0, 1.0);
                    let sample = (std::f32::consts::TAU * frequency * beat).sin() * envelope * 0.16;
                    for channel in samples {
                        *channel = T::from_sample(sample);
                    }
                    frame += 1;
                    if frame > frames {
                        let _ = done.try_send(Ok(()));
                    }
                }
            },
            move |err| {
                let _ = error.try_send(Err(err));
            },
            Some(Duration::from_secs(2)),
        )
        .map_err(audio_error)
}

#[tauri::command]
#[specta::specta]
pub async fn test_speaker(device_id: Option<String>) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || {
        let device = resolve_device(device_id.as_deref(), false)?;
        let config = device.default_output_config().map_err(audio_error)?;
        let format = config.sample_format();
        let config = config.into();
        let (done, outcome) = std::sync::mpsc::sync_channel(1);
        let stream = match format {
            SampleFormat::F32 => tone_stream::<f32>(&device, config, done),
            SampleFormat::F64 => tone_stream::<f64>(&device, config, done),
            SampleFormat::I16 => tone_stream::<i16>(&device, config, done),
            SampleFormat::U16 => tone_stream::<u16>(&device, config, done),
            SampleFormat::I32 => tone_stream::<i32>(&device, config, done),
            _ => Err(audio_error(format!(
                "Unsupported speaker sample format: {format}"
            ))),
        }?;
        stream.play().map_err(audio_error)?;
        let started = Instant::now();
        outcome
            .recv_timeout(Duration::from_secs(3))
            .map_err(audio_error)?
            .map_err(audio_error)?;
        // Let the final callback's buffer drain before dropping the native stream.
        std::thread::sleep(Duration::from_millis(540).saturating_sub(started.elapsed()));
        Ok(())
    })
    .await
    .map_err(audio_error)?
}
