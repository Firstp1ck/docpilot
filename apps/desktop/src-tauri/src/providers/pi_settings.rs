//! Reads the models a user configured for Pi, so DocPilot offers the same choices as Pi's own
//! model cycling.
//!
//! DocPilot starts Pi in an empty job directory, so only the agent directory's `settings.json`
//! applies; project settings never reach a DocPilot run.

use crate::error::{Error, Result};
use serde::Serialize;
use serde_json::Value;
use std::{
    ffi::OsString,
    io::Read,
    path::{Path, PathBuf},
};

/// Settings files are small; anything larger is not a Pi settings file worth parsing.
const MAX_SETTINGS_BYTES: u64 = 1024 * 1024;
const THINKING_LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiModels {
    /// `enabledModels` entries that name one model, in the user's order without duplicates.
    pub models: Vec<String>,
    /// The model Pi starts with when DocPilot passes no `--model`.
    pub default_model: Option<String>,
}

/// Pi's agent directory: `PI_CODING_AGENT_DIR` when set, otherwise `<home>/.pi/agent`.
pub fn agent_dir(override_dir: Option<OsString>, home: Option<&Path>) -> Option<PathBuf> {
    match override_dir.filter(|dir| !dir.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir)),
        None => home.map(|home| home.join(".pi").join("agent")),
    }
}

/// The agent directory Pi itself uses for the current user.
pub fn user_agent_dir() -> Option<PathBuf> {
    let home =
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    agent_dir(std::env::var_os("PI_CODING_AGENT_DIR"), home.as_deref())
}

/// The `contextWindow` that `<agent_dir>/models.json` declares for `model`.
///
/// `model` must be `provider/id`, the form DocPilot passes to `--model`; Pi can serve one bare ID
/// from several providers with different limits. Only user-defined models appear in
/// `models.json`, so Pi's built-in catalogue models stay unknown. A missing, oversized or
/// malformed file yields `None` rather than an error, because the window only sizes compaction.
pub fn context_window(agent_dir: &Path, model: &str) -> Option<u64> {
    let (provider, id) = model.split_once('/')?;
    let file = std::fs::File::open(agent_dir.join("models.json")).ok()?;
    let mut bytes = vec![];
    file.take(MAX_SETTINGS_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_SETTINGS_BYTES {
        return None;
    }
    let config: Value = serde_json::from_slice(&bytes).ok()?;
    config["providers"][provider]["models"]
        .as_array()?
        .iter()
        .find(|entry| entry["id"] == id)?["contextWindow"]
        .as_u64()
}

/// Reads `<agent_dir>/settings.json`. A missing file means Pi uses its defaults and yields no
/// configured models.
pub fn read(agent_dir: &Path) -> Result<PiModels> {
    let path = agent_dir.join("settings.json");
    let file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(PiModels::default());
        }
        Err(error) => {
            return Err(Error::new(
                "pi_settings",
                format!("Cannot read Pi settings at {}: {error}", path.display()),
            ));
        }
    };
    let mut bytes = vec![];
    file.take(MAX_SETTINGS_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| {
            Error::new(
                "pi_settings",
                format!("Cannot read Pi settings at {}: {error}", path.display()),
            )
        })?;
    if bytes.len() as u64 > MAX_SETTINGS_BYTES {
        return Err(Error::new(
            "pi_settings",
            format!("Pi settings at {} exceed 1 MiB", path.display()),
        ));
    }
    let settings: Value = serde_json::from_slice(&bytes).map_err(|_| {
        Error::new(
            "pi_settings",
            format!("Pi settings at {} are not valid JSON", path.display()),
        )
    })?;
    Ok(parse(&settings))
}

