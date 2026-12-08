use crate::{
    error::{Error, Result},
    storage::private_dir,
};
use process_wrap::tokio::*;
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    sync::mpsc,
};
use tokio_util::sync::CancellationToken;

pub struct RunOutput {
    pub stdout: String,
    pub stderr: String,
    pub success: bool,
    pub auth_hint: Option<bool>,
}
pub fn classify(stderr: &str) -> &'static str {
    let s = stderr.to_ascii_lowercase();
    if s.contains("context_length_exceeded")
        || s.contains("maximum context length")
        || s.contains("prompt is too long")
        || s.contains("input is too long")
    {
        return "context_overflow";
    }
    if s.contains("execution policy")
        || s.contains("applocker")
        || s.contains("wdac")
        || s.contains("permission denied")
        || s.contains("denied")
    {
        "policy_blocked"
    } else if s.contains("quota") || s.contains("rate limit") || s.contains("429") {
        "quota"
    } else if s.contains("login") || s.contains("auth") || s.contains("401") {
        "signed_out"
    } else if s.contains("network")
        || s.contains("offline")
        || s.contains("timeout")
        || s.contains("connection")
    {
        "offline"
    } else {
        "provider_error"
    }
}
pub fn redact(stderr: &str) -> String {
    if stderr.is_empty() {
        String::new()
    } else {
        format!(
            "Provider stderr suppressed to protect credentials and document data; classification: {}",
            classify(stderr)
        )
    }
}
/// JSONL records in which Pi repeats the system prompt and the user's envelope. Their key order
/// comes from Pi's `JSON.stringify` of the session event.
const PI_ECHO_PREFIXES: [&[u8]; 5] = [
    br#"{"type":"agent_end""#,
    br#"{"type":"message_start","message":{"role":"user""#,
    br#"{"type":"message_end","message":{"role":"user""#,
    br#"{"type":"message_start","message":{"role":"system""#,
    br#"{"type":"message_end","message":{"role":"system""#,
];

/// Drops Pi's prompt-echo records from stdout as they stream in.
///
/// Pi's JSON mode prints the whole envelope several times. Keeping those copies would let a large
/// document exceed the stdout cap and let document text trigger sign-in detection. Each record is
/// classified from its first bytes, so an echoed multi-megabyte line is skipped without being held
/// in memory. Records with any other prefix, including every tool and assistant event, are kept.
#[derive(Default)]
pub struct EchoFilter {
    head: Vec<u8>,
    decided: Option<bool>,
}
impl EchoFilter {
    const DECISION_BYTES: usize = 64;
    fn decide(&mut self, out: &mut Vec<u8>) {
        let drop = PI_ECHO_PREFIXES.iter().any(|p| self.head.starts_with(p));
        if !drop {
            out.append(&mut self.head);
        }
        self.head.clear();
        self.decided = Some(!drop);
    }
    /// Appends the kept bytes of `chunk` to `out`.
    pub fn push(&mut self, chunk: &[u8], out: &mut Vec<u8>) {
        for &byte in chunk {
            match self.decided {
                Some(keep) => {
                    if keep {
                        out.push(byte);
                    }
                }
                None => {
                    self.head.push(byte);
                    if byte == b'\n' || self.head.len() >= Self::DECISION_BYTES {
                        self.decide(out);
                    }
                }
            }
            if byte == b'\n' {
                self.decided = None;
            }
        }
    }
    /// Keeps a final record that ended before its prefix could be classified.
    pub fn finish(&mut self, out: &mut Vec<u8>) {
        if self.decided.is_none() && !self.head.is_empty() {
            self.decide(out);
        }
    }
}

