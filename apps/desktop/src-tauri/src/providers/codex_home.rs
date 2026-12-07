//! A private Codex home for DocPilot's Codex runs.
//!
//! Codex always adds `$CODEX_HOME/AGENTS.md` (the user's global agent instructions) to the
//! model's context, and no setting turns that off; `--ignore-user-config` only skips
//! `config.toml`. DocPilot therefore runs Codex with `CODEX_HOME` and `HOME` pointing at its own
//! directory. The directory's only planted entry is a symbolic link to the user's `auth.json`, so
//! Codex still uses the user's sign-in and writes refreshed tokens through the link to the real
//! file, while their agent instructions, skills and config never reach a request.

use crate::{error::Result, storage::private_dir};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

const AUTH_FILE: &str = "auth.json";

/// How the private home reaches the user's Codex sign-in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Auth {
    /// `auth.json` links to the user's own file, which may not exist until they sign in.
    Linked,
    /// `auth.json` is a regular file, written by a `codex login` run inside the private home.
    Private,
    /// This system refused the link (Windows without Developer Mode), so the user must sign in
    /// inside the private home.
    Unlinked,
}

pub struct CodexHome {
    pub path: PathBuf,
    pub auth: Auth,
}

impl CodexHome {
    /// Environment overrides applied after the runner's allow-list.
    pub fn env(&self) -> Vec<(OsString, OsString)> {
        let home = self.path.clone().into_os_string();
        ["CODEX_HOME", "HOME", "USERPROFILE"]
            .into_iter()
            .map(|key| (key.into(), home.clone()))
            .collect()
    }

    /// A copyable command that signs in inside the private home, for systems where the sign-in
    /// link could not be created.
    pub fn login_command(&self) -> String {
        let path = self.path.to_string_lossy();
        if cfg!(windows) {
            format!(
                "$env:CODEX_HOME='{}'; codex login",
                path.replace('\'', "''")
            )
        } else {
            format!("CODEX_HOME='{}' codex login", path.replace('\'', r"'\''"))
        }
    }
}

/// The user's own Codex home: `CODEX_HOME`, otherwise `.codex` in their home directory.
pub fn user_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|home| Path::new(&home).join(".codex"))
        })
}

/// Creates or repairs DocPilot's private Codex home under `app_data`.
pub fn prepare(app_data: &Path) -> Result<CodexHome> {
    let path = app_data.join("codex-home");
    let auth = match user_home() {
        Some(user) if user != path => link_auth(&path, &user.join(AUTH_FILE))?,
        _ => {
            private_dir(&path)?;
            Auth::Unlinked
        }
    };
    Ok(CodexHome { path, auth })
}

/// Points `home/auth.json` at `target`, replacing a stale link atomically.
fn link_auth(home: &Path, target: &Path) -> Result<Auth> {
    private_dir(home)?;
    let auth = home.join(AUTH_FILE);
    match std::fs::symlink_metadata(&auth) {
        Ok(meta) if meta.file_type().is_symlink() => {
            if std::fs::read_link(&auth)? == target {
                return Ok(Auth::Linked);
            }
        }
        Ok(_) => return Ok(Auth::Private),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    // A uniquely named link renamed over the old one, so concurrent status checks and requests
    // never see a missing auth.json.
    let stage = home.join(format!("{AUTH_FILE}.{}.link", uuid::Uuid::new_v4()));
    if let Err(e) = symlink(target, &stage) {
        if cfg!(windows) {
            return Ok(Auth::Unlinked);
        }
        return Err(e.into());
    }
    if let Err(e) = std::fs::rename(&stage, &auth) {
        let _ = std::fs::remove_file(&stage);
        return Err(e.into());
    }
    Ok(Auth::Linked)
}

#[cfg(unix)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}
#[cfg(windows)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(target, link)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn links_the_sign_in_relinks_a_moved_home_and_keeps_a_private_sign_in() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("codex-home");
        let first = temp.path().join("first/auth.json");
        let second = temp.path().join("second/auth.json");

        // The user's file may not exist yet; the link starts working once they sign in.
        assert_eq!(link_auth(&home, &first).unwrap(), Auth::Linked);
        assert_eq!(std::fs::read_link(home.join(AUTH_FILE)).unwrap(), first);
        std::fs::create_dir_all(first.parent().unwrap()).unwrap();
        std::fs::write(&first, "fixture sign-in").unwrap();
        assert_eq!(
            std::fs::read_to_string(home.join(AUTH_FILE)).unwrap(),
            "fixture sign-in"
        );

        assert_eq!(link_auth(&home, &first).unwrap(), Auth::Linked);
        assert_eq!(link_auth(&home, &second).unwrap(), Auth::Linked);
        assert_eq!(std::fs::read_link(home.join(AUTH_FILE)).unwrap(), second);
        let entries: Vec<_> = std::fs::read_dir(&home)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(entries, [AUTH_FILE]);

        std::fs::remove_file(home.join(AUTH_FILE)).unwrap();
        std::fs::write(home.join(AUTH_FILE), "private sign-in").unwrap();
        assert_eq!(link_auth(&home, &first).unwrap(), Auth::Private);
        assert_eq!(
            std::fs::read_to_string(home.join(AUTH_FILE)).unwrap(),
            "private sign-in"
        );
    }

    #[test]
    fn login_command_quotes_the_private_home() {
        let home = CodexHome {
            path: PathBuf::from("/data/it's here/codex-home"),
            auth: Auth::Unlinked,
        };
        assert_eq!(
            home.login_command(),
            r"CODEX_HOME='/data/it'\''s here/codex-home' codex login"
        );
    }
}
