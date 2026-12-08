use docpilot_lib::providers::Provider;
use std::path::PathBuf;

pub fn prepare_codex_home(_app_data: &std::path::Path) {
    #[cfg(windows)]
    {
        // Exercise the supported private sign-in without requiring Windows symlink privileges.
        let home = _app_data.join("codex-home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("auth.json"), br#"{"fixture":true}"#).unwrap();
    }
}

pub fn fake_dir() -> PathBuf {
    let fixtures =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../tests/fixtures/fake-clis");
    #[cfg(not(windows))]
    {
        fixtures
    }
    #[cfg(windows)]
    {
        use std::{os::windows::process::CommandExt, process::Command, sync::OnceLock};
        static LAUNCHERS: OnceLock<PathBuf> = OnceLock::new();
        LAUNCHERS
            .get_or_init(|| {
                // Windows cannot execute the Unix shebang fixtures. Keep their Python behavior
                // behind native launchers so the production runner and its Job Object stay in use.
                let output_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("target/test-fixtures")
                    .join(std::process::id().to_string());
                std::fs::create_dir_all(&output_dir).unwrap();
                let python = Command::new("python3")
                    .args(["-X", "utf8", "-c", "import sys; print(sys.executable)"])
                    .creation_flags(0x0800_0000)
                    .output()
                    .expect("Python 3 is required for the fake providers");
                assert!(python.status.success());
                let python = String::from_utf8(python.stdout).unwrap();
                let launcher = output_dir.join("fake-provider.exe");
                let compiler = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
                let compiled = Command::new(compiler)
                    .arg(
                        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                            .join("tests/support/windows-fake-cli.rs"),
                    )
                    .args(["--edition=2024", "--crate-name", "fake_provider", "-o"])
                    .arg(&launcher)
                    .env("DOCPILOT_FAKE_CLI_DIR", &fixtures)
                    .env("DOCPILOT_FAKE_PYTHON", python.trim())
                    .creation_flags(0x0800_0000)
                    .output()
                    .expect("The installed Rust compiler must build the fixture launcher");
                assert!(
                    compiled.status.success(),
                    "{}",
                    String::from_utf8_lossy(&compiled.stderr)
                );
                for provider in Provider::ALL {
                    std::fs::copy(
                        &launcher,
                        output_dir.join(format!("{}.exe", provider.name())),
                    )
                    .unwrap();
                }
                std::fs::remove_file(launcher).unwrap();
                output_dir
            })
            .clone()
    }
}

pub fn fake(provider: Provider) -> PathBuf {
    fake_dir().join(if cfg!(windows) {
        format!("{}.exe", provider.name())
    } else {
        provider.name().into()
    })
}
