//! Drops microphone turns that are only the interviewer's voice coming out of the speakers.
//!
//! With speakers instead of headphones the microphone hears the same words as the system audio,
//! so each question would also be logged as something the candidate said. A microphone turn is
//! treated as an echo when most of its words also appear in a recent interviewer turn.

use std::collections::{HashSet, VecDeque};
use std::time::{Duration, Instant};

/// How far back an interviewer turn can still explain a microphone turn.
const WINDOW: Duration = Duration::from_secs(15);
/// Shorter turns ("yes", "okay") are too ambiguous to call an echo.
const MIN_WORDS: usize = 2;
/// Share of the microphone turn's words found in the interviewer turn.
/// Below 1.0 because the microphone hears a degraded copy and misrecognizes some words.
const MIN_OVERLAP: f32 = 0.7;
/// Interim text is only hidden on screen (the final turn is judged again), so it can be looser.
const MIN_PARTIAL_OVERLAP: f32 = 0.6;
const MAX_REMEMBERED: usize = 16;

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

#[derive(Debug, Default)]
pub struct EchoFilter {
    interviewer: VecDeque<(Instant, HashSet<String>)>,
    /// Interim words of the sentence the interviewer is still saying. The microphone often
    /// finishes a segment before the system audio does, so finals alone are not enough.
    speaking: Option<(Instant, HashSet<String>)>,
}

impl EchoFilter {
    pub fn record_interviewer(&mut self, now: Instant, text: &str) {
        self.speaking = None;
        let set: HashSet<String> = words(text).into_iter().collect();
        if set.is_empty() {
            return;
        }
        self.interviewer.push_back((now, set));
        while self.interviewer.len() > MAX_REMEMBERED {
            self.interviewer.pop_front();
        }
    }

    pub fn record_interviewer_partial(&mut self, now: Instant, text: &str) {
        let set: HashSet<String> = words(text).into_iter().collect();
        if !set.is_empty() {
            self.speaking = Some((now, set));
        }
    }

    /// Whether a finished microphone turn only repeats what the interviewer just said.
    pub fn is_echo(&mut self, now: Instant, text: &str) -> bool {
        let mic = words(text);
        mic.len() >= MIN_WORDS && self.overlap(now, &mic) >= MIN_OVERLAP
    }

    /// Same question for the interim microphone text shown while someone is speaking.
    pub fn is_partial_echo(&mut self, now: Instant, text: &str) -> bool {
        let mic = words(text);
        !mic.is_empty() && self.overlap(now, &mic) >= MIN_PARTIAL_OVERLAP
    }

    /// Share of `mic` words heard from the interviewer recently. One microphone segment can
    /// span several interviewer sentences, so their words are matched together.
    fn overlap(&mut self, now: Instant, mic: &[String]) -> f32 {
        self.interviewer
            .retain(|(at, _)| now.saturating_duration_since(*at) <= WINDOW);
        let speaking = self
            .speaking
            .iter()
            .filter(|(at, _)| now.saturating_duration_since(*at) <= WINDOW);
        let heard: Vec<&HashSet<String>> = self
            .interviewer
            .iter()
            .chain(speaking)
            .map(|(_, set)| set)
            .collect();
        let shared = mic
            .iter()
            .filter(|w| heard.iter().any(|set| set.contains(*w)))
            .count();
        shared as f32 / mic.len().max(1) as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(t: Instant, secs: u64) -> Instant {
        t + Duration::from_secs(secs)
    }

    #[test]
    fn exact_and_slightly_garbled_copies_are_echoes() {
        let t = Instant::now();
        let mut f = EchoFilter::default();
        f.record_interviewer(t, "Tell me about a time you improved the quality of a dashboard.");
        assert!(f.is_echo(at(t, 2), "Tell me about a time you improved the quality of a dashboard."));
        assert!(f.is_echo(at(t, 2), "tell me about the time you improve quality of dashboard"));
    }

    #[test]
    fn a_real_answer_is_not_an_echo_even_when_it_reuses_a_few_words() {
        let t = Instant::now();
        let mut f = EchoFilter::default();
        f.record_interviewer(t, "Tell me about a time you improved the quality of a dashboard.");
        assert!(!f.is_echo(at(t, 3), "At my last job I rebuilt the sales dashboard and cut load time in half."));
        assert!(!f.is_echo(at(t, 3), "Sure, one example is when quality checks failed."));
    }

    #[test]
    fn very_short_turns_are_never_dropped() {
        let t = Instant::now();
        let mut f = EchoFilter::default();
        f.record_interviewer(t, "Okay.");
        assert!(!f.is_echo(at(t, 1), "Okay."));
        assert!(!f.is_echo(at(t, 1), "Hello."));
    }

    #[test]
    fn old_interviewer_turns_stop_matching() {
        let t = Instant::now();
        let mut f = EchoFilter::default();
        f.record_interviewer(t, "What was the result for your team?");
        assert!(f.is_echo(at(t, 10), "What was the result for your team?"));
        assert!(!f.is_echo(at(t, 40), "What was the result for your team?"));
    }

    #[test]
    fn works_for_non_english_text() {
        let t = Instant::now();
        let mut f = EchoFilter::default();
        f.record_interviewer(t, "Ceritakan pengalaman Anda meningkatkan kualitas dasbor.");
        assert!(f.is_echo(at(t, 1), "ceritakan pengalaman anda meningkatkan kualitas dasbor"));
        assert!(!f.is_echo(at(t, 1), "Saya pernah membangun dasbor penjualan baru."));
    }

    #[test]
    fn speech_still_in_progress_and_split_sentences_count_as_echo() {
        let t = Instant::now();
        let mut f = EchoFilter::default();
        f.record_interviewer_partial(t, "Could you introduce yourself briefly and");
        assert!(f.is_echo(at(t, 1), "introduce yourself briefly"));
        assert!(f.is_partial_echo(at(t, 1), "could you"));
        assert!(!f.is_partial_echo(at(t, 1), "my name is"));

        f.record_interviewer(at(t, 2), "Got it, thanks.");
        f.record_interviewer(at(t, 3), "I can hear you clearly.");
        assert!(f.is_echo(at(t, 4), "got it thanks I can hear you clearly"));
    }
}