async fn bounded_read<R: AsyncRead + Unpin>(
    mut reader: R,
    cap: usize,
    overflow: mpsc::Sender<()>,
    auth_prompt: Option<mpsc::Sender<()>>,
    mut filter: Option<EchoFilter>,
) -> std::io::Result<Vec<u8>> {
    let mut bytes = vec![];
    let mut buf = [0u8; 4096];
    let mut signaled_auth = false;
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            if let Some(filter) = &mut filter {
                filter.finish(&mut bytes);
            }
            break;
        }
        match &mut filter {
            Some(filter) => filter.push(&buf[..n], &mut bytes),
            None => bytes.extend_from_slice(&buf[..n]),
        }
        if bytes.len() > cap {
            let _ = overflow.try_send(());
            return Err(std::io::Error::other("Provider output cap exceeded"));
        }
        if !signaled_auth && let Some(tx) = &auth_prompt {
            let tail_start = bytes.len().saturating_sub(512);
            let sample = String::from_utf8_lossy(&bytes[tail_start..]).to_ascii_lowercase();
            if sample.contains("authentication required")
                || sample.contains("please visit the url to log in")
            {
                signaled_auth = true;
                let _ = tx.try_send(());
            }
        }
    }
    Ok(bytes)
}
/// Adds the platform's process-tree containment, plus on Windows `CREATE_NO_WINDOW`: the app has
/// no console of its own, so each console CLI would otherwise open a visible terminal window.
fn contain(command: &mut CommandWrap) {
    #[cfg(unix)]
    command.wrap(ProcessGroup::leader());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.wrap(JobObject).wrap(CreationFlags(CREATE_NO_WINDOW));
    }
    command.wrap(KillOnDrop);
}
async fn terminate(child: &mut dyn ChildWrapper) {
    #[cfg(unix)]
    {
        let _ = child.signal(libc::SIGTERM);
    }
    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
}

pub async fn run_help(
    executable: &Path,
    args: &[String],
    jobs: &Path,
    deadline: Duration,
) -> Result<(bool, String)> {
    private_dir(jobs)?;
    let job = tempfile::Builder::new().prefix("job-").tempdir_in(jobs)?;
    let mut command = CommandWrap::with_new(executable, |cmd| {
        cmd.args(args)
            .current_dir(job.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_clear();
        for key in [
            "PATH",
            "HOME",
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
            "SystemRoot",
            "WINDIR",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        cmd.env("LANG", "C.UTF-8").env("NO_COLOR", "1");
    });
    contain(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| Error::new("spawn", format!("Cannot start provider executable: {e}")))?;
    let output = child
        .stdout()
        .take()
        .ok_or_else(|| Error::new("spawn", "Provider stdout is unavailable"))?;
    let stderr = child
        .stderr()
        .take()
        .ok_or_else(|| Error::new("spawn", "Provider stderr is unavailable"))?;
    let (overflow, mut exceeded) = mpsc::channel(2);
    let stdout_task = tokio::spawn(bounded_read(
        output,
        256 * 1024,
        overflow.clone(),
        None,
        None,
    ));
    let stderr_task = tokio::spawn(bounded_read(
        stderr,
        256 * 1024,
        overflow.clone(),
        None,
        None,
    ));
    let outcome = tokio::select! {
        status = child.wait() => status.map_err(Error::from),
        _ = tokio::time::sleep(deadline) => Err(Error::new("timeout", "Provider --help exceeded deadline")),
        Some(()) = exceeded.recv() => Err(Error::new("output_limit", "Provider --help output exceeded limit")),
    };
    terminate(child.as_mut()).await;
    let status = match outcome {
        Ok(s) => s,
        Err(e) => {
            stdout_task.abort();
            stderr_task.abort();
            return Err(e);
        }
    };
    let out = stdout_task
        .await
        .map_err(|_| Error::new("stdout", "Help stdout failed"))??;
    let err = stderr_task
        .await
        .map_err(|_| Error::new("stderr", "Help stderr failed"))??;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out),
        String::from_utf8_lossy(&err)
    );
    Ok((status.success(), combined))
}

pub async fn run(
    executable: &Path,
    args: &[String],
    stdin: Vec<u8>,
    jobs: &Path,
    deadline: Duration,
    cancel: CancellationToken,
) -> Result<RunOutput> {
    run_with_context(
        executable,
        args,
        stdin,
        jobs,
        deadline,
        cancel,
        RunOptions::default(),
    )
    .await
}

/// Provider-specific settings for one run.
#[derive(Default)]
pub struct RunOptions {
    pub context: Option<ContextWindow>,
    pub stdout: Stdout,
    /// Variables set after the allow-list, such as Codex's private home.
    pub env: Vec<(OsString, OsString)>,
}

/// How a provider's stdout is read.
#[derive(Default)]
pub enum Stdout {
    /// Free-form output, which may contain an interactive sign-in prompt and is sniffed for one.
    #[default]
    Text,
    /// Pi's JSON event stream. Prompt echoes are dropped as they arrive. Sign-in detection skips
    /// stdout because Pi reports sign-in failures as structured assistant errors, and the
    /// remaining records hold the model's own answer, which may quote the document's text.
    PiEvents,
}

