use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::answer::SavedAnswer;
use crate::error::AppError;
use crate::profile::parser::ResumeFormat;
use crate::stt::SpeakerRole;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    started_at_ms REAL NOT NULL,
    ended_at_ms REAL,
    stt_provider TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transcript_turns (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    speaker TEXT NOT NULL CHECK (speaker IN ('you', 'interviewer')),
    text TEXT NOT NULL,
    created_at_ms REAL NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_transcript_turns_session_seq
    ON transcript_turns(session_id, seq);

-- Single-row candidate profile (resume + job description), injected whole into prompts.
CREATE TABLE IF NOT EXISTS candidate_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    resume_text TEXT NOT NULL,
    resume_file_name TEXT,
    resume_format TEXT CHECK (resume_format IS NULL OR resume_format IN ('pdf', 'docx', 'txt')),
    job_description TEXT NOT NULL,
    updated_at_ms REAL NOT NULL
);

-- Finished AI answers, kept with the session they were given in.
CREATE TABLE IF NOT EXISTS answers (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    question TEXT NOT NULL,
    text TEXT NOT NULL,
    provider TEXT NOT NULL,
    first_token_ms INTEGER,
    created_at_ms REAL NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_answers_session_created
    ON answers(session_id, created_at_ms);

-- Small key/value store for preferences. Secrets never go here (Keychain only).
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

/// Saved resume and job description used as context for answers.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
pub struct CandidateProfile {
    pub resume_text: String,
    pub resume_file_name: Option<String>,
    pub resume_format: Option<ResumeFormat>,
    pub job_description: String,
    pub updated_at_ms: Option<f64>,
}

/// Summary row for a recorded interview session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub started_at_ms: f64,
    pub ended_at_ms: Option<f64>,
    pub stt_provider: String,
    pub turn_count: u32,
}

/// Single committed utterance persisted for a session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct TranscriptTurn {
    pub id: String,
    pub session_id: String,
    pub seq: u32,
    pub speaker: SpeakerRole,
    pub text: String,
    pub created_at_ms: f64,
}

/// Thread-safe SQLite repository storing interview sessions and committed turns locally.
pub struct SessionRepository {
    conn: Mutex<Connection>,
}

