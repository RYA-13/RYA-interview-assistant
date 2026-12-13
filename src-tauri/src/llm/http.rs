use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::{Client, RequestBuilder, Url};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::{ChatRequest, LlmProvider, TokenStream};
use crate::answer::Provider;
use crate::error::AppError;

const OPENAI_MODEL: &str = "gpt-6.1-terra";
const CLAUDE_MODEL: &str = "claude-haiku-5-5";
const GEMINI_MODEL: &str = "gemini-3.5-flash-lite";
const MAX_EVENT_BYTES: usize = 1024 * 1024;

pub struct HttpProvider {
    protocol: Provider,
    endpoint: Url,
    model: String,
    secret: String,
    client: Client,
}

fn invalid_url() -> AppError {
    AppError::InvalidInput(
        "Use an HTTPS API base URL, or HTTP on localhost, without credentials, query or fragment."
            .into(),
    )
}

pub(super) fn openai_endpoint(base: &str) -> Result<Url, AppError> {
    let base = base.trim();
    let base = if base.is_empty() {
        "https://api.openai.com/v1"
    } else {
        base
    };
    let mut url = Url::parse(base).map_err(|_| invalid_url())?;
    let host = url.host_str().ok_or_else(invalid_url)?;
    let loopback = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid_url());
    }
    url.path_segments_mut()
        .map_err(|_| invalid_url())?
        .pop_if_empty()
        .extend(["chat", "completions"]);
    Ok(url)
}

impl HttpProvider {
    pub fn new(
        protocol: Provider,
        model: &str,
        base_url: &str,
        secret: String,
    ) -> Result<Self, AppError> {
        let default = match protocol {
            Provider::OpenAi => OPENAI_MODEL,
            Provider::Anthropic => CLAUDE_MODEL,
            Provider::Gemini => GEMINI_MODEL,
            _ => {
                return Err(AppError::InvalidInput(
                    "This account requires its login provider.".into(),
                ))
            }
        };
        let model = if model.trim().is_empty() {
            default
        } else {
            model.trim()
        };
        let endpoint = match protocol {
            Provider::OpenAi => openai_endpoint(base_url)?,
            Provider::Anthropic => Url::parse("https://api.anthropic.com/v1/messages").unwrap(),
            Provider::Gemini => {
                let id = model.strip_prefix("models/").unwrap_or(model);
                if id.is_empty()
                    || !id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
                {
                    return Err(AppError::InvalidInput("Invalid Gemini model ID.".into()));
                }
                Url::parse(&format!("https://generativelanguage.googleapis.com/v1beta/models/{id}:streamGenerateContent?alt=sse")).map_err(|_| invalid_url())?
            }
            _ => unreachable!(),
        };
        let client = shared_client()?;
        Ok(Self {
            protocol,
            model: model.to_string(),
            endpoint,
            secret,
            client,
        })
    }

    fn request(&self, req: ChatRequest) -> RequestBuilder {
        let request = self
            .client
            .post(self.endpoint.clone())
            .header("accept", "text/event-stream");
        let max = req.max_tokens.unwrap_or(768);
        match self.protocol {
            Provider::OpenAi => {
                let mut messages = vec![json!({"role":"system", "content":req.system_prompt})];
                messages.extend(req.messages.iter().map(|msg| json!(msg)));
                let mut body = json!({"model": self.model, "messages": messages, "max_completion_tokens":max, "stream":true});
                if self.model == OPENAI_MODEL && self.endpoint.host_str() == Some("api.openai.com") {
                    body["reasoning_effort"] = json!("none");
                }
                request.bearer_auth(&self.secret).json(&body)
            }
            Provider::Anthropic => request.header("x-api-key", &self.secret)
                .header("anthropic-version", "2023-06-01")
                .json(&json!({"model": self.model, "system":req.system_prompt, "messages":req.messages, "max_tokens":max, "stream":true})),
            Provider::Gemini => {
                let contents: Vec<_> = req.messages.iter().map(|msg| {
                    let role = if msg.role == "assistant" { "model" } else { "user" };
                    json!({"role":role, "parts":[{"text":msg.content}]})
                }).collect();
                request.header("x-goog-api-key", &self.secret).json(&json!({
                    "systemInstruction":{"parts":[{"text":req.system_prompt}]},
                    "contents":contents, "generationConfig":{"maxOutputTokens":max}
                }))
            }
            _ => unreachable!(),
        }
    }
}

