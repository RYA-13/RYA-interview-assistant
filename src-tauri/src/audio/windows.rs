use crate::error::AppError;

use super::resampler::{TARGET_CHANNELS, TARGET_SAMPLE_RATE_HZ};
use super::SystemAudioPermissionStatus;

pub const BACKEND_NAME: &str = "WASAPI Loopback (Windows - Post-MVP)";

pub fn probe_permission() -> SystemAudioPermissionStatus {
    SystemAudioPermissionStatus {
        supported: false,
        granted: false,
        display_count: 0,
        target_sample_rate_hz: TARGET_SAMPLE_RATE_HZ,
        target_channels: TARGET_CHANNELS,
        backend: BACKEND_NAME.into(),
        detail: "Windows system audio loopback is planned after MVP.".into(),
    }
}

pub fn unsupported_error() -> AppError {
    AppError::UnsupportedPlatform(
        "Windows WASAPI system audio loopback is not implemented in MVP yet".into(),
    )
}
