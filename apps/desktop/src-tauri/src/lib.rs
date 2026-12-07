pub mod agent_session;
pub mod attachments;
pub mod documents;
pub mod error;
pub mod prompt;
pub mod providers;
pub mod references;
pub mod skill;
pub mod state;
pub mod storage;

use crate::{
    error::{Error, Result},
    providers::{Provider, ProviderStatus},
    skill::{ApprovedSkill, SkillState},
    state::{AiRequest, AiResponse, AppState, lock},
};
use serde_json::{Value, json};
use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager, State, WindowEvent, ipc::Channel};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
fn get_default_provider(state: State<'_, AppState>) -> Result<Provider> {
    state.default_provider()
}
#[tauri::command]
fn set_default_provider(state: State<'_, AppState>, provider: Provider) -> Result<()> {
    state.set_default_provider(provider)
}

/// Models from Pi's own settings, read on each call so edits to Pi's config show up without a
/// restart.
#[tauri::command]
async fn get_pi_models() -> Result<providers::pi_settings::PiModels> {
    match providers::pi_settings::user_agent_dir() {
        Some(dir) => {
            tauri::async_runtime::spawn_blocking(move || providers::pi_settings::read(&dir))
                .await
                .map_err(|error| {
                    Error::new("pi_settings", format!("Pi settings read failed: {error}"))
                })?
        }
        None => Ok(Default::default()),
    }
}
#[tauri::command]
async fn inspect_providers(state: State<'_, AppState>) -> Result<Vec<ProviderStatus>> {
    state.inspect_providers().await
}
#[tauri::command]
async fn install_provider(
    state: State<'_, AppState>,
    provider: Provider,
    route: providers::install::InstallRoute,
    request_id: String,
    approved_digest: Option<String>,
    progress: Channel<providers::install::InstallProgress>,
) -> Result<ProviderStatus> {
    let (generation, token) = state.begin(&request_id, format!("install:{}", provider.name()))?;
    let _guard = state.guard(&request_id, generation, token.clone());
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(300),
        providers::install::install(
            provider,
            route,
            approved_digest,
            &state.root,
            token,
            |event| {
                let _ = progress.send(event);
            },
        ),
    )
    .await
    .map_err(|_| Error::new("timeout", "CLI installation exceeded five minutes"))?;
    result?;
    let status = providers::inspect(provider, &state.root).await;
    lock(&state.statuses)?.insert(provider, status.clone());
    Ok(status)
}
#[tauri::command]
async fn update_provider(
    state: State<'_, AppState>,
    provider: Provider,
    request_id: String,
) -> Result<ProviderStatus> {
    let executable = providers::detect(provider).ok_or_else(|| {
        Error::new(
            "not_installed",
            format!("{} CLI is not installed; install it first", provider.name()),
        )
    })?;
    let (_, token) = state.begin(&request_id, format!("update:{}", provider.name()))?;
    let out = providers::runner::run(
        &executable,
        &["update".into()],
        vec![],
        &providers::runner::neutral_root(&state.root),
        std::time::Duration::from_secs(300),
        token,
    )
    .await?;
    if !out.success {
        return Err(Error::new(
            "update_failed",
            if out.stderr.is_empty() {
                format!("{} update exited with an error", provider.name())
            } else {
                out.stderr
            },
        ));
    }
    let status = providers::inspect(provider, &state.root).await;
    lock(&state.statuses)?.insert(provider, status.clone());
    Ok(status)
}
#[tauri::command]
fn get_install_plan(
    provider: Provider,
    route: providers::install::InstallRoute,
) -> Result<providers::install::InstallPlan> {
    providers::install::plan(provider, route)
}
#[tauri::command]
async fn probe_provider(
    state: State<'_, AppState>,
    provider: Provider,
    request_id: String,
) -> Result<ProviderStatus> {
    state.probe_provider(provider, request_id).await
}
#[tauri::command]
fn open_auth_terminal(state: State<'_, AppState>, provider: Provider) -> Result<()> {
    providers::install::open_auth_terminal(provider, &state.root)
}

