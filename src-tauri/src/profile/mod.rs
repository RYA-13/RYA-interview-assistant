//! Candidate profile: resume import (PDF/DOCX/TXT) and job description storage.
//!
//! File access happens only here in Rust: the native open dialog is shown from the backend,
//! so the webview never receives filesystem or dialog permissions.

pub mod parser;

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::error::AppError;
use crate::storage::sqlite::{CandidateProfile, SessionRepository};
use parser::{
    normalize_text, parse_resume_bytes, ParsedResume, ResumeFormat, MAX_JOB_DESCRIPTION_CHARS,
    MAX_RESUME_CHARS, MAX_RESUME_FILE_BYTES,
};

/// Profile fields submitted by the UI after the user reviews and edits the parsed text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct CandidateProfileInput {
    pub resume_text: String,
    pub resume_file_name: Option<String>,
    pub resume_format: Option<ResumeFormat>,
    pub job_description: String,
}

/// Character limits exposed to the UI so counters match backend validation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
pub struct ProfileLimits {
    pub max_resume_chars: u32,
    pub max_job_description_chars: u32,
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Validates and normalizes user-submitted profile text into a storable record.
pub fn build_profile(
    input: CandidateProfileInput,
    updated_at_ms: f64,
) -> Result<CandidateProfile, AppError> {
    let resume_text = normalize_text(&input.resume_text);
    let job_description = normalize_text(&input.job_description);

    let resume_chars = resume_text.chars().count();
    if resume_chars > MAX_RESUME_CHARS {
        return Err(AppError::InvalidInput(format!(
            "Resume text is {resume_chars} characters; the limit is {MAX_RESUME_CHARS}"
        )));
    }
    let jd_chars = job_description.chars().count();
    if jd_chars > MAX_JOB_DESCRIPTION_CHARS {
        return Err(AppError::InvalidInput(format!(
            "Job description is {jd_chars} characters; the limit is {MAX_JOB_DESCRIPTION_CHARS}"
        )));
    }

    let has_resume = !resume_text.is_empty();
    let resume_file_name = input
        .resume_file_name
        .map(|name| name.trim().to_string())
        .filter(|name| has_resume && !name.is_empty());
    let resume_format = input.resume_format.filter(|_| has_resume);

    Ok(CandidateProfile {
        resume_text,
        resume_file_name,
        resume_format,
        job_description,
        updated_at_ms: Some(updated_at_ms),
    })
}

fn read_and_parse(path: &Path) -> Result<ParsedResume, AppError> {
    let metadata = std::fs::metadata(path)
        .map_err(|e| AppError::Storage(format!("Cannot access the selected file: {e}")))?;
    if !metadata.is_file() {
        return Err(AppError::InvalidInput("The selection is not a file".into()));
    }
    if metadata.len() > MAX_RESUME_FILE_BYTES as u64 {
        return Err(AppError::InvalidInput(format!(
            "Resume file is too large; the limit is {} MB",
            MAX_RESUME_FILE_BYTES / (1024 * 1024)
        )));
    }
    let bytes = std::fs::read(path)
        .map_err(|e| AppError::Storage(format!("Failed to read the selected file: {e}")))?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "resume".into());
    parse_resume_bytes(&file_name, &bytes)
}

/// Opens the native file picker, then parses the chosen resume. Returns `None` if cancelled.
/// The parsed text is NOT saved; the UI shows it for review and calls `save_candidate_profile`.
#[tauri::command]
#[specta::specta]
pub async fn import_resume_file(app: AppHandle) -> Result<Option<ParsedResume>, AppError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .add_filter("Resume", &["pdf", "docx", "txt", "md"]);
    if let Some(main) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&main);
    }
    dialog.pick_file(move |selection| {
        let _ = tx.send(selection);
    });

    let Some(selection) = rx
        .await
        .map_err(|_| AppError::Window("File dialog closed unexpectedly".into()))?
    else {
        return Ok(None);
    };
    let path = selection
        .into_path()
        .map_err(|e| AppError::InvalidInput(format!("Unsupported file location: {e}")))?;

    let parsed = tauri::async_runtime::spawn_blocking(move || read_and_parse(&path))
        .await
        .map_err(|e| AppError::Parse(format!("Resume parser task failed: {e}")))??;
    Ok(Some(parsed))
}

#[tauri::command]
#[specta::specta]
pub fn get_candidate_profile(
    repo: tauri::State<'_, SessionRepository>,
) -> Result<CandidateProfile, AppError> {
    repo.get_profile()
}

#[tauri::command]
#[specta::specta]
pub fn save_candidate_profile(
    repo: tauri::State<'_, SessionRepository>,
    input: CandidateProfileInput,
) -> Result<CandidateProfile, AppError> {
    let profile = build_profile(input, now_ms())?;
    repo.save_profile(&profile)?;
    Ok(profile)
}

