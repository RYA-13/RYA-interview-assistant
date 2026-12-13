//! Account-based providers. ChatGPT/Codex and Claude Code work through their official
//! command-line tools, which own the sign-in (RYA never reads or stores their tokens).
//! Antigravity has no supported way to answer for a third-party app, so it reports itself as
//! unavailable (PLAN.md, Fase 4b).

use serde::{Deserialize, Serialize};
use specta::Type;

use super::Provider;
use crate::error::AppError;
use crate::llm::cli::CliLogin;
use crate::llm::{claude_code, codex};

/// Sign-in state for an account-based provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AccountStatus {
    /// Whether RYA can answer through this account today.
    pub available: bool,
    pub signed_in: bool,
    pub message: String,
}

fn require_account_provider(provider: Provider) -> Result<(), AppError> {
    if provider.secret_key().is_some() {
        return Err(AppError::InvalidInput(format!(
            "{} uses an API key, not an account sign-in.",
            provider.label()
        )));
    }
    Ok(())
}

fn unavailable(provider: Provider) -> AccountStatus {
    AccountStatus {
        available: false,
        signed_in: false,
        message: format!(
            "{} is not supported: there is no official way for this app to use it. Choose another provider.",
            provider.label()
        ),
    }
}

/// `message` is empty when signed in; the interface has its own translated note for that.
fn cli_status(login: CliLogin, install_hint: &str, sign_in_hint: &str) -> AccountStatus {
    let (available, signed_in, message) = match login {
        CliLogin::NotInstalled => (false, false, install_hint),
        CliLogin::SignedOut => (true, false, sign_in_hint),
        CliLogin::SignedIn => (true, true, ""),
    };
    AccountStatus {
        available,
        signed_in,
        message: message.to_string(),
    }
}

async fn status_for(provider: Provider) -> AccountStatus {
    match provider {
        Provider::Codex => cli_status(
            codex::login_status().await,
            "The Codex command-line tool is not installed. Install it and run `codex login`.",
            "Not signed in. Sign in to answer through your ChatGPT account.",
        ),
        Provider::ClaudeCode => cli_status(
            claude_code::login_status().await,
            "Claude Code is not installed. Install it and run `claude auth login`.",
            "Not signed in. Sign in to answer through your Claude account.",
        ),
        _ => unavailable(provider),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn get_account_status(provider: Provider) -> Result<AccountStatus, AppError> {
    require_account_provider(provider)?;
    Ok(status_for(provider).await)
}

#[tauri::command]
#[specta::specta]
pub async fn login_account(provider: Provider) -> Result<AccountStatus, AppError> {
    require_account_provider(provider)?;
    match provider {
        Provider::Codex => codex::login().await?,
        Provider::ClaudeCode => claude_code::login().await?,
        _ => {
            return Err(AppError::UnsupportedPlatform(format!(
                "{} sign-in is not available. Choose another provider.",
                provider.label()
            )))
        }
    }
    Ok(status_for(provider).await)
}

#[tauri::command]
#[specta::specta]
pub async fn logout_account(provider: Provider) -> Result<AccountStatus, AppError> {
    require_account_provider(provider)?;
    match provider {
        Provider::Codex => codex::logout().await?,
        Provider::ClaudeCode => claude_code::logout().await?,
        _ => {}
    }
    Ok(status_for(provider).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn antigravity_is_unavailable_and_api_key_providers_are_rejected() {
        let status = get_account_status(Provider::Antigravity).await.unwrap();
        assert!(!status.available && !status.signed_in);
        assert!(login_account(Provider::Antigravity).await.is_err());
        assert_eq!(logout_account(Provider::Antigravity).await.unwrap(), status);
        assert!(get_account_status(Provider::OpenAi).await.is_err());
    }
}
