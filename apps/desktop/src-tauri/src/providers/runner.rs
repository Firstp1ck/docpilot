use crate::{
    error::{Error, Result},
    storage::private_dir,
};
use process_wrap::tokio::*;
use std::{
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
async fn bounded_read<R: AsyncRead + Unpin>(
    mut reader: R,
    cap: usize,
    overflow: mpsc::Sender<()>,
    auth_prompt: Option<mpsc::Sender<()>>,
) -> std::io::Result<Vec<u8>> {
    let mut bytes = vec![];
    let mut buf = [0u8; 4096];
    let mut signaled_auth = false;
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        if bytes.len() + n > cap {
            let _ = overflow.try_send(());
            return Err(std::io::Error::other("Provider output cap exceeded"));
        }
        bytes.extend_from_slice(&buf[..n]);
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
    #[cfg(unix)]
    command.wrap(ProcessGroup::leader());
    #[cfg(windows)]
    command.wrap(JobObject);
    command.wrap(KillOnDrop);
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
    let stdout_task = tokio::spawn(bounded_read(output, 256 * 1024, overflow.clone(), None));
    let stderr_task = tokio::spawn(bounded_read(stderr, 256 * 1024, overflow.clone(), None));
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
    run_with_context(executable, args, stdin, jobs, deadline, cancel, None).await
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
    context: Option<ContextWindow>,
) -> Result<RunOutput> {
    private_dir(jobs)?;
    let job = tempfile::Builder::new().prefix("job-").tempdir_in(jobs)?;
    let mut resolved = executable.to_path_buf();
    let mut prefix = vec![];
    if cfg!(windows) && executable.extension().is_some_and(|s| s == "js") {
        let path = std::env::var_os("PATH").unwrap_or_default();
        resolved = std::env::split_paths(&path)
            .filter(|p| p.is_absolute())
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
    });
    #[cfg(unix)]
    command.wrap(ProcessGroup::leader());
    #[cfg(windows)]
    command.wrap(JobObject);
    command.wrap(KillOnDrop);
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
        Some(auth_tx.clone()),
    ));
    let stderr_task = tokio::spawn(bounded_read(
        stderr,
        8 * 1024,
        overflow.clone(),
        Some(auth_tx.clone()),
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
            let out = tokio::time::timeout(Duration::from_millis(200), stdout_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .and_then(|r| r.ok())
                .unwrap_or_default();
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