pub enum ContextWindow {
    Claude(usize),
    Antigravity(usize),
}
pub async fn run_with_context(
    executable: &Path,
    args: &[String],
    stdin: Vec<u8>,
    jobs: &Path,
    deadline: Duration,
    cancel: CancellationToken,
    RunOptions {
        context,
        stdout,
        env,
    }: RunOptions,
) -> Result<RunOutput> {
    let (stdout_filter, sniff_stdout) = match stdout {
        Stdout::Text => (None, true),
        Stdout::PiEvents => (Some(EchoFilter::default()), false),
    };
    private_dir(jobs)?;
    let job = tempfile::Builder::new().prefix("job-").tempdir_in(jobs)?;
    let mut resolved = executable.to_path_buf();
    let mut prefix = vec![];
    if cfg!(windows) && executable.extension().is_some_and(|s| s == "js") {
        let path = std::env::var_os("PATH").unwrap_or_default();
        // Pi's installer adds its private Node to the user PATH, which a running app has not seen yet.
        let pi_node = std::env::var_os("LOCALAPPDATA")
            .map(|local| PathBuf::from(local).join("pi-node/current"));
        resolved = std::env::split_paths(&path)
            .filter(|p| p.is_absolute())
            .chain(pi_node)
            .map(|p| p.join("node.exe"))
            .find(|p| p.is_file())
            .ok_or_else(|| {
                Error::new(
                    "missing_node",
                    "The approved npm CLI requires a managed Node executable on PATH",
                )
            })?;
        prefix.push(executable.to_string_lossy().into_owned());
    }
    let mut command = CommandWrap::with_new(&resolved, |cmd| {
        cmd.args(&prefix)
            .args(args)
            .current_dir(job.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_clear();
        for key in [
            "PATH",
            "HOME",
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
            "SystemRoot",
            "WINDIR",
            "TEMP",
            "TMP",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "NO_PROXY",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
            "NODE_EXTRA_CA_CERTS",
            "PI_CODING_AGENT_DIR",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        cmd.env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .env("NO_COLOR", "1");
        match &context {
            Some(ContextWindow::Claude(window)) => {
                cmd.env("CLAUDE_CODE_AUTO_COMPACT_WINDOW", window.to_string());
            }
            Some(ContextWindow::Antigravity(window)) => {
                cmd.env("AGY_CLI_AUTO_COMPACT_OVERRIDE", window.to_string());
            }
            None => {}
        }
        cmd.envs(env);
    });
    contain(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| Error::new("spawn", format!("Cannot start provider executable: {e}")))?;
    let mut input = child
        .stdin()
        .take()
        .ok_or_else(|| Error::new("spawn", "Provider stdin is unavailable"))?;
    let output = child
        .stdout()
        .take()
        .ok_or_else(|| Error::new("spawn", "Provider stdout is unavailable"))?;
    let stderr = child
        .stderr()
        .take()
        .ok_or_else(|| Error::new("spawn", "Provider stderr is unavailable"))?;
    let (overflow, mut exceeded) = mpsc::channel(2);
    let (auth_tx, mut auth_rx) = mpsc::channel(2);
    let writer = tokio::spawn(async move {
        input.write_all(&stdin).await?;
        input.shutdown().await
    });
    let stdout_task = tokio::spawn(bounded_read(
        output,
        2 * 1024 * 1024,
        overflow.clone(),
        sniff_stdout.then(|| auth_tx.clone()),
        stdout_filter,
    ));
    let stderr_task = tokio::spawn(bounded_read(
        stderr,
        8 * 1024,
        overflow.clone(),
        Some(auth_tx.clone()),
        None,
    ));
    let outcome = tokio::select! {
        status = child.wait() => status.map_err(Error::from),
        _ = cancel.cancelled() => Err(Error::new("cancelled", "Request cancelled; late results are invalid")),
        _ = tokio::time::sleep(deadline) => Err(Error::new("timeout", "Provider exceeded the request deadline")),
        Some(()) = exceeded.recv() => Err(Error::new("output_limit", "Provider output exceeded stdout/stderr limits")),
        Some(()) = auth_rx.recv() => Err(Error::new("signed_out", "Provider requires interactive sign-in. Run its auth command in a terminal and retry Test connection.")),
    };
    // Always remove surviving descendants, including after the leader returned success.
    terminate(child.as_mut()).await;
    if let Err(error) = outcome {
        writer.abort();
        let auth_prompted = if error.code == "timeout" {
            let out = if !sniff_stdout {
                stdout_task.abort();
                vec![]
            } else {
                tokio::time::timeout(Duration::from_millis(200), stdout_task)
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .and_then(|r| r.ok())
                    .unwrap_or_default()
            };
            let err = tokio::time::timeout(Duration::from_millis(200), stderr_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .and_then(|r| r.ok())
                .unwrap_or_default();
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&out),
                String::from_utf8_lossy(&err)
            )
            .to_ascii_lowercase();
            combined.contains("authentication required")
                || combined.contains("please visit the url to log in")
        } else {
            stdout_task.abort();
            stderr_task.abort();
            false
        };
        if auth_prompted {
            return Err(Error::new(
                "signed_out",
                "Provider requires interactive sign-in. Run its auth command in a terminal and retry Test connection.",
            ));
        }
        return Err(error);
    }
    let status = outcome?;
    let join_limit = Duration::from_secs(2);
    let collect = async {
        writer
            .await
            .map_err(|_| Error::new("stdin", "Provider stdin task failed"))??;
        let stdout = stdout_task
            .await
            .map_err(|_| Error::new("stdout", "Provider stdout task failed"))??;
        let stderr = stderr_task
            .await
            .map_err(|_| Error::new("stderr", "Provider stderr task failed"))??;
        let stdout = String::from_utf8(stdout)
            .map_err(|_| Error::new("encoding", "Provider stdout is not UTF-8"))?;
        let stderr = String::from_utf8_lossy(&stderr);
        let lower = stderr.to_ascii_lowercase();
        let auth_hint = if lower.contains("not logged in") {
            Some(false)
        } else if status.success()
            && (lower.contains("logged in using") || lower.contains("logged in with"))
        {
            Some(true)
        } else {
            None
        };
        Ok(RunOutput {
            stdout,
            stderr: redact(&stderr),
            success: status.success(),
            auth_hint,
        })
    };
    tokio::time::timeout(join_limit, collect)
        .await
        .map_err(|_| {
            Error::new(
                "pipe_timeout",
                "Provider pipe did not close after process-tree termination",
            )
        })?
}

pub fn neutral_root(app_data: &Path) -> PathBuf {
    app_data.join("jobs")
}

#[cfg(test)]
mod tests {
    use super::EchoFilter;

    fn filtered(chunks: &[&[u8]]) -> String {
        let mut filter = EchoFilter::default();
        let mut out = vec![];
        for chunk in chunks {
            filter.push(chunk, &mut out);
        }
        filter.finish(&mut out);
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn echo_filter_drops_prompt_copies_and_keeps_every_other_record() {
        let huge = "x".repeat(100_000);
        let user = format!(
            "{{\"type\":\"message_end\",\"message\":{{\"role\":\"user\",\"content\":\"{huge}\"}}}}\n"
        );
        let stream = [
            "{\"type\":\"session\",\"id\":\"s\"}\n",
            "{\"type\":\"message_start\",\"message\":{\"role\":\"system\",\"content\":\"\"}}\n",
            &user,
            "{\"type\":\"tool_execution_start\",\"toolName\":\"bash\"}\n",
            "{\"type\":\"message_end\",\"message\":{\"role\":\"assistant\",\"content\":[]}}\n",
            &format!("{{\"type\":\"agent_end\",\"messages\":[\"{huge}\"]}}\n"),
            "{\"type\":\"agent_settled\",\"aborted\":false}",
        ]
        .concat();
        let expected = "{\"type\":\"session\",\"id\":\"s\"}\n{\"type\":\"tool_execution_start\",\"toolName\":\"bash\"}\n{\"type\":\"message_end\",\"message\":{\"role\":\"assistant\",\"content\":[]}}\n{\"type\":\"agent_settled\",\"aborted\":false}";
        assert_eq!(filtered(&[stream.as_bytes()]), expected);
        // Record boundaries and prefixes split across reads give the same result.
        let bytes = stream.as_bytes();
        let pieces: Vec<&[u8]> = bytes.chunks(7).collect();
        assert_eq!(filtered(&pieces), expected);
    }
}
