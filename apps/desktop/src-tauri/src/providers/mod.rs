pub mod cache;
pub mod codex_home;
pub mod context;
pub mod install;
pub mod pi_logins;
pub mod pi_settings;
pub mod runner;
use crate::{
    error::{Error, Result},
    storage::private_dir,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    ffi::OsString,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum ThinkingEffort {
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}
impl ThinkingEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Codex,
    Agy,
    Pi,
}
impl Provider {
    pub const ALL: [Self; 4] = [Self::Claude, Self::Codex, Self::Agy, Self::Pi];
    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
            Self::Pi => "pi",
        }
    }
    pub fn auth_command(self) -> &'static str {
        match self {
            Self::Claude => "claude auth login",
            Self::Codex => "codex login",
            Self::Agy => "agy",
            // Pi signs in per model provider, so the interactive session's /login is the entry point.
            Self::Pi => "pi",
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthState {
    Unknown,
    SignedOut,
    SignedIn,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HealthState {
    Untested,
    Ready,
    Offline,
    Quota,
    PolicyBlocked,
    Incompatible,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub provider: Provider,
    pub executable: Option<PathBuf>,
    pub installed_version: Option<String>,
    pub auth_state: AuthState,
    pub health_state: HealthState,
    pub last_checked: u64,
    pub auth_command: String,
    /// The vendor's install command; `None` once the CLI is found.
    pub install_command: Option<String>,
    pub detail: Option<String>,
    pub update_available: bool,
    /// Pi's per-provider logins; `None` for other tools and when Pi's logins could not be read.
    pub logins: Option<Vec<pi_logins::PiLogin>>,
}
pub fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn candidates(
    provider: Provider,
    path: Option<&std::ffi::OsStr>,
    home: Option<&Path>,
    local: Option<&Path>,
) -> Vec<PathBuf> {
    let mut dirs = vec![];
    if let Some(path) = path {
        dirs.extend(std::env::split_paths(path).filter(|p| p.is_absolute()));
    }
    if let Some(home) = home {
        dirs.extend([
            home.join(".local/bin"),
            home.join(".cargo/bin"),
            home.join(".npm-global/bin"),
            // Pi's installer keeps its managed launcher here.
            home.join(".pi/agent/bin"),
        ]);
    }
    if let Some(local) = local {
        dirs.extend([
            local.join("agy/bin"),
            local.join("Microsoft/WinGet/Links"),
            local.join("Programs/ClaudeCode"),
            // Codex's standalone installer default.
            local.join("Programs/OpenAI/Codex/bin"),
        ]);
    }
    #[cfg(unix)]
    dirs.extend([PathBuf::from("/usr/local/bin"), PathBuf::from("/usr/bin")]);
    let mut seen = BTreeSet::new();
    dirs.into_iter()
        .filter(|p| seen.insert(p.clone()))
        .map(|p| {
            p.join(if cfg!(windows) {
                format!("{}.exe", provider.name())
            } else {
                provider.name().into()
            })
        })
        .collect()
}
/// The JavaScript entry point inside `node_modules` for CLIs distributed through npm.
fn npm_entry(provider: Provider) -> Option<&'static str> {
    match provider {
        Provider::Codex => Some("@openai/codex/bin/codex.js"),
        Provider::Pi => Some("@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
        Provider::Claude | Provider::Agy => None,
    }
}
/// Resolves npm's Windows shims in `dirs` to the package's JavaScript entry point.
///
/// A global npm install puts `<name>.cmd` in its prefix directory and the package under that
/// directory's `node_modules`. The prefix need not be `%APPDATA%\npm`: with a portable Node it is
/// Node's own folder. DocPilot runs the entry through Node because a `.cmd` needs `cmd.exe`.
/// Returns the entries whose shim exists; the caller still checks that the entry is a file.
pub fn npm_shim_entries(provider: Provider, dirs: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    let Some(entry) = npm_entry(provider) else {
        return vec![];
    };
    let shim = format!("{}.cmd", provider.name());
    dirs.into_iter()
        .filter(|dir| dir.is_absolute() && dir.join(&shim).is_file())
        .map(|dir| dir.join("node_modules").join(entry))
        .collect()
}
pub fn detect(provider: Provider) -> Option<PathBuf> {
    let home =
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let paths = candidates(
        provider,
        std::env::var_os("PATH").as_deref(),
        home.as_deref(),
        local.as_deref(),
    );
    #[cfg(windows)]
    let mut paths = paths;
    #[cfg(windows)]
    {
        use winreg::{
            RegKey,
            enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
        };
        let mut search_dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|path| std::env::split_paths(&path).collect())
            .unwrap_or_default();
        for (hive, key) in [
            (HKEY_CURRENT_USER, "Environment"),
            (
                HKEY_LOCAL_MACHINE,
                "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
            ),
        ] {
            if let Ok(key) = RegKey::predef(hive).open_subkey(key)
                && let Ok(path) = key.get_value::<String, _>("Path")
            {
                let mut path = path;
                for (key, value) in std::env::vars() {
                    path = path.replace(&format!("%{key}%"), &value);
                }
                paths.extend(candidates(
                    provider,
                    Some(std::ffi::OsStr::new(&path)),
                    None,
                    None,
                ));
                search_dirs.extend(std::env::split_paths(&path));
            }
        }
        // These CLIs are installed as .cmd shims; run their JavaScript entry point through Node instead.
        if provider == Provider::Pi
            && let Some(home) = &home
        {
            paths.push(home.join(".pi/agent/bin/pi-launcher.js"));
        }
        if let Some(entry) = npm_entry(provider)
            && let Some(appdata) = std::env::var_os("APPDATA")
        {
            paths.push(PathBuf::from(appdata).join("npm/node_modules").join(entry));
        }
        paths.extend(npm_shim_entries(provider, search_dirs));
    }
    paths
        .into_iter()
        .find(|p| {
            #[cfg(unix)]
            {
                if !p.is_file() {
                    return false;
                }
                use std::os::unix::fs::PermissionsExt;
                !p.metadata()
                    .is_ok_and(|m| m.permissions().mode() & 0o111 == 0)
            }
            #[cfg(not(unix))]
            p.is_file()
        })
        .and_then(|p| p.canonicalize().ok())
}
pub fn parse_auth(provider: Provider, output: &str, success: bool) -> AuthState {
    match provider {
        Provider::Claude => {
            if let Ok(value) = serde_json::from_str::<Value>(output) {
                match value["loggedIn"].as_bool() {
                    Some(true) if success => AuthState::SignedIn,
                    Some(false) => AuthState::SignedOut,
                    _ => AuthState::Unknown,
                }
            } else {
                AuthState::Unknown
            }
        }
        Provider::Codex => {
            let s = output.to_lowercase();
            if success && (s.contains("logged in using") || s.contains("logged in with")) {
                AuthState::SignedIn
            } else if s.contains("not logged in") {
                AuthState::SignedOut
            } else {
                AuthState::Unknown
            }
        }
        Provider::Agy | Provider::Pi => AuthState::Unknown,
    }
}
pub async fn inspect(provider: Provider, app_data: &Path) -> ProviderStatus {
    let jobs = &runner::neutral_root(app_data);
    let executable = detect(provider);
    let mut status = ProviderStatus {
        provider,
        install_command: executable
            .is_none()
            .then(|| install::install_command(provider)),
        executable,
        installed_version: None,
        auth_state: AuthState::Unknown,
        health_state: HealthState::Untested,
        last_checked: timestamp(),
        auth_command: provider.auth_command().into(),
        detail: None,
        update_available: false,
        logins: None,
    };
    let mut env = vec![];
    if provider == Provider::Codex {
        match codex_home::prepare(app_data) {
            Ok(home) => {
                if home.auth == codex_home::Auth::Unlinked {
                    status.auth_command = home.login_command();
                    status.detail = Some("DocPilot runs Codex in its own home so your AGENTS.md stays out of requests, and this system refused to link your Codex sign-in there. Sign in with the command shown, or enable Windows Developer Mode and check again".into());
                }
                env = home.env();
            }
            Err(e) => {
                status.detail = Some(format!(
                    "Cannot prepare DocPilot's private Codex home: {}",
                    e.message
                ));
                status.health_state = HealthState::Incompatible;
                return status;
            }
        }
    }
    if tokio::time::timeout(
        Duration::from_secs(5),
        inspect_status(&mut status, jobs, env),
    )
    .await
    .is_err()
    {
        status.auth_state = AuthState::Unknown;
        status.detail=Some("Status inspection reached its five-second deadline; sign-in and connection readiness remain unconfirmed".into());
    } else if provider == Provider::Pi
        && status.installed_version.is_some()
        && let Some(executable) = status.executable.clone()
    {
        // Separate budget: Pi starts one process per login, and a slow check must not discard
        // the version information gathered above.
        match tokio::time::timeout(Duration::from_secs(20), pi_logins::check(&executable, jobs))
            .await
        {
            Ok(Some(logins)) => {
                status.auth_state = if logins
                    .iter()
                    .any(|login| login.state == pi_logins::LoginState::Ready)
                {
                    AuthState::SignedIn
                } else {
                    AuthState::SignedOut
                };
                status.logins = Some(logins);
            }
            Ok(None) => {
                status.detail = Some("Pi's logins could not be listed; Test connection still checks the default model".into());
            }
            Err(_) => {
                status.detail = Some("Checking Pi's logins reached its 20-second deadline; Test connection still checks the default model".into());
            }
        }
    }
    status
}
/// Reads the version and, where the CLI reports it, the sign-in. `env` holds the same overrides
/// that requests use, so Codex reports the sign-in its requests will see.
async fn inspect_status(status: &mut ProviderStatus, jobs: &Path, env: Vec<(OsString, OsString)>) {
    let provider = status.provider;
    let Some(executable) = &status.executable else {
        return;
    };
    let options = || runner::RunOptions {
        env: env.clone(),
        ..Default::default()
    };
    match runner::run_with_context(
        executable,
        &["--version".into()],
        vec![],
        jobs,
        Duration::from_secs(5),
        CancellationToken::new(),
        options(),
    )
    .await
    {
        Ok(result) if result.success => {
            let version = result.stdout.trim();
            if version.len() <= 256 && !version.is_empty() {
                status.installed_version = Some(version.into());
            } else {
                status.health_state = HealthState::Incompatible;
            }
        }
        Ok(_) => {
            status.health_state = HealthState::Incompatible;
            return;
        }
        Err(e) => {
            status.detail = Some(e.message);
            status.health_state = HealthState::Incompatible;
            return;
        }
    }
    // Antigravity has no status command; Pi's per-provider logins are checked in `inspect`.
    if matches!(provider, Provider::Claude | Provider::Codex) {
        let args = if provider == Provider::Claude {
            vec!["auth".into(), "status".into(), "--json".into()]
        } else {
            vec!["login".into(), "status".into()]
        };
        if let Ok(result) = runner::run_with_context(
            executable,
            &args,
            vec![],
            jobs,
            Duration::from_secs(5),
            CancellationToken::new(),
            options(),
        )
        .await
        {
            status.auth_state = parse_auth(provider, &result.stdout, result.success);
            if provider == Provider::Codex && status.auth_state == AuthState::Unknown {
                status.auth_state = match result.auth_hint {
                    Some(true) => AuthState::SignedIn,
                    Some(false) => AuthState::SignedOut,
                    None => AuthState::Unknown,
                };
            }
        }
    }
}

pub struct Adapter {
    pub provider: Provider,
    pub executable: PathBuf,
    pub args: Vec<String>,
    controls: tempfile::TempDir,
    /// Environment overrides for every request, such as Codex's private home.
    env: Vec<(OsString, OsString)>,
    codex_wire_schema: Option<Value>,
    unwrap_response: bool,
    supports_effort: bool,
    supports_autocompact: bool,
    context_args: usize,
    context_window: Option<usize>,
}
pub fn codex_compatible_schema(schema: &Value) -> (Value, bool) {
    fn infer_type(value: &Value) -> &'static str {
        match value {
            Value::String(_) => "string",
            Value::Number(n) if n.is_i64() || n.is_u64() => "integer",
            Value::Number(_) => "number",
            Value::Bool(_) => "boolean",
            _ => "string",
        }
    }
    fn resolve(node: &Value, defs: Option<&serde_json::Map<String, Value>>) -> Value {
        if let Some(obj) = node.as_object() {
            if let Some(reference) = obj.get("$ref").and_then(Value::as_str)
                && let Some(name) = reference.strip_prefix("#/$defs/")
                && let Some(target) = defs.and_then(|d| d.get(name))
            {
                return resolve(target, defs);
            }
            let mut out = serde_json::Map::new();
            let int_range = if obj.get("type").and_then(Value::as_str) == Some("integer")
                && let Some(min) = obj.get("minimum").and_then(Value::as_i64)
                && let Some(max) = obj.get("maximum").and_then(Value::as_i64)
                && min <= max
                && max - min <= 20
            {
                Some((min..=max).map(Value::from).collect::<Vec<_>>())
            } else {
                None
            };
            for (k, v) in obj {
                match k.as_str() {
                    "$schema" | "$id" | "$defs" | "minLength" | "maxLength" | "pattern"
                    | "minItems" | "maxItems" | "uniqueItems" | "minimum" | "maximum" => continue,
                    "const" => {
                        out.entry("type".to_string())
                            .or_insert_with(|| Value::String(infer_type(v).into()));
                        out.insert("enum".into(), Value::Array(vec![v.clone()]));
                    }
                    "enum" => {
                        if let Some(first) = v.as_array().and_then(|a| a.first()) {
                            out.entry("type".to_string())
                                .or_insert_with(|| Value::String(infer_type(first).into()));
                        }
                        out.insert("enum".into(), v.clone());
                    }
                    "oneOf" => {
                        if let Some(arr) = v.as_array() {
                            out.insert(
                                "anyOf".into(),
                                Value::Array(arr.iter().map(|i| resolve(i, defs)).collect()),
                            );
                        }
                    }
                    "properties" => {
                        if let Some(props) = v.as_object() {
                            let mut mapped = serde_json::Map::new();
                            for (pk, pv) in props {
                                mapped.insert(pk.clone(), resolve(pv, defs));
                            }
                            out.insert("properties".into(), Value::Object(mapped));
                        }
                    }
                    "items" => {
                        out.insert("items".into(), resolve(v, defs));
                    }
                    "anyOf" => {
                        if let Some(arr) = v.as_array() {
                            out.insert(
                                "anyOf".into(),
                                Value::Array(arr.iter().map(|i| resolve(i, defs)).collect()),
                            );
                        }
                    }
                    _ => {
                        out.insert(k.clone(), v.clone());
                    }
                }
            }
            if let Some(values) = int_range {
                out.entry("enum".to_string())
                    .or_insert_with(|| Value::Array(values));
            }
            Value::Object(out)
        } else {
            node.clone()
        }
    }
    let defs = schema.get("$defs").and_then(Value::as_object);
    let resolved = resolve(schema, defs);
    // OpenAI structured outputs require a root JSON Schema with `"type": "object"`.
    if resolved.get("type").and_then(Value::as_str) != Some("object") {
        (
            json!({
                "type": "object",
                "additionalProperties": false,
                "required": ["response"],
                "properties": {
                    "response": resolved
                }
            }),
            true,
        )
    } else {
        (resolved, false)
    }
}