fn shared_client() -> Result<Client, AppError> {
    static CLIENT: OnceLock<Result<Client, AppError>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(12))
                .read_timeout(Duration::from_secs(45))
                .timeout(Duration::from_secs(120))
                .build()
                .map_err(|_| network("Could not initialize HTTPS transport."))
        })
        .clone()
}

const MAX_MODELS_BYTES: usize = 2 * 1024 * 1024;
const MAX_MODELS: usize = 500;

fn models_request(
    client: &Client,
    protocol: Provider,
    base_url: &str,
    secret: &str,
) -> Result<RequestBuilder, AppError> {
    Ok(match protocol {
        Provider::OpenAi => {
            let mut url = openai_endpoint(base_url)?;
            url.path_segments_mut()
                .map_err(|_| invalid_url())?
                .pop()
                .pop()
                .push("models");
            client.get(url).bearer_auth(secret)
        }
        Provider::Anthropic => client
            .get("https://api.anthropic.com/v1/models?limit=100")
            .header("x-api-key", secret)
            .header("anthropic-version", "2023-06-01"),
        Provider::Gemini => client
            .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200")
            .header("x-goog-api-key", secret),
        _ => {
            return Err(AppError::InvalidInput(
                "This account requires its login provider.".into(),
            ))
        }
    })
}

/// Model IDs the provider lists for this key, filtered to IDs the settings form accepts.
fn parse_models(protocol: Provider, body: &Value) -> Vec<String> {
    let mut ids: Vec<String> = match protocol {
        Provider::Gemini => body["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| {
                m["supportedGenerationMethods"]
                    .as_array()
                    .is_none_or(|methods| methods.iter().any(|x| x == "generateContent"))
            })
            .filter_map(|m| m["name"].as_str())
            .map(|name| name.strip_prefix("models/").unwrap_or(name).to_string())
            .collect(),
        _ => body["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["id"].as_str().map(str::to_string))
            .collect(),
    };
    ids.retain(|id| {
        !id.is_empty()
            && id.chars().count() <= 100
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/'))
    });
    ids.sort();
    ids.dedup();
    ids.truncate(MAX_MODELS);
    ids
}

