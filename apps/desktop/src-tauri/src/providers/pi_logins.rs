//! Checks which Pi logins DocPilot can use right now.
//!
//! Pi signs in per model provider, so one account-wide status cannot describe it. Pi lists the
//! providers it has credentials for in `--list-models`, and `pi auth check` reports whether each
//! credential works, refreshing OAuth tokens the way a real request would. Both run through the
//! same isolated runner as requests, so environment-only keys that DocPilot never passes to Pi
//! are not counted. `--credentials` is never passed, so no secret reaches DocPilot.

use super::runner;
use serde::Serialize;
use serde_json::Value;
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

const MAX_PROVIDERS: usize = 32;
const COMMAND_DEADLINE: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LoginState {
    /// `pi auth check` printed `ready`.
    Ready,
    /// No usable credential, or the check could not run.
    NotReady,
    /// A stored credential exists but is rejected, such as an OAuth refresh that failed.
    Invalid,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiLogin {
    pub provider: String,
    pub state: LoginState,
    /// `oauth` or `api_key` when Pi reports it.
    pub auth_type: Option<String>,
    /// Pi's machine-readable reason, such as `invalid_state`, or `check_failed`.
    pub reason: Option<String>,
}

fn is_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Provider names from `pi --list-models` output, in Pi's order without duplicates.
///
/// Returns an empty list when Pi says no models are available and `None` for output in any
/// other shape, so an unrecognised format is never reported as "no logins".
pub fn parse_providers(output: &str) -> Option<Vec<String>> {
    let mut lines = output.lines().filter(|line| !line.trim().is_empty());
    let header = lines.next()?;
    if header.split_whitespace().next() != Some("provider") {
        return output.contains("No models available").then(Vec::new);
    }
    let mut providers: Vec<String> = vec![];
    for name in lines.filter_map(|line| line.split_whitespace().next()) {
        if is_name(name) && !providers.iter().any(|known| known == name) {
            providers.push(name.to_owned());
        }
    }
    Some(providers)
}

/// Reads one `pi auth check --json` result. Only the documented fields are kept, and the
/// result must name the provider that was asked about.
pub fn parse_check(provider: &str, output: &str) -> Option<PiLogin> {
    let value: Value = serde_json::from_str(output.trim()).ok()?;
    if value["provider"].as_str() != Some(provider) {
        return None;
    }
    let state = match value["status"].as_str()? {
        "ready" => LoginState::Ready,
        "not_ready" => LoginState::NotReady,
        "invalid" => LoginState::Invalid,
        _ => return None,
    };
    let field = |key: &str| {
        value[key]
            .as_str()
            .filter(|v| is_name(v))
            .map(str::to_owned)
    };
    Some(PiLogin {
        provider: provider.to_owned(),
        state,
        auth_type: field("authType"),
        reason: field("reason"),
    })
}

/// Lists Pi's logins with their current state. `None` means the login list itself could not be
/// read; a provider whose check fails is reported as not ready with reason `check_failed`.
pub async fn check(executable: &Path, jobs: &Path) -> Option<Vec<PiLogin>> {
    let args = ["--offline", "--no-extensions", "--list-models"].map(String::from);
    let listed = runner::run(
        executable,
        &args,
        vec![],
        jobs,
        COMMAND_DEADLINE,
        CancellationToken::new(),
    )
    .await
    .ok()
    .filter(|out| out.success)?;
    let providers = parse_providers(&listed.stdout)?;
    let mut checks = tokio::task::JoinSet::new();
    for (index, provider) in providers.into_iter().take(MAX_PROVIDERS).enumerate() {
        let executable = executable.to_path_buf();
        let jobs = jobs.to_path_buf();
        checks.spawn(async move {
            let args =
                ["auth", "check", "--provider", provider.as_str(), "--json"].map(String::from);
            // `auth check` exits 1 or 2 for not ready or invalid, with the JSON still on stdout.
            let login = runner::run(
                &executable,
                &args,
                vec![],
                &jobs,
                COMMAND_DEADLINE,
                CancellationToken::new(),
            )
            .await
            .ok()
            .and_then(|out| parse_check(&provider, &out.stdout))
            .unwrap_or_else(|| PiLogin {
                provider,
                state: LoginState::NotReady,
                auth_type: None,
                reason: Some("check_failed".into()),
            });
            (index, login)
        });
    }
    let mut logins = checks.join_all().await.into_iter().collect::<Vec<_>>();
    logins.sort_by_key(|(index, _)| *index);
    Some(logins.into_iter().map(|(_, login)| login).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn providers_come_from_the_model_table_and_no_models_means_no_logins() {
        let table = "provider   model        context\n\
                     anthropic  claude-a     1M\n\
                     anthropic  claude-b     1M\n\
                     openai     gpt-x        400K\n\
                     bad;name   model        1K\n";
        assert_eq!(
            parse_providers(table),
            Some(vec!["anthropic".into(), "openai".into()])
        );
        assert_eq!(
            parse_providers("No models available. Use /login to log into a provider.\n"),
            Some(vec![])
        );
        assert_eq!(parse_providers("unexpected output\n"), None);
        assert_eq!(parse_providers(""), None);
    }

    #[test]
    fn auth_check_results_keep_only_documented_fields_for_the_asked_provider() {
        assert_eq!(
            parse_check(
                "openai",
                r#"{"status":"invalid","provider":"openai","reason":"invalid_state"}"#
            ),
            Some(PiLogin {
                provider: "openai".into(),
                state: LoginState::Invalid,
                auth_type: None,
                reason: Some("invalid_state".into()),
            })
        );
        assert_eq!(
            parse_check(
                "anthropic",
                r#"{"status":"ready","provider":"anthropic","authType":"oauth","credential":"sk-secret"}"#
            ),
            Some(PiLogin {
                provider: "anthropic".into(),
                state: LoginState::Ready,
                auth_type: Some("oauth".into()),
                reason: None,
            })
        );
        assert_eq!(
            parse_check("anthropic", r#"{"status":"ready","provider":"openai"}"#),
            None
        );
        assert_eq!(
            parse_check("anthropic", r#"{"status":"maybe","provider":"anthropic"}"#),
            None
        );
        assert_eq!(parse_check("anthropic", "ready"), None);
    }
}