/// Extracts the configured models from parsed Pi settings.
///
/// `enabledModels` uses the `--models` pattern format. Entries without glob characters name one
/// model, which `--model` accepts as given, so they are offered directly. A trailing
/// `:<thinking>` pin is dropped because DocPilot sets thinking effort separately. Glob entries
/// such as `anthropic/*` cover several models and cannot be a single choice.
///
/// The default follows Pi's `findInitialModel` (1.8.0): with `enabledModels` set, Pi starts with
/// the first scoped model and ignores `defaultProvider`/`defaultModel`. A leading glob entry
/// leaves the default unknown, because which model it matches first depends on Pi's catalogue.
pub fn parse(settings: &Value) -> PiModels {
    let mut models: Vec<String> = vec![];
    // Outer `Some` once a scope entry exists; inner value is that entry's model when it names one.
    let mut first_scoped: Option<Option<String>> = None;
    for entry in settings["enabledModels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let model = match entry.rsplit_once(':') {
            Some((model, level)) if THINKING_LEVELS.contains(&level) => model,
            _ => entry,
        };
        let single = !model.is_empty()
            && !model.contains(['*', '?', '[', ']', '{', '}', '!'])
            && model.len() <= 128
            && !model.chars().any(char::is_control);
        first_scoped.get_or_insert_with(|| single.then(|| model.to_owned()));
        if single && !models.iter().any(|known| known == model) {
            models.push(model.to_owned());
        }
    }
    if let Some(first) = first_scoped {
        return PiModels {
            models,
            default_model: first,
        };
    }
    let default_model = match (
        settings["defaultProvider"]
            .as_str()
            .filter(|p| !p.is_empty()),
        settings["defaultModel"].as_str().filter(|m| !m.is_empty()),
    ) {
        (Some(provider), Some(model)) => Some(format!("{provider}/{model}")),
        (None, Some(model)) => Some(model.to_owned()),
        _ => None,
    };
    PiModels {
        models,
        default_model,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn offers_single_model_entries_in_order_and_skips_globs() {
        let settings = json!({
            "defaultProvider": "openai-codex",
            "defaultModel": "gpt-6.1-sol",
            "enabledModels": [
                "openai/gpt-6-astra",
                "anthropic/claude-opus-5-5:high",
                "openrouter/~moonshotai/kimi-latest",
                "anthropic/*",
                "sonnet",
                "openai/gpt-6-astra",
                " ",
                42
            ]
        });
        assert_eq!(
            parse(&settings),
            PiModels {
                models: vec![
                    "openai/gpt-6-astra".into(),
                    "anthropic/claude-opus-5-5".into(),
                    "openrouter/~moonshotai/kimi-latest".into(),
                    "sonnet".into(),
                ],
                default_model: Some("openai/gpt-6-astra".into()),
            }
        );
    }

    #[test]
    fn default_follows_pi_startup_order() {
        let saved = json!({"defaultProvider": "openai-codex", "defaultModel": "gpt-6.1-sol"});
        assert_eq!(
            parse(&saved).default_model.as_deref(),
            Some("openai-codex/gpt-6.1-sol")
        );
        let mut scoped = saved.clone();
        scoped["enabledModels"] = json!(["anthropic/claude-opus-5-5:high", "openai/gpt-6-astra"]);
        assert_eq!(
            parse(&scoped).default_model.as_deref(),
            Some("anthropic/claude-opus-5-5")
        );
        scoped["enabledModels"] = json!(["anthropic/*", "openai/gpt-6-astra"]);
        assert_eq!(parse(&scoped).default_model, None);
        scoped["enabledModels"] = json!([]);
        assert_eq!(
            parse(&scoped).default_model.as_deref(),
            Some("openai-codex/gpt-6.1-sol")
        );
    }

    #[test]
    fn missing_settings_mean_no_configured_models_and_bad_json_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()).unwrap(), PiModels::default());
        std::fs::write(dir.path().join("settings.json"), "{ not json").unwrap();
        let error = read(dir.path()).unwrap_err();
        assert_eq!(error.code, "pi_settings");
        assert!(error.message.contains("not valid JSON"));
        std::fs::write(
            dir.path().join("settings.json"),
            r#"{"defaultModel":"gpt-6.1-sol","enabledModels":["lmstudio/qwen4-35b-a3b"]}"#,
        )
        .unwrap();
        assert_eq!(
            read(dir.path()).unwrap(),
            PiModels {
                models: vec!["lmstudio/qwen4-35b-a3b".into()],
                default_model: Some("lmstudio/qwen4-35b-a3b".into()),
            }
        );
    }

    #[test]
    fn context_window_comes_from_the_matching_provider_entry_in_models_json() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(context_window(dir.path(), "lmstudio/qwen4-35b-a3b"), None);
        std::fs::write(
            dir.path().join("models.json"),
            r#"{"providers":{
                "lmstudio":{"models":[{"id":"qwen4-35b-a3b","contextWindow":128000}]},
                "gateway":{"models":[{"id":"qwen4-35b-a3b","contextWindow":32000}]},
                "openrouter":{"models":[{"id":"~moonshotai/kimi-latest","contextWindow":262144}]}
            }}"#,
        )
        .unwrap();
        assert_eq!(
            context_window(dir.path(), "lmstudio/qwen4-35b-a3b"),
            Some(128000)
        );
        assert_eq!(
            context_window(dir.path(), "gateway/qwen4-35b-a3b"),
            Some(32000)
        );
        assert_eq!(
            context_window(dir.path(), "openrouter/~moonshotai/kimi-latest"),
            Some(262144)
        );
        assert_eq!(context_window(dir.path(), "qwen4-35b-a3b"), None);
        assert_eq!(context_window(dir.path(), "lmstudio/missing"), None);
        std::fs::write(dir.path().join("models.json"), "{ not json").unwrap();
        assert_eq!(context_window(dir.path(), "lmstudio/qwen4-35b-a3b"), None);
    }

    #[test]
    fn agent_dir_prefers_the_override_pi_also_reads() {
        let home = Path::new("/home/user");
        assert_eq!(
            agent_dir(Some("/srv/pi".into()), Some(home)),
            Some(PathBuf::from("/srv/pi"))
        );
        assert_eq!(
            agent_dir(Some("".into()), Some(home)),
            Some(home.join(".pi").join("agent"))
        );
        assert_eq!(agent_dir(None, None), None);
    }
}