/// Writes an ephemeral control file inside `Adapter::controls` via staged replacement
/// (keeping private 0600 permissions and atomic rename) without fsync, because the
/// directory is removed when the adapter drops and has no crash-recovery role.
fn write_control_file(path: &Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| std::io::Error::other("Missing parent directory"))?;
    let mut stage = tempfile::NamedTempFile::new_in(parent)?;
    stage.write_all(data)?;
    stage.persist(path).map_err(|e| e.error)?;
    Ok(())
}

impl Adapter {
    pub fn policy_fingerprint(&self) -> Result<String> {
        let root = self
            .controls
            .path()
            .to_str()
            .ok_or_else(|| Error::new("path", "Non-UTF-8 controls path"))?;
        // Codex's TOML override escapes Windows separators and quotes in the temporary path.
        let quoted_root = toml_string(root);
        let escaped_root = &quoted_root[1..quoted_root.len() - 1];
        let args: Vec<_> = self
            .args
            .iter()
            .map(|arg| arg.replace(escaped_root, "<controls>").replace(root, "<controls>"))
            .collect();
        Ok(crate::storage::hash(&serde_json::to_vec(&(
            args,
            std::fs::read(self.controls.path().join("deny-policy.json"))?,
            system_prompt(),
        ))?))
    }

    pub async fn qualify(
        provider: Provider,
        executable: PathBuf,
        app_data: &Path,
        schema: &Value,
    ) -> Result<Self> {
        let jobs = runner::neutral_root(app_data);
        let (ok, mut help) = runner::run_help(
            &executable,
            &["--help".into()],
            &jobs,
            Duration::from_secs(5),
        )
        .await?;
        if !ok {
            return Err(Error::new(
                "incompatible",
                "Cannot inspect provider restriction flags",
            ));
        }
        if provider == Provider::Codex {
            let (exec_ok, exec_help) = runner::run_help(
                &executable,
                &["exec".into(), "--help".into()],
                &jobs,
                Duration::from_secs(5),
            )
            .await?;
            if !exec_ok {
                return Err(Error::new(
                    "incompatible",
                    "Cannot inspect Codex exec isolation flags",
                ));
            }
            help.push_str(&exec_help);
        }
        let required: &[&str] = match provider {
            Provider::Claude => &[
                "--output-format",
                "--tools",
                "--strict-mcp-config",
                "--permission-mode",
                "--disable-slash-commands",
                "--no-session-persistence",
                "--setting-sources",
                "--system-prompt",
            ],
            Provider::Codex => &[
                "--disable",
                "--sandbox",
                "--ephemeral",
                "--output-schema",
                "--ignore-user-config",
                "--ignore-rules",
            ],
            Provider::Agy => &[
                "--input-format",
                "--output-format",
                "--disable-slash-commands",
                "--sandbox",
                "--settings",
                "--print-timeout",
            ],
            Provider::Pi => &[
                "--mode",
                "--no-session",
                "--no-tools",
                "--no-extensions",
                "--no-skills",
                "--no-prompt-templates",
                "--no-context-files",
                "--system-prompt",
                "--append-system-prompt",
            ],
        };
        // A Pi build that knows MCP must also be able to switch it off.
        if provider == Provider::Pi && help.contains("mcp") && !help.contains("--no-mcp") {
            return Err(Error::new(
                "incompatible",
                "pi cannot demonstrate required isolation flag --no-mcp; use a qualified CLI version/profile",
            ));
        }
        for flag in required {
            if !help.contains(flag) {
                return Err(Error::new(
                    "incompatible",
                    format!(
                        "{} cannot demonstrate required isolation flag {flag}; use a qualified CLI version/profile",
                        provider.name()
                    ),
                ));
            }
        }
        let controls_root = app_data.join("controls");
        private_dir(&controls_root)?;
        let controls = tempfile::Builder::new()
            .prefix("controls-")
            .tempdir_in(&controls_root)?;
        let schema_path = controls.path().join("output-schema.json");
        let (wire_schema, unwrap_response) = if provider == Provider::Codex {
            codex_compatible_schema(schema)
        } else {
            (schema.clone(), false)
        };
        write_control_file(&schema_path, &serde_json::to_vec(&wire_schema)?)?;
        let policy = controls.path().join("deny-policy.json");
        write_control_file(
            &policy,
            &serde_json::to_vec(
                &json!({"permissions":{"deny":["read_file(*)","write_file(*)","command(*)","read_url(*)","execute_url(*)","mcp(*)"]},"toolPermission":"strict"}),
            )?,
        )?;
        let instructions = controls.path().join("system-prompt.md");
        write_control_file(&instructions, system_prompt().as_bytes())?;
        let instructions = instructions
            .to_str()
            .ok_or_else(|| Error::new("path", "Non-UTF-8 application path"))?;
        let env = if provider == Provider::Codex {
            codex_home::prepare(app_data)?.env()
        } else {
            vec![]
        };
        let s = |values: &[&str]| values.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        let print_timeout = format!("{TURN_SECONDS}s");
        let mut args = match provider {
            Provider::Claude => s(&[
                "-p",
                "--output-format",
                "json",
                "--tools",
                "",
                "--strict-mcp-config",
                "--mcp-config",
                "{\"mcpServers\":{}}",
                "--permission-mode",
                "dontAsk",
                "--disable-slash-commands",
                "--no-session-persistence",
                "--setting-sources",
                "",
                // Replaces Claude Code's agent prompt. What Claude Code still adds is a fixed SDK
                // identity line and an environment note (platform, date, model, job folder).
                "--system-prompt",
                &system_prompt(),
            ]),
            Provider::Codex => s(&[
                "-a",
                "never",
                "--disable",
                "hooks",
                "--disable",
                "plugins",
                "--disable",
                "shell_tool",
                "--disable",
                "unified_exec",
                "--disable",
                "apps",
                "--disable",
                "multi_agent",
                "-c",
                "web_search=\"disabled\"",
                // Replaces Codex's agent prompt, and the switches drop the blocks Codex adds on
                // its own: sandbox and approval rules, connected apps, collaboration modes, the
                // environment note, bundled skills and sub-agents. The user's AGENTS.md is kept out
                // by the private CODEX_HOME.
                "-c",
                &format!("model_instructions_file={}", toml_string(instructions)),
                "-c",
                "include_permissions_instructions=false",
                "-c",
                "include_apps_instructions=false",
                "-c",
                "include_collaboration_mode_instructions=false",
                "-c",
                "include_environment_context=false",
                "-c",
                "skills.bundled.enabled=false",
                "-c",
                "agents.enabled=false",
                "exec",
                "--ignore-user-config",
                "--ignore-rules",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--json",
                "--output-schema",
                schema_path
                    .to_str()
                    .ok_or_else(|| Error::new("path", "Non-UTF-8 application path"))?,
                "-",
            ]),
            Provider::Agy => s(&[
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--disable-slash-commands",
                "--mode=plan",
                "--sandbox",
                "--settings",
                policy
                    .to_str()
                    .ok_or_else(|| Error::new("path", "Non-UTF-8 application path"))?,
                "--print-timeout",
                &print_timeout,
            ]),
            // Explicit system prompts replace Pi's coding-agent prompt and stop it from loading the
            // user's SYSTEM.md and APPEND_SYSTEM.md, so no personal agent policy reaches the model.
            // Pi still appends the job folder's path.
            Provider::Pi => s(&[
                "--mode",
                "json",
                "--no-session",
                "--no-tools",
                "--no-extensions",
                "--no-skills",
                "--no-prompt-templates",
                "--no-context-files",
                "--system-prompt",
                SYSTEM_PROMPT_HEAD,
                "--append-system-prompt",
                SYSTEM_PROMPT_TAIL,
            ]),
        };
        if provider == Provider::Claude {
            for flag in ["--restricted", "--safe-mode"] {
                if help.contains(flag) {
                    args.push(flag.into());
                }
            }
        }
        if provider == Provider::Agy {
            for flag in ["--disable-hooks", "--disable-plugins", "--disable-mcp"] {
                if help.contains(flag) {
                    args.push(flag.into());
                }
            }
        }
        if provider == Provider::Pi {
            // --no-approve ignores project files and --offline skips startup update checks.
            for flag in ["--no-mcp", "--no-themes", "--no-approve", "--offline"] {
                if help.contains(flag) {
                    args.push(flag.into());
                }
            }
        }
        Ok(Self {
            provider,
            executable,
            args,
            controls,
            env,
            codex_wire_schema: (provider == Provider::Codex).then_some(wire_schema),
            unwrap_response,
            supports_effort: help.contains(if provider == Provider::Pi {
                "--thinking"
            } else {
                "--effort"
            }),
            supports_autocompact: help.contains("--autocompact"),
            context_args: 0,
            context_window: None,
        })
    }
    pub fn configure_inference(
        &mut self,
        model: Option<&str>,
        effort: Option<ThinkingEffort>,
    ) -> Result<()> {
        if let Some(model) = model.filter(|m| !m.is_empty()) {
            self.args.extend(["--model".into(), model.into()]);
        }
        if let Some(effort) = effort {
            if self.provider == Provider::Codex {
                self.args.extend([
                    "-c".into(),
                    format!("model_reasoning_effort=\"{}\"", effort.as_str()),
                ]);
            } else if self.supports_effort {
                let flag = if self.provider == Provider::Pi {
                    "--thinking"
                } else {
                    "--effort"
                };
                self.args.extend([flag.into(), effort.as_str().into()]);
            } else {
                return Err(Error::new(
                    "incompatible",
                    "This CLI does not support thinking effort. Select Provider default in Settings or update the CLI.",
                ));
            }
        }
        Ok(())
    }
    pub fn set_schema(&mut self, schema: &Value) -> Result<()> {
        let schema_path = self.controls.path().join("output-schema.json");
        let (wire_schema, unwrap_response) = if self.provider == Provider::Codex {
            codex_compatible_schema(schema)
        } else {
            (schema.clone(), false)
        };
        write_control_file(&schema_path, &serde_json::to_vec(&wire_schema)?)?;
        self.codex_wire_schema = (self.provider == Provider::Codex).then_some(wire_schema);
        self.unwrap_response = unwrap_response;
        Ok(())
    }

