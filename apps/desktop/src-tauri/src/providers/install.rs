use crate::{
    error::{Error, Result},
    providers::{Provider, runner},
    storage::{atomic_write, hash, private_dir},
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallRoute {
    Native,
    Script,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPlan {
    pub provider: Provider,
    pub route: InstallRoute,
    pub command: Vec<String>,
    pub script_url: Option<String>,
    pub requires_digest_approval: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub stage: String,
    pub detail: String,
    pub digest: Option<String>,
}
/// The vendor's install script location without its extension; each vendor serves `.ps1` for
/// Windows and `.sh` for Linux and macOS.
fn vendor_script(provider: Provider) -> &'static str {
    match provider {
        Provider::Claude => "https://claude.ai/install",
        Provider::Codex => "https://chatgpt.com/codex/install",
        Provider::Agy => "https://antigravity.google/cli/install",
        Provider::Pi => "https://pi.dev/install",
    }
}
/// The vendor's one-line install command for this platform's usual shell: PowerShell on Windows,
/// otherwise a POSIX shell. Shown for the user to run, never run by DocPilot.
pub fn install_command(provider: Provider) -> String {
    let script = vendor_script(provider);
    if cfg!(windows) {
        format!("irm {script}.ps1 | iex")
    } else {
        format!("curl -fsSL {script}.sh | bash")
    }
}
pub fn plan(provider: Provider, route: InstallRoute) -> Result<InstallPlan> {
    let url = format!("{}.ps1", vendor_script(provider));
    let command = match (&route, provider) {
        (InstallRoute::Native, Provider::Claude) => [
            "winget",
            "install",
            "--exact",
            "--id",
            "Anthropic.ClaudeCode",
            "--source",
            "winget",
        ]
        .map(str::to_string)
        .to_vec(),
        (InstallRoute::Script, _) | (InstallRoute::Native, _) => [
            "powershell.exe",
            "-NoLogo",
            "-NoProfile",
            "-File",
            "<private-staging>/installer.ps1",
        ]
        .map(str::to_string)
        .to_vec(),
    };
    let script = command[0] == "powershell.exe";
    Ok(InstallPlan {
        provider,
        route,
        command,
        script_url: script.then_some(url),
        requires_digest_approval: script,
    })
}
fn system_program(name: &str) -> Result<PathBuf> {
    // A fixed executable name, resolved only through absolute PATH entries and standard OS locations.
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<_> = std::env::split_paths(&path)
        .filter(|p| p.is_absolute())
        .collect();
    if let Some(root) = std::env::var_os("SystemRoot") {
        dirs.push(PathBuf::from(root).join("System32/WindowsPowerShell/v1.0"));
    }
    dirs.into_iter().map(|p| p.join(name)).find(|p| p.is_file()).ok_or_else(|| Error::new("installer_prerequisite", format!("Required CLI executable {name} is unavailable; ask IT for a managed installation")))
}
pub async fn install(
    provider: Provider,
    route: InstallRoute,
    approved_digest: Option<String>,
    app_data: &Path,
    cancel: CancellationToken,
    progress: impl Fn(InstallProgress),
) -> Result<()> {
    if !cfg!(windows) {
        return Err(Error::new(
            "windows_only",
            "In-app CLI installation is supported on Windows; install the CLI with your Linux package manager",
        ));
    }
    let plan = plan(provider, route)?;
    progress(InstallProgress {
        stage: "preparing".into(),
        detail: "Preparing the selected CLI installer".into(),
        digest: None,
    });
    let stage_root = app_data.join("installers");
    private_dir(&stage_root)?;
    let stage = tempfile::Builder::new()
        .prefix("install-")
        .tempdir_in(&stage_root)?;
    let (program, args) = if let Some(url) = plan.script_url {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| Error::new("installer_network", e.to_string()))?;
        let mut response = tokio::select! {
            _ = cancel.cancelled() => return Err(Error::new("cancelled", "Installation cancelled")),
            result = client.get(url).send() => result.map_err(|_| Error::new("installer_network", "Cannot download the fixed vendor installer URL"))?,
        };
        if !response.status().is_success() {
            return Err(Error::new(
                "installer_network",
                format!(
                    "Vendor installer download returned {}; ask IT for a managed binary",
                    response.status()
                ),
            ));
        }
        let mut bytes = vec![];
        loop {
            let chunk = tokio::select! { _ = cancel.cancelled() => return Err(Error::new("cancelled", "Installation cancelled")), chunk = response.chunk() => chunk.map_err(|_| Error::new("installer_network", "Installer download was interrupted"))? };
            let Some(chunk) = chunk else {
                break;
            };
            if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
                return Err(Error::new(
                    "installer_limit",
                    "Installer script exceeds 2 MiB",
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        let digest = hash(&bytes);
        let path = stage.path().join("installer.ps1");
        atomic_write(&path, &bytes)?;
        progress(InstallProgress { stage: "integrity".into(), detail: "Vendor script staged; verify its SHA-256 against the IT-approved manifest before execution".into(), digest: Some(digest.clone()) });
        if approved_digest.as_deref() != Some(digest.as_str()) {
            return Err(Error::new(
                "installer_integrity",
                format!(
                    "Installer SHA-256 {digest} has no matching approved manifest digest; no script was executed"
                ),
            ));
        }
        (
            system_program("powershell.exe")?,
            vec![
                "-NoLogo".into(),
                "-NoProfile".into(),
                "-File".into(),
                path.to_string_lossy().into_owned(),
            ],
        )
    } else {
        (system_program("winget.exe")?, plan.command[1..].to_vec())
    };
    progress(InstallProgress {
        stage: "running".into(),
        detail: "Running the approved CLI installer; cancellation terminates its process tree"
            .into(),
        digest: None,
    });
    let result = runner::run(
        &program,
        &args,
        vec![],
        &app_data.join("jobs"),
        Duration::from_secs(300),
        cancel,
    )
    .await?;
    if !result.success {
        return Err(Error::new(
            if result.stderr.contains("policy_blocked") {
                "policy_blocked"
            } else {
                "installer_failed"
            },
            result.stderr,
        ));
    }
    progress(InstallProgress {
        stage: "complete".into(),
        detail: "Installer exited successfully; inspect the CLI version and sign-in status next"
            .into(),
        digest: None,
    });
    Ok(())
}
pub fn open_auth_terminal(provider: Provider, app_data: &Path) -> Result<()> {
    use std::process::Command;
    #[cfg(not(windows))]
    use std::process::Stdio;
    let root = app_data.join("auth-terminal");
    private_dir(&root)?;
    let exe = crate::providers::detect(provider).ok_or_else(|| {
        Error::new(
            "missing_provider",
            "Install the CLI before opening its sign-in terminal",
        )
    })?;
    let mut command;
    #[cfg(windows)]
    {
        // The script contains only a resolved executable path and fixed auth arguments.
        let path = root.join("auth.ps1");
        let (program, prefix) = if exe.extension().is_some_and(|s| s == "js") {
            (
                system_program("node.exe")?,
                format!(" '{}'", exe.to_string_lossy().replace('\'', "''")),
            )
        } else {
            (exe, String::new())
        };
        let quoted = program.to_string_lossy().replace('\'', "''");
        let args = match provider {
            Provider::Claude => " auth login",
            Provider::Codex => " login",
            Provider::Agy | Provider::Pi => "",
        };
        atomic_write(&path, format!("& '{quoted}'{prefix}{args}\n").as_bytes())?;
        command = Command::new(system_program("powershell.exe")?);
        command
            .args(["-NoLogo", "-NoProfile", "-NoExit", "-File"])
            .arg(path);
        // Sign-in is interactive, so it gets its own visible console. Leaving the standard handles
        // unset lets that console supply them; redirecting stdin would end PowerShell at once.
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        command.creation_flags(CREATE_NEW_CONSOLE);
    }
    #[cfg(not(windows))]
    {
        let terminal = [
            "/usr/bin/x-terminal-emulator",
            "/usr/bin/konsole",
            "/usr/bin/xterm",
        ]
        .into_iter()
        .find(|p| Path::new(p).is_file())
        .ok_or_else(|| {
            Error::new(
                "terminal",
                "No supported terminal is installed; copy the authentication command",
            )
        })?;
        command = Command::new(terminal);
        command.arg("-e").arg(exe);
        match provider {
            Provider::Claude => {
                command.args(["auth", "login"]);
            }
            Provider::Codex => {
                command.arg("login");
            }
            Provider::Agy | Provider::Pi => (),
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
    }
    command.current_dir(root).spawn()?;
    Ok(())
}
