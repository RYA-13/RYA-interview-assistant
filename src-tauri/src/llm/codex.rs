//! ChatGPT/Codex answers through the official `codex` command-line tool .
//!
//! RYA never reads, copies or stores ChatGPT tokens: the user signs in with `codex login`
//! and this adapter only runs `codex exec` as a child process, which uses its own login.
//! The CLI does not stream tokens, so the answer arrives as one piece when the turn ends.

use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;

use async_trait::async_trait;
use serde::Deserialize;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::cli::{
    base_command, build_prompt, find_binary, run, work_dir, CliLogin, ANSWER_TIMEOUT,
    LOGIN_TIMEOUT, MAX_ERROR_CHARS, STATUS_TIMEOUT,
};
use super::{ChatRequest, LlmProvider, TokenStream};
use crate::error::AppError;

/// Finds the `codex` executable, if installed.
pub fn find_codex() -> Option<PathBuf> {
    find_binary("codex")
}

async fn run_subcommand(binary: &Path, args: &[&str], timeout: Duration) -> Result<Output, AppError> {
    let mut command = base_command(binary);
    command.args(args);
    run(command, "Codex", timeout).await
}

/// Sign-in state reported by `codex login status`.
pub async fn login_status() -> CliLogin {
    let Some(binary) = find_codex() else {
        return CliLogin::NotInstalled;
    };
    match run_subcommand(&binary, &["login", "status"], STATUS_TIMEOUT).await {
        // The status line goes to stderr.
        Ok(out) if out.status.success() && [&out.stdout, &out.stderr].iter().any(|b| {
            String::from_utf8_lossy(b).contains("Logged in")
        }) => CliLogin::SignedIn,
        _ => CliLogin::SignedOut,
    }
}

#[derive(Debug, Deserialize)]
struct Catalog {
    models: Vec<CatalogModel>,
}

#[derive(Debug, Deserialize)]
struct CatalogModel {
    slug: String,
    visibility: Option<String>,
    priority: Option<i64>,
}

/// Models the CLI offers in its own picker, best first. Hidden internal models are left out.
fn parse_catalog(json: &[u8]) -> Result<Vec<String>, AppError> {
    let catalog: Catalog = serde_json::from_slice(json).map_err(|_| {
        AppError::InvalidInput("Codex did not return a model list. Type the model name instead.".into())
    })?;
    let mut models: Vec<CatalogModel> = catalog
        .models
        .into_iter()
        .filter(|m| m.visibility.as_deref() == Some("list"))
        .collect();
    models.sort_by_key(|m| m.priority.unwrap_or(i64::MAX));
    Ok(models.into_iter().map(|m| m.slug).collect())
}

/// Lists models with `codex debug models`, which prints the CLI's model catalog as JSON.
pub async fn list_models() -> Result<Vec<String>, AppError> {
    let binary = find_codex().ok_or_else(not_installed)?;
    let output = run_subcommand(&binary, &["debug", "models"], STATUS_TIMEOUT).await?;
    parse_catalog(&output.stdout)
}

/// Runs `codex login`, which opens the browser sign-in and waits for it to finish.
pub async fn login() -> Result<(), AppError> {
    let binary = find_codex().ok_or_else(not_installed)?;
    let out = run_subcommand(&binary, &["login"], LOGIN_TIMEOUT).await?;
    if out.status.success() {
        Ok(())
    } else {
        Err(AppError::InvalidInput(
            "Codex sign-in did not finish. Try again, or run `codex login` in a terminal.".into(),
        ))
    }
}

/// Runs `codex logout`, which removes the CLI's stored sign-in.
pub async fn logout() -> Result<(), AppError> {
    let binary = find_codex().ok_or_else(not_installed)?;
    run_subcommand(&binary, &["logout"], STATUS_TIMEOUT).await?;
    Ok(())
}

fn not_installed() -> AppError {
    AppError::InvalidInput(
        "The Codex command-line tool is not installed. Install it, run `codex login`, then try again.".into(),
    )
}

/// Answers through `codex exec`.
pub struct CodexCliProvider {
    model: String,
}

impl CodexCliProvider {
    /// `model` is empty for the CLI default; it was validated by `AnswerSettings::sanitized`.
    pub fn new(model: &str) -> Result<Self, AppError> {
        if find_codex().is_none() {
            return Err(not_installed());
        }
        Ok(Self {
            model: model.trim().to_string(),
        })
    }
}

#[derive(Debug, Deserialize)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    item: Option<Item>,
    message: Option<String>,
    error: Option<ErrorBody>,
}

