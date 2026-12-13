use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use keyring::{Entry, Error as KeyringError};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::AppError;

const KEYCHAIN_SERVICE: &str = "com.ayuubb.rya-interview-assistant";

/// Supported provider API keys stored in the OS Keychain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
pub enum ProviderSecretKey {
    ElevenLabs,
    OpenAi,
    Anthropic,
    Gemini,
}

impl ProviderSecretKey {
    pub const fn account_key(self) -> &'static str {
        match self {
            Self::ElevenLabs => "elevenlabs_api_key",
            Self::OpenAi => "openai_api_key",
            Self::Anthropic => "anthropic_api_key",
            Self::Gemini => "gemini_api_key",
        }
    }

    pub const fn env_var_name(self) -> &'static str {
        match self {
            Self::ElevenLabs => "ELEVENLABS_API_KEY",
            Self::OpenAi => "OPENAI_API_KEY",
            Self::Anthropic => "ANTHROPIC_API_KEY",
            Self::Gemini => "GEMINI_API_KEY",
        }
    }
}

/// Where an active credential was resolved from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum SecretSource {
    Keychain,
    Env,
    None,
}

/// Presence metadata exposed to the UI; raw secret values never cross IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SecretKeyStatus {
    pub provider: ProviderSecretKey,
    pub configured: bool,
    pub source: SecretSource,
}

const KEYCHAIN_HINT: &str = "Allow RYA in the Keychain dialog (choose Always Allow) and try again, or save the key again in Settings. \
If you rebuilt the app, sign it with scripts/sign-local.sh so macOS recognizes it.";

fn with_keychain_hint(err: AppError) -> AppError {
    match err {
        AppError::Storage(message) => AppError::Storage(format!("{message} {KEYCHAIN_HINT}")),
        other => other,
    }
}

/// Abstract credential store so unit tests never trigger OS Keychain dialogs.
pub trait CredentialBackend: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, AppError>;
    fn set(&self, account: &str, secret: &str) -> Result<(), AppError>;
    fn delete(&self, account: &str) -> Result<(), AppError>;
}

/// Production macOS Keychain / Windows Credential Manager store via `keyring`.
pub struct KeyringBackend;

impl CredentialBackend for KeyringBackend {
    fn get(&self, account: &str) -> Result<Option<String>, AppError> {
        let entry = Entry::new(KEYCHAIN_SERVICE, account)
            .map_err(|e| AppError::Storage(format!("Keychain entry error: {e}")))?;
        match entry.get_password() {
            Ok(secret) => {
                let trimmed = secret.trim().to_string();
                Ok((!trimmed.is_empty()).then_some(trimmed))
            }
            Err(KeyringError::NoEntry) => Ok(None),
            Err(err) => Err(AppError::Storage(format!(
                "Failed to read secret '{account}' from Keychain: {err}"
            ))),
        }
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), AppError> {
        let entry = Entry::new(KEYCHAIN_SERVICE, account)
            .map_err(|e| AppError::Storage(format!("Keychain entry error: {e}")))?;
        entry
            .set_password(secret)
            .map_err(|e| AppError::Storage(format!("Failed to save secret '{account}': {e}")))
    }

    fn delete(&self, account: &str) -> Result<(), AppError> {
        let entry = Entry::new(KEYCHAIN_SERVICE, account)
            .map_err(|e| AppError::Storage(format!("Keychain entry error: {e}")))?;
        match entry.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(err) => Err(AppError::Storage(format!(
                "Failed to delete secret '{account}' from Keychain: {err}"
            ))),
        }
    }
}

/// In-memory credential backend for unit tests.
#[derive(Default)]
pub struct InMemoryCredentialBackend {
    entries: Mutex<HashMap<String, String>>,
}

impl CredentialBackend for InMemoryCredentialBackend {
    fn get(&self, account: &str) -> Result<Option<String>, AppError> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        Ok(guard.get(account).cloned())
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), AppError> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), AppError> {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(account);
        Ok(())
    }
}

/// Managed credential resolver checking OS Keychain first, then process env fallback.
pub struct CredentialManager {
    backend: Arc<dyn CredentialBackend>,
    allow_env_fallback: bool,
}

impl Default for CredentialManager {
    fn default() -> Self {
        Self {
            backend: Arc::new(KeyringBackend),
            allow_env_fallback: true,
        }
    }
}

impl CredentialManager {
    pub fn with_backend(backend: Arc<dyn CredentialBackend>, allow_env_fallback: bool) -> Self {
        Self {
            backend,
            allow_env_fallback,
        }
    }

    /// Keychain first, then the process environment. A Keychain that cannot be read (access
    /// denied in the dialog, a locked keychain, a changed app signature) must not hide a key that
    /// is available from the environment, and when there is nothing else the error says how to fix it.
    pub fn resolve_secret(
        &self,
        provider: ProviderSecretKey,
    ) -> Result<Option<(String, SecretSource)>, AppError> {
        let mut keychain_error = None;
        match self.backend.get(provider.account_key()) {
            Ok(Some(stored)) if !stored.trim().is_empty() => {
                return Ok(Some((stored, SecretSource::Keychain)));
            }
            Ok(_) => {}
            Err(err) => keychain_error = Some(err),
        }

        if self.allow_env_fallback {
            if let Ok(env_val) = std::env::var(provider.env_var_name()) {
                let trimmed = env_val.trim().to_string();
                if !trimmed.is_empty() {
                    return Ok(Some((trimmed, SecretSource::Env)));
                }
            }
        }

        match keychain_error {
            Some(err) => Err(with_keychain_hint(err)),
            None => Ok(None),
        }
    }

