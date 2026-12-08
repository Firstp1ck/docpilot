#![windows_subsystem = "windows"]

use std::{env, os::windows::process::CommandExt, path::Path, process::Command};

fn main() {
    let executable = env::current_exe().unwrap();
    let provider = executable.file_stem().unwrap();
    let script = Path::new(env!("DOCPILOT_FAKE_CLI_DIR")).join(provider);
    let status = Command::new(env!("DOCPILOT_FAKE_PYTHON"))
        .args(["-X", "utf8"])
        .arg(script)
        .args(env::args_os().skip(1))
        .creation_flags(0x0800_0000)
        .status()
        .expect("Cannot run the deterministic Python fixture");
    std::process::exit(status.code().unwrap_or(1));
}
