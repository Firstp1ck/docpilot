#[cfg(windows)]
use crate::storage::atomic_write;
use crate::{
    error::{Error, Result},
    providers::Provider,
    storage::private_dir,
};
use std::path::Path;
#[cfg(windows)]
use std::path::PathBuf;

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
#[cfg(windows)]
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