#[tauri::command]
async fn select_reference_root(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose read-only reference samples")
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| Error::new("dialog", "Reference folder dialog failed"))?;
    let Some(path) = selected else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|_| Error::new("dialog", "Choose a local filesystem folder"))?;
    state.set_reference_root(Some(&path))
}
#[tauri::command]
fn clear_reference_root(state: State<'_, AppState>) -> Result<()> {
    state.set_reference_root(None)?;
    Ok(())
}
#[tauri::command]
fn set_reference_consent(state: State<'_, AppState>, provider: Option<Provider>) -> Result<()> {
    state.set_reference_consent(provider)
}
#[tauri::command]
fn scan_references(state: State<'_, AppState>) -> Result<references::ScanReport> {
    state.invalidate()?;
    lock(&state.references)?
        .as_mut()
        .ok_or_else(|| Error::new("references", "Choose a reference root first"))?
        .scan()
}
/// Opens a native multi-file picker for DOCX and PDF files; `None` when cancelled.
#[tauri::command]
async fn attach_context_files(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Option<attachments::AttachResult>> {
    lock(&state.documents)?.get(&doc_id)?;
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Add files to the AI context")
            .add_filter("Word or PDF document", &["docx", "pdf"])
            .blocking_pick_files()
    })
    .await
    .map_err(|_| Error::new("dialog", "File dialog failed"))?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let paths = selected
        .into_iter()
        .map(|path| {
            path.into_path()
                .map_err(|_| Error::new("dialog", "Choose local files"))
        })
        .collect::<Result<Vec<_>>>()?;
    state.attach_files(&doc_id, paths).await.map(Some)
}
/// Attaches the files of a window drop that Rust recorded, identified by the id it sent.
#[tauri::command]
async fn attach_dropped_context_files(
    state: State<'_, AppState>,
    doc_id: String,
    drop_id: u64,
) -> Result<attachments::AttachResult> {
    lock(&state.documents)?.get(&doc_id)?;
    let paths = lock(&state.drops)?.take(drop_id)?;
    state.attach_files(&doc_id, paths).await
}
#[tauri::command]
fn remove_context_file(
    state: State<'_, AppState>,
    doc_id: String,
    file_id: String,
) -> Result<Vec<attachments::AttachmentWire>> {
    let mut attachments = lock(&state.attachments)?;
    attachments.remove(&doc_id, &file_id)?;
    Ok(attachments.list(&doc_id))
}
#[tauri::command]
fn list_context_files(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<attachments::AttachmentWire>> {
    Ok(lock(&state.attachments)?.list(&doc_id))
}
/// Streams file-drag events to the webview. A channel needs no event-plugin permission, and
/// the webview only ever learns names and a drop id.
#[tauri::command]
fn watch_file_drops(
    state: State<'_, AppState>,
    events: Channel<attachments::DropEvent>,
) -> Result<()> {
    lock(&state.drops)?.watch(std::sync::Arc::new(move |event| {
        let _ = events.send(event);
    }));
    Ok(())
}
#[tauri::command]
fn get_skill_state(state: State<'_, AppState>) -> Result<SkillState> {
    lock(&state.skills)?.state()
}
#[tauri::command]
async fn generate_skill_draft(
    state: State<'_, AppState>,
    mut request: AiRequest,
    progress: Channel<state::AiProgress>,
) -> Result<AiResponse> {
    request.action = prompt::Action::SkillDraft;
    request.doc_id = None;
    let sink: state::ProgressSink = std::sync::Arc::new(move |event| {
        let _ = progress.send(event);
    });
    state.request_with_progress(request, None, Some(sink)).await
}
#[tauri::command]
fn validate_skill_draft(state: State<'_, AppState>, content: String) -> Result<ApprovedSkill> {
    let samples = lock(&state.references)?
        .as_ref()
        .map(references::References::samples)
        .unwrap_or_default();
    skill::validate(&content, &samples)
}
#[tauri::command]
fn save_and_activate_skill(
    state: State<'_, AppState>,
    content: String,
    approved: bool,
) -> Result<ApprovedSkill> {
    if !approved {
        return Err(Error::new(
            "approval",
            "Human approval is required before activating a writing skill",
        ));
    }
    let samples = lock(&state.references)?
        .as_ref()
        .map(references::References::samples)
        .unwrap_or_default();
    let before = lock(&state.skills)?.active()?.map(|s| s.skill_hash);
    let next = lock(&state.skills)?.activate(&content, &samples)?;
    if before.as_deref() != Some(next.skill_hash.as_str()) {
        state.invalidate()?;
    }
    Ok(next)
}
#[tauri::command]
fn rollback_skill(state: State<'_, AppState>) -> Result<ApprovedSkill> {
    let skill = lock(&state.skills)?.rollback()?;
    state.invalidate()?;
    Ok(skill)
}
#[tauri::command]
fn save_system_prompt(state: State<'_, AppState>, text: String) -> Result<Option<String>> {
    let skills = lock(&state.skills)?;
    let before = skills.system_prompt()?;
    let next = skills.set_system_prompt(&text)?;
    drop(skills);
    if before != next {
        state.invalidate()?;
    }
    Ok(next)
}
/// `system_prompt` is the unsaved text from the editor; `None` tests with the saved one.
#[tauri::command]
async fn test_skill_scratch(
    state: State<'_, AppState>,
    content: String,
    system_prompt: Option<String>,
    mut request: AiRequest,
) -> Result<AiResponse> {
    let mut draft = skill::validate(&content, &[])?;
    draft.system_prompt = match system_prompt {
        Some(text) => skill::normalize_system_prompt(&text)?,
        None => lock(&state.skills)?.system_prompt()?,
    };
    request.action = prompt::Action::Scratch;
    request.doc_id = None;
    state.request(request, Some(draft)).await
}
fn extract_session_bytes(request: tauri::ipc::Request<'_>) -> Result<(String, Vec<u8>)> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            let session_id = request
                .headers()
                .get("x-session-id")
                .and_then(|v| v.to_str().ok())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| Error::new("session", "Missing document session header"))?
                .to_string();
            Ok((session_id, bytes.clone()))
        }
        tauri::ipc::InvokeBody::Json(value) => {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct LegacyPayload {
                session_id: String,
                bytes: Vec<u8>,
            }
            let payload: LegacyPayload = serde_json::from_value(value.clone())?;
            Ok((payload.session_id, payload.bytes))
        }
    }
}
#[tauri::command]
async fn open_document(app: tauri::AppHandle) -> Result<tauri::ipc::Response> {
    let dialog_app = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_title("Open a DOCX working copy")
            .add_filter("Word document", &["docx"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| Error::new("dialog", "Document dialog failed"))?;
    let Some(path) = selected else {
        return Ok(tauri::ipc::Response::new(Vec::new()));
    };
    let path = path
        .into_path()
        .map_err(|_| Error::new("dialog", "Choose a local DOCX file"))?;
    let frame = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let opened = lock(&state.documents)?.open(&path)?;
        opened.into_ipc_frame()
    })
    .await
    .map_err(|_| Error::new("io", "Document open task failed"))??;
    Ok(tauri::ipc::Response::new(frame))
}
#[tauri::command]
async fn save_working_copy_bytes(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<documents::SessionWire> {
    let (session_id, bytes) = extract_session_bytes(request)?;
    let checkpoint_id = session_id.clone();
    let app_for_save = app.clone();
    let wire = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_save.state::<AppState>();
        let session = lock(&state.documents)?.checkpoint(&checkpoint_id, &bytes)?;
        Ok::<_, Error>(documents::SessionWire::from(session))
    })
    .await
    .map_err(|_| Error::new("io", "Checkpoint save task failed"))??;
    let state = app.state::<AppState>();
    state.mark_session_saved(&session_id).await?;
    state.unsaved_changes.store(false, Ordering::SeqCst);
    Ok(wire)
}
#[tauri::command]
async fn publish_reviewed_copy(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<documents::SessionWire>> {
    let (session_id, bytes) = extract_session_bytes(request)?;
    lock(&app.state::<AppState>().documents)?.get(&session_id)?;
    let dialog_app = app.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_title("Save reviewed DOCX copy with a new name")
            .add_filter("Word document", &["docx"])
            .set_file_name("reviewed-copy.docx")
            .blocking_save_file()
    })
    .await
    .map_err(|_| Error::new("dialog", "Save dialog failed"))?;
    let Some(path) = selected else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|_| Error::new("dialog", "Choose a local destination"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let session = lock(&state.documents)?.publish(&session_id, &bytes, &path)?;
        Ok(Some(documents::SessionWire::from(session)))
    })
    .await
    .map_err(|_| Error::new("io", "Document publish task failed"))?
}
#[tauri::command]
fn list_sessions(state: State<'_, AppState>) -> Result<Vec<documents::SessionWire>> {
    Ok(lock(&state.documents)?.list_wire())
}
#[tauri::command]
async fn resume_document(
    app: tauri::AppHandle,
    session_id: String,
) -> Result<tauri::ipc::Response> {
    let resume_id = session_id.clone();
    let app_for_resume = app.clone();
    let frame = tauri::async_runtime::spawn_blocking(move || {
        let state = app_for_resume.state::<AppState>();
        let opened = lock(&state.documents)?.resume(&resume_id)?;
        opened.into_ipc_frame()
    })
    .await
    .map_err(|_| Error::new("io", "Document resume task failed"))??;
    app.state::<AppState>()
        .ensure_session_baseline(&session_id)
        .await?;
    Ok(tauri::ipc::Response::new(frame))
}
#[tauri::command]
async fn request_completion(
    state: State<'_, AppState>,
    mut request: AiRequest,
    progress: Channel<state::AiProgress>,
) -> Result<AiResponse> {
    request.action = prompt::Action::Autocomplete;
    state
        .request_with_progress(request, None, progress_sink(progress))
        .await
}
#[tauri::command]
async fn request_proposal(
    state: State<'_, AppState>,
    request: AiRequest,
    progress: Channel<state::AiProgress>,
) -> Result<AiResponse> {
    if !matches!(
        request.action,
        prompt::Action::Chat
            | prompt::Action::Edit
            | prompt::Action::Formatting
            | prompt::Action::Research
    ) {
        return Err(Error::new(
            "action",
            "Use the dedicated command for this action",
        ));
    }
    state
        .request_with_progress(request, None, progress_sink(progress))
        .await
}
fn progress_sink(channel: Channel<state::AiProgress>) -> Option<state::ProgressSink> {
    Some(std::sync::Arc::new(move |event| {
        let _ = channel.send(event);
    }))
}
#[tauri::command]
fn get_context_status(
    state: State<'_, AppState>,
    doc_id: String,
    provider: Provider,
    model: Option<String>,
    context: Value,
) -> Result<providers::context::ContextStatus> {
    state.context_status(&doc_id, provider, model.as_deref(), context)
}
#[tauri::command]
async fn record_session_decision(
    state: State<'_, AppState>,
    doc_id: String,
    decision: agent_session::Decision,
) -> Result<()> {
    state.record_decision(&doc_id, decision).await
}
#[tauri::command]
fn get_session_history(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<agent_session::SessionHistory> {
    state.session_history(&doc_id)
}
#[tauri::command]
fn get_session_chat(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<agent_session::ChatTurn>> {
    state.session_chat(&doc_id)
}
#[tauri::command]
async fn clear_session_chat(state: State<'_, AppState>, doc_id: String) -> Result<()> {
    state.clear_session_chat(&doc_id).await
}
#[tauri::command]
async fn discard_unsaved_session_changes(state: State<'_, AppState>, doc_id: String) -> Result<()> {
    state.discard_unsaved_session(&doc_id).await?;
    state.unsaved_changes.store(false, Ordering::SeqCst);
    Ok(())
}
#[tauri::command]
fn set_unsaved_changes(state: State<'_, AppState>, has_unsaved: bool) {
    state.unsaved_changes.store(has_unsaved, Ordering::SeqCst);
}
#[tauri::command]
fn confirm_app_close(state: State<'_, AppState>, window: tauri::WebviewWindow) -> Result<()> {
    state.unsaved_changes.store(false, Ordering::SeqCst);
    state.allow_close.store(true, Ordering::SeqCst);
    window
        .destroy()
        .map_err(|e| Error::new("window", e.to_string()))
}
#[tauri::command]
fn cancel_request(state: State<'_, AppState>, request_id: String) -> Result<()> {
    state.cancel(&request_id)
}
#[tauri::command]
fn get_diagnostics(state: State<'_, AppState>) -> Result<Value> {
    let configured = state.configured_reference_root()?;
    let consented_provider = state.consented_reference_provider()?;
    let references = lock(&state.references)?;
    Ok(
        json!({"version":env!("CARGO_PKG_VERSION"),"os":std::env::consts::OS,"sessionCount":lock(&state.documents)?.list().len(),"providers":lock(&state.statuses)?.values().cloned().collect::<Vec<_>>(),"hasApprovedSkill":lock(&state.skills)?.active()?.is_some(),"referenceRoot":references.as_ref().map(|r|r.display_root.clone()).or_else(|| configured.map(|path| path.to_string_lossy().into_owned())),"referenceAvailable":references.is_some(),"referenceConsentedProvider":consented_provider,"referenceReport":references.as_ref().map(references::References::scan_report),"pdfExtraction":"context files only","windowsQualification":"not executed on Linux"}),
    )
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(AppState::new(app.path().app_data_dir()?)?);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(drag) = event {
                let state = window.state::<AppState>();
                if let Ok(mut drops) = lock(&state.drops) {
                    match drag {
                        tauri::DragDropEvent::Enter { paths, .. } => drops.enter(paths),
                        tauri::DragDropEvent::Drop { paths, .. } => drops.dropped(paths.clone()),
                        tauri::DragDropEvent::Leave => drops.leave(),
                        _ => {}
                    }
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.allow_close.load(Ordering::SeqCst)
                    && state.unsaved_changes.load(Ordering::SeqCst)
                {
                    api.prevent_close();
                    let _ = window.emit("docpilot:close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_default_provider,
            set_default_provider,
            get_pi_models,
            inspect_providers,
            install_provider,
            update_provider,
            get_install_plan,
            probe_provider,
            open_auth_terminal,
            select_reference_root,
            scan_references,
            attach_context_files,
            attach_dropped_context_files,
            remove_context_file,
            list_context_files,
            watch_file_drops,
            clear_reference_root,
            set_reference_consent,
            get_skill_state,
            generate_skill_draft,
            validate_skill_draft,
            save_and_activate_skill,
            rollback_skill,
            save_system_prompt,
            test_skill_scratch,
            open_document,
            save_working_copy_bytes,
            publish_reviewed_copy,
            list_sessions,
            resume_document,
            request_completion,
            request_proposal,
            get_context_status,
            record_session_decision,
            get_session_history,
            get_session_chat,
            clear_session_chat,
            discard_unsaved_session_changes,
            set_unsaved_changes,
            confirm_app_close,
            cancel_request,
            get_diagnostics
        ])
        .run(tauri::generate_context!())
        .expect("DocPilot application failed");
}
