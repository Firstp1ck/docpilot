pub mod package;
use crate::{
    error::{Error, Result},
    storage::{atomic_write, hash, private_dir, sync_parent},
};
use package::{MAX_FILE, Manifest, validate_docx_package};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PublishState {
    Draft,
    Pending {
        destination: PathBuf,
        hash: String,
    },
    Published {
        destination: PathBuf,
        hash: String,
    },
    Conflict {
        destination: PathBuf,
        #[serde(default)]
        reason: Option<String>,
    },
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RecoveryState {
    #[default]
    Ready,
    RecoveredCheckpoint,
    NeedsRecovery {
        reason: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub original_path: PathBuf,
    pub original_hash: String,
    pub working_copy_path: PathBuf,
    pub checkpoint_hash: String,
    pub manifest: Manifest,
    pub publish_state: PublishState,
    #[serde(default)]
    pub recovery_state: RecoveryState,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDocument {
    pub session: Session,
    pub bytes: Vec<u8>,
}
pub struct Documents {
    root: PathBuf,
    sessions: BTreeMap<String, Session>,
}
impl Documents {
    pub fn load(root: PathBuf) -> Result<Self> {
        private_dir(&root)?;
        let journal = root.join("sessions.json");
        let sessions = if journal.exists() {
            serde_json::from_slice(&fs::read(journal)?)?
        } else {
            BTreeMap::new()
        };
        let mut this = Self { root, sessions };
        for session in this.sessions.values_mut() {
            // Older journals omitted review structure and resolved relationship consumers.
            // Rebuild only from bytes proven to be the original, never from edited drafts.
            if session.manifest.needs_semantic_upgrade() {
                let original = [&session.original_path, &session.working_copy_path]
                    .into_iter()
                    .filter_map(|path| read_bounded(path).ok())
                    .find(|bytes| hash(bytes) == session.original_hash);
                if let Some(bytes) = original
                    && hash(&bytes) == session.original_hash
                    && let Ok(package) = validate_docx_package(&bytes, None)
                {
                    session.manifest = package.manifest;
                }
            }
            match read_bounded(&session.working_copy_path).and_then(|bytes| validate_docx_package(&bytes, Some(&session.manifest)).map(|_| bytes)) {
                Ok(bytes) => {
                    let actual = hash(&bytes);
                    if actual != session.checkpoint_hash {
                        session.checkpoint_hash = actual;
                        session.recovery_state = RecoveryState::RecoveredCheckpoint;
                    } else if matches!(session.recovery_state, RecoveryState::NeedsRecovery { .. }) {
                        session.recovery_state = RecoveryState::Ready;
                    }
                }
                Err(_) => session.recovery_state = RecoveryState::NeedsRecovery { reason: "Working copy is missing or failed validation; reopen the untouched original or recover a verified checkpoint".into() },
            }
            if let PublishState::Pending {
                destination,
                hash: digest,
            } = &session.publish_state
            {
                let observed = read_bounded(destination);
                session.publish_state = if destination.try_exists().unwrap_or(true)
                    || observed.is_ok()
                {
                    if observed.as_ref().is_ok_and(|bytes| hash(bytes) == *digest) {
                        PublishState::Published {
                            destination: destination.clone(),
                            hash: digest.clone(),
                        }
                    } else {
                        PublishState::Conflict {
                            destination: destination.clone(),
                            reason: Some(match observed {
                                Ok(_) => {
                                    "Destination contains different bytes; choose a new filename"
                                        .into()
                                }
                                Err(error) => format!(
                                    "Cannot verify pending destination: {}. Working checkpoint retained; choose a new filename",
                                    error.message
                                ),
                            }),
                        }
                    }
                } else {
                    PublishState::Draft
                };
            }
        }
        this.persist()?;
        Ok(this)
    }
    fn persist(&self) -> Result<()> {
        atomic_write(
            &self.root.join("sessions.json"),
            &serde_json::to_vec_pretty(&self.sessions)?,
        )
    }
    pub fn list(&self) -> Vec<Session> {
        self.sessions.values().cloned().collect()
    }
    pub fn get(&self, id: &str) -> Result<&Session> {
        self.sessions
            .get(id)
            .ok_or_else(|| Error::new("session", "Unknown document session"))
    }
    pub fn open(&mut self, path: &Path) -> Result<OpenedDocument> {
        let path = fs::canonicalize(path)?;
        let bytes = read_bounded(&path)?;
        let package = validate_docx_package(&bytes, None)?;
        let digest = hash(&bytes);
        let previous = self
            .sessions
            .values()
            .filter(|s| s.original_path == path && s.original_hash == digest)
            .max_by_key(|s| {
                fs::metadata(&s.working_copy_path)
                    .and_then(|m| m.modified())
                    .ok()
            });
        if let Some(session) = previous
            && let Ok(opened) = self.resume(&session.id)
        {
            return Ok(opened);
        }
        // Recovery from an untouched original must preserve the damaged draft.
        let history = previous.and_then(|s| {
            crate::agent_session::Transcript::load(
                &s.working_copy_path.with_file_name("agent-session.json"),
                &s.id,
            )
            .ok()
        });
        let id = Uuid::new_v4().to_string();
        let dir = self.root.join(&id);
        private_dir(&dir)?;
        let working_copy_path = dir.join("working.docx");
        atomic_write(&working_copy_path, &bytes)?;
        if let Some(history) = history {
            history
                .recovered_for(&id)
                .save(&dir.join("agent-session.json"))?;
        }
        let session = Session {
            id: id.clone(),
            original_path: path,
            original_hash: digest.clone(),
            working_copy_path,
            checkpoint_hash: digest,
            manifest: package.manifest,
            publish_state: PublishState::Draft,
            recovery_state: RecoveryState::Ready,
        };
        self.sessions.insert(id, session.clone());
        self.persist()?;
        Ok(OpenedDocument { session, bytes })
    }
    pub fn resume(&self, id: &str) -> Result<OpenedDocument> {
        let session = self.get(id)?;
        let bytes = read_bounded(&session.working_copy_path)?;
        validate_docx_package(&bytes, Some(&session.manifest))?;
        if hash(&bytes) != session.checkpoint_hash {
            return Err(Error::new(
                "checkpoint_changed",
                "Working copy changed outside this session; restart to reconcile recovery",
            ));
        }
        Ok(OpenedDocument {
            session: session.clone(),
            bytes,
        })
    }
    pub fn checkpoint(&mut self, id: &str, bytes: &[u8]) -> Result<Session> {
        let session = self.get(id)?;
        validate_docx_package(bytes, Some(&session.manifest))?;
        atomic_write(&session.working_copy_path, bytes)?;
        let session = self.sessions.get_mut(id).unwrap();
        session.checkpoint_hash = hash(bytes);
        session.publish_state = PublishState::Draft;
        session.recovery_state = RecoveryState::Ready;
        let out = session.clone();
        self.persist()?;
        Ok(out)
    }
    pub fn publish(&mut self, id: &str, bytes: &[u8], destination: &Path) -> Result<Session> {
        let session = self.get(id)?.clone();
        validate_docx_package(bytes, Some(&session.manifest))?;
        let parent = fs::canonicalize(
            destination
                .parent()
                .ok_or_else(|| Error::new("destination", "Choose a destination folder"))?,
        )?;
        let destination = parent.join(
            destination
                .file_name()
                .ok_or_else(|| Error::new("destination", "Choose a DOCX filename"))?,
        );
        if destination
            .extension()
            .is_none_or(|s| !s.eq_ignore_ascii_case("docx"))
        {
            return Err(Error::new("destination", "Choose a .docx filename"));
        }
        if destination.exists() {
            return Err(Error::new(
                "collision",
                "A file already exists at this destination. Choose a new name.",
            ));
        }
        let original;
        let bytes = if hash(bytes) == session.original_hash {
            original = read_bounded(&session.original_path)?;
            if hash(&original) != session.original_hash {
                return Err(Error::new(
                    "source_changed",
                    "Original source changed externally. Choose a new session before publishing.",
                ));
            }
            original.as_slice()
        } else {
            bytes
        };
        let mut stage = tempfile::NamedTempFile::new_in(&parent)?;
        stage.write_all(bytes)?;
        stage.as_file().sync_all()?;
        validate_docx_package(&read_bounded(stage.path())?, Some(&session.manifest))?;
        let digest = hash(bytes);
        self.sessions.get_mut(id).unwrap().publish_state = PublishState::Pending {
            destination: destination.clone(),
            hash: digest.clone(),
        };
        self.persist()?;
        stage.persist_noclobber(&destination).map_err(|e| {
            Error::new(
                if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                    "collision"
                } else {
                    "publish"
                },
                format!(
                    "Cannot publish reviewed copy; choose a new name or location: {}",
                    e.error
                ),
            )
        })?;
        sync_parent(&parent)?;
        self.sessions.get_mut(id).unwrap().publish_state = PublishState::Published {
            destination,
            hash: digest,
        };
        self.persist()?;
        Ok(self.get(id)?.clone())
    }
}
pub fn read_bounded(path: &Path) -> Result<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path)?;
    if file.metadata()?.len() > MAX_FILE as u64 {
        return Err(Error::new("file_limit", "File exceeds 25 MiB"));
    }
    let mut bytes = vec![];
    file.take((MAX_FILE + 1) as u64).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILE {
        return Err(Error::new("file_limit", "File exceeds 25 MiB"));
    }
    Ok(bytes)
}
