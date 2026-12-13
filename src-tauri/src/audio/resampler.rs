use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Fft, FixedSync, Indexing, Resampler};

use crate::error::AppError;

/// Target audio sample rate required by ElevenLabs `pcm_16000` and Whisper.
pub const TARGET_SAMPLE_RATE_HZ: u32 = 16_000;
/// Target mono channel count for live STT pipelines.
pub const TARGET_CHANNELS: u32 = 1;
const RESAMPLER_CHUNK_FRAMES: usize = 1024;

/// Monophonic PCM `f32` audio chunk paired with its source sample rate.
#[derive(Debug, Clone)]
pub struct RawAudioChunk {
    pub mono_samples: Vec<f32>,
    pub sample_rate_hz: u32,
}

/// Downmixes interleaved multi-channel `f32` samples to mono while filtering non-finite values.
pub fn downmix_interleaved_to_mono(samples: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return samples
            .iter()
            .map(|&s| if s.is_finite() { s } else { 0.0 })
            .collect();
    }

    let inv_ch = 1.0 / (channels as f32);
    samples
        .chunks_exact(channels)
        .map(|frame| {
            let mut sum = 0.0_f32;
            for &sample in frame {
                if sample.is_finite() {
                    sum += sample;
                }
            }
            sum * inv_ch
        })
        .collect()
}

/// Downmixes planar channel buffers to mono while filtering non-finite values.
pub fn downmix_planar_to_mono(planes: &[Vec<f32>]) -> Vec<f32> {
    if planes.is_empty() {
        return Vec::new();
    }
    if planes.len() == 1 {
        return planes[0]
            .iter()
            .map(|&s| if s.is_finite() { s } else { 0.0 })
            .collect();
    }

    let min_frames = planes.iter().map(Vec::len).min().unwrap_or(0);
    let inv_ch = 1.0 / (planes.len() as f32);
    let mut out = Vec::with_capacity(min_frames);

    for frame_idx in 0..min_frames {
        let mut sum = 0.0_f32;
        for plane in planes {
            let sample = plane[frame_idx];
            if sample.is_finite() {
                sum += sample;
            }
        }
        out.push(sum * inv_ch);
    }

    out
}

