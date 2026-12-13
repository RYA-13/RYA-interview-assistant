//! Claude Code answers through the official `claude` command-line tool.
//!
//! The user signs in with `claude auth login`; this adapter only runs the CLI as a child
//! process with every tool, plugin, hook and project instruction switched off.

use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::cli::{
    base_command, build_prompt, find_binary, run, work_dir, CliLogin, ANSWER_TIMEOUT,
    INSTRUCTIONS, LOGIN_TIMEOUT, MAX_ERROR_CHARS, STATUS_TIMEOUT,
};
use super::{ChatRequest, LlmProvider, TokenStream};
use crate::error::AppError;

/// Flags that keep a run free of the user's tools, plugins, hooks and instructions.
const ISOLATION: [&str; 7] = [
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--safe-mode",
    "--no-session-persistence",
];

/// Finds `claude`. The native installer's copy wins over an older global npm install.
pub fn find_claude() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .into_iter()
        .flat_map(|home| [home.join(".local/bin/claude"), home.join(".claude/local/claude")])
        .find(|path| path.is_file())
        .or_else(|| find_binary("claude"))
}

/// Variables that would switch the CLI to another account, endpoint or a parent session.
fn is_foreign_variable(name: &str) -> bool {
    match name {
        "CLAUDE_CODE_OAUTH_TOKEN" | "CLAUDE_CONFIG_DIR" => false,
        "ANTHROPIC_API_KEY" | "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_BASE_URL" | "CLAUDECODE" => true,
        _ => name.starts_with("CLAUDE_"),
    }
}

fn command_for(binary: &Path) -> Command {
    let mut command = base_command(binary);
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(is_foreign_variable) {
            command.env_remove(name);
        }
    }
    command
}

async fn run_auth(binary: &Path, action: &str, timeout: Duration) -> Result<Output, AppError> {
    let mut command = command_for(binary);
    command.args(["auth", action]);
    run(command, "Claude Code", timeout).await
}

fn parse_logged_in(json: &[u8]) -> bool {
    serde_json::from_slice::<Value>(json)
        .ok()
        .and_then(|v| v.get("loggedIn").and_then(Value::as_bool))
        .unwrap_or(false)
}

/// Sign-in state reported by `claude auth status`.
pub async fn login_status() -> CliLogin {
    let Some(binary) = find_claude() else {
        return CliLogin::NotInstalled;
    };
    match run_auth(&binary, "status", STATUS_TIMEOUT).await {
        Ok(out) if parse_logged_in(&out.stdout) => CliLogin::SignedIn,
        _ => CliLogin::SignedOut,
    }
}

/// Runs `claude auth login`, which opens the browser sign-in and waits for it to finish.
pub async fn login() -> Result<(), AppError> {
    let binary = find_claude().ok_or_else(not_installed)?;
    let out = run_auth(&binary, "login", LOGIN_TIMEOUT).await?;
    if out.status.success() {
        Ok(())
    } else {
        Err(AppError::InvalidInput(
            "Claude Code sign-in did not finish. Try again, or run `claude auth login` in a terminal.".into(),
        ))
    }
}

/// Runs `claude auth logout`, which signs Claude Code out on this computer.
pub async fn logout() -> Result<(), AppError> {
    let binary = find_claude().ok_or_else(not_installed)?;
    run_auth(&binary, "logout", STATUS_TIMEOUT).await?;
    Ok(())
}

fn not_installed() -> AppError {
    AppError::InvalidInput(
        "Claude Code is not installed. Install it, run `claude auth login`, then try again.".into(),
    )
}

/// Model ids from the CLI's `initialize` reply, which lists what this account can pick.
fn parse_models(line: &str) -> Option<Vec<String>> {
    let value: Value = serde_json::from_str(line).ok()?;
    if value.get("type")?.as_str()? != "control_response" {
        return None;
    }
    let mut ids: Vec<String> = Vec::new();
    for model in value.pointer("/response/response/models")?.as_array()? {
        let id = model
            .get("resolvedModel")
            .or_else(|| model.get("value"))
            .and_then(Value::as_str);
        if let Some(id) = id {
            if id != "default" && !ids.iter().any(|known| known == id) {
                ids.push(id.to_string());
            }
        }
    }
    Some(ids)
}

