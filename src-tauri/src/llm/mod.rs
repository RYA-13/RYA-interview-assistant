pub mod claude_code;
pub mod cli;
pub mod codex;
pub mod http;
pub use claude_code::ClaudeCliProvider;
pub use codex::CodexCliProvider;
pub use http::HttpProvider;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;

/// Single chat turn included in an LLM answer generation request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// Provider-agnostic LLM prompt payload built from profile and live transcript.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatRequest {
    pub system_prompt: String,
    pub messages: Vec<ChatMessage>,
    pub max_tokens: Option<u32>,
}

/// Streaming token channel returned by an [`LlmProvider`].
pub type TokenStream = mpsc::Receiver<Result<String, AppError>>;

/// Streaming LLM provider contract for one cancellable answer.
#[async_trait]
pub trait LlmProvider: Send + Sync {
    async fn stream(
        &self,
        req: ChatRequest,
        cancel: CancellationToken,
    ) -> Result<TokenStream, AppError>;
}