#[derive(Debug, Deserialize)]
struct Item {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ErrorBody {
    message: Option<String>,
}

/// What one JSONL line from `codex exec --json` means for the answer.
#[derive(Debug, PartialEq, Eq)]
enum Parsed {
    Text(String),
    Failed(String),
    Other,
}

fn parse_line(line: &str) -> Parsed {
    let Ok(event) = serde_json::from_str::<Event>(line) else {
        return Parsed::Other;
    };
    match event.kind.as_str() {
        "item.completed" => match event.item {
            Some(Item { kind, text: Some(text) }) if kind == "agent_message" => Parsed::Text(text),
            _ => Parsed::Other,
        },
        "turn.failed" => Parsed::Failed(
            event
                .error
                .and_then(|e| e.message)
                .unwrap_or_else(|| "Codex could not answer.".into()),
        ),
        "error" => Parsed::Failed(event.message.unwrap_or_else(|| "Codex could not answer.".into())),
        _ => Parsed::Other,
    }
}

fn friendly(message: &str) -> String {
    let trimmed: String = message.chars().take(MAX_ERROR_CHARS).collect();
    let lower = trimmed.to_lowercase();
    if lower.contains("login") || lower.contains("auth") || lower.contains("sign in") || lower.contains("401") {
        "Codex is not signed in. Sign in under Settings > ChatGPT/Codex, or run `codex login`.".into()
    } else {
        format!("Codex failed: {trimmed}")
    }
}

#[async_trait]
impl LlmProvider for CodexCliProvider {
    async fn stream(
        &self,
        req: ChatRequest,
        cancel: CancellationToken,
    ) -> Result<TokenStream, AppError> {
        let binary = find_codex().ok_or_else(not_installed)?;
        let work_dir = work_dir("rya-codex")?;

        let mut command = base_command(&binary);
        command
            .current_dir(&work_dir)
            .args([
                "exec",
                "--json",
                "--skip-git-repo-check",
                "--ephemeral",
                "--ignore-user-config",
                "--ignore-rules",
                "-s",
                "read-only",
                "-c",
                "approval_policy=\"never\"",
                "-c",
                "model_reasoning_effort=\"low\"",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if !self.model.is_empty() {
            command.args(["-m", &self.model]);
        }
        command.arg("-");

        let mut child = command
            .spawn()
            .map_err(|err| AppError::InvalidInput(format!("Could not start Codex: {err}")))?;
        let mut stdin = child.stdin.take().ok_or_else(|| AppError::InvalidInput("Codex has no input.".into()))?;
        let stdout = child.stdout.take().ok_or_else(|| AppError::InvalidInput("Codex has no output.".into()))?;
        let mut stderr = child.stderr.take();
        let prompt = build_prompt(&req);

        let (tx, rx) = mpsc::channel(8);
        tokio::spawn(async move {
            let run = async {
                if stdin.write_all(prompt.as_bytes()).await.is_err() {
                    return Err("Could not send the question to Codex.".to_string());
                }
                drop(stdin);
                let mut lines = BufReader::new(stdout).lines();
                let mut answer = String::new();
                let mut failure: Option<String> = None;
                while let Ok(Some(line)) = lines.next_line().await {
                    match parse_line(&line) {
                        Parsed::Text(text) => {
                            if !answer.is_empty() {
                                answer.push_str("\n\n");
                            }
                            answer.push_str(text.trim());
                        }
                        Parsed::Failed(message) => failure = Some(message),
                        Parsed::Other => {}
                    }
                }
                if !answer.is_empty() {
                    return Ok(answer);
                }
                if let Some(message) = failure {
                    return Err(friendly(&message));
                }
                let mut tail = String::new();
                if let Some(stderr) = stderr.as_mut() {
                    let _ = stderr.take(4_000).read_to_string(&mut tail).await;
                }
                let detail = tail
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty() && !l.contains("WARN"))
                    .unwrap_or("No answer was returned.");
                Err(friendly(detail))
            };

            let outcome = tokio::select! {
                _ = cancel.cancelled() => return,
                result = tokio::time::timeout(ANSWER_TIMEOUT, run) => match result {
                    Ok(result) => result,
                    Err(_) => Err("Codex took too long to answer.".to_string()),
                },
            };
            let _ = match outcome {
                Ok(text) => tx.send(Ok(text)).await,
                Err(message) => tx.send(Err(AppError::InvalidInput(message))).await,
            };
            // `child` drops here; `kill_on_drop` also covers the cancel and timeout paths.
            drop(child);
        });
        Ok(rx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::ChatMessage;

    #[test]
    fn parses_agent_message_and_failures() {
        assert_eq!(parse_line(r#"{"type":"thread.started","thread_id":"x"}"#), Parsed::Other);
        assert_eq!(
            parse_line(r#"{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"hi"}}"#),
            Parsed::Text("hi".into())
        );
        assert_eq!(
            parse_line(r#"{"type":"item.completed","item":{"id":"i","type":"command_execution"}}"#),
            Parsed::Other
        );
        assert_eq!(
            parse_line(r#"{"type":"turn.failed","error":{"message":"boom"}}"#),
            Parsed::Failed("boom".into())
        );
        assert_eq!(parse_line("not json"), Parsed::Other);
    }

    #[test]
    fn catalog_lists_visible_models_by_priority() {
        let json = br#"{"models":[
            {"slug":"b","visibility":"list","priority":2},
            {"slug":"internal","visibility":"hide","priority":1},
            {"slug":"a","visibility":"list","priority":1}
        ]}"#;
        assert_eq!(parse_catalog(json).unwrap(), ["a", "b"]);
        assert!(parse_catalog(b"error: unknown command").is_err());
    }

    #[tokio::test]
    #[ignore]
    async fn codex_live_lists_models() {
        let models = list_models().await.unwrap();
        println!("MODELS: {models:?}");
        assert!(!models.is_empty());
    }

    #[test]
    fn auth_errors_point_to_sign_in() {
        assert!(friendly("401 Unauthorized: please login").contains("not signed in"));
        assert!(friendly("rate limited").starts_with("Codex failed"));
    }

    /// Needs the real `codex` tool signed in; run with `cargo test -- --ignored codex_live`.
    #[tokio::test]
    #[ignore]
    async fn codex_live_answers_a_question() {
        assert_eq!(login_status().await, CliLogin::SignedIn);
        let provider = CodexCliProvider::new("").unwrap();
        let mut rx = provider
            .stream(
                ChatRequest {
                    system_prompt: "Answer in one short sentence.".into(),
                    messages: vec![ChatMessage {
                        role: "user".into(),
                        content: "What is a REST API?".into(),
                    }],
                    max_tokens: None,
                },
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let answer = rx.recv().await.unwrap().unwrap();
        println!("ANSWER: {answer}");
        assert!(!answer.trim().is_empty());
    }
}