/// Lists models without sending a prompt, so it costs nothing.
pub async fn list_models() -> Result<Vec<String>, AppError> {
    let binary = find_claude().ok_or_else(not_installed)?;
    let mut command = command_for(&binary);
    command
        .current_dir(work_dir("rya-claude")?)
        .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .args(ISOLATION)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|err| AppError::InvalidInput(format!("Could not start Claude Code: {err}")))?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(AppError::InvalidInput("Claude Code has no input or output.".into()));
    };
    let request = b"{\"type\":\"control_request\",\"request_id\":\"models\",\"request\":{\"subtype\":\"initialize\"}}\n";
    let read = async {
        stdin.write_all(request).await.ok()?;
        drop(stdin);
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(models) = parse_models(&line) {
                return Some(models);
            }
        }
        None
    };
    tokio::time::timeout(STATUS_TIMEOUT, read)
        .await
        .ok()
        .flatten()
        .ok_or_else(|| {
            AppError::InvalidInput(
                "Claude Code did not return a model list. Update it with `claude update`, or type the model name.".into(),
            )
        })
}

/// What one JSONL line from `claude -p --output-format stream-json` means for the answer.
#[derive(Debug, PartialEq, Eq)]
enum Parsed {
    Delta(String),
    Done,
    Failed(String),
    Other,
}

fn parse_line(line: &str) -> Parsed {
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return Parsed::Other;
    };
    match value.get("type").and_then(Value::as_str) {
        Some("stream_event") => {
            let delta = value.pointer("/event/delta");
            match delta.and_then(|d| d.get("type")).and_then(Value::as_str) {
                Some("text_delta") => delta
                    .and_then(|d| d.get("text"))
                    .and_then(Value::as_str)
                    .map_or(Parsed::Other, |text| Parsed::Delta(text.to_string())),
                _ => Parsed::Other,
            }
        }
        Some("result") => {
            if value.get("is_error").and_then(Value::as_bool).unwrap_or(false) {
                let message = value.get("result").and_then(Value::as_str);
                Parsed::Failed(message.unwrap_or("Claude Code could not answer.").to_string())
            } else {
                Parsed::Done
            }
        }
        _ => Parsed::Other,
    }
}

fn friendly(message: &str) -> String {
    let trimmed: String = message.chars().take(MAX_ERROR_CHARS).collect();
    let lower = trimmed.to_lowercase();
    if lower.contains("not logged in") || lower.contains("/login") || lower.contains("authentication") || lower.contains("401") {
        "Claude Code is not signed in. Sign in under Settings > Claude Code, or run `claude auth login`.".into()
    } else if lower.contains("unknown option") {
        "This Claude Code version is too old. Run `claude update`, then try again.".into()
    } else {
        format!("Claude Code failed: {trimmed}")
    }
}

/// Answers through `claude -p`, streaming text as it is written.
pub struct ClaudeCliProvider {
    model: String,
}

impl ClaudeCliProvider {
    /// `model` is empty for the CLI default; it was validated by `AnswerSettings::sanitized`.
    pub fn new(model: &str) -> Result<Self, AppError> {
        if find_claude().is_none() {
            return Err(not_installed());
        }
        Ok(Self {
            model: model.trim().to_string(),
        })
    }
}

#[async_trait]
impl LlmProvider for ClaudeCliProvider {
    async fn stream(
        &self,
        req: ChatRequest,
        cancel: CancellationToken,
    ) -> Result<TokenStream, AppError> {
        let binary = find_claude().ok_or_else(not_installed)?;
        let mut command = command_for(&binary);
        command
            .current_dir(work_dir("rya-claude")?)
            .args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
            .args(ISOLATION)
            // A live interview needs the first words quickly.
            .args(["--effort", "low", "--system-prompt", INSTRUCTIONS])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        if !self.model.is_empty() {
            command.args(["--model", &self.model]);
        }

        let mut child = command
            .spawn()
            .map_err(|err| AppError::InvalidInput(format!("Could not start Claude Code: {err}")))?;
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(AppError::InvalidInput("Claude Code has no input or output.".into()));
        };
        let mut stderr = child.stderr.take();
        let prompt = build_prompt(&req);