    pub fn status(&self, provider: ProviderSecretKey) -> Result<SecretKeyStatus, AppError> {
        match self.resolve_secret(provider)? {
            Some((_, source)) => Ok(SecretKeyStatus {
                provider,
                configured: true,
                source,
            }),
            None => Ok(SecretKeyStatus {
                provider,
                configured: false,
                source: SecretSource::None,
            }),
        }
    }

    pub fn save_secret(
        &self,
        provider: ProviderSecretKey,
        raw_secret: &str,
    ) -> Result<SecretKeyStatus, AppError> {
        let trimmed = raw_secret.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput(
                "API key cannot be empty or whitespace".into(),
            ));
        }

        self.backend.set(provider.account_key(), trimmed)?;
        self.status(provider)
    }

    pub fn delete_secret(&self, provider: ProviderSecretKey) -> Result<SecretKeyStatus, AppError> {
        self.backend.delete(provider.account_key())?;
        self.status(provider)
    }
}

/// Async so a pending macOS Keychain password prompt never freezes the UI thread.
#[tauri::command]
#[specta::specta]
pub async fn get_secret_key_status(
    state: tauri::State<'_, CredentialManager>,
    provider: ProviderSecretKey,
) -> Result<SecretKeyStatus, AppError> {
    state.status(provider)
}

#[tauri::command]
#[specta::specta]
pub async fn save_secret_key(
    state: tauri::State<'_, CredentialManager>,
    provider: ProviderSecretKey,
    secret: String,
) -> Result<SecretKeyStatus, AppError> {
    state.save_secret(provider, &secret)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_secret_key(
    state: tauri::State<'_, CredentialManager>,
    provider: ProviderSecretKey,
) -> Result<SecretKeyStatus, AppError> {
    state.delete_secret(provider)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_reads_and_deletes_secret_without_exposing_value_in_status() {
        let mgr =
            CredentialManager::with_backend(Arc::new(InMemoryCredentialBackend::default()), false);

        let initial = mgr.status(ProviderSecretKey::ElevenLabs).unwrap();
        assert!(!initial.configured);
        assert_eq!(initial.source, SecretSource::None);

        let saved = mgr
            .save_secret(ProviderSecretKey::ElevenLabs, "  sk_test_12345  ")
            .unwrap();
        assert!(saved.configured);
        assert_eq!(saved.source, SecretSource::Keychain);

        let (resolved, source) = mgr
            .resolve_secret(ProviderSecretKey::ElevenLabs)
            .unwrap()
            .expect("secret must resolve");
        assert_eq!(resolved, "sk_test_12345");
        assert_eq!(source, SecretSource::Keychain);

        let deleted = mgr.delete_secret(ProviderSecretKey::ElevenLabs).unwrap();
        assert!(!deleted.configured);
        assert_eq!(deleted.source, SecretSource::None);
    }

    #[test]
    fn rejects_empty_or_whitespace_secrets() {
        let mgr =
            CredentialManager::with_backend(Arc::new(InMemoryCredentialBackend::default()), false);
        assert!(mgr.save_secret(ProviderSecretKey::ElevenLabs, "").is_err());
        assert!(mgr
            .save_secret(ProviderSecretKey::ElevenLabs, "   \t\n ")
            .is_err());
    }

    /// Stands in for a Keychain that refuses access (dialog denied, locked, signature changed).
    struct DeniedBackend;

    impl CredentialBackend for DeniedBackend {
        fn get(&self, account: &str) -> Result<Option<String>, AppError> {
            Err(AppError::Storage(format!("Failed to read secret '{account}' from Keychain: User canceled")))
        }
        fn set(&self, _: &str, _: &str) -> Result<(), AppError> {
            Ok(())
        }
        fn delete(&self, _: &str) -> Result<(), AppError> {
            Ok(())
        }
    }

    #[test]
    fn a_keychain_that_cannot_be_read_explains_how_to_fix_it() {
        let mgr = CredentialManager::with_backend(Arc::new(DeniedBackend), false);
        let err = mgr.resolve_secret(ProviderSecretKey::ElevenLabs).unwrap_err().to_string();
        assert!(err.contains("User canceled"), "{err}");
        assert!(err.contains("Always Allow"), "{err}");
        assert!(err.contains("sign-local.sh"), "{err}");
    }

    #[test]
    fn a_keychain_that_cannot_be_read_still_lets_the_environment_key_work() {
        let mgr = CredentialManager::with_backend(Arc::new(DeniedBackend), true);
        std::env::set_var("GEMINI_API_KEY", "env-key");
        let resolved = mgr.resolve_secret(ProviderSecretKey::Gemini);
        std::env::remove_var("GEMINI_API_KEY");
        assert_eq!(resolved.unwrap(), Some(("env-key".to_string(), SecretSource::Env)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires an unlocked macOS Keychain"]
    fn native_keychain_round_trip_with_temporary_account() {
        let account = format!("probe-{}", uuid::Uuid::new_v4());
        let value = uuid::Uuid::new_v4().to_string();
        let store = KeyringBackend;
        assert!(store.get(&account).unwrap().is_none());
        store.set(&account, &value).unwrap();
        let readback = KeyringBackend.get(&account);
        store.delete(&account).unwrap();
        assert!(readback.unwrap().as_deref() == Some(value.as_str()));
        assert!(store.get(&account).unwrap().is_none());
    }
}