/// Asks the provider which models this key can use.
pub async fn list_models(
    protocol: Provider,
    base_url: &str,
    secret: &str,
) -> Result<Vec<String>, AppError> {
    let client = shared_client()?;
    let mut response = models_request(&client, protocol, base_url, secret)?
        .header("accept", "application/json")
        .send()
        .await
        .map_err(transport_error)?;
    if !response.status().is_success() {
        return Err(status_error(response.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if body.len() + chunk.len() > MAX_MODELS_BYTES {
            return Err(network("The model list was too large."));
        }
        body.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&body)
        .map_err(|_| network("The provider returned an unexpected model list."))?;
    Ok(parse_models(protocol, &value))
}

fn network(message: &str) -> AppError {
    AppError::Network(message.into())
}

fn transport_error(err: reqwest::Error) -> AppError {
    if err.is_timeout() {
        network("The provider timed out. Retry when the connection is stable.")
    } else {
        network("Could not communicate with the provider. Check the connection and endpoint.")
    }
}

fn status_error(status: reqwest::StatusCode) -> AppError {
    let message = match status.as_u16() {
        401 | 403 => "Check the API key and the account's model access.",
        400 | 404 | 422 => "Check the model ID, endpoint and token limit.",
        429 => "The account quota or rate limit was reached.",
        500..=599 => "The provider is temporarily unavailable.",
        300..=399 => "Use the final API endpoint. Redirects are disabled.",
        _ => "The provider rejected the request.",
    };
    network(&format!("HTTP {}. {message}", status.as_u16()))
}

#[async_trait]
impl LlmProvider for HttpProvider {
    async fn stream(
        &self,
        request: ChatRequest,
        cancel: CancellationToken,
    ) -> Result<TokenStream, AppError> {
        let (tx, rx) = mpsc::channel(32);
        let request = self.request(request);
        let protocol = self.protocol;
        tokio::spawn(async move {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => (),
                _ = tx.closed() => (),
                result = read_response(request, protocol, &tx) => {
                    if let Err(error) = result {
                        tokio::select! { _ = cancel.cancelled() => (), _ = tx.send(Err(error)) => () }
                    }
                }
            }
        });
        Ok(rx)
    }
}

// Store raw bytes until the event boundary so a multibyte character can span network chunks.
#[derive(Default)]
struct SseReader {
    line: Vec<u8>,
    data: Vec<u8>,
    skip_lf: bool,
}

impl SseReader {
    fn push(&mut self, byte: u8) -> Result<Option<Vec<u8>>, AppError> {
        if std::mem::take(&mut self.skip_lf) && byte == b'\n' {
            return Ok(None);
        }
        if byte != b'\r' && byte != b'\n' {
            if self.line.len() + self.data.len() >= MAX_EVENT_BYTES {
                return Err(network("Streaming event exceeds the size limit."));
            }
            self.line.push(byte);
            return Ok(None);
        }
        self.skip_lf = byte == b'\r';
        if self.line.is_empty() {
            if self.data.is_empty() {
                return Ok(None);
            }
            self.data.pop(); // each data line includes a trailing LF
            return Ok(Some(std::mem::take(&mut self.data)));
        }
        if let Some(value) = self.line.strip_prefix(b"data:") {
            self.data
                .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
            self.data.push(b'\n');
        }
        self.line.clear();
        Ok(None)
    }
}

#[derive(Default)]
struct Delta {
    text: String,
    done: bool,
}

fn decode(protocol: Provider, bytes: &[u8]) -> Result<Delta, AppError> {
    if matches!(protocol, Provider::OpenAi) && bytes.trim_ascii() == b"[DONE]" {
        return Ok(Delta {
            done: true,
            ..Default::default()
        });
    }
    let event: Value = serde_json::from_slice(bytes)
        .map_err(|_| network("Invalid JSON in the provider stream."))?;
    if event.get("error").is_some() || event["type"] == "error" {
        return Err(network(
            "The provider reported an error during generation. Retry or check account limits.",
        ));
    }
    let mut delta = Delta::default();
    match protocol {
        Provider::OpenAi => {
            let item = &event["choices"][0];
            if matches!(
                item["finish_reason"].as_str(),
                Some("content_filter" | "length" | "tool_calls" | "function_call")
            ) {
                return Err(network("The provider filtered or truncated the answer."));
            }
            delta.text = item["delta"]["content"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
        }
        Provider::Anthropic => {
            if matches!(
                event["delta"]["stop_reason"].as_str(),
                Some("max_tokens" | "refusal" | "model_context_window_exceeded")
            ) {
                return Err(network("The provider filtered or truncated the answer."));
            }
            if event["type"] == "content_block_delta" && event["delta"]["type"] == "text_delta" {
                delta.text = event["delta"]["text"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
            }
            delta.done = event["type"] == "message_stop";
        }
        Provider::Gemini => {
            if event["promptFeedback"]["blockReason"].is_string() {
                return Err(network("Gemini blocked the request."));
            }
            let candidate = &event["candidates"][0];
            if let Some(parts) = candidate["content"]["parts"].as_array() {
                for part in parts {
                    if part["thought"] != true {
                        if let Some(text) = part["text"].as_str() {
                            delta.text.push_str(text);
                        }
                    }
                }
            }
            if let Some(reason) = candidate["finishReason"].as_str() {
                if reason != "STOP" {
                    return Err(network("Gemini filtered or truncated the answer."));
                }
                delta.done = true;
            }
        }
        _ => unreachable!(),
    }
    Ok(delta)
}

async fn read_response(
    request: RequestBuilder,
    protocol: Provider,
    tx: &mpsc::Sender<Result<String, AppError>>,
) -> Result<(), AppError> {
    let mut response = request.send().await.map_err(transport_error)?;
    if !response.status().is_success() {
        return Err(status_error(response.status()));
    }
    let mut decoder = SseReader::default();
    let mut has_text = false;
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        for byte in chunk {
            if let Some(data) = decoder.push(byte)? {
                let delta = decode(protocol, &data)?;
                if !delta.text.is_empty() {
                    has_text |= !delta.text.trim().is_empty();
                    if tx.send(Ok(delta.text)).await.is_err() {
                        return Ok(());
                    }
                }
                if delta.done {
                    return if has_text {
                        Ok(())
                    } else {
                        Err(network("The provider finished without answering."))
                    };
                }
            }
        }
    }
    Err(network(
        "The provider disconnected before completing the answer.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::ChatMessage;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;
    use tokio::sync::oneshot;

    fn question() -> ChatRequest {
        ChatRequest {
            system_prompt: "Use only the supplied profile.".into(),
            messages: vec![ChatMessage {
                role: "user".into(),
                content: "How did you improve quality?".into(),
            }],
            max_tokens: Some(300),
        }
    }

    fn local_provider(protocol: Provider, address: std::net::SocketAddr) -> HttpProvider {
        let mut provider = HttpProvider::new(protocol, "", "", "example-key".into()).unwrap();
        provider.endpoint.set_scheme("http").unwrap();
        provider.endpoint.set_ip_host(address.ip()).unwrap();
        provider.endpoint.set_port(Some(address.port())).unwrap();
        provider
    }

    // Hold the terminal event until the client receives the first token to catch accidental buffering.
    async fn exercise_provider(protocol: Provider, opening: &'static str, terminal: &'static str) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let provider = local_provider(protocol, listener.local_addr().unwrap());
        let (release, wait) = oneshot::channel();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                headers.push_str(&line);
            }
            let length: usize = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            let mut body = vec![0; length];
            reader.read_exact(&mut body).await.unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            assert!(body.to_string().contains("How did you improve quality?"));
            assert!(body.to_string().contains("Use only the supplied profile."));
            match protocol {
                Provider::OpenAi => {
                    assert!(headers.starts_with("POST /v1/chat/completions HTTP/1.1"));
                    assert!(headers.contains("authorization: Bearer example-key"));
                    assert_eq!(body["max_completion_tokens"], 300);
                }
                Provider::Anthropic => {
                    assert!(headers.starts_with("POST /v1/messages HTTP/1.1"));
                    assert!(headers.contains("x-api-key: example-key"));
                    assert_eq!(body["messages"][0]["role"], "user");
                    assert_eq!(body["max_tokens"], 300);
                }
                Provider::Gemini => {
                    assert!(headers.starts_with(&format!(
                        "POST /v1beta/models/{GEMINI_MODEL}:streamGenerateContent?alt=sse HTTP/1.1"
                    )));
                    assert!(headers.contains("x-goog-api-key: example-key"));
                    assert_eq!(body["generationConfig"]["maxOutputTokens"], 300);
                }
                _ => unreachable!(),
            }
            let socket = reader.get_mut();
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").await.unwrap();
            for buf in opening.as_bytes().chunks(3) {
                socket.write_all(buf).await.unwrap();
            }
            wait.await.unwrap();
            socket.write_all(terminal.as_bytes()).await.unwrap();
        });
        let mut stream = provider
            .stream(question(), CancellationToken::new())
            .await
            .unwrap();
        let next = tokio::time::timeout(Duration::from_secs(3), stream.recv())
            .await
            .unwrap();
        assert_eq!(next.unwrap().unwrap(), "café");
        release.send(()).unwrap();
        while let Some(item) = stream.recv().await {
            assert_eq!(item.unwrap(), "!");
        }
        server.await.unwrap();
    }

    #[tokio::test]
    async fn streams_three_wire_protocols_before_response_completion() {
        exercise_provider(
            Provider::OpenAi,
            "data: {\"choices\":[{\"delta\":{\"content\":\"café\"}}]}\r\n\r\n",
            "data: [DONE]\r\n\r\n",
        )
        .await;
        exercise_provider(Provider::Anthropic,
            ":ping\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\ndata: \"delta\":{\"type\":\"text_delta\",\"text\":\"café\"}}\n\n",
            "data: {\"type\":\"message_stop\"}\n\n").await;
        exercise_provider(Provider::Gemini,
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"private\"},{\"text\":\"café\"}]}}]}\n\n",
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"!\"}]},\"finishReason\":\"STOP\"}]}\n\n").await;
    }

    #[tokio::test]
    async fn cancellation_closes_a_pending_response() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let provider = local_provider(Provider::OpenAi, listener.local_addr().unwrap());
        let cancel = CancellationToken::new();
        let mut stream = provider.stream(question(), cancel.clone()).await.unwrap();
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut first = [0; 1];
        socket.read_exact(&mut first).await.unwrap();
        cancel.cancel();
        assert!(tokio::time::timeout(Duration::from_secs(2), stream.recv())
            .await
            .unwrap()
            .is_none());
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut rest))
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn rejects_early_eof_and_does_not_echo_server_errors_or_keys() {
        for (response, expected) in [
            ("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n", "disconnected"),
            ("HTTP/1.1 401 Unauthorized\r\nContent-Length: 11\r\n\r\nexample-key", "HTTP 401"),
            ("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\ndata: {\"error\":{\"message\":\"example-key\"}}\n\n", "during generation"),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let provider = local_provider(Provider::OpenAi, listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut header = [0;4096];
                let _read = socket.read(&mut header).await.unwrap();
                socket.write_all(response.as_bytes()).await.unwrap();
                socket.shutdown().await.unwrap();
            });
            let mut stream = provider.stream(question(), CancellationToken::new()).await.unwrap();
            let mut errors = Vec::new();
            while let Some(item) = stream.recv().await {
                if let Err(error) = item { errors.push(error.to_string()); }
            }
            assert_eq!(errors.len(), 1);
            assert!(errors[0].contains(expected), "{}",errors[0]);
            assert!(!errors[0].contains("example-key"));
            server.await.unwrap();
        }
    }

    #[test]
    fn validates_credential_destination_and_preserves_base_path() {
        for invalid in [
            "http://example.org",
            "https://someone:password@example.org",
            "https://example.org?token=x",
            "file:///tmp/socket",
            "https://example.org/#private",
        ] {
            assert!(openai_endpoint(invalid).is_err());
        }
        let url = openai_endpoint("http://[::1]:8000/my-api/v1/").unwrap();
        assert_eq!(url.path(), "/my-api/v1/chat/completions");
    }

    #[test]
    fn parses_model_lists_for_each_protocol() {
        let openai = json!({"data":[{"id":"deepseek-chat"},{"id":"a b"},{"id":"deepseek-chat"},{"id":"deepseek-reasoner"}]});
        assert_eq!(
            parse_models(Provider::OpenAi, &openai),
            ["deepseek-chat", "deepseek-reasoner"]
        );
        let gemini = json!({"models":[
            {"name":"models/gemini-x","supportedGenerationMethods":["generateContent"]},
            {"name":"models/embed","supportedGenerationMethods":["embedContent"]}
        ]});
        assert_eq!(parse_models(Provider::Gemini, &gemini), ["gemini-x"]);
    }

    #[test]
    fn models_url_replaces_chat_completions_path() {
        let client = Client::new();
        let request = models_request(&client, Provider::OpenAi, "https://router.example/v1/", "k")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(request.url().as_str(), "https://router.example/v1/models");
        assert!(models_request(&client, Provider::OpenAi, "http://example.org", "k").is_err());
    }
}