    pub fn configure_context(&mut self, window: Option<usize>) {
        self.context_window = window;
        self.args.truncate(self.args.len() - self.context_args);
        let before = self.args.len();
        if self.provider == Provider::Claude
            && self.supports_autocompact
            && let Some(window) = window
        {
            self.args
                .extend(["--autocompact".into(), window.to_string()]);
        }
        if self.provider == Provider::Codex
            && let Some(window) = window
        {
            self.args.extend([
                "-c".into(),
                format!("model_context_window={window}"),
                "-c".into(),
                format!("model_auto_compact_token_limit={window}"),
            ]);
        }
        self.context_args = self.args.len() - before;
    }

    pub async fn execute(
        &self,
        envelope: &Value,
        jobs: &Path,
        deadline: Duration,
        cancel: CancellationToken,
    ) -> Result<Value> {
        self.execute_with_usage(envelope, jobs, deadline, cancel)
            .await
            .map(|(value, _)| value)
    }

    pub async fn execute_with_usage(
        &self,
        envelope: &Value,
        jobs: &Path,
        deadline: Duration,
        cancel: CancellationToken,
    ) -> Result<(Value, Option<context::Usage>)> {
        let _keep_controls_alive = &self.controls;
        let wire_envelope = if self.unwrap_response
            && let Some(wire_schema) = &self.codex_wire_schema
        {
            let mut copy = envelope.clone();
            copy["outputSchema"] = wire_schema.clone();
            Some(copy)
        } else {
            None
        };
        let text = serde_json::to_string(wire_envelope.as_ref().unwrap_or(envelope))?;
        let mut stdin = match self.provider {
            Provider::Agy => {
                serde_json::to_vec(&json!({"event":"user","message":{"content":text}}))?
            }
            _ => text.into_bytes(),
        };
        stdin.push(b'\n');
        let context = self.context_window.and_then(|window| match self.provider {
            Provider::Claude => Some(runner::ContextWindow::Claude(window)),
            Provider::Agy => Some(runner::ContextWindow::Antigravity(window)),
            Provider::Codex | Provider::Pi => None,
        });
        let out = runner::run_with_context(
            &self.executable,
            &self.args,
            stdin,
            jobs,
            deadline,
            cancel,
            runner::RunOptions {
                context,
                stdout: if self.provider == Provider::Pi {
                    runner::Stdout::PiEvents
                } else {
                    runner::Stdout::Text
                },
                env: self.env.clone(),
            },
        )
        .await?;
        if context::overflow(&out.stdout)
            || out.stderr.ends_with("classification: context_overflow")
        {
            return Err(Error::new(
                "context_overflow",
                "Provider context limit exceeded; select a larger context window if compaction cannot fit the request",
            ));
        }
        if context::truncated(&out.stdout) {
            return Err(Error::new(
                "provider_output",
                "Provider stopped at its output token limit; incomplete output was discarded",
            ));
        }
        // Pi's JSON mode exits 0 even when the model request failed, so check its final message.
        if self.provider == Provider::Pi
            && let Some(error) = pi_failure(&out.stdout)
        {
            return Err(error);
        }
        if !out.success {
            if self.provider == Provider::Claude
                && let Ok(data) = serde_json::from_str::<Value>(&out.stdout)
            {
                let status_code = data.get("api_error_status").and_then(Value::as_u64);
                let err_type = data
                    .get("api_error_type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let err_kind = data.get("api_error").and_then(Value::as_str).unwrap_or("");
                if status_code == Some(429)
                    || err_type == "rate_limit_error"
                    || err_kind.contains("limit")
                {
                    return Err(Error::new(
                        "quota",
                        "Claude usage or rate limit reached; retry after your limit resets",
                    ));
                }
                if status_code == Some(401) || err_type == "authentication_error" {
                    return Err(Error::new(
                        "signed_out",
                        "Claude authentication required; run `claude auth login` in a terminal",
                    ));
                }
            }
            if self.provider == Provider::Codex {
                for line in out.stdout.lines().filter(|l| !l.trim().is_empty()) {
                    if let Ok(event) = serde_json::from_str::<Value>(line)
                        && event["type"] == "error"
                        && let Some(msg) = event["message"].as_str()
                    {
                        let lower = msg.to_ascii_lowercase();
                        if lower.contains("429")
                            || lower.contains("rate_limit")
                            || lower.contains("rate limit")
                            || lower.contains("quota")
                        {
                            return Err(Error::new(
                                "quota",
                                "OpenAI Codex usage or rate limit reached; retry after your limit resets",
                            ));
                        }
                        if lower.contains("401")
                            || lower.contains("unauthorized")
                            || lower.contains("authentication")
                        {
                            return Err(Error::new(
                                "signed_out",
                                "OpenAI Codex authentication required; run `codex login` in a terminal",
                            ));
                        }
                        if lower.contains("invalid schema") || lower.contains("response_format") {
                            return Err(Error::new(
                                "incompatible",
                                "OpenAI Codex rejected the structured output schema",
                            ));
                        }
                    }
                }
            }
            let lower_out = out.stdout.to_ascii_lowercase();
            // Pi's stdout holds the model's answer, which may quote the document.
            if self.provider != Provider::Pi
                && (lower_out.contains("authentication required")
                    || lower_out.contains("please visit the url to log in"))
            {
                return Err(Error::new(
                    "signed_out",
                    "Provider requires interactive sign-in. Run its auth command in a terminal and retry Test connection.",
                ));
            }
            let code = ["policy_blocked", "quota", "signed_out", "offline"]
                .into_iter()
                .find(|code| out.stderr.contains(code))
                .unwrap_or("provider_failure");
            return Err(Error::new(code, out.stderr));
        }
        let value = decode(self.provider, &out.stdout)?;
        let usage = context::usage(self.provider, &out.stdout);
        if self.unwrap_response
            && let Some(obj) = value.as_object()
            && obj.len() == 1
            && let Some(inner) = obj.get("response")
            && inner.is_object()
        {
            return Ok((inner.clone(), usage));
        }
        Ok((value, usage))
    }
}
/// DocPilot's system prompt, the only one a request carries apart from what a CLI adds and
/// cannot switch off. Everything else (skill, the user's own system prompt, the document) travels
/// in the user message. Pi takes it as two parts because each flag also stops Pi from loading the
/// matching personal file.
/// Deadline for one ordinary CLI turn, including compaction turns. Local models need the headroom:
/// LM Studio's Qwen4 35B A3B took 11 s to load, 35 s to read a 30k-token prompt and was still
/// reasoning when the earlier 90 s limit ended the turn.
pub const TURN_SECONDS: u64 = 180;
const SYSTEM_PROMPT_HEAD: &str = "You are the writing assistant inside DocPilot. You have no tools. Follow the instructions in the user message exactly.";
const SYSTEM_PROMPT_TAIL: &str =
    "Reply with only the JSON value that the user message requests, without commentary.";
pub fn system_prompt() -> String {
    format!("{SYSTEM_PROMPT_HEAD} {SYSTEM_PROMPT_TAIL}")
}
/// Quotes `value` as a TOML basic string for a Codex `-c key=value` override.
fn toml_string(value: &str) -> String {
    serde_json::to_string(value).expect("a string always serializes")
}

/// Classifies a failed final assistant message in Pi's JSON event stream.
///
/// Pi reports model-provider failures as an assistant message with `stopReason: "error"` and
/// still exits 0. Returns `None` when the last assistant message did not fail this way. The raw
/// `errorMessage` can quote provider responses, so only the classification is returned.
fn pi_failure(stdout: &str) -> Option<Error> {
    let mut event = stdout
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|event| event["type"] == "message_end" && event["message"]["role"] == "assistant")?;
    let message = event["message"].take();
    if message["stopReason"] != "error" {
        return None;
    }
    let detail = message["errorMessage"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    Some(match runner::classify(&detail) {
        "context_overflow" => Error::new(
            "context_overflow",
            "Provider context limit exceeded; select a larger context window if compaction cannot fit the request",
        ),
        "quota" => Error::new(
            "quota",
            "The model provider behind Pi reported a usage or rate limit; retry after your limit resets",
        ),
        _ if detail.contains("oauth")
            || detail.contains("api key")
            || detail.contains("credential")
            || detail.contains("unauthorized")
            || detail.contains("401")
            || detail.contains("login") =>
        {
            Error::new(
                "signed_out",
                "Pi has no usable sign-in for the selected model; run `pi`, use /login, then retry Test connection",
            )
        }
        code @ ("offline" | "policy_blocked") => {
            Error::new(code, "The model provider behind Pi could not be reached")
        }
        _ => Error::new("provider_denied", "Pi's model request failed"),
    })
}

pub fn decode(provider: Provider, stdout: &str) -> Result<Value> {
    let parse_wire = |raw: &str| -> Result<Value> {
        serde_json::from_str(raw).map_err(|_| {
            Error::new(
                "provider_output",
                "Provider returned malformed wire JSON; no edit was applied",
            )
        })
    };
    let text = match provider {
        Provider::Claude => {
            let data = parse_wire(stdout)?;
            if data["is_error"] == true || data["type"] != "result" || data["subtype"] != "success"
            {
                return Err(Error::new(
                    "provider_denied",
                    "Claude did not return a successful result",
                ));
            }
            let active_tools = data
                .get("tools")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty())
                || data
                    .get("mcp_servers")
                    .and_then(Value::as_array)
                    .is_some_and(|a| !a.is_empty())
                || data
                    .get("num_turns")
                    .and_then(Value::as_u64)
                    .is_some_and(|n| n > 1);
            if active_tools {
                return Err(Error::new(
                    "incompatible",
                    "Claude reported active tools, MCP servers, or extra tool turns under a restricted profile",
                ));
            }
            data["result"]
                .as_str()
                .ok_or_else(|| Error::new("provider_output", "Claude result has no JSON text"))?
                .to_string()
        }
        Provider::Codex => {
            let mut text = None;
            let mut completed = false;
            for line in stdout.lines().filter(|l| !l.trim().is_empty()) {
                let event = parse_wire(line)?;
                match event["type"].as_str() {
                    Some("item.completed") if event["item"]["type"] == "agent_message" => {
                        text = event["item"]["text"].as_str().map(str::to_string)
                    }
                    Some("item.started" | "item.completed")
                        if event["item"]["type"] != "agent_message"
                            && event["item"]["type"] != "reasoning"
                            && event["item"]["type"] != "error" =>
                    {
                        return Err(Error::new(
                            "incompatible",
                            "Codex emitted a tool or non-message execution item under a restricted profile",
                        ));
                    }
                    Some("turn.completed") => completed = true,
                    Some("turn.failed") | Some("error") => {
                        return Err(Error::new("provider_denied", "Codex turn failed"));
                    }
                    _ => (),
                }
            }
            if !completed {
                return Err(Error::new("provider_output", "Codex turn did not complete"));
            }
            text.ok_or_else(|| {
                Error::new("provider_output", "Codex has no final assistant message")
            })?
        }
        Provider::Agy => {
            let mut result = None;
            for line in stdout.lines().filter(|l| !l.trim().is_empty()) {
                let event = parse_wire(line)?;
                if matches!(
                    event["event"].as_str(),
                    Some("tool_use" | "tool_call" | "tool_result" | "mcp_call")
                ) || event
                    .get("tools")
                    .and_then(Value::as_array)
                    .is_some_and(|a| !a.is_empty())
                {
                    return Err(Error::new(
                        "incompatible",
                        "Antigravity reported active tools or tool execution under a restricted profile",
                    ));
                }
                if event["event"] == "result" {
                    if event["result"]["status"] != "SUCCESS" {
                        return Err(Error::new(
                            "provider_denied",
                            "Antigravity returned a denied/failed terminal result",
                        ));
                    }
                    result = event["result"]["response"].as_str().map(str::to_string);
                }
            }
            result.ok_or_else(|| {
                Error::new("provider_output", "Antigravity has no terminal result")
            })?
        }
        Provider::Pi => {
            let mut text = None;
            let mut settled = false;
            for line in stdout.lines().filter(|l| !l.trim().is_empty()) {
                let event = parse_wire(line)?;
                let tool_call = || {
                    Error::new(
                        "incompatible",
                        "Pi reported a tool call or tool execution under a restricted profile",
                    )
                };
                match event["type"].as_str() {
                    Some(
                        "tool_execution_start" | "tool_execution_update" | "tool_execution_end",
                    ) => return Err(tool_call()),
                    Some("message_update")
                        if event["assistantMessageEvent"]["type"]
                            .as_str()
                            .is_some_and(|t| t.starts_with("toolcall")) =>
                    {
                        return Err(tool_call());
                    }
                    Some("message_end") if event["message"]["role"] == "assistant" => {
                        let content = event["message"]["content"].as_array();
                        if content
                            .is_some_and(|c| c.iter().any(|block| block["type"] == "toolCall"))
                        {
                            return Err(tool_call());
                        }
                        if event["message"]["stopReason"] != "stop" {
                            return Err(Error::new(
                                "provider_denied",
                                "Pi did not finish its answer normally",
                            ));
                        }
                        text = content.map(|blocks| {
                            blocks
                                .iter()
                                .filter(|block| block["type"] == "text")
                                .filter_map(|block| block["text"].as_str())
                                .collect::<String>()
                        });
                    }
                    Some("agent_settled") => {
                        if event["aborted"] == true {
                            return Err(Error::new("provider_denied", "Pi aborted the request"));
                        }
                        settled = true;
                    }
                    _ => (),
                }
            }
            if !settled {
                return Err(Error::new("provider_output", "Pi run did not settle"));
            }
            text.ok_or_else(|| Error::new("provider_output", "Pi has no final assistant message"))?
        }
    };
    let trimmed = text.trim();
    let json_text = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```JSON"))
        .or_else(|| trimmed.strip_prefix("```"))
        .and_then(|rest| rest.strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(trimmed);
    serde_json::from_str(json_text).map_err(|_| {
        Error::new(
            "provider_output",
            "Provider returned malformed JSON; no edit was applied",
        )
    })
}
