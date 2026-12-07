use super::Provider;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: usize,
    pub output_tokens: usize,
    pub context_window: Option<usize>,
}
impl Usage {
    pub fn total(&self) -> usize {
        self.input_tokens.saturating_add(self.output_tokens)
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextStatus {
    pub used_tokens: usize,
    pub context_window: Option<usize>,
    pub estimated: bool,
    pub model: String,
    pub entries: usize,
    pub compactions: usize,
    pub last_usage: Option<Usage>,
}

fn valid_window(value: Option<u64>) -> Option<usize> {
    value
        .filter(|v| (32_768..=16_000_000).contains(v))
        .map(|v| v as usize)
}
fn catalog_at(path: &Path, model: Option<&str>) -> Option<(String, usize)> {
    // Only the public model catalog is read, never credentials or session files.
    let file = std::fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > 16 * 1024 * 1024 {
        return None;
    }
    let catalog: Value = serde_json::from_reader(file).ok()?;
    let models = catalog["models"].as_array()?;
    let entry = match model {
        Some(model) => models.iter().find(|entry| entry["slug"] == model),
        // Codex orders visible picker models by priority when choosing its default.
        // https://github.com/openai/codex/blob/main/codex-rs/models-manager/src/manager.rs
        None => models
            .iter()
            .filter(|entry| entry["visibility"] == "list" && entry["priority"].as_i64().is_some())
            .min_by_key(|entry| entry["priority"].as_i64()),
    }?;
    Some((
        entry["slug"].as_str()?.into(),
        valid_window(
            entry["max_context_window"]
                .as_u64()
                .or_else(|| entry["context_window"].as_u64()),
        )?,
    ))
}
pub fn resolve(provider: Provider, model: Option<&str>) -> (String, Option<usize>) {
    let model = model.filter(|m| !m.is_empty());
    if provider == Provider::Codex {
        // DocPilot's private Codex home has its own catalog too, but the user's is the one their
        // `codex` runs keep current.
        if let Some((id, window)) = super::codex_home::user_home()
            .and_then(|h| catalog_at(&h.join("models_cache.json"), model))
        {
            return (id, Some(window));
        }
    }
    let Some(model) = model else {
        let window = (provider == Provider::Pi)
            .then(|| pi_window(None))
            .flatten();
        return ("Provider default".into(), window);
    };
    let id = model;
    // CLI limits, checked 2026-12-06. Live catalog/response metadata takes precedence.
    // Sources: code.claude.com/docs/en/model-config and antigravity.google/docs/models.
    let window = match provider {
        Provider::Claude => match id {
            "sonnet" | "opus" | "haiku" | "fable" | "sonnet[1m]" | "opus[1m]"
            | "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5" | "claude-fable-5-2"
            | "claude-fable-5-1" => Some(1_000_000),
            "claude-opus-4-6[1m]" | "claude-sonnet-4-6[1m]" => Some(1_000_000),
            "claude-opus-4-6" | "claude-sonnet-4-6" => Some(1_000_000),
            _ => None,
        },
        Provider::Codex => match id {
            "gpt-6.2-sol" | "gpt-6.2-astra" | "gpt-6.1-sol" | "gpt-6.1-terra" | "gpt-6-astra"
            | "gpt-6-luna" => Some(872_000),
            _ => None,
        },
        Provider::Agy => match id {
            "gemini-4-neon" | "gemini-4-carbon" | "gemini-4-hydrogen" => Some(512_000),
            _ => None,
        },
        // Pi's JSON events carry no window, but the user's models.json declares one per
        // provider/model pair. Built-in Pi models stay unknown rather than guessed.
        Provider::Pi => pi_window(Some(id)),
    };
    let id =
        if provider == Provider::Claude && matches!(id, "claude-opus-4-6" | "claude-sonnet-4-6") {
            format!("{id}[1m]")
        } else {
            id.into()
        };
    (id, window)
}

/// The window Pi's own config declares for `model`, or for Pi's default model when `None`.
fn pi_window(model: Option<&str>) -> Option<usize> {
    let dir = super::pi_settings::user_agent_dir()?;
    let model = match model {
        Some(model) => model.to_owned(),
        None => super::pi_settings::read(&dir).ok()?.default_model?,
    };
    valid_window(super::pi_settings::context_window(&dir, &model))
}

/// Normalize only recognized final CLI events. Codex cached input is already included.
pub fn usage(provider: Provider, stdout: &str) -> Option<Usage> {
    let events: Vec<Value> = if provider == Provider::Claude {
        vec![serde_json::from_str(stdout).ok()?]
    } else {
        stdout
            .lines()
            .filter_map(|s| serde_json::from_str(s).ok())
            .collect()
    };
    if provider == Provider::Pi {
        return events.iter().rev().find_map(pi_usage);
    }
    events.iter().rev().find_map(|event| {
        let final_event = match provider {
            Provider::Claude => event["type"] == "result",
            Provider::Codex => event["type"] == "turn.completed",
            Provider::Agy => event["event"] == "result" || event["type"] == "result",
            Provider::Pi => false,
        };
        if !final_event {
            return None;
        }
        let u = event
            .get("usage")
            .or_else(|| event["result"].get("usage"))?;
        let count = |key: &str| {
            u[key]
                .as_u64()
                .filter(|n| *n <= 32_000_000)
                .map(|n| n as usize)
        };
        let input = count("input_tokens").or_else(|| count("inputTokens"))?;
        let output = count("output_tokens").or_else(|| count("outputTokens"))?;
        let cached = if provider == Provider::Claude {
            count("cache_read_input_tokens").unwrap_or(0)
                + count("cache_creation_input_tokens").unwrap_or(0)
        } else {
            0
        };
        let window = event["modelUsage"]
            .as_object()
            .filter(|m| m.len() == 1)
            .and_then(|m| m.values().next())
            .and_then(|v| valid_window(v["contextWindow"].as_u64()))
            .or_else(|| {
                valid_window(
                    u["context_window"]
                        .as_u64()
                        .or_else(|| u["contextWindow"].as_u64()),
                )
            });
        Some(Usage {
            input_tokens: input + cached,
            output_tokens: output,
            context_window: window,
        })
    })
}

/// Reads usage from Pi's final assistant `message_end`, whose input count excludes cache tokens.
fn pi_usage(event: &Value) -> Option<Usage> {
    if event["type"] != "message_end" || event["message"]["role"] != "assistant" {
        return None;
    }
    let u = &event["message"]["usage"];
    let count = |key: &str| {
        u[key]
            .as_u64()
            .filter(|n| *n <= 32_000_000)
            .map(|n| n as usize)
    };
    Some(Usage {
        input_tokens: count("input")?
            + count("cacheRead").unwrap_or(0)
            + count("cacheWrite").unwrap_or(0),
        output_tokens: count("output")?,
        context_window: None,
    })
}

/// Pi's final assistant message, which carries its stop reason and error text.
fn pi_assistant(event: &Value) -> Option<&Value> {
    (event["type"] == "message_end" && event["message"]["role"] == "assistant")
        .then(|| &event["message"])
}

pub fn overflow(stdout: &str) -> bool {
    let events: Vec<Value> = serde_json::from_str(stdout)
        .map(|event| vec![event])
        .unwrap_or_else(|_| {
            stdout
                .lines()
                .filter_map(|line| serde_json::from_str(line).ok())
                .collect()
        });
    events.iter().any(|e| {
        if let Some(message) = pi_assistant(e) {
            return message["stopReason"] == "error"
                && super::runner::classify(message["errorMessage"].as_str().unwrap_or_default())
                    == "context_overflow";
        }
        let failed = e["is_error"] == true
            || matches!(e["type"].as_str(), Some("error" | "turn.failed"))
            || e["result"]["status"]
                .as_str()
                .is_some_and(|s| s != "SUCCESS");
        failed && super::runner::classify(&e.to_string()) == "context_overflow"
    })
}
pub fn truncated(stdout: &str) -> bool {
    let events: Vec<Value> = serde_json::from_str(stdout)
        .map(|event| vec![event])
        .unwrap_or_else(|_| {
            stdout
                .lines()
                .filter_map(|line| serde_json::from_str(line).ok())
                .collect()
        });
    events.iter().any(|e| {
        if let Some(message) = pi_assistant(e) {
            return message["stopReason"] == "length";
        }
        [
            e.get("stop_reason"),
            e.get("stopReason"),
            e.get("finish_reason"),
            e["result"].get("finishReason"),
        ]
        .into_iter()
        .flatten()
        .any(|v| matches!(v.as_str(), Some("length" | "max_tokens" | "MAX_TOKENS")))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_does_not_double_count_cached_codex_tokens() {
        let u = usage(Provider::Codex, r#"{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":80,"output_tokens":9}}"#).unwrap();
        assert_eq!(u.total(), 109);
        let u = usage(Provider::Claude, r#"{"type":"result","usage":{"input_tokens":100,"cache_read_input_tokens":80,"cache_creation_input_tokens":5,"output_tokens":9},"modelUsage":{"sonnet":{"contextWindow":1000000}}}"#).unwrap();
        assert_eq!(u.total(), 194);
        assert_eq!(u.context_window, Some(1_000_000));
    }
    #[test]
    fn pi_usage_counts_cache_tokens_and_reads_only_the_final_answer() {
        let stream = [
            r#"{"type":"message_end","message":{"role":"user","content":"prompt is too long"}}"#,
            r#"{"type":"message_end","message":{"role":"assistant","content":[],"usage":{"input":4,"output":9,"cacheRead":100,"cacheWrite":15}, "stopReason":"stop"}}"#,
            r#"{"type":"agent_settled","aborted":false}"#,
        ]
        .join("\n");
        let u = usage(Provider::Pi, &stream).unwrap();
        assert_eq!(
            (u.input_tokens, u.output_tokens, u.context_window),
            (119, 9, None)
        );
        assert!(
            !overflow(&stream),
            "echoed user text is not a provider failure"
        );
        assert!(!truncated(&stream));
        let failed = r#"{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"prompt is too long"}}"#;
        assert!(overflow(failed));
        let cut = r#"{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"length"}}"#;
        assert!(truncated(cut));
        assert_eq!(
            resolve(Provider::Pi, Some("anthropic/claude-opus-5-5")).1,
            None
        );
    }
    #[test]
    fn maximum_catalog_window_wins_and_unknown_is_explicit() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("models_cache.json");
        std::fs::write(
            &path,
            r#"{"models":[{"slug":"custom","context_window":272000,"max_context_window":872000}]}"#,
        )
        .unwrap();
        assert_eq!(
            catalog_at(&path, Some("custom")),
            Some(("custom".into(), 872000))
        );
        assert_eq!(resolve(Provider::Claude, Some("custom")).1, None);
    }

    #[test]
    fn catalog_default_uses_visible_model_priority_instead_of_a_fixed_slug() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("models_cache.json");
        std::fs::write(
            &path,
            r#"{"models":[
                {"slug":"gpt-6.2-sol","visibility":"list","priority":5,"context_window":500000},
                {"slug":"hidden","visibility":"hide","priority":0,"context_window":32768},
                {"slug":"catalog-default","visibility":"list","priority":1,"context_window":65536,"max_context_window":131072}
            ]}"#,
        )
        .unwrap();
        assert_eq!(
            catalog_at(&path, None),
            Some(("catalog-default".into(), 131072))
        );
        assert_eq!(
            catalog_at(&path, Some("hidden")),
            Some(("hidden".into(), 32768))
        );
        assert_eq!(catalog_at(&path, Some("missing")), None);
        std::fs::write(
            &path,
            r#"{"models":[{"slug":"custom","context_window":65536}]}"#,
        )
        .unwrap();
        assert_eq!(catalog_at(&path, None), None);
    }
}
