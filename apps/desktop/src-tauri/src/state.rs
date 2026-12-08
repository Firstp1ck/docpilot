use crate::{
    agent_session::{self, Transcript},
    documents::Documents,
    error::{Error, Result},
    prompt::{self, Action},
    providers::{
        Adapter, Provider, ProviderStatus,
        cache::{CacheKey, CompletionCache},
        runner,
    },
    references::{Broker, References},
    skill::{ApprovedSkill, Skills},
    storage::{hash, private_dir},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio_util::sync::CancellationToken;

pub fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex.lock().map_err(|_| {
        Error::new(
            "state",
            "Application state is unavailable; restart and recover the working copy",
        )
    })
}
struct Job {
    token: CancellationToken,
    slot: String,
    generation: u64,
}
pub(crate) struct JobGuard<'a> {
    state: &'a AppState,
    id: String,
    generation: u64,
    token: CancellationToken,
}
impl Drop for JobGuard<'_> {
    fn drop(&mut self) {
        self.token.cancel();
        if let Ok(mut jobs) = self.state.jobs.lock()
            && jobs
                .get(&self.id)
                .is_some_and(|j| j.generation == self.generation)
        {
            jobs.remove(&self.id);
        }
    }
}
#[derive(Clone, PartialEq, Eq)]
struct Qualification {
    executable: PathBuf,
    version: String,
    policy: String,
}
pub struct AppState {
    pub root: PathBuf,
    pub documents: Mutex<Documents>,
    pub references: Mutex<Option<References>>,
    pub attachments: Mutex<crate::attachments::Attachments>,
    pub drops: Mutex<crate::attachments::FileDrops>,
    pub skills: Mutex<Skills>,
    pub statuses: Mutex<BTreeMap<Provider, ProviderStatus>>,
    pub cache: Mutex<CompletionCache>,
    qualifications: Mutex<BTreeMap<Provider, Qualification>>,
    jobs: Mutex<BTreeMap<String, Job>>,
    generation: AtomicU64,
    session_gates: Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>,
    session_usage: Mutex<BTreeMap<String, crate::providers::context::Usage>>,
    default_windows: Mutex<BTreeMap<Provider, usize>>,
    pub unsaved_changes: AtomicBool,
    pub allow_close: AtomicBool,
}
struct CompactionOptions<'a> {
    budget: usize,
    evidence: &'a Value,
    generation: u64,
    token: &'a CancellationToken,
    progress: &'a Option<ProgressSink>,
    force: bool,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiRequest {
    pub request_id: String,
    pub provider: Provider,
    pub model: Option<String>,
    pub thinking_effort: Option<crate::providers::ThinkingEffort>,
    pub action: Action,
    pub doc_id: Option<String>,
    pub snapshot: String,
    pub context: Value,
    pub intent: String,
    pub manual: bool,
    pub block_id: Option<String>,
    pub offset: Option<usize>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProgress {
    pub stage: String,
    pub detail: String,
}
pub type ProgressSink = Arc<dyn Fn(AiProgress) + Send + Sync>;

// Native code units preserve folder names that JSON strings cannot represent.
#[derive(PartialEq, Eq, Serialize, Deserialize)]
enum StoredReferencePath {
    #[cfg(unix)]
    Unix(Vec<u8>),
    #[cfg(windows)]
    Windows(Vec<u16>),
}
impl StoredReferencePath {
    fn from_path(path: &std::path::Path) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            Self::Unix(path.as_os_str().as_bytes().to_vec())
        }
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            Self::Windows(path.as_os_str().encode_wide().collect())
        }
    }
    fn into_path(self) -> PathBuf {
        match self {
            #[cfg(unix)]
            Self::Unix(bytes) => {
                use std::os::unix::ffi::OsStringExt;
                std::ffi::OsString::from_vec(bytes).into()
            }
            #[cfg(windows)]
            Self::Windows(wide) => {
                use std::os::windows::ffi::OsStringExt;
                std::ffi::OsString::from_wide(&wide).into()
            }
        }
    }
}
#[derive(Serialize, Deserialize)]
struct StoredReferenceConsent {
    root: StoredReferencePath,
    provider: Provider,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiResponse {
    pub request_id: String,
    pub generation: u64,
    pub doc_id: Option<String>,
    pub snapshot: String,
    pub skill_hash: Option<String>,
    pub output: Value,
    pub sources: Vec<crate::references::Chunk>,
    pub warnings: Vec<String>,
    pub usage: Option<crate::providers::context::Usage>,
    pub session: Option<crate::providers::context::ContextStatus>,
}
impl AppState {
    pub fn new(root: PathBuf) -> Result<Self> {
        private_dir(&root)?;
        let reference_path = Self::read_reference_root(&root)?;
        // A disconnected drive must not prevent opening documents or settings.
        let references = reference_path.and_then(|path| {
            let mut references = References::select(&path).ok()?;
            references.scan().ok()?;
            Some(references)
        });
        Ok(Self {
            documents: Mutex::new(Documents::load(root.join("sessions"))?),
            references: Mutex::new(references),
            attachments: Mutex::new(Default::default()),
            drops: Mutex::new(Default::default()),
            skills: Mutex::new(Skills::new(root.clone())?),
            statuses: Mutex::new(BTreeMap::new()),
            root,
            cache: Mutex::new(CompletionCache::default()),
            qualifications: Mutex::new(BTreeMap::new()),
            jobs: Mutex::new(BTreeMap::new()),
            generation: AtomicU64::new(0),
            session_gates: Mutex::new(BTreeMap::new()),
            session_usage: Mutex::new(BTreeMap::new()),
            default_windows: Mutex::new(BTreeMap::new()),
            unsaved_changes: AtomicBool::new(false),
            allow_close: AtomicBool::new(false),
        })
    }
    fn effective_window(
        &self,
        doc_id: &str,
        provider: Provider,
        model: Option<&str>,
    ) -> Result<Option<usize>> {
        let (model, fallback) = crate::providers::context::resolve(provider, model);
        Ok(lock(&self.session_usage)?
            .get(&Self::usage_key(doc_id, provider, &model))
            .and_then(|u| u.context_window)
            .or(fallback)
            .or(if model == "Provider default" {
                lock(&self.default_windows)?.get(&provider).copied()
            } else {
                None
            }))
    }
    fn session_path(&self, doc_id: &str) -> Result<PathBuf> {
        let documents = lock(&self.documents)?;
        let session = documents.get(doc_id)?;
        Ok(session
            .working_copy_path
            .with_file_name("agent-session.json"))
    }
    fn session_gate(&self, doc_id: &str) -> Result<Arc<tokio::sync::Mutex<()>>> {
        self.session_path(doc_id)?;
        Ok(lock(&self.session_gates)?
            .entry(doc_id.into())
            .or_default()
            .clone())
    }
    fn usage_key(doc_id: &str, provider: Provider, model: &str) -> String {
        format!("{doc_id}:{}:{model}", provider.name())
    }
    pub async fn record_decision(
        &self,
        doc_id: &str,
        decision: agent_session::Decision,
    ) -> Result<()> {
        let _guard = self.session_gate(doc_id)?.lock_owned().await;
        let path = self.session_path(doc_id)?;
        let mut transcript = Transcript::load(&path, doc_id)?;
        transcript.decide(decision)?;
        transcript.save(&path)?;
        lock(&self.cache)?.invalidate();
        Ok(())
    }
    pub fn session_history(&self, doc_id: &str) -> Result<agent_session::SessionHistory> {
        Ok(Transcript::load(&self.session_path(doc_id)?, doc_id)?.history())
    }
    pub fn session_chat(&self, doc_id: &str) -> Result<Vec<agent_session::ChatTurn>> {
        Ok(Transcript::load(&self.session_path(doc_id)?, doc_id)?.chat())
    }
    /// Waits for a running request on this document, so its answer lands before the boundary.
    pub async fn clear_session_chat(&self, doc_id: &str) -> Result<()> {
        let _guard = self.session_gate(doc_id)?.lock_owned().await;
        let path = self.session_path(doc_id)?;
        if !path.exists() {
            return Ok(());
        }
        let mut transcript = Transcript::load(&path, doc_id)?;
        transcript.clear_chat();
        transcript.save(&path)
    }
    pub async fn mark_session_saved(&self, doc_id: &str) -> Result<()> {
        let _guard = self.session_gate(doc_id)?.lock_owned().await;
        let path = self.session_path(doc_id)?;
        if !path.exists() {
            return Ok(());
        }
        let mut transcript = Transcript::load(&path, doc_id)?;
        transcript.mark_saved();
        transcript.save(&path)
    }
    pub async fn ensure_session_baseline(&self, doc_id: &str) -> Result<()> {
        let _guard = self.session_gate(doc_id)?.lock_owned().await;
        let path = self.session_path(doc_id)?;
        if !path.exists() {
            return Ok(());
        }
        let mut transcript = Transcript::load(&path, doc_id)?;
        if transcript.saved_entries.is_none() {
            transcript.mark_saved();
            transcript.save(&path)?;
        }
        Ok(())
    }
    pub async fn discard_unsaved_session(&self, doc_id: &str) -> Result<()> {
        let _guard = self.session_gate(doc_id)?.lock_owned().await;
        let path = self.session_path(doc_id)?;
        if !path.exists() {
            return Ok(());
        }
        let mut transcript = Transcript::load(&path, doc_id)?;
        if transcript.discard_unsaved() {
            transcript.save(&path)?;
            lock(&self.cache)?.invalidate();
        }
        Ok(())
    }
    /// Context files are owned here, not by the webview: any `attachedFiles` the webview
    /// sent is replaced. Continuations stay without them to keep them fast.
    fn inject_attachments(&self, doc_id: &str, action: Action, context: &mut Value) -> Result<()> {
        let Some(object) = context.as_object_mut() else {
            return Ok(());
        };
        object.remove("attachedFiles");
        if matches!(
            action,
            Action::Chat | Action::Edit | Action::Formatting | Action::Research
        ) && let Some(files) = lock(&self.attachments)?.context(doc_id)
        {
            object.insert("attachedFiles".into(), files);
        }
        Ok(())
    }
    /// Extracts and attaches files to an open document, one at a time so a bad file only
    /// rejects itself. A PDF parse that hangs is abandoned after 20 seconds; its blocking
    /// thread cannot be stopped and finishes in the background.
    pub async fn attach_files(
        &self,
        doc_id: &str,
        paths: Vec<PathBuf>,
    ) -> Result<crate::attachments::AttachResult> {
        use crate::attachments::{AttachResult, Rejected, display_name, extract_path};
        lock(&self.documents)?.get(doc_id)?;
        let mut added = 0;
        let mut rejected = vec![];
        for path in paths {
            let name = display_name(&path);
            let task = tokio::task::spawn_blocking(move || extract_path(&path));
            let extracted = match tokio::time::timeout(Duration::from_secs(20), task).await {
                Err(_) => Err(Error::new(
                    "timeout",
                    "Reading the file's text took longer than 20 seconds",
                )),
                Ok(Err(_)) => Err(Error::new("extraction", "Reading the file's text failed")),
                Ok(Ok(result)) => result,
            };
            match extracted.and_then(|file| lock(&self.attachments)?.add(doc_id, file)) {
                Ok(_) => added += 1,
                Err(error) => rejected.push(Rejected {
                    name,
                    code: error.code,
                    message: error.message,
                }),
            }
        }
        Ok(AttachResult {
            files: lock(&self.attachments)?.list(doc_id),
            added,
            rejected,
        })
    }
    pub fn context_status(
        &self,
        doc_id: &str,
        provider: Provider,
        model: Option<&str>,
        context: Value,
    ) -> Result<crate::providers::context::ContextStatus> {
        let path = self.session_path(doc_id)?;
        let transcript = Transcript::load(&path, doc_id)?;
        self.context_status_with_transcript(doc_id, provider, model, context, &transcript)
    }
    fn context_status_with_transcript(
        &self,
        doc_id: &str,
        provider: Provider,
        model: Option<&str>,
        mut context: Value,
        transcript: &Transcript,
    ) -> Result<crate::providers::context::ContextStatus> {
        if !context.is_object() {
            return Err(Error::new("context", "Document context must be an object"));
        }
        context["agentSession"] = transcript.context();
        self.inject_attachments(doc_id, Action::Chat, &mut context)?;
        let (model, window) = crate::providers::context::resolve(provider, model);
        let last_usage = lock(&self.session_usage)?
            .get(&Self::usage_key(doc_id, provider, &model))
            .cloned();
        let skill = lock(&self.skills)?.active()?;
        let used_tokens = if skill.is_some() {
            agent_session::tokens(&prompt::build(
                Action::Chat,
                skill.as_ref(),
                "context-status",
                context,
                "",
                json!({}),
                false,
            )?)?
        } else {
            agent_session::tokens(&context)?
        };
        Ok(crate::providers::context::ContextStatus {
            used_tokens,
            context_window: self
                .effective_window(doc_id, provider, Some(&model))?
                .or(window),
            estimated: true,
            model,
            entries: transcript.entries.len(),
            compactions: transcript.checkpoints.len(),
            last_usage,
        })
    }
    fn read_reference_root(root: &std::path::Path) -> Result<Option<PathBuf>> {
        match std::fs::read(root.join("reference-root.json")) {
            Ok(bytes) => Ok(
                serde_json::from_slice::<Option<StoredReferencePath>>(&bytes)?
                    .map(StoredReferencePath::into_path),
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
    pub fn configured_reference_root(&self) -> Result<Option<PathBuf>> {
        Self::read_reference_root(&self.root)
    }
    pub fn set_reference_root(&self, path: Option<&std::path::Path>) -> Result<Option<String>> {
        let references = path.map(References::select).transpose()?;
        let display = references.as_ref().map(|refs| refs.display_root.clone());
        let saved = serde_json::to_vec(&path.map(StoredReferencePath::from_path))?;
        self.invalidate()?;
        let mut current = lock(&self.references)?;
        crate::storage::atomic_write(&self.root.join("reference-root.json"), &saved)?;
        crate::storage::atomic_write(&self.root.join("reference-consent.json"), b"null")?;
        *current = references;
        Ok(display)
    }
    pub fn set_reference_consent(&self, provider: Option<Provider>) -> Result<()> {
        let configured = Self::read_reference_root(&self.root)?;
        let saved = match (provider, configured) {
            (Some(provider), Some(path)) => Some(StoredReferenceConsent {
                root: StoredReferencePath::from_path(&path),
                provider,
            }),
            _ => None,
        };
        crate::storage::atomic_write(
            &self.root.join("reference-consent.json"),
            &serde_json::to_vec(&saved)?,
        )
    }
    pub fn consented_reference_provider(&self) -> Result<Option<Provider>> {
        if lock(&self.references)?.is_none() {
            return Ok(None);
        }
        let Some(configured) = Self::read_reference_root(&self.root)? else {
            return Ok(None);
        };
        let consent = match std::fs::read(self.root.join("reference-consent.json")) {
            Ok(bytes) => serde_json::from_slice::<Option<StoredReferenceConsent>>(&bytes)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        Ok(consent.and_then(|stored| {
            (stored.root == StoredReferencePath::from_path(&configured)).then_some(stored.provider)
        }))
    }
    pub fn default_provider(&self) -> Result<Provider> {
        let path = self.root.join("default-provider.json");
        match std::fs::read(path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Provider::Claude),
            Err(error) => Err(error.into()),
        }
    }
    pub fn set_default_provider(&self, provider: Provider) -> Result<()> {
        crate::storage::atomic_write(
            &self.root.join("default-provider.json"),
            &serde_json::to_vec(&provider)?,
        )?;
        self.invalidate()
    }
    pub fn reconcile_status(&self, mut status: ProviderStatus) -> Result<ProviderStatus> {
        use crate::providers::{AuthState, HealthState};
        let mut statuses = lock(&self.statuses)?;
        if let Some(previous) = statuses.get(&status.provider)
            && status.executable.is_some()
            && status.installed_version.is_some()
            && status.health_state == HealthState::Untested
            && status.executable == previous.executable
            && status.installed_version == previous.installed_version
            && status.auth_state != AuthState::SignedOut
        {
            status.health_state = previous.health_state;
            if status.auth_state == AuthState::Unknown && previous.auth_state == AuthState::SignedIn
            {
                status.auth_state = AuthState::SignedIn;
            }
        }
        if lock(&self.qualifications)?
            .get(&status.provider)
            .is_some_and(|q| {
                status.executable.as_ref() != Some(&q.executable)
                    || status.installed_version.as_ref() != Some(&q.version)
            })
        {
            lock(&self.qualifications)?.remove(&status.provider);
        }
        statuses.insert(status.provider, status.clone());
        Ok(status)
    }
    pub async fn inspect_providers(&self) -> Result<Vec<ProviderStatus>> {
        // Destructuring `Provider::ALL` makes adding a provider a compile error here instead of a
        // provider that is silently never inspected.
        let [first, second, third, fourth] = Provider::ALL;
        let inspected = tokio::join!(
            crate::providers::inspect(first, &self.root),
            crate::providers::inspect(second, &self.root),
            crate::providers::inspect(third, &self.root),
            crate::providers::inspect(fourth, &self.root),
        );
        let mut statuses = Vec::with_capacity(Provider::ALL.len());
        for status in <[ProviderStatus; 4]>::from(inspected) {
            statuses.push(self.reconcile_status(status)?);
        }
        Ok(statuses)
    }
    pub async fn probe_provider(
        &self,
        provider: Provider,
        request_id: String,
    ) -> Result<ProviderStatus> {
        use crate::providers::{AuthState, HealthState};
        let previous = lock(&self.statuses)?.get(&provider).cloned();
        let previous_qualification = lock(&self.qualifications)?.get(&provider).cloned();
        let request = AiRequest {
            request_id,
            provider,
            model: None,
            thinking_effort: None,
            action: Action::Probe,
            doc_id: None,
            snapshot: "connection-probe".into(),
            context: json!({}),
            intent: "Synthetic connection challenge".into(),
            manual: true,
            block_id: None,
            offset: None,
        };
        let result = self.request(request, None).await;
        if let Err(e) = &result {
            if e.code == "cancelled" {
                let mut restored = false;
                let mut fallback_status = None;
                if let Some(prev_q) = previous_qualification {
                    let mut fresh = crate::providers::inspect(provider, &self.root).await;
                    let same_binary = fresh.executable.as_ref() == Some(&prev_q.executable)
                        && fresh.installed_version.as_deref() == Some(prev_q.version.as_str())
                        && fresh.auth_state != AuthState::SignedOut;
                    if same_binary {
                        let schema = prompt::schema(Action::Probe.schema())?;
                        match Adapter::qualify(
                            provider,
                            prev_q.executable.clone(),
                            &self.root,
                            &schema,
                        )
                        .await
                        .and_then(|a| a.policy_fingerprint())
                        {
                            Ok(fp) if fp == prev_q.policy => {
                                lock(&self.qualifications)?.insert(provider, prev_q);
                                restored = true;
                            }
                            Ok(_) => {
                                lock(&self.qualifications)?.remove(&provider);
                                fresh.health_state = HealthState::Untested;
                                fresh.detail.get_or_insert_with(|| {
                                    "CLI restriction policy changed during the cancelled connection test. Run Test connection again.".into()
                                });
                                fallback_status = Some(fresh);
                            }
                            Err(qualify_err) => {
                                lock(&self.qualifications)?.remove(&provider);
                                if qualify_err.code == "incompatible" {
                                    fresh.health_state = HealthState::Incompatible;
                                }
                                fresh.detail = Some(qualify_err.message);
                                fallback_status = Some(fresh);
                            }
                        }
                    } else {
                        lock(&self.qualifications)?.remove(&provider);
                        fresh.detail.get_or_insert_with(|| {
                            "Previous CLI qualification could not be restored after cancellation. Run Test connection again.".into()
                        });
                        fallback_status = Some(fresh);
                    }
                } else {
                    lock(&self.qualifications)?.remove(&provider);
                    if previous
                        .as_ref()
                        .is_some_and(|status| status.health_state == HealthState::Ready)
                    {
                        let mut fresh = crate::providers::inspect(provider, &self.root).await;
                        fresh.detail.get_or_insert_with(|| {
                            "Connection test was cancelled before the CLI could be qualified. Run Test connection again.".into()
                        });
                        fallback_status = Some(fresh);
                    }
                }
                if restored {
                    if let Some(status) = previous {
                        lock(&self.statuses)?.insert(provider, status);
                    }
                } else if let Some(status) = fallback_status {
                    lock(&self.statuses)?.insert(provider, status);
                }
                return Err(Error::new(&e.code, e.message.clone()));
            }
            lock(&self.qualifications)?.remove(&provider);
        }
        let mut status = crate::providers::inspect(provider, &self.root).await;
        match result {
            Ok(_) => {
                status.auth_state = AuthState::SignedIn;
                status.health_state = HealthState::Ready;
                status.detail = None;
            }
            Err(e) => {
                // A Pi probe failure covers only its default model's login; the per-login check
                // already decided whether Pi has any usable sign-in.
                if e.code == "signed_out" && status.logins.is_none() {
                    status.auth_state = AuthState::SignedOut;
                }
                status.health_state = match e.code.as_str() {
                    "policy_blocked" => HealthState::PolicyBlocked,
                    "quota" => HealthState::Quota,
                    "incompatible" | "provider_output" | "model_output" => {
                        HealthState::Incompatible
                    }
                    _ => HealthState::Offline,
                };
                status.detail = Some(e.message);
            }
        }
        lock(&self.statuses)?.insert(provider, status.clone());
        Ok(status)
    }
    pub fn cancel(&self, request_id: &str) -> Result<()> {
        if let Some(job) = lock(&self.jobs)?.remove(request_id) {
            job.token.cancel();
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        Ok(())
    }
    pub fn invalidate(&self) -> Result<()> {
        for (_, job) in std::mem::take(&mut *lock(&self.jobs)?) {
            job.token.cancel();
        }
        self.generation.fetch_add(1, Ordering::SeqCst);
        lock(&self.cache)?.invalidate();
        Ok(())
    }
    pub(crate) fn begin(&self, request_id: &str, slot: String) -> Result<(u64, CancellationToken)> {
        if request_id.len() > 64
            || request_id.is_empty()
            || !request_id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err(Error::new(
                "request_id",
                "Request ID must be 1–64 ASCII letters, digits, hyphens or underscores",
            ));
        }
        let mut jobs = lock(&self.jobs)?;
        for job in jobs.values().filter(|j| {
            j.slot == slot || (!slot.ends_with("completion") && j.slot.ends_with("completion"))
        }) {
            job.token.cancel();
        }
        jobs.retain(|_, j| !j.token.is_cancelled());
        if jobs.contains_key(request_id) {
            return Err(Error::new("request_id", "Request ID is already running"));
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let token = CancellationToken::new();
        jobs.insert(
            request_id.into(),
            Job {
                token: token.clone(),
                slot,
                generation,
            },
        );
        Ok((generation, token))
    }
    pub(crate) fn guard(
        &self,
        request_id: &str,
        generation: u64,
        token: CancellationToken,
    ) -> JobGuard<'_> {
        JobGuard {
            state: self,
            id: request_id.into(),
            generation,
            token,
        }
    }
    pub async fn request(
        &self,
        request: AiRequest,
        scratch: Option<ApprovedSkill>,
    ) -> Result<AiResponse> {
        self.request_with_progress(request, scratch, None).await
    }
    pub async fn request_with_progress(
        &self,
        mut request: AiRequest,
        scratch: Option<ApprovedSkill>,
        on_progress: Option<ProgressSink>,
    ) -> Result<AiResponse> {
        request.model = request.model.filter(|model| !model.trim().is_empty());
        if request.action == Action::Probe {
            request.doc_id = None;
            request.snapshot = "connection-probe".into();
            request.context = json!({});
            request.intent = "Synthetic connection challenge".into();
            request.model = None;
            request.thinking_effort = None;
        }
        if request.action == Action::Autocomplete {
            if request
                .block_id
                .as_ref()
                .is_none_or(|s| s.is_empty() || s.len() > 64)
                || request.offset.is_none()
            {
                return Err(Error::new(
                    "completion",
                    "Completion requires a block ID and caret offset",
                ));
            }
            let preceding = request.context["preceding"].as_str().unwrap_or("");
            let following = request.context["following"].as_str().unwrap_or("");
            if preceding.chars().count() > 1500 || following.chars().count() > 300 {
                return Err(Error::new(
                    "completion",
                    "Completion context exceeds 1500/300 characters",
                ));
            }
        }
        if let Some(doc_id) = &request.doc_id {
            lock(&self.documents)?.get(doc_id)?;
        }
        if let Some(model) = &request.model
            && (model.len() > 128 || model.chars().any(char::is_control))
        {
            return Err(Error::new("model", "Invalid model name"));
        }
        let approved = if request.action == Action::Probe {
            None
        } else {
            match scratch {
                Some(skill) => Some(skill),
                None => lock(&self.skills)?.active()?,
            }
        };
        let slot = if request.action == Action::Probe {
            format!("probe:{}", request.provider.name())
        } else {
            format!(
                "{}:{}",
                request.doc_id.as_deref().unwrap_or("setup"),
                if request.action == Action::Autocomplete {
                    "completion"
                } else {
                    "proposal"
                }
            )
        };
        let (generation, token) = self.begin(&request.request_id, slot)?;
        let _guard = JobGuard {
            state: self,
            id: request.request_id.clone(),
            generation,
            token: token.clone(),
        };
        let _session_guard = if let Some(doc_id) = &request.doc_id {
            let gate = self.session_gate(doc_id)?;
            Some(tokio::select! {
                guard = gate.lock_owned() => guard,
                _ = token.cancelled() => return Err(Error::new("cancelled", "Document request cancelled while waiting for its session")),
            })
        } else {
            None
        };
        if request.doc_id.is_some() {
            if !request.context.is_object() {
                return Err(Error::new("context", "Document context must be an object"));
            }
            request.context["agentSession"] = Transcript::load(
                &self.session_path(request.doc_id.as_deref().unwrap())?,
                request.doc_id.as_deref().unwrap(),
            )?
            .context();
            self.inject_attachments(
                request.doc_id.as_deref().unwrap(),
                request.action,
                &mut request.context,
            )?;
        }
        let seconds = if request.doc_id.is_some() {
            300
        } else if request.action == Action::Autocomplete {
            if request.manual { 15 } else { 4 }
        } else if request.action == Action::Probe {
            20
        } else {
            300
        };
        let mut result = tokio::time::timeout(
            Duration::from_secs(seconds),
            self.request_inner(
                &request,
                approved.as_ref(),
                generation,
                token.clone(),
                on_progress,
            ),
        )
        .await
        .map_err(|_| Error::new("timeout", "Overall AI request deadline exceeded"))?;
        let jobs = lock(&self.jobs)?;
        let valid = jobs
            .get(&request.request_id)
            .is_some_and(|j| j.generation == generation && !j.token.is_cancelled());
        if !valid || token.is_cancelled() {
            return Err(Error::new(
                "cancelled",
                "Request generation changed; late response discarded",
            ));
        }
        if request.action == Action::Probe
            && let Ok(response) = &result
            && let Some(window) = response.usage.as_ref().and_then(|u| u.context_window)
        {
            lock(&self.default_windows)?.insert(request.provider, window);
        }
        if let (Some(doc_id), Ok(response)) = (&request.doc_id, &mut result) {
            let empty_autocomplete = request.action == Action::Autocomplete
                && response.output["suffix"]
                    .as_str()
                    .is_none_or(|s| s.trim().is_empty());
            let path = self.session_path(doc_id)?;
            let mut transcript = Transcript::load(&path, doc_id)?;
            if !empty_autocomplete {
                transcript.append_turn(agent_session::Entry::Turn {
                    id: request.request_id.clone(),
                    provider: request.provider,
                    model: {
                        let resolved = crate::providers::context::resolve(request.provider, request.model.as_deref()).0;
                        (resolved != "Provider default").then_some(resolved)
                    },
                    inference: Some(agent_session::HistoryInference { thinking_effort: request.thinking_effort }),
                    action: request.action,
                    instruction: request.intent.clone(),
                    revision: request.context["fullDocument"]["revision"]
                        .as_str()
                        .map(str::to_owned),
                    response: response.output.clone(),
                    sources: json!(response.sources.iter().map(|source| json!({"id":source.id,"file":source.file,"section":source.section})).collect::<Vec<_>>()),
                })?;
                transcript.save(&path)?;
            }
            if let Some(usage) = &response.usage {
                let mut usage = usage.clone();
                usage.context_window = usage.context_window.or(self.effective_window(
                    doc_id,
                    request.provider,
                    request.model.as_deref(),
                )?);
                lock(&self.session_usage)?.insert(
                    Self::usage_key(
                        doc_id,
                        request.provider,
                        &crate::providers::context::resolve(
                            request.provider,
                            request.model.as_deref(),
                        )
                        .0,
                    ),
                    usage,
                );
            }
            response.session = Some(self.context_status_with_transcript(
                doc_id,
                request.provider,
                request.model.as_deref(),
                request.context.clone(),
                &transcript,
            )?);
        }
        drop(jobs);
        if let Some(status) = lock(&self.statuses)?.get_mut(&request.provider) {
            use crate::providers::{AuthState, HealthState};
            status.last_checked = crate::providers::timestamp();
            match &result {
                Ok(_) => {
                    status.auth_state = AuthState::SignedIn;
                    status.health_state = HealthState::Ready;
                    status.detail = None;
                }
                Err(e) => {
                    status.health_state = match e.code.as_str() {
                        "policy_blocked" => HealthState::PolicyBlocked,
                        "quota" => HealthState::Quota,
                        "incompatible" | "provider_output" | "model_output" => {
                            HealthState::Incompatible
                        }
                        _ => HealthState::Offline,
                    };
                    if e.code == "signed_out" && status.logins.is_none() {
                        status.auth_state = AuthState::SignedOut;
                    }
                    status.detail = Some(e.message.clone());
                }
            }
        }
        result
    }
    async fn compact_session(
        &self,
        request: &mut AiRequest,
        approved: Option<&ApprovedSkill>,
        adapter: &mut Adapter,
        options: CompactionOptions<'_>,
        precomputed_envelope: Option<&Value>,
    ) -> Result<bool> {
        let Some(doc_id) = request.doc_id.clone() else {
            return Ok(false);
        };
        let doc_id = doc_id.as_str();
        // Fast path: when the caller already built the current envelope and it fits within
        // budget, skip reloading the transcript from disk and rebuilding the envelope.
        if !options.force
            && let Some(envelope) = precomputed_envelope
            && agent_session::tokens(envelope)? <= options.budget
        {
            return Ok(false);
        }
        let emit = |stage: &str, detail: String| {
            if let Some(cb) = options.progress {
                cb(AiProgress {
                    stage: stage.into(),
                    detail,
                });
            }
        };
        let path = self.session_path(doc_id)?;
        let mut transcript = Transcript::load(&path, doc_id)?;
        // Leave room for CLI-owned instructions as well as the response reserve.
        let budget = options.budget;
        let mut changed = false;
        let mut target_cut = 0;
        loop {
            request.context["agentSession"] = transcript.context();
            let envelope = prompt::build(
                request.action,
                approved,
                &request.snapshot,
                request.context.clone(),
                &request.intent,
                options.evidence.clone(),
                false,
            )?;
            let used = agent_session::tokens(&envelope)?;
            if used <= budget && transcript.start() >= target_cut && (!options.force || changed) {
                break;
            }
            if transcript.start() >= target_cut {
                target_cut = transcript
                    .cut_with_retention(agent_session::KEEP_RECENT_TOKENS.min(budget / 2))?;
            }
            let cut = target_cut;
            if cut <= transcript.start() {
                return Err(Error::new(
                    "context_limit",
                    "The full document, writing skill and recent conversation exceed this model's context window. Choose a model with a larger context window or shorten the document; nothing was truncated.",
                ));
            }
            emit("compacting", "Compacting document conversation…".into());
            let end = transcript.batch_end(cut, budget)?;
            let envelope = transcript.summary_envelope(end)?;
            adapter.set_schema(&envelope["outputSchema"])?;
            let output = adapter
                .execute(
                    &envelope,
                    &runner::neutral_root(&self.root),
                    Duration::from_secs(crate::providers::TURN_SECONDS),
                    options.token.clone(),
                )
                .await?;
            prompt::validate_output("answer", &output)?;
            if output["snapshot"] != "compaction" || output["sources"] != json!([]) {
                return Err(Error::new(
                    "compaction",
                    "Compaction returned an invalid checkpoint; conversation was preserved",
                ));
            }
            transcript.checkpoint(end, output["text"].as_str().unwrap_or("").into(), used)?;
            changed = true;
        }
        if changed {
            let jobs = lock(&self.jobs)?;
            if options.token.is_cancelled()
                || !jobs
                    .get(&request.request_id)
                    .is_some_and(|j| j.generation == options.generation)
            {
                return Err(Error::new(
                    "cancelled",
                    "Compaction cancelled; conversation was preserved",
                ));
            }
            transcript.save(&path)?;
            drop(jobs);
            emit("compacted", "Document conversation compacted.".into());
        }
        Ok(changed)
    }
    async fn request_inner(
        &self,
        request: &AiRequest,
        approved: Option<&ApprovedSkill>,
        generation: u64,
        token: CancellationToken,
        on_progress: Option<ProgressSink>,
    ) -> Result<AiResponse> {
        let mut owned_request = request.clone();
        let request = &mut owned_request;
        let emit = |stage: &str, detail: String| {
            if let Some(cb) = &on_progress {
                cb(AiProgress {
                    stage: stage.into(),
                    detail,
                });
            }
        };
        let provider_label = match request.provider {
            Provider::Claude => "Claude Code",
            Provider::Codex => "OpenAI Codex",
            Provider::Agy => "Antigravity",
            Provider::Pi => "Pi",
        };
        if !matches!(request.action, Action::Scratch | Action::Probe)
            && lock(&self.skills)?
                .active()?
                .as_ref()
                .map(|s| &s.skill_hash)
                != approved.map(|s| &s.skill_hash)
        {
            return Err(Error::new(
                "skill_changed",
                "Approved skill changed before the request started; request fresh context",
            ));
        }
        let mut cache_key = if request.action == Action::Autocomplete {
            Some(CacheKey {
                provider: request.provider,
                model: request.model.clone().unwrap_or_default(),
                thinking_effort: request.thinking_effort,
                skill_hash: approved.map(|s| s.skill_hash.clone()).unwrap_or_default(),
                doc_id: request.doc_id.clone().ok_or_else(|| {
                    Error::new("completion", "Completion requires an open document")
                })?,
                block_id: request.block_id.clone().unwrap(),
                offset: request.offset.unwrap(),
                context_hash: hash(&serde_json::to_vec(&request.context)?),
            })
        } else {
            None
        };
        let mut sources = vec![];
        let mut allow_followup = false;
        let mut total_chunks = 0usize;
        // The UI blocks requests without consent, but excerpts are company data, so the
        // backend must not depend on that: no consent for this provider means no broker.
        let references_consented = self.consented_reference_provider()? == Some(request.provider);
        let mut broker = {
            let refs = lock(&self.references)?;
            refs.as_ref()
                .filter(|_| {
                    references_consented
                        && request.action != Action::Autocomplete
                        && request.action != Action::Probe
                })
                .map(|r| {
                    total_chunks = r.chunk_count();
                    if request.action == Action::SkillDraft {
                        let mut b = Broker::for_skill_draft(&r.revision);
                        sources = b.seed_all_for_skill(r);
                        allow_followup = sources.len() < total_chunks;
                        b
                    } else {
                        let b = Broker::new(&r.revision);
                        allow_followup = total_chunks > 0;
                        b
                    }
                })
        };
        if request.action == Action::SkillDraft {
            if sources.is_empty() {
                emit(
                    "references",
                    "No reference excerpts selected; preparing style instructions…".into(),
                );
            } else {
                let files: std::collections::BTreeSet<_> =
                    sources.iter().map(|c| c.file.as_str()).collect();
                let coverage = if sources.len() >= total_chunks {
                    format!(
                        "Loaded all {} indexed {} from {} reference {}.",
                        sources.len(),
                        if sources.len() == 1 {
                            "excerpt"
                        } else {
                            "excerpts"
                        },
                        files.len(),
                        if files.len() == 1 { "file" } else { "files" },
                    )
                } else {
                    let pct = ((sources.len() * 100) / total_chunks.max(1)).min(99);
                    format!(
                        "Loaded {} of {} indexed excerpts ({pct}%) from {} reference {}.",
                        sources.len(),
                        total_chunks,
                        files.len(),
                        if files.len() == 1 { "file" } else { "files" },
                    )
                };
                emit("references", coverage);
            }
        }
        let initial_evidence = json!({
            "brokerEnabled": allow_followup,
            "round": 0,
            "remainingRounds": if allow_followup { 2 } else { 0 },
            "excerpts": sources,
        });
        let initial = prompt::build(
            request.action,
            approved,
            &request.snapshot,
            request.context.clone(),
            &request.intent,
            initial_evidence,
            request.action == Action::SkillDraft && approved.is_none(),
        )?;
        let Some(executable) = crate::providers::detect(request.provider) else {
            lock(&self.qualifications)?.remove(&request.provider);
            return Err(Error::new(
                if request.action == Action::Probe {
                    "missing_provider"
                } else {
                    "incompatible"
                },
                "Install the selected CLI, then run Test connection before sending company data",
            ));
        };
        emit(
            "qualify",
            format!("Verifying {provider_label} CLI isolation settings…"),
        );
        let mut adapter = Adapter::qualify(
            request.provider,
            executable,
            &self.root,
            &initial["outputSchema"],
        )
        .await?;
        let status = crate::providers::inspect(request.provider, &self.root).await;
        self.reconcile_status(status.clone())?;
        let qualification = Qualification {
            executable: adapter.executable.clone(),
            version: status.installed_version.clone().ok_or_else(|| {
                Error::new(
                    "incompatible",
                    "Cannot verify CLI version. Run Test connection.",
                )
            })?,
            policy: adapter.policy_fingerprint()?,
        };
        if status.executable.as_ref() != Some(&qualification.executable) {
            return Err(Error::new(
                "incompatible",
                "CLI executable changed. Run Test connection.",
            ));
        }
        if request.action == Action::Probe {
            lock(&self.qualifications)?.remove(&request.provider);
        } else if lock(&self.qualifications)?.get(&request.provider) != Some(&qualification) {
            return Err(Error::new(
                "incompatible",
                "This CLI version and restriction policy have not been qualified. Run Test connection before sending company data.",
            ));
        }
        // The response closure must not borrow the mutable session context below.
        let request_identity = request.clone();
        let make_response = |output, sources| AiResponse {
            request_id: request_identity.request_id.clone(),
            generation,
            doc_id: request_identity.doc_id.clone(),
            snapshot: request_identity.snapshot.clone(),
            skill_hash: approved.map(|s| s.skill_hash.clone()),
            output,
            sources,
            warnings: vec![],
            usage: None,
            session: None,
        };
        if let Some(key) = &cache_key
            && let Some(suffix) = lock(&self.cache)?.get(key)
        {
            return Ok(make_response(
                json!({"v":1,"snapshot":request.snapshot,"suffix":suffix}),
                vec![],
            ));
        }
        let (resolved_model, _) =
            crate::providers::context::resolve(request.provider, request.model.as_deref());
        adapter.configure_inference(
            (resolved_model != "Provider default").then_some(resolved_model.as_str()),
            request.thinking_effort,
        )?;
        let mut effective_window = request
            .doc_id
            .as_ref()
            .map(|doc_id| self.effective_window(doc_id, request.provider, request.model.as_deref()))
            .transpose()?
            .flatten();
        adapter.configure_context(effective_window);
        let mut cached_initial = Some(initial);
        if let Some(window) = effective_window {
            let compacted = self
                .compact_session(
                    request,
                    approved,
                    &mut adapter,
                    CompactionOptions {
                        budget: window * 95 / 100 - agent_session::RESERVE_TOKENS,
                        evidence: &cached_initial.as_ref().unwrap()["untrustedData"]["evidence"],
                        generation,
                        token: &token,
                        progress: &on_progress,
                        force: false,
                    },
                    cached_initial.as_ref(),
                )
                .await?;
            if compacted {
                cached_initial = None;
                if let Some(key) = &mut cache_key {
                    key.context_hash = hash(&serde_json::to_vec(&request.context)?);
                }
            }
        }
        let per_turn = match request.action {
            Action::Autocomplete => {
                if request.manual {
                    15
                } else {
                    4
                }
            }
            Action::Probe => 20,
            _ => crate::providers::TURN_SECONDS,
        };
        let work_seconds = if request.doc_id.is_some() {
            300
        } else if request.action == Action::Autocomplete {
            per_turn
        } else if request.action == Action::Probe {
            20
        } else {
            180
        };
        let work = async {
            let mut round = 0;
            let mut overflow_retried = false;
            while round <= 2 {
                let can_search = allow_followup && round < 2;
                let (envelope, evidence) = if round == 0
                    && let Some(reused) = cached_initial.take()
                {
                    let ev = reused["untrustedData"]["evidence"].clone();
                    (reused, ev)
                } else {
                    let evidence = json!({
                        "brokerEnabled": can_search,
                        "round": round,
                        "remainingRounds": if can_search { 2 - round } else { 0 },
                        "excerpts": sources,
                    });
                    let envelope = prompt::build(
                        request.action,
                        approved,
                        &request.snapshot,
                        request.context.clone(),
                        &request.intent,
                        evidence.clone(),
                        request.action == Action::SkillDraft && approved.is_none(),
                    )?;
                    (envelope, evidence)
                };
                if let Some(window) = effective_window
                    && agent_session::tokens(&envelope)?
                        > window * 95 / 100 - agent_session::RESERVE_TOKENS
                {
                    self.compact_session(
                        request,
                        approved,
                        &mut adapter,
                        CompactionOptions {
                            budget: window * 95 / 100 - agent_session::RESERVE_TOKENS,
                            evidence: &evidence,
                            generation,
                            token: &token,
                            progress: &on_progress,
                            force: false,
                        },
                        Some(&envelope),
                    )
                    .await?;
                    if let Some(key) = &mut cache_key {
                        key.context_hash = hash(&serde_json::to_vec(&request.context)?);
                    }
                    continue;
                }
                adapter.set_schema(&envelope["outputSchema"])?;
                emit(
                    "generating",
                    if !allow_followup {
                        format!("Waiting for {provider_label} to draft your writing skill…")
                    } else if round < 2 {
                        format!(
                            "Round {}/3: Waiting for {provider_label} ({} reference {} attached)…",
                            round + 1,
                            sources.len(),
                            if sources.len() == 1 {
                                "excerpt"
                            } else {
                                "excerpts"
                            }
                        )
                    } else {
                        format!(
                            "Final round: Waiting for {provider_label} to write the complete skill draft ({} excerpts)…",
                            sources.len()
                        )
                    },
                );
                let execution = adapter
                    .execute_with_usage(
                        &envelope,
                        &runner::neutral_root(&self.root),
                        Duration::from_secs(per_turn),
                        token.clone(),
                    )
                    .await;
                let (mut output, usage) = match execution {
                    Err(error)
                        if error.code == "context_overflow"
                            && request.doc_id.is_some()
                            && !overflow_retried =>
                    {
                        overflow_retried = true;
                        let budget = effective_window
                            .map(|w| w * 95 / 100 - agent_session::RESERVE_TOKENS)
                            .unwrap_or(
                                (agent_session::tokens(&envelope)? / 2).clamp(32_768, 200_000),
                            );
                        self.compact_session(
                            request,
                            approved,
                            &mut adapter,
                            CompactionOptions {
                                budget,
                                evidence: &evidence,
                                generation,
                                token: &token,
                                progress: &on_progress,
                                force: true,
                            },
                            None,
                        )
                        .await?;
                        if let Some(key) = &mut cache_key {
                            key.context_hash = hash(&serde_json::to_vec(&request.context)?);
                        }
                        continue;
                    }
                    other => other?,
                };
                if let (Some(doc_id), Some(usage)) = (&request.doc_id, &usage) {
                    // A research response can be the first report of the effective window.
                    effective_window = usage.context_window.or(effective_window);
                    adapter.configure_context(effective_window);
                    let mut usage = usage.clone();
                    usage.context_window = effective_window;
                    lock(&self.session_usage)?.insert(
                        Self::usage_key(doc_id, request.provider, &resolved_model),
                        usage,
                    );
                }
                if matches!(output["kind"].as_str(), Some("search" | "read")) {
                    let kind = output["kind"].as_str().unwrap_or("");
                    let query_preview = output["query"].as_str().map(str::to_string);
                    let mut_ref = broker.as_mut().ok_or_else(|| {
                        Error::new("broker_scope", "Research is disabled for this request")
                    })?;
                    let chunks = {
                        let refs = lock(&self.references)?;
                        mut_ref.handle(
                            refs.as_ref().ok_or_else(|| {
                                Error::new("broker_scope", "Reference root is no longer selected")
                            })?,
                            &output,
                        )?
                    };
                    let mut added = 0usize;
                    for chunk in chunks {
                        if !sources
                            .iter()
                            .any(|c: &crate::references::Chunk| c.id == chunk.id)
                        {
                            sources.push(chunk);
                            added += 1;
                        }
                    }
                    if kind == "search" {
                        let q = query_preview.unwrap_or_default();
                        emit(
                            "research",
                            format!(
                                "{provider_label} searched references for \"{q}\" — added {added} new {} ({} total).",
                                if added == 1 { "excerpt" } else { "excerpts" },
                                sources.len()
                            ),
                        );
                    } else {
                        emit(
                            "research",
                            format!(
                                "{provider_label} reviewed referenced excerpts ({} total).",
                                sources.len()
                            ),
                        );
                    }
                    round += 1;
                    continue;
                }
                if request.action == Action::SkillDraft {
                    emit(
                        "validating",
                        "Validating YAML front matter, required sections, and 12 generalized examples…".into(),
                    );
                }
                prompt::validate_output(request.action.schema(), &output)?;
                if request.action != Action::SkillDraft && output["snapshot"] != request.snapshot {
                    return Err(Error::new(
                        "stale_snapshot",
                        "Model response belongs to a different snapshot",
                    ));
                }
                if let Some(citations) = output["sources"].as_array() {
                    for id in citations {
                        if !broker
                            .as_ref()
                            .is_some_and(|b| b.issued_ids().contains(id.as_str().unwrap_or("")))
                        {
                            return Err(Error::new(
                                "citation",
                                "Model cited a source not issued in this request",
                            ));
                        }
                    }
                }
                let mut warnings = vec![];
                if matches!(request.action, Action::Edit | Action::Formatting) {
                    let dropped = drop_unknown_style_ops(&request.context, &mut output);
                    if dropped > 0 {
                        warnings.push(format!(
                            "Skipped {dropped} style change(s) that named a style this document does not define."
                        ));
                    }
                    validate_targets(&request.context, &output)?;
                }
                if request.action == Action::SkillDraft {
                    let content = output["content"].as_str().unwrap();
                    warnings = crate::skill::validate(
                        content,
                        &sources.iter().map(|c| c.text.clone()).collect::<Vec<_>>(),
                    )?
                    .warnings;
                    let examples: std::collections::BTreeSet<_> = content
                        .lines()
                        .filter_map(|line| line.strip_prefix("### Example "))
                        .collect();
                    if examples.len() < 12 {
                        return Err(Error::new(
                            "skill_examples",
                            "Generated skill must include at least twelve distinct generalized examples headed ### Example 1, ### Example 2, and so on",
                        ));
                    }
                }
                if request.action == Action::Probe
                    && (output["text"] != "DOCPILOT_READY" || output["sources"] != json!([]))
                {
                    return Err(Error::new(
                        "incompatible",
                        "Synthetic connection challenge failed; run Test connection with a compatible restricted CLI",
                    ));
                }
                if let Some(key) = &cache_key
                    && !token.is_cancelled()
                    && let Some(suffix) = output["suffix"].as_str()
                    && !suffix.trim().is_empty()
                {
                    lock(&self.cache)?.put(key.clone(), suffix.into());
                }
                if request.action == Action::Probe {
                    if token.is_cancelled() {
                        return Err(Error::new("cancelled", "Connection test cancelled"));
                    }
                    lock(&self.qualifications)?.insert(request.provider, qualification.clone());
                }
                let mut response = make_response(output, sources);
                response.warnings = warnings;
                response.usage = usage;
                return Ok(response);
            }
            Err(Error::new(
                "broker_limit",
                "Provider exhausted two follow-up rounds without a final response",
            ))
        };
        tokio::time::timeout(Duration::from_secs(work_seconds), work)
            .await
            .map_err(|_| {
                token.cancel();
                Error::new("timeout", "Overall AI request deadline exceeded")
            })?
    }
}
/// Removes `setParagraphStyle` ops whose style is not in the document's
/// catalog. Models sometimes name a style by its display name; dropping only
/// those ops keeps the remaining text edits reviewable instead of failing the
/// whole proposal. Returns how many ops were removed.
fn drop_unknown_style_ops(context: &Value, proposal: &mut Value) -> usize {
    let Some(styles) = context["styles"].as_array() else {
        return 0;
    };
    let Some(ops) = proposal["ops"].as_array_mut() else {
        return 0;
    };
    let before = ops.len();
    ops.retain(|op| {
        op["op"] != "setParagraphStyle" || op.get("style").is_some_and(|s| styles.contains(s))
    });
    before - ops.len()
}
fn validate_targets(context: &Value, proposal: &Value) -> Result<()> {
    let targets = context["targets"]
        .as_array()
        .ok_or_else(|| Error::new("targets", "Proposal context needs target handles"))?;
    let mut seen = std::collections::BTreeSet::new();
    for op in proposal["ops"].as_array().unwrap() {
        let target = targets
            .iter()
            .find(|t| t["handle"] == op["target"])
            .ok_or_else(|| Error::new("targets", "Proposal uses an unknown target handle"))?;
        let kind = op["op"].as_str().unwrap();
        let handle = op["target"].as_str().unwrap();
        if !target["allowed"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == kind))
            || !seen.insert((handle, kind))
        {
            return Err(Error::new(
                "targets",
                "Unsupported or duplicate operation for this target",
            ));
        }
        if let Some(style) = op.get("style")
            && !context["styles"]
                .as_array()
                .is_some_and(|a| a.contains(style))
        {
            return Err(Error::new("targets", "Unknown document style handle"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unknown_style_ops_are_dropped_but_text_edits_survive() {
        let context = json!({
            "styles": ["Normal", "Heading1"],
            "targets": [{"handle": "b0", "allowed": ["replaceText", "setParagraphStyle"]}]
        });
        let mut proposal = json!({"ops": [
            {"op": "setParagraphStyle", "target": "b0", "style": "Überschrift 1"},
            {"op": "replaceText", "target": "b0", "text": "Edited"}
        ]});
        assert_eq!(drop_unknown_style_ops(&context, &mut proposal), 1);
        assert_eq!(proposal["ops"].as_array().unwrap().len(), 1);
        assert!(validate_targets(&context, &proposal).is_ok());
        let mut known = json!({"ops": [
            {"op": "setParagraphStyle", "target": "b0", "style": "Heading1"}
        ]});
        assert_eq!(drop_unknown_style_ops(&context, &mut known), 0);
    }
    #[test]
    fn full_document_context_does_not_authorize_additional_edit_targets() {
        let context = json!({
            "fullDocument": {"stories": [{"kind": "body", "content": "Selected paragraph\nDistant paragraph"}]},
            "targets": [{"handle": "selected", "allowed": ["replaceText"]}]
        });
        let selected =
            json!({"ops": [{"op": "replaceText", "target": "selected", "text": "Edited"}]});
        assert!(validate_targets(&context, &selected).is_ok());
        let distant =
            json!({"ops": [{"op": "replaceText", "target": "distant", "text": "Edited"}]});
        assert_eq!(
            validate_targets(&context, &distant).unwrap_err().code,
            "targets"
        );
    }
    #[test]
    fn old_job_guard_cannot_remove_a_new_generation_with_the_same_id() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(dir.path().into()).unwrap();
        let (first, token) = state.begin("request_1", "d1:completion".into()).unwrap();
        let old = state.guard("request_1", first, token.clone());
        state.cancel("request_1").unwrap();
        let (second, next) = state.begin("request_1", "d1:completion".into()).unwrap();
        drop(old);
        assert!(token.is_cancelled());
        assert!(!next.is_cancelled());
        assert_eq!(lock(&state.jobs).unwrap()["request_1"].generation, second);
        state.invalidate().unwrap();
        assert!(next.is_cancelled());
        assert!(lock(&state.jobs).unwrap().is_empty());
    }
}
