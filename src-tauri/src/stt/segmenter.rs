//! Silence-based utterance segmentation for engines that only report one growing transcript
//! per request (Apple Speech). Ending a request after a pause turns it into a committed turn.

const SAMPLE_RATE_HZ: usize = 16_000;
/// Pause after speech that closes an utterance.
const COMMIT_SILENCE_MS: u32 = 1_000;
/// Apple's server-backed recognition stops a request after about a minute.
const SOFT_MAX_SEGMENT_MS: u32 = 50_000;
const HARD_MAX_SEGMENT_MS: u32 = 57_000;
const SOFT_MAX_SILENCE_MS: u32 = 300;
/// Roughly -42 dBFS. Room noise sits well below this; conversational speech sits above it.
const SPEECH_RMS: f32 = 0.008;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Continue,
    EndSegment,
}

#[derive(Debug, Default)]
pub struct Segmenter {
    speech_seen: bool,
    silent_ms: u32,
    segment_ms: u32,
}

impl Segmenter {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// Feeds one chunk of 16 kHz mono samples and says whether the utterance is over.
    pub fn push(&mut self, samples: &[f32]) -> Decision {
        if samples.is_empty() {
            return Decision::Continue;
        }
        let ms = u32::try_from(samples.len() * 1_000 / SAMPLE_RATE_HZ).unwrap_or(u32::MAX);
        self.segment_ms = self.segment_ms.saturating_add(ms);

        let energy: f32 = samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32;
        if energy.sqrt() >= SPEECH_RMS {
            self.speech_seen = true;
            self.silent_ms = 0;
        } else {
            self.silent_ms = self.silent_ms.saturating_add(ms);
        }

        let paused = self.speech_seen && self.silent_ms >= COMMIT_SILENCE_MS;
        let long = self.segment_ms >= SOFT_MAX_SEGMENT_MS && self.silent_ms >= SOFT_MAX_SILENCE_MS;
        if paused || long || self.segment_ms >= HARD_MAX_SEGMENT_MS {
            Decision::EndSegment
        } else {
            Decision::Continue
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(ms: usize, amplitude: f32) -> Vec<f32> {
        vec![amplitude; ms * SAMPLE_RATE_HZ / 1_000]
    }

    #[test]
    fn ends_the_utterance_after_a_pause_that_follows_speech() {
        let mut s = Segmenter::default();
        assert_eq!(s.push(&chunk(400, 0.1)), Decision::Continue);
        assert_eq!(s.push(&chunk(600, 0.0)), Decision::Continue);
        assert_eq!(s.push(&chunk(400, 0.0)), Decision::EndSegment);
    }

    #[test]
    fn silence_alone_never_ends_a_segment_early() {
        let mut s = Segmenter::default();
        for _ in 0..20 {
            assert_eq!(s.push(&chunk(200, 0.0)), Decision::Continue);
        }
    }

    #[test]
    fn short_pauses_inside_speech_do_not_split_it() {
        let mut s = Segmenter::default();
        for _ in 0..5 {
            assert_eq!(s.push(&chunk(300, 0.1)), Decision::Continue);
            assert_eq!(s.push(&chunk(400, 0.0)), Decision::Continue);
        }
    }

    #[test]
    fn long_speech_is_split_before_the_recognizer_limit() {
        let mut s = Segmenter::default();
        let mut ended_at = None;
        for i in 0..400 {
            let amplitude = if i % 4 == 3 { 0.0 } else { 0.1 };
            if s.push(&chunk(250, amplitude)) == Decision::EndSegment {
                ended_at = Some(i);
                break;
            }
        }
        let i = ended_at.expect("segment must end");
        assert!((200..=228).contains(&i), "ended at chunk {i}");
    }

    #[test]
    fn reset_starts_a_fresh_utterance() {
        let mut s = Segmenter::default();
        s.push(&chunk(500, 0.1));
        s.reset();
        assert_eq!(s.push(&chunk(2_000, 0.0)), Decision::Continue);
    }
}