impl SessionRepository {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                AppError::Storage(format!("Failed to create database directory: {e}"))
            })?;
        }
        let conn = Connection::open(path)
            .map_err(|e| AppError::Storage(format!("Failed to open SQLite database: {e}")))?;
        Self::init_connection(conn)
    }

    pub fn open_in_memory() -> Result<Self, AppError> {
        let conn = Connection::open_in_memory()
            .map_err(|e| AppError::Storage(format!("Failed to open in-memory SQLite: {e}")))?;
        Self::init_connection(conn)
    }

    fn init_connection(conn: Connection) -> Result<Self, AppError> {
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
            .map_err(|e| AppError::Storage(format!("Failed to configure SQLite PRAGMAs: {e}")))?;
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| AppError::Storage(format!("Failed to initialize SQLite schema: {e}")))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn create_session(
        &self,
        id: &str,
        title: &str,
        started_at_ms: f64,
        stt_provider: &str,
    ) -> Result<SessionSummary, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "INSERT INTO sessions (id, title, started_at_ms, ended_at_ms, stt_provider)
                 VALUES (?1, ?2, ?3, NULL, ?4)",
                params![id, title, started_at_ms, stt_provider],
            )
            .map_err(|e| AppError::Storage(format!("Failed to create session row: {e}")))?;

        Ok(SessionSummary {
            id: id.to_string(),
            title: title.to_string(),
            started_at_ms,
            ended_at_ms: None,
            stt_provider: stt_provider.to_string(),
            turn_count: 0,
        })
    }

    pub fn finish_session(&self, session_id: &str, ended_at_ms: f64) -> Result<(), AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "UPDATE sessions SET ended_at_ms = ?1 WHERE id = ?2",
                params![ended_at_ms, session_id],
            )
            .map_err(|e| AppError::Storage(format!("Failed to finalize session: {e}")))?;
        Ok(())
    }

    /// Closes sessions left open by a crash or force quit, so history shows an end time instead of
    /// a session that looks like it is still running. The end is the last thing that was saved.
    /// Call only at startup, before any session can be live. Returns how many were repaired.
    pub fn close_orphaned_sessions(&self) -> Result<usize, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "UPDATE sessions SET ended_at_ms = COALESCE(
                     (SELECT MAX(created_at_ms) FROM transcript_turns WHERE session_id = sessions.id),
                     started_at_ms)
                 WHERE ended_at_ms IS NULL",
                [],
            )
            .map_err(|e| AppError::Storage(format!("Failed to repair unfinished sessions: {e}")))
    }

    pub fn append_committed_turn(
        &self,
        id: &str,
        session_id: &str,
        seq: u32,
        speaker: SpeakerRole,
        text: &str,
        created_at_ms: f64,
    ) -> Result<TranscriptTurn, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "INSERT INTO transcript_turns (id, session_id, seq, speaker, text, created_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    id,
                    session_id,
                    i64::from(seq),
                    speaker.as_db_str(),
                    text,
                    created_at_ms
                ],
            )
            .map_err(|e| AppError::Storage(format!("Failed to save transcript turn: {e}")))?;

        Ok(TranscriptTurn {
            id: id.to_string(),
            session_id: session_id.to_string(),
            seq,
            speaker,
            text: text.to_string(),
            created_at_ms,
        })
    }

    pub fn list_sessions(&self) -> Result<Vec<SessionSummary>, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = guard
            .prepare(
                "SELECT s.id, s.title, s.started_at_ms, s.ended_at_ms, s.stt_provider,
                        COUNT(t.id) AS turn_count
                 FROM sessions s
                 LEFT JOIN transcript_turns t ON t.session_id = s.id
                 GROUP BY s.id
                 ORDER BY s.started_at_ms DESC",
            )
            .map_err(|e| AppError::Storage(format!("Failed to prepare list_sessions query: {e}")))?;

        let rows = stmt
            .query_map([], |row| {
                let count_i64: i64 = row.get(5)?;
                Ok(SessionSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    started_at_ms: row.get(2)?,
                    ended_at_ms: row.get(3)?,
                    stt_provider: row.get(4)?,
                    turn_count: u32::try_from(count_i64.max(0)).unwrap_or(u32::MAX),
                })
            })
            .map_err(|e| AppError::Storage(format!("Failed to execute list_sessions: {e}")))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Storage(format!("Failed to read session rows: {e}")))
    }

    pub fn get_session_turns(&self, session_id: &str) -> Result<Vec<TranscriptTurn>, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = guard
            .prepare(
                "SELECT id, session_id, seq, speaker, text, created_at_ms
                 FROM transcript_turns
                 WHERE session_id = ?1
                 ORDER BY seq ASC, created_at_ms ASC",
            )
            .map_err(|e| AppError::Storage(format!("Failed to prepare turns query: {e}")))?;

        let mut rows = stmt
            .query(params![session_id])
            .map_err(|e| AppError::Storage(format!("Failed to execute turns query: {e}")))?;

        let mut turns = Vec::new();
        while let Some(row) = rows
            .next()
            .map_err(|e| AppError::Storage(format!("Failed to iterate turns: {e}")))?
        {
            let seq_i64: i64 = row
                .get(2)
                .map_err(|e| AppError::Storage(format!("Invalid seq column: {e}")))?;
            let speaker_str: String = row
                .get(3)
                .map_err(|e| AppError::Storage(format!("Invalid speaker column: {e}")))?;
            turns.push(TranscriptTurn {
                id: row
                    .get(0)
                    .map_err(|e| AppError::Storage(format!("Invalid turn id: {e}")))?,
                session_id: row
                    .get(1)
                    .map_err(|e| AppError::Storage(format!("Invalid session_id: {e}")))?,
                seq: u32::try_from(seq_i64.max(0)).unwrap_or(u32::MAX),
                speaker: SpeakerRole::from_db_str(&speaker_str)?,
                text: row
                    .get(4)
                    .map_err(|e| AppError::Storage(format!("Invalid text column: {e}")))?,
                created_at_ms: row
                    .get(5)
                    .map_err(|e| AppError::Storage(format!("Invalid created_at_ms: {e}")))?,
            });
        }

        Ok(turns)
    }

    pub fn delete_session(&self, session_id: &str) -> Result<bool, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let affected = guard
            .execute("DELETE FROM sessions WHERE id = ?1", params![session_id])
            .map_err(|e| AppError::Storage(format!("Failed to delete session: {e}")))?;
        Ok(affected > 0)
    }

    pub fn save_answer(&self, answer: &SavedAnswer, created_at_ms: f64) -> Result<(), AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "INSERT INTO answers (id, session_id, question, text, provider, first_token_ms, created_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    answer.id,
                    answer.session_id,
                    answer.question,
                    answer.text,
                    answer.provider,
                    answer.first_token_ms.map(i64::from),
                    created_at_ms
                ],
            )
            .map_err(|e| AppError::Storage(format!("Failed to save answer: {e}")))?;
        Ok(())
    }

    pub fn list_session_answers(&self, session_id: &str) -> Result<Vec<SavedAnswer>, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = guard
            .prepare(
                "SELECT id, session_id, question, text, provider, first_token_ms
                 FROM answers WHERE session_id = ?1 ORDER BY created_at_ms ASC, rowid ASC",
            )
            .map_err(|e| AppError::Storage(format!("Failed to prepare answers query: {e}")))?;
        let rows = stmt
            .query_map(params![session_id], |row| {
                let first_token_ms: Option<i64> = row.get(5)?;
                Ok(SavedAnswer {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    question: row.get(2)?,
                    text: row.get(3)?,
                    provider: row.get(4)?,
                    first_token_ms: first_token_ms.and_then(|ms| u32::try_from(ms).ok()),
                })
            })
            .map_err(|e| AppError::Storage(format!("Failed to run answers query: {e}")))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Storage(format!("Failed to read answer rows: {e}")))
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        match guard.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |row| row.get::<_, String>(0),
        ) {
            Ok(value) => Ok(Some(value)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(AppError::Storage(format!("Failed to read setting: {e}"))),
        }
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| AppError::Storage(format!("Failed to save setting: {e}")))?;
        Ok(())
    }

    /// Returns the saved profile, or an empty default if nothing has been saved yet.
    pub fn get_profile(&self) -> Result<CandidateProfile, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let result = guard.query_row(
            "SELECT resume_text, resume_file_name, resume_format, job_description, updated_at_ms
             FROM candidate_profile WHERE id = 1",
            [],
            |row| {
                let format: Option<String> = row.get(2)?;
                Ok(CandidateProfile {
                    resume_text: row.get(0)?,
                    resume_file_name: row.get(1)?,
                    resume_format: format.as_deref().and_then(ResumeFormat::from_db_str),
                    job_description: row.get(3)?,
                    updated_at_ms: Some(row.get(4)?),
                })
            },
        );
        match result {
            Ok(profile) => Ok(profile),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(CandidateProfile::default()),
            Err(e) => Err(AppError::Storage(format!("Failed to read profile: {e}"))),
        }
    }

    /// Inserts or replaces the single profile row.
    pub fn save_profile(&self, profile: &CandidateProfile) -> Result<(), AppError> {
        let updated_at_ms = profile
            .updated_at_ms
            .ok_or_else(|| AppError::InvalidInput("updated_at_ms is required".into()))?;
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .execute(
                "INSERT INTO candidate_profile
                    (id, resume_text, resume_file_name, resume_format, job_description, updated_at_ms)
                 VALUES (1, ?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                    resume_text = excluded.resume_text,
                    resume_file_name = excluded.resume_file_name,
                    resume_format = excluded.resume_format,
                    job_description = excluded.job_description,
                    updated_at_ms = excluded.updated_at_ms",
                params![
                    profile.resume_text,
                    profile.resume_file_name,
                    profile.resume_format.map(ResumeFormat::as_db_str),
                    profile.job_description,
                    updated_at_ms
                ],
            )
            .map_err(|e| AppError::Storage(format!("Failed to save profile: {e}")))?;
        Ok(())
    }

    /// Removes the saved profile. Returns true if a row existed.
    pub fn clear_profile(&self) -> Result<bool, AppError> {
        let guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let affected = guard
            .execute("DELETE FROM candidate_profile WHERE id = 1", [])
            .map_err(|e| AppError::Storage(format!("Failed to clear profile: {e}")))?;
        Ok(affected > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_persists_lists_and_cascades_session_turns() {
        let repo = SessionRepository::open_in_memory().unwrap();
        let session = repo
            .create_session("s1", "Backend Rust Interview", 1000.0, "elevenlabs")
            .unwrap();
        assert_eq!(session.turn_count, 0);

        repo.append_committed_turn(
            "t1",
            "s1",
            1,
            SpeakerRole::Interviewer,
            "Tell me about ownership in Rust.",
            1100.0,
        )
        .unwrap();
        repo.append_committed_turn(
            "t2",
            "s1",
            2,
            SpeakerRole::You,
            "Ownership tracks a single owner per value.",
            1200.0,
        )
        .unwrap();
        repo.finish_session("s1", 2000.0).unwrap();

        let listed = repo.list_sessions().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "s1");
        assert_eq!(listed[0].turn_count, 2);
        assert_eq!(listed[0].ended_at_ms, Some(2000.0));

        let turns = repo.get_session_turns("s1").unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0].speaker, SpeakerRole::Interviewer);
        assert_eq!(turns[1].speaker, SpeakerRole::You);
        assert_eq!(turns[0].seq, 1);
        assert_eq!(turns[1].seq, 2);

        assert!(repo.delete_session("s1").unwrap());
        assert!(repo.list_sessions().unwrap().is_empty());
        assert!(repo.get_session_turns("s1").unwrap().is_empty());
    }

    #[test]
    fn sessions_left_open_by_a_crash_are_closed_at_their_last_activity() {
        let repo = SessionRepository::open_in_memory().unwrap();
        repo.create_session("crashed", "Crashed", 1000.0, "elevenlabs").unwrap();
        repo.append_committed_turn("t1", "crashed", 1, SpeakerRole::You, "hello", 1500.0).unwrap();
        repo.create_session("silent", "No speech", 3000.0, "elevenlabs").unwrap();
        repo.create_session("done", "Finished", 4000.0, "elevenlabs").unwrap();
        repo.finish_session("done", 4500.0).unwrap();

        assert_eq!(repo.close_orphaned_sessions().unwrap(), 2);
        let ended = |id: &str| {
            repo.list_sessions().unwrap().into_iter().find(|s| s.id == id).unwrap().ended_at_ms
        };
        assert_eq!(ended("crashed"), Some(1500.0));
        assert_eq!(ended("silent"), Some(3000.0));
        assert_eq!(ended("done"), Some(4500.0), "finished sessions are untouched");
        assert_eq!(repo.close_orphaned_sessions().unwrap(), 0);
    }

    #[test]
    fn profile_defaults_empty_then_upserts_and_clears() {
        let repo = SessionRepository::open_in_memory().unwrap();
        assert_eq!(repo.get_profile().unwrap(), CandidateProfile::default());

        let first = CandidateProfile {
            resume_text: "Ayub Maulana\nRust engineer".into(),
            resume_file_name: Some("final-resume.pdf".into()),
            resume_format: Some(ResumeFormat::Pdf),
            job_description: "Senior Rust Engineer at Example".into(),
            updated_at_ms: Some(1000.0),
        };
        repo.save_profile(&first).unwrap();
        assert_eq!(repo.get_profile().unwrap(), first);

        let second = CandidateProfile {
            resume_text: "Edited resume".into(),
            resume_file_name: None,
            resume_format: None,
            job_description: String::new(),
            updated_at_ms: Some(2000.0),
        };
        repo.save_profile(&second).unwrap();
        assert_eq!(repo.get_profile().unwrap(), second);

        assert!(repo.clear_profile().unwrap());
        assert!(!repo.clear_profile().unwrap());
        assert_eq!(repo.get_profile().unwrap(), CandidateProfile::default());
    }

    #[test]
    fn profile_survives_reopening_the_database_file() {
        let dir = std::env::temp_dir().join(format!("rya-profile-{}", uuid::Uuid::new_v4()));
        let path = dir.join("rya.sqlite3");
        let profile = CandidateProfile {
            resume_text: "Persisted resume".into(),
            resume_file_name: Some("cv.docx".into()),
            resume_format: Some(ResumeFormat::Docx),
            job_description: "Persisted JD".into(),
            updated_at_ms: Some(42.0),
        };
        {
            let repo = SessionRepository::open(&path).unwrap();
            repo.save_profile(&profile).unwrap();
        }
        let reopened = SessionRepository::open(&path).unwrap();
        assert_eq!(reopened.get_profile().unwrap(), profile);
        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn answers_are_ordered_per_session_and_cascade_with_the_session() {
        let repo = SessionRepository::open_in_memory().unwrap();
        repo.create_session("s1", "One", 1.0, "elevenlabs").unwrap();
        repo.create_session("s2", "Two", 2.0, "elevenlabs").unwrap();
        let answer = |id: &str, session: &str, ms: Option<u32>| SavedAnswer {
            id: id.into(),
            session_id: session.into(),
            question: format!("q-{id}"),
            text: format!("a-{id}"),
            provider: "OpenAI".into(),
            first_token_ms: ms,
        };
        repo.save_answer(&answer("b", "s1", None), 20.0).unwrap();
        repo.save_answer(&answer("a", "s1", Some(900)), 10.0).unwrap();
        repo.save_answer(&answer("c", "s2", Some(1)), 5.0).unwrap();

        let s1 = repo.list_session_answers("s1").unwrap();
        assert_eq!(s1.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(s1[0].first_token_ms, Some(900));
        assert_eq!(s1[1].first_token_ms, None);

        repo.delete_session("s1").unwrap();
        assert!(repo.list_session_answers("s1").unwrap().is_empty());
        assert_eq!(repo.list_session_answers("s2").unwrap().len(), 1);
        assert!(repo.save_answer(&answer("d", "missing", None), 1.0).is_err());
    }

    #[test]
    fn settings_upsert_and_survive_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rya.sqlite3");
        {
            let repo = SessionRepository::open(&path).unwrap();
            assert_eq!(repo.get_setting("k").unwrap(), None);
            repo.set_setting("k", "one").unwrap();
            repo.set_setting("k", "two").unwrap();
        }
        let repo = SessionRepository::open(&path).unwrap();
        assert_eq!(repo.get_setting("k").unwrap().as_deref(), Some("two"));
    }
}