/// Converts normalized `f32` mono samples (`[-1.0, 1.0]`) to little-endian signed 16-bit PCM bytes.
pub fn f32_to_pcm16_le_bytes(samples: &[f32], out: &mut Vec<u8>) {
    out.reserve(samples.len().saturating_mul(2));
    for &sample in samples {
        let clamped = if sample.is_finite() {
            sample.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let pcm_i16 = (clamped * 32767.0).round() as i16;
        out.extend_from_slice(&pcm_i16.to_le_bytes());
    }
}

/// Stateful streaming mono resampler targeting [`TARGET_SAMPLE_RATE_HZ`] (`16 kHz`).
pub struct StreamingMonoResampler {
    input_rate_hz: u32,
    resampler: Option<Fft<f32>>,
    pending: Vec<f32>,
    output_scratch: Vec<f32>,
}

impl Default for StreamingMonoResampler {
    fn default() -> Self {
        Self {
            input_rate_hz: TARGET_SAMPLE_RATE_HZ,
            resampler: None,
            pending: Vec::new(),
            output_scratch: Vec::new(),
        }
    }
}

impl StreamingMonoResampler {
    pub fn new() -> Self {
        Self::default()
    }

    fn ensure_resampler(&mut self, input_rate_hz: u32) -> Result<(), AppError> {
        if input_rate_hz == 0 {
            return Err(AppError::Audio("Input audio sample rate cannot be 0 Hz".into()));
        }

        if input_rate_hz == TARGET_SAMPLE_RATE_HZ {
            self.input_rate_hz = input_rate_hz;
            self.resampler = None;
            return Ok(());
        }

        if self.input_rate_hz == input_rate_hz && self.resampler.is_some() {
            return Ok(());
        }

        let resampler = Fft::<f32>::new(
            input_rate_hz as usize,
            TARGET_SAMPLE_RATE_HZ as usize,
            RESAMPLER_CHUNK_FRAMES,
            1,
            FixedSync::Input,
        )
        .map_err(|e| AppError::Audio(format!("Failed to initialize audio resampler: {e}")))?;

        self.output_scratch
            .resize(resampler.output_frames_max(), 0.0);
        self.input_rate_hz = input_rate_hz;
        self.resampler = Some(resampler);
        self.pending.clear();
        Ok(())
    }

    /// Feeds mono samples at `input_rate_hz` and returns newly produced `16 kHz` mono samples.
    pub fn process(&mut self, mono_samples: &[f32], input_rate_hz: u32) -> Result<Vec<f32>, AppError> {
        if mono_samples.is_empty() {
            return Ok(Vec::new());
        }

        self.ensure_resampler(input_rate_hz)?;

        if self.resampler.is_none() {
            return Ok(mono_samples.to_vec());
        }

        self.pending.extend_from_slice(mono_samples);
        let resampler = self.resampler.as_mut().expect("checked above");
        let needed = resampler.input_frames_next();
        let mut resampled = Vec::new();
        let mut offset = 0usize;

        while self.pending.len().saturating_sub(offset) >= needed {
            let chunk = &self.pending[offset..offset + needed];
            let adapter_in = InterleavedSlice::new(chunk, 1, needed)
                .map_err(|e| AppError::Audio(format!("Resampler input adapter error: {e}")))?;
            let out_cap = self.output_scratch.len();
            let mut adapter_out = InterleavedSlice::new_mut(&mut self.output_scratch, 1, out_cap)
                .map_err(|e| AppError::Audio(format!("Resampler output adapter error: {e}")))?;

            let (_consumed, produced) = resampler
                .process_into_buffer(&adapter_in, &mut adapter_out, None)
                .map_err(|e| AppError::Audio(format!("Audio resampling error: {e}")))?;

            resampled.extend_from_slice(&self.output_scratch[..produced]);
            offset += needed;
        }

        if offset > 0 {
            self.pending.drain(..offset);
        }

        Ok(resampled)
    }

    /// Flushes remaining buffered frames as a final partial block when stopping capture.
    pub fn flush(&mut self) -> Result<Vec<f32>, AppError> {
        let Some(resampler) = self.resampler.as_mut() else {
            let remaining = std::mem::take(&mut self.pending);
            return Ok(remaining);
        };

        if self.pending.is_empty() {
            return Ok(Vec::new());
        }

        let valid_len = self.pending.len();
        let needed = resampler.input_frames_next();
        if self.pending.len() < needed {
            self.pending.resize(needed, 0.0);
        }

        let adapter_in = InterleavedSlice::new(&self.pending[..needed], 1, needed)
            .map_err(|e| AppError::Audio(format!("Resampler flush input error: {e}")))?;
        let out_cap = self.output_scratch.len();
        let mut adapter_out = InterleavedSlice::new_mut(&mut self.output_scratch, 1, out_cap)
            .map_err(|e| AppError::Audio(format!("Resampler flush output error: {e}")))?;
        let indexing = Indexing {
            partial_len: Some(valid_len.min(needed)),
            ..Default::default()
        };

        let (_consumed, produced) = resampler
            .process_into_buffer(&adapter_in, &mut adapter_out, Some(&indexing))
            .map_err(|e| AppError::Audio(format!("Audio resampler flush error: {e}")))?;

        self.pending.clear();
        Ok(self.output_scratch[..produced].to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resamples_48khz_and_44100hz_to_16khz_preserving_energy() {
        for input_rate in [48_000_u32, 44_100_u32] {
            let mut resampler = StreamingMonoResampler::new();
            let total_in = input_rate as usize; // 1.0 second
            let sine: Vec<f32> = (0..total_in)
                .map(|i| (2.0 * std::f32::consts::PI * 440.0 * (i as f32) / (input_rate as f32)).sin() * 0.5)
                .collect();

            let mut out = resampler.process(&sine, input_rate).unwrap();
            out.extend(resampler.flush().unwrap());

            // Output length should be close to 16,000 samples (allow filter tail/padding variance).
            assert!(
                out.len() >= 15_000 && out.len() <= 17_500,
                "unexpected 16 kHz sample count for {input_rate} Hz: {}",
                out.len()
            );

            let peak = out.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
            assert!(peak > 0.35 && peak < 0.65, "unexpected peak amplitude: {peak}");
        }
    }

    #[test]
    fn downmixes_stereo_interleaved_and_planar_buffers() {
        let interleaved = vec![0.4_f32, 0.8_f32, -0.2_f32, 0.2_f32];
        assert_eq!(downmix_interleaved_to_mono(&interleaved, 2), vec![0.6, 0.0]);

        let planes = vec![vec![0.5_f32, -0.5_f32], vec![0.1_f32, 0.5_f32]];
        let mono = downmix_planar_to_mono(&planes);
        assert!((mono[0] - 0.3).abs() < 1e-6);
        assert!((mono[1] - 0.0).abs() < 1e-6);
    }

    #[test]
    fn converts_f32_to_pcm16_le_with_saturation() {
        let mut bytes = Vec::new();
        f32_to_pcm16_le_bytes(&[0.0, 1.5, -1.5], &mut bytes);
        assert_eq!(bytes.len(), 6);
        assert_eq!(i16::from_le_bytes([bytes[0], bytes[1]]), 0);
        assert_eq!(i16::from_le_bytes([bytes[2], bytes[3]]), 32767);
        assert_eq!(i16::from_le_bytes([bytes[4], bytes[5]]), -32767);
    }
}
