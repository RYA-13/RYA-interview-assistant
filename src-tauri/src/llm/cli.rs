//! Shared plumbing for providers that answer through an official command-line tool.
//! The tool owns its sign-in; RYA never reads, copies or stores its tokens.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

use super::ChatRequest;
use crate::error::AppError;

pub(super) const STATUS_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
pub(super) const ANSWER_TIMEOUT: Duration = Duration::from_secs(90);
pub(super) const MAX_ERROR_CHARS: usize = 300;

pub(super) const INSTRUCTIONS: &str = "You are a text-only answer writer. Do not run commands, read \
files or use any tool. Reply with the answer text only.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliLogin {
    NotInstalled,
    SignedOut,
    SignedIn,
}

/// Where a GUI app can usually find a CLI; a Finder-launched app does not inherit the shell PATH.
pub(super) fn candidate_dirs(home: Option<&Path>, path_var: Option<OsString>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = path_var
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for fixed in ["/opt/homebrew/bin", "/usr/local/bin"] {
        dirs.push(PathBuf::from(fixed));
    }
    if let Some(home) = home {
        for relative in [".local/bin", ".bun/bin", ".npm-global/bin", ".volta/bin", ".codex/bin"] {
            dirs.push(home.join(relative));
        }
        let nvm = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(&nvm) {
            let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path().join("bin")).collect();
            versions.sort();
            versions.reverse();
            dirs.extend(versions);
        }
    }
    dirs
}

pub(super) fn find_binary(name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    candidate_dirs(home.as_deref(), std::env::var_os("PATH"))
        .into_iter()
        .map(|dir| dir.join(name))
        .find(|path| path.is_file())
}

pub(super) fn base_command(binary: &Path) -> Command {
    let mut command = Command::new(binary);
    // The CLI may be a Node script, so `node` must be reachable next to it.
    let mut paths: Vec<PathBuf> = binary.parent().map(Path::to_path_buf).into_iter().collect();
    if let Some(existing) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    if let Ok(joined) = std::env::join_paths(paths) {
        command.env("PATH", joined);
    }
    command.kill_on_drop(true).stderr(Stdio::piped());
    command
}

/// Runs a short subcommand to completion.
pub(super) async fn run(
    mut command: Command,
    name: &str,
    timeout: Duration,
) -> Result<std::process::Output, AppError> {
    command.stdin(Stdio::null()).stdout(Stdio::piped());
    tokio::time::timeout(timeout, command.output())
        .await
        .map_err(|_| AppError::InvalidInput(format!("The {name} command took too long.")))?
        .map_err(|err| AppError::InvalidInput(format!("Could not run {name}: {err}")))
}

/// An empty directory to run the CLI in, so no project files or instructions are picked up.
pub(super) fn work_dir(name: &str) -> Result<PathBuf, AppError> {
    let dir = std::env::temp_dir().join(name);
    std::fs::create_dir_all(&dir)
        .map_err(|err| AppError::InvalidInput(format!("Could not prepare a work folder: {err}")))?;
    Ok(dir)
}

/// The whole request as one text, sent on stdin so it never shows up in the process list.
pub(super) fn build_prompt(req: &ChatRequest) -> String {
    let mut prompt = format!("{INSTRUCTIONS}\n\n{}\n", req.system_prompt);
    for message in &req.messages {
        prompt.push_str(&format!("\n[{}]\n{}\n", message.role, message.content));
    }
    prompt
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::ChatMessage;

    #[test]
    fn prompt_includes_system_and_messages() {
        let prompt = build_prompt(&ChatRequest {
            system_prompt: "SYS".into(),
            messages: vec![ChatMessage {
                role: "user".into(),
                content: "Q?".into(),
            }],
            max_tokens: None,
        });
        assert!(prompt.contains("SYS") && prompt.contains("[user]\nQ?") && prompt.starts_with(INSTRUCTIONS));
    }

    #[test]
    fn candidate_dirs_include_path_and_known_locations() {
        let dirs = candidate_dirs(Some(Path::new("/h")), Some("/a:/b".into()));
        assert_eq!(&dirs[..2], [PathBuf::from("/a"), PathBuf::from("/b")]);
        assert!(dirs.contains(&PathBuf::from("/h/.local/bin")));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
    }
}