#[tauri::command]
#[specta::specta]
pub fn clear_candidate_profile(
    repo: tauri::State<'_, SessionRepository>,
) -> Result<CandidateProfile, AppError> {
    repo.clear_profile()?;
    Ok(CandidateProfile::default())
}

#[tauri::command]
#[specta::specta]
pub fn get_profile_limits() -> ProfileLimits {
    ProfileLimits {
        max_resume_chars: u32::try_from(MAX_RESUME_CHARS).unwrap_or(u32::MAX),
        max_job_description_chars: u32::try_from(MAX_JOB_DESCRIPTION_CHARS).unwrap_or(u32::MAX),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(resume: &str, jd: &str) -> CandidateProfileInput {
        CandidateProfileInput {
            resume_text: resume.into(),
            resume_file_name: Some("  final-resume.pdf ".into()),
            resume_format: Some(ResumeFormat::Pdf),
            job_description: jd.into(),
        }
    }

    #[test]
    fn build_profile_normalizes_text_and_trims_file_name() {
        let profile =
            build_profile(input("  Ayub\r\n\r\n\r\nRust  ", "\tSenior role \n"), 5.0).unwrap();
        assert_eq!(profile.resume_text, "Ayub\n\nRust");
        assert_eq!(profile.job_description, "Senior role");
        assert_eq!(
            profile.resume_file_name.as_deref(),
            Some("final-resume.pdf")
        );
        assert_eq!(profile.resume_format, Some(ResumeFormat::Pdf));
        assert_eq!(profile.updated_at_ms, Some(5.0));
    }

    #[test]
    fn build_profile_drops_file_metadata_when_resume_is_cleared() {
        let profile = build_profile(input("   ", "JD only"), 1.0).unwrap();
        assert!(profile.resume_text.is_empty());
        assert_eq!(profile.resume_file_name, None);
        assert_eq!(profile.resume_format, None);
        assert_eq!(profile.job_description, "JD only");
    }

    #[test]
    fn build_profile_rejects_text_over_limits() {
        let long_resume = "a".repeat(MAX_RESUME_CHARS + 1);
        assert!(matches!(
            build_profile(input(&long_resume, ""), 1.0),
            Err(AppError::InvalidInput(_))
        ));
        let long_jd = "b".repeat(MAX_JOB_DESCRIPTION_CHARS + 1);
        assert!(matches!(
            build_profile(input("ok", &long_jd), 1.0),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn read_and_parse_rejects_directories_and_missing_files() {
        assert!(matches!(
            read_and_parse(&std::env::temp_dir()),
            Err(AppError::InvalidInput(_))
        ));
        assert!(matches!(
            read_and_parse(Path::new("/definitely/not/here/resume.pdf")),
            Err(AppError::Storage(_))
        ));
    }

    #[test]
    fn read_and_parse_reads_text_file_from_disk() {
        let path = std::env::temp_dir().join(format!("rya-resume-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&path, "Ayub Maulana\nRust Engineer").unwrap();
        let parsed = read_and_parse(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(parsed.format, ResumeFormat::Txt);
        assert_eq!(parsed.text, "Ayub Maulana\nRust Engineer");
        assert!(parsed.file_name.starts_with("rya-resume-"));
    }

    #[test]
    #[ignore = "requires RYA_SAMPLE_RESUME pointing to a local resume PDF"]
    fn parses_sample_resume_and_reopens_saved_profile() {
        let path = std::env::var_os("RYA_SAMPLE_RESUME").expect("set RYA_SAMPLE_RESUME");
        let parsed = read_and_parse(Path::new(&path)).expect("read sample resume");
        assert_eq!(parsed.format, ResumeFormat::Pdf);
        assert!(parsed.word_count > 50);
        assert!(!parsed.text.contains('\u{fffd}'));
        assert!(parsed.warnings.is_empty());
        println!(
            "Parsed {} pages, {} words, {} characters",
            parsed.page_count.unwrap_or(0),
            parsed.word_count,
            parsed.char_count
        );

        let draft = CandidateProfileInput {
            resume_text: parsed.text,
            resume_file_name: Some(parsed.file_name),
            resume_format: Some(parsed.format),
            job_description: "Software engineering role".into(),
        };
        let profile = build_profile(draft, now_ms()).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("rya.sqlite3");
        SessionRepository::open(&db)
            .unwrap()
            .save_profile(&profile)
            .unwrap();
        let loaded = SessionRepository::open(&db).unwrap().get_profile().unwrap();
        assert!(
            loaded == profile,
            "saved profile must match after reopening"
        );
    }
}