        let (tx, rx) = mpsc::channel(32);
        tokio::spawn(async move {
            let run = async {
                if stdin.write_all(prompt.as_bytes()).await.is_err() {
                    return Err("Could not send the question to Claude Code.".to_string());
                }
                drop(stdin);
                let mut lines = BufReader::new(stdout).lines();
                let mut answered = false;
                while let Ok(Some(line)) = lines.next_line().await {
                    match parse_line(&line) {
                        Parsed::Delta(text) => {
                            answered = true;
                            if tx.send(Ok(text)).await.is_err() {
                                return Ok(());
                            }
                        }
                        Parsed::Done if answered => return Ok(()),
                        Parsed::Failed(message) => return Err(friendly(&message)),
                        Parsed::Done | Parsed::Other => {}
                    }
                }
                if answered {
                    return Err("Claude Code stopped before the answer was complete.".to_string());
                }
                let mut tail = String::new();
                if let Some(stderr) = stderr.as_mut() {
                    let _ = stderr.take(4_000).read_to_string(&mut tail).await;
                }
                let detail = tail
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("No answer was returned.");
                Err(friendly(detail))
            };

            let outcome = tokio::select! {
                _ = cancel.cancelled() => return,
                result = tokio::time::timeout(ANSWER_TIMEOUT, run) => match result {
                    Ok(result) => result,
                    Err(_) => Err("Claude Code took too long to answer.".to_string()),
                },
            };
            if let Err(message) = outcome {
                let _ = tx.send(Err(AppError::InvalidInput(message))).await;
            }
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
    fn parses_deltas_results_and_failures() {
        assert_eq!(
            parse_line(r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}}"#),
            Parsed::Delta("hi".into())
        );
        assert_eq!(
            parse_line(r#"{"type":"stream_event","event":{"delta":{"type":"thinking_delta","thinking":"x"}}}"#),
            Parsed::Other
        );
        assert_eq!(parse_line(r#"{"type":"result","is_error":false,"result":"hi"}"#), Parsed::Done);
        assert_eq!(
            parse_line(r#"{"type":"result","is_error":true,"result":"boom"}"#),
            Parsed::Failed("boom".into())
        );
        assert_eq!(parse_line("not json"), Parsed::Other);
    }

    #[test]
    fn model_list_uses_full_ids_without_duplicates() {
        let line = r#"{"type":"control_response","response":{"subtype":"success","response":{"models":[
            {"value":"default","resolvedModel":"claude-a"},
            {"value":"opus","resolvedModel":"claude-a"},
            {"value":"claude-b"}
        ]}}}"#;
        assert_eq!(parse_models(line).unwrap(), ["claude-a", "claude-b"]);
        assert!(parse_models(r#"{"type":"system"}"#).is_none());
    }

    #[test]
    fn reads_sign_in_state_and_scrubs_foreign_variables() {
        assert!(parse_logged_in(br#"{"loggedIn":true}"#));
        assert!(!parse_logged_in(br#"{"loggedIn":false}"#));
        assert!(!parse_logged_in(b"oops"));
        assert!(is_foreign_variable("ANTHROPIC_API_KEY"));
        assert!(is_foreign_variable("CLAUDE_CODE_SESSION_ID"));
        assert!(!is_foreign_variable("CLAUDE_CODE_OAUTH_TOKEN"));
        assert!(!is_foreign_variable("HOME"));
    }

    #[test]
    fn auth_errors_point_to_sign_in() {
        assert!(friendly("Not logged in · Please run /login").contains("not signed in"));
        assert!(friendly("error: unknown option '--safe-mode'").contains("too old"));
        assert!(friendly("rate limited").starts_with("Claude Code failed"));
    }

    /// Needs the real `claude` tool signed in; run with `cargo test -- --ignored claude_live`.
    #[tokio::test]
    #[ignore]
    async fn claude_live_lists_models_and_streams_an_answer() {
        assert_eq!(login_status().await, CliLogin::SignedIn);
        let models = list_models().await.unwrap();
        println!("MODELS: {models:?}");
        let haiku = models.iter().find(|m| m.contains("haiku")).unwrap();
        let started = std::time::Instant::now();
        let mut rx = ClaudeCliProvider::new(haiku)
            .unwrap()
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
        let mut answer = String::new();
        let mut first = None;
        while let Some(chunk) = rx.recv().await {
            first.get_or_insert_with(|| started.elapsed());
            answer.push_str(&chunk.unwrap());
        }
        println!("FIRST {first:?} TOTAL {:?} ANSWER: {answer}", started.elapsed());
        assert!(!answer.trim().is_empty());
    }
}
