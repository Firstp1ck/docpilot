use docpilot_lib::{
    agent_session::{Decision, Entry, Outcome, Transcript},
    documents::Documents,
    prompt::Action,
    providers::Provider,
    skill::ApprovedSkill,
    state::{AiRequest, AppState, ProgressSink},
};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
mod support;
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}
fn turn(id: usize, text: &str) -> Entry {
    Entry::Turn {
        id: format!("turn-{id}"),
        provider: Provider::Codex,
        model: Some("fixture-model".into()),
        inference: Some(docpilot_lib::agent_session::HistoryInference {
            thinking_effort: Some(docpilot_lib::providers::ThinkingEffort::High),
        }),
        action: Action::Chat,
        instruction: format!("Preference {id}: {text}"),
        revision: Some("before".into()),
        response: json!({"text":"x".repeat(4000)}),
        sources: json!([]),
    }
}
fn seed(path: &Path, id: &str, text: &str) -> Transcript {
    let mut s = Transcript::load(path, id).unwrap();
    for i in 0..80 {
        s.append_turn(turn(i, if i == 0 { text } else { "keep units" }))
            .unwrap();
    }
    s.save(path).unwrap();
    s
}
#[test]
fn transcript_checkpoints_preserve_raw_entries_and_reject_invalid_identity() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history.json");
    let mut s = seed(&path, "document-a", "Use British spelling");
    let original = serde_json::to_value(&s.entries).unwrap();
    let decision = Decision {
        event_id: "accept".into(),
        request_id: "turn-79".into(),
        outcome: Outcome::Accepted,
        targets: vec!["paragraph".into()],
        edits: vec![],
        undone_edit_ids: vec![],
        redone_edit_ids: vec![],
        remaps: vec![],
        anchors: vec![],
    };
    s.decide(decision.clone()).unwrap();
    s.decide(decision).unwrap();
    assert_eq!(s.entries.len(), 81);
    let cut = s.cut().unwrap();
    assert!(cut > 0 && cut < 80);
    let recent_tokens = docpilot_lib::agent_session::tokens(&json!(s.entries[cut..])).unwrap();
    assert!(recent_tokens >= 20_000);
    s.checkpoint(cut, "Keep British spelling and units".into(), 90_000)
        .unwrap();
    s.save(&path).unwrap();
    let restored = Transcript::load(&path, "document-a").unwrap();
    assert_eq!(
        restored.context()["summary"],
        "Keep British spelling and units"
    );
    assert_eq!(
        serde_json::to_value(&restored.entries[..80]).unwrap(),
        original
    );
    assert!(Transcript::load(&path, "document-b").is_err());
    assert!(
        s.decide(Decision {
            event_id: "bad".into(),
            request_id: "foreign-turn".into(),
            outcome: Outcome::Rejected,
            targets: vec![],
            edits: vec![],
            undone_edit_ids: vec![],
            redone_edit_ids: vec![],
            remaps: vec![],
            anchors: vec![],
        })
        .is_err()
    );
    let mut corrupt: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    corrupt["checkpoints"][0]["coveredEntries"] = json!(99999);
    std::fs::write(&path, serde_json::to_vec(&corrupt).unwrap()).unwrap();
    assert!(Transcript::load(&path, "document-a").is_err());
}
#[test]
fn reopening_an_unchanged_source_resumes_its_session() {
    let tmp = tempfile::tempdir().unwrap();
    let source = tmp.path().join("source.docx");
    std::fs::copy(root().join("tests/fixtures/docx/memo.docx"), &source).unwrap();
    let mut docs = Documents::load(tmp.path().join("sessions")).unwrap();
    let first = docs.open(&source).unwrap();
    let reopened = docs.open(&source).unwrap();
    assert_eq!(first.session.id, reopened.session.id);
    assert_eq!(docs.list().len(), 1);
    let history_path = first
        .session
        .working_copy_path
        .with_file_name("agent-session.json");
    let history = seed(
        &history_path,
        &first.session.id,
        "Preserve decisions during recovery",
    );
    std::fs::write(&first.session.working_copy_path, b"damaged draft").unwrap();
    let recovered = docs.open(&source).unwrap();
    assert_ne!(recovered.session.id, first.session.id);
    assert_eq!(
        std::fs::read(&first.session.working_copy_path).unwrap(),
        b"damaged draft"
    );
    let recovered_history = Transcript::load(
        &recovered
            .session
            .working_copy_path
            .with_file_name("agent-session.json"),
        &recovered.session.id,
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(recovered_history.entries).unwrap(),
        serde_json::to_value(history.entries).unwrap()
    );
    std::fs::copy(
        root().join("tests/fixtures/docx/human-review.docx"),
        &source,
    )
    .unwrap();
    assert_ne!(docs.open(&source).unwrap().session.id, first.session.id);
}
fn skill() -> ApprovedSkill {
    ApprovedSkill {content: "---\nname: writing-formatting\nschema_version: 1\ndescription: Session test\nlanguage: en\naudience: writers\n---\n## Voice and terminology\nUse British spelling.\n## Structure and headings\nClear headings.\n## Formatting, lists and tables\nKeep units.\n## Generalized examples\nReview the record.\n".into(),skill_hash:String::new(),metadata:Default::default(),warnings:vec![],system_prompt:None}
}
fn request(doc: &str, id: &str) -> AiRequest {
    AiRequest {
        request_id: id.into(),
        provider: Provider::Codex,
        model: Some("fixture-model".into()),
        thinking_effort: None,
        action: Action::Chat,
        doc_id: Some(doc.into()),
        snapshot: "current".into(),
        context: json!({"fixtureCase":"session","fullDocument":{"revision":"unsaved-now","stories":[{"kind":"body","content":"CURRENT FULL DOCUMENT: unsaved value 42 µL"}]}}),
        intent: "Use the earlier decisions".into(),
        manual: true,
        block_id: None,
        offset: None,
    }
}
// Environment changes are confined to this test executable, with a single environment-using test.
#[tokio::test]
async fn restricted_cli_replays_history_compacts_and_never_commits_failed_or_cancelled_turns() {
    let tmp = tempfile::tempdir().unwrap();
    let old_path = std::env::var_os("PATH");
    let old_home = std::env::var_os("CODEX_HOME");
    let mut paths = vec![support::fake(Provider::Codex).parent().unwrap().to_path_buf()];
    paths.extend(std::env::split_paths(&old_path.clone().unwrap_or_default()));
    unsafe {
        std::env::set_var("PATH", std::env::join_paths(paths).unwrap());
        std::env::set_var("CODEX_HOME", tmp.path());
    }
    struct Restore(Option<std::ffi::OsString>, Option<std::ffi::OsString>);
    impl Drop for Restore {
        fn drop(&mut self) {
            unsafe {
                if let Some(p) = &self.0 {
                    std::env::set_var("PATH", p);
                }
                if let Some(h) = &self.1 {
                    std::env::set_var("CODEX_HOME", h);
                } else {
                    std::env::remove_var("CODEX_HOME");
                }
            }
        }
    }
    let _restore = Restore(old_path, old_home);
    std::fs::write(tmp.path().join("models_cache.json"),r#"{"models":[{"slug":"fixture-model","context_window":32768,"max_context_window":65536}]}"#).unwrap();
    let data = tmp.path().join("data");
    support::prepare_codex_home(&data);
    let state = Arc::new(AppState::new(data.clone()).unwrap());
    state
        .skills
        .lock()
        .unwrap()
        .activate(&skill().content, &[])
        .unwrap();
    let opened = state
        .documents
        .lock()
        .unwrap()
        .open(&root().join("tests/fixtures/docx/memo.docx"))
        .unwrap();
    let doc = opened.session.id;
    assert_eq!(
        state
            .probe_provider(Provider::Codex, "probe".into())
            .await
            .unwrap()
            .health_state,
        docpilot_lib::providers::HealthState::Ready
    );
    assert!(state.session_history("../../foreign").is_err());
    assert!(state.session_history(&doc).unwrap().turns.is_empty());
    let mut first_request = request(&doc, "first");
    first_request.thinking_effort = Some(docpilot_lib::providers::ThinkingEffort::High);
    let first = state.request(first_request, None).await.unwrap();
    assert_eq!(first.session.unwrap().entries, 1);
    state
        .record_decision(
            &doc,
            Decision {
                event_id: "rejected".into(),
                request_id: "first".into(),
                outcome: Outcome::Rejected,
                targets: vec![],
                edits: vec![],
                undone_edit_ids: vec![],
                redone_edit_ids: vec![],
                remaps: vec![],
                anchors: vec![],
            },
        )
        .await
        .unwrap();
    let history = state.session_history(&doc).unwrap();
    assert_eq!(history.turns.len(), 1);
    let first_turn = serde_json::to_value(&history.turns[0]).unwrap();
    assert_eq!(first_turn["model"], "fixture-model");
    assert_eq!(first_turn["inference"]["thinkingEffort"], "high");
    assert_eq!(history.decisions.len(), 1);
    let next = state.request(request(&doc, "second"), None).await.unwrap();
    let seen: Value = serde_json::from_str(next.output["text"].as_str().unwrap()).unwrap();
    assert_eq!(seen["ids"], json!(["first", "rejected"]));
    assert_eq!(seen["decisions"][0]["outcome"], "rejected");
    assert!(
        seen["args"]
            .as_array()
            .unwrap()
            .contains(&json!("model_context_window=65536"))
    );
    let path = opened
        .session
        .working_copy_path
        .with_file_name("agent-session.json");
    let before = Transcript::load(&path, &doc).unwrap();
    seed(&path, &doc, "British spelling decision");
    let stages = Arc::new(Mutex::new(Vec::<String>::new()));
    let captured = stages.clone();
    let sink: ProgressSink = Arc::new(move |e| captured.lock().unwrap().push(e.stage));
    let result = state
        .request_with_progress(request(&doc, "after-compaction"), None, Some(sink))
        .await
        .unwrap();
    let seen: Value = serde_json::from_str(result.output["text"].as_str().unwrap()).unwrap();
    assert!(
        seen["summary"]
            .as_str()
            .unwrap()
            .contains("British spelling decision")
    );
    assert_eq!(
        seen["document"]["stories"][0]["content"],
        "CURRENT FULL DOCUMENT: unsaved value 42 µL"
    );
    assert!(stages.lock().unwrap().contains(&"compacting".into()));
    let saved = Transcript::load(&path, &doc).unwrap();
    assert_eq!(saved.entries.len(), before.entries.len() + 81);
    assert!(
        saved.checkpoints.len() >= 2,
        "smaller-model replay must summarize in bounded batches"
    );
    let persisted = serde_json::to_value(&saved.entries).unwrap();
    drop(state);
    let state = Arc::new(AppState::new(data).unwrap());
    assert_eq!(
        serde_json::to_value(&Transcript::load(&path, &doc).unwrap().entries).unwrap(),
        persisted
    );
    state
        .probe_provider(Provider::Codex, "probe-restart".into())
        .await
        .unwrap();
    // Seed a fresh transcript for each failure; failed summaries must not replace it.
    std::fs::remove_file(&path).unwrap();
    seed(&path, &doc, "FAIL_COMPACTION");
    let raw = std::fs::read(&path).unwrap();
    assert!(state.request(request(&doc, "failure"), None).await.is_err());
    assert_eq!(std::fs::read(&path).unwrap(), raw);
    std::fs::remove_file(&path).unwrap();
    seed(&path, &doc, "safe");
    let raw = std::fs::read(&path).unwrap();
    let canceller = state.clone();
    let sink: ProgressSink = Arc::new(move |e| {
        if e.stage == "compacting" {
            canceller.cancel("cancelled").unwrap();
        }
    });
    assert_eq!(
        state
            .request_with_progress(request(&doc, "cancelled"), None, Some(sink))
            .await
            .unwrap_err()
            .code,
        "cancelled"
    );
    assert_eq!(std::fs::read(&path).unwrap(), raw);
    // A default model stays unpinned. Unknown windows compact once on explicit overflow.
    std::fs::remove_file(&path).unwrap();
    seed(&path, &doc, "Preserve spelling on overflow");
    let mut overflow = request(&doc, "overflow-recovery");
    overflow.model = None;
    overflow.context["fixtureCase"] = json!("overflowOnce");
    let response = state.request(overflow, None).await.unwrap();
    let seen: Value = serde_json::from_str(response.output["text"].as_str().unwrap()).unwrap();
    assert!(!seen["args"].as_array().unwrap().contains(&json!("--model")));
    assert!(
        seen["summary"]
            .as_str()
            .unwrap()
            .contains("Preserve spelling on overflow")
    );
    assert_eq!(response.session.unwrap().context_window, None);
    std::fs::remove_file(&path).unwrap();
    seed(&path, &doc, "Keep decisions");
    let mut overflow = request(&doc, "overflow-repeated");
    overflow.model = None;
    overflow.context["fixtureCase"] = json!("alwaysOverflow");
    let attempts = Arc::new(Mutex::new(0));
    let count = attempts.clone();
    let sink: ProgressSink = Arc::new(move |e| {
        if e.stage == "generating" {
            *count.lock().unwrap() += 1;
        }
    });
    assert_eq!(
        state
            .request_with_progress(overflow, None, Some(sink))
            .await
            .unwrap_err()
            .code,
        "context_overflow"
    );
    assert_eq!(*attempts.lock().unwrap(), 2);
    assert_eq!(Transcript::load(&path, &doc).unwrap().entries.len(), 80);
    let other = state
        .documents
        .lock()
        .unwrap()
        .open(&root().join("tests/fixtures/docx/human-review.docx"))
        .unwrap();
    let reference_root = tmp.path().join("refs");
    std::fs::create_dir(&reference_root).unwrap();
    std::fs::write(
        reference_root.join("approval.md"),
        "Release approval requires review.",
    )
    .unwrap();
    state.set_reference_root(Some(&reference_root)).unwrap();
    state.set_reference_consent(Some(Provider::Codex)).unwrap();
    state
        .references
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .scan()
        .unwrap();
    let mut observed = request(&other.session.id, "observed-window");
    observed.context["fixtureCase"] = json!("brokerObserved");
    observed.context["fullDocument"]["stories"][0]["content"] = json!("x".repeat(64_000));
    let attempts = Arc::new(Mutex::new(0));
    let count = attempts.clone();
    let sink: ProgressSink = Arc::new(move |e| {
        if e.stage == "generating" {
            *count.lock().unwrap() += 1;
        }
    });
    assert_eq!(
        state
            .request_with_progress(observed, None, Some(sink))
            .await
            .unwrap_err()
            .code,
        "context_limit"
    );
    assert_eq!(
        *attempts.lock().unwrap(),
        1,
        "a smaller window from research must govern the next round"
    );
    let status = state
        .context_status(
            &other.session.id,
            Provider::Codex,
            Some("fixture-model"),
            json!({}),
        )
        .unwrap();
    assert_eq!(status.context_window, Some(32768));
    assert_eq!(
        status.entries, 0,
        "a failed response must not create a conversation turn in another document"
    );

    std::fs::write(
        tmp.path().join("models_cache.json"),
        r#"{"models":[{"slug":"catalog-default","visibility":"list","priority":1,"context_window":65536,"max_context_window":131072}]}"#,
    ).unwrap();
    let status = state
        .context_status(&doc, Provider::Codex, None, json!({}))
        .unwrap();
    assert_eq!(status.model, "catalog-default");
    assert_eq!(
        status.context_window,
        Some(131072),
        "the default limit is available before inference"
    );
    assert_eq!(
        state
            .context_status(&doc, Provider::Codex, Some("custom"), json!({}))
            .unwrap()
            .context_window,
        None
    );
    std::fs::remove_file(&path).unwrap();
    let mut default_request = request(&doc, "catalog-default");
    default_request.model = None;
    let response = state.request(default_request, None).await.unwrap();
    let seen: Value = serde_json::from_str(response.output["text"].as_str().unwrap()).unwrap();
    let args = seen["args"].as_array().unwrap();
    assert!(
        args.windows(2)
            .any(|pair| pair == [json!("--model"), json!("catalog-default")])
    );
    assert!(args.contains(&json!("model_context_window=131072")));
    assert_eq!(response.session.unwrap().context_window, Some(131072));
}

#[test]
fn selective_history_round_trips_without_leaking_inverse_data_into_context() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("history.json");
    let mut session = Transcript::load(&path, "document").unwrap();
    session.append_turn(turn(0, "Edit paragraph")).unwrap();
    let accepted: Decision = serde_json::from_value(json!({
        "eventId":"accepted", "requestId":"turn-0", "outcome":"accepted", "targets":["b0"],
        "edits":[{"id":"edit-0", "target":"b0", "createdAt":1234, "operations":["replaceText"],
            "before":{"nodeId":"p0", "nodeType":"paragraph", "text":"LOCAL_INVERSE_ONLY", "node":{"kind":"paragraph", "text":"LOCAL_INVERSE_ONLY"}},
            "after":[{"nodeId":"p0", "nodeType":"paragraph", "text":"After", "revisions":["tc|".to_owned() + &"x".repeat(300)], "node":{"kind":"paragraph", "text":"After"}}],
            "reviews":[{"id":"tc|".to_owned() + &"x".repeat(300), "state":"LOCAL_REVIEW_ONLY"}]}]
    })).unwrap();
    session.decide(accepted.clone()).unwrap();
    session.decide(accepted).unwrap();
    assert_eq!(session.history().decisions.len(), 1);
    assert!(!session.context().to_string().contains("LOCAL_INVERSE_ONLY"));
    assert!(
        !session
            .summary_envelope(2)
            .unwrap()
            .to_string()
            .contains("LOCAL_INVERSE_ONLY")
    );
    let undo = |event: &str, remaps: Value| {
        serde_json::from_value::<Decision>(json!({
        "eventId":event, "requestId":"turn-0", "outcome":"undone", "targets":["b0"], "undoneEditIds":["edit-0"], "remaps":remaps
    })).unwrap()
    };
    session
        .decide(undo("undo-1", json!([{"from":"p0","to":"p1"}])))
        .unwrap();
    session
        .decide(undo(
            "undo-2",
            json!([{"from":"p0","to":"p2"},{"from":"p1","to":"p2"}]),
        ))
        .unwrap();
    let count = session.entries.len();
    assert!(
        session
            .decide(undo("cyclic-alias", json!([{"from":"p2","to":"p0"}])))
            .is_err()
    );
    assert!(!session.context().to_string().contains("LOCAL_REVIEW_ONLY"));
    assert!(
        session
            .decide(undo("bad-alias", json!([{"from":"unrelated","to":"p3"}])))
            .is_err()
    );
    let mut invalid = undo("bad-id", json!([]));
    invalid.undone_edit_ids = vec!["missing-edit".into()];
    assert!(session.decide(invalid).is_err());
    let redo = |event: &str, remaps: Value| {
        serde_json::from_value::<Decision>(json!({
        "eventId":event, "requestId":"turn-0", "outcome":"redone", "targets":["b0"], "redoneEditIds":["edit-0"], "remaps":remaps
    })).unwrap()
    };
    assert!(
        session
            .decide(redo(
                "redo-unrelated",
                json!([{"from":"unrelated","to":"p4"}])
            ))
            .is_err(),
        "redo may only re-point the edit's own blocks"
    );
    let mut mislabelled = redo("redo-as-undo", json!([]));
    mislabelled.outcome = Outcome::Undone;
    assert!(session.decide(mislabelled).is_err());
    let mut stray_anchor = undo("anchor-without-undo", json!([]));
    stray_anchor.anchors =
        serde_json::from_value(json!([{"editId":"other-edit","blockId":"p0"}])).unwrap();
    assert!(session.decide(stray_anchor).is_err());
    assert_eq!(
        session.entries.len(),
        count,
        "invalid decisions must leave the journal unchanged"
    );
    let mut redone = redo("redo-1", json!([{"from":"p2","to":"p5"}]));
    redone.edits = serde_json::from_value(json!([{"id":"edit-0-redo", "target":"b0", "createdAt":1234, "operations":["replaceText"],
        "before":{"nodeId":"p2", "nodeType":"paragraph", "text":"LOCAL_INVERSE_ONLY", "node":{"kind":"paragraph"}},
        "after":[{"nodeId":"p5", "nodeType":"paragraph", "text":"After", "node":{"kind":"paragraph"}}]}])).unwrap();
    let mut duplicate = redone.clone();
    duplicate.event_id = "redo-duplicate-edit".into();
    duplicate.edits[0].id = "edit-0".into();
    assert!(
        session.decide(duplicate).is_err(),
        "a redo cannot reuse an edit id"
    );
    session.decide(redone).unwrap();
    let mut anchored = undo("undo-3", json!([{"from":"p5","to":"p6"}]));
    anchored.undone_edit_ids = vec!["edit-0-redo".into()];
    anchored.anchors =
        serde_json::from_value(json!([{"editId":"edit-0-redo","blockId":"p9"}])).unwrap();
    session.decide(anchored).unwrap();
    assert!(!session.context().to_string().contains("redoneEditIds"));
    assert!(!session.context().to_string().contains("\"p9\""));
    session.save(&path).unwrap();
    let restored = Transcript::load(&path, "document").unwrap();
    let history = serde_json::to_value(restored.history()).unwrap();
    assert_eq!(
        history["decisions"][0]["edits"][0]["before"]["text"],
        "LOCAL_INVERSE_ONLY"
    );
    assert_eq!(history["decisions"].as_array().unwrap().len(), 5);
    assert_eq!(history["decisions"][3]["outcome"], "redone");
    assert_eq!(history["decisions"][4]["anchors"][0]["blockId"], "p9");
    assert_eq!(
        history["turns"][0]["instruction"],
        "Preference 0: Edit paragraph"
    );

    assert_eq!(history["turns"][0]["model"], "fixture-model");
    assert_eq!(history["turns"][0]["inference"]["thinkingEffort"], "high");
    let mut legacy_turn = serde_json::to_value(turn(100, "legacy")).unwrap();
    legacy_turn.as_object_mut().unwrap().remove("inference");
    let mut legacy_session = Transcript::load(&tmp.path().join("legacy.json"), "legacy").unwrap();
    legacy_session
        .append_turn(serde_json::from_value(legacy_turn).unwrap())
        .unwrap();
    assert!(
        serde_json::to_value(legacy_session.history()).unwrap()["turns"][0]
            .get("inference")
            .is_none()
    );

    // Older decisions have no inverse metadata and still load unchanged.
    let legacy: Decision = serde_json::from_value(
        json!({"eventId":"legacy", "requestId":"turn-0", "outcome":"accepted", "targets":["b1"]}),
    )
    .unwrap();
    session.decide(legacy).unwrap();
    session.save(&path).unwrap();
    assert_eq!(
        Transcript::load(&path, "document")
            .unwrap()
            .history()
            .decisions
            .len(),
        6
    );
}

#[test]
fn discarding_unsaved_entries_reverts_journal_to_last_saved_checkpoint() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("session.json");
    let mut session = Transcript::load(&path, "doc-1").unwrap();
    assert_eq!(session.saved_entries, Some(0));

    // Saved turn + decision
    session.append_turn(turn(0, "saved")).unwrap();
    session
        .decide(
            serde_json::from_value(json!({
                "eventId": "dec-0",
                "requestId": "turn-0",
                "outcome": "accepted",
                "targets": ["b0"]
            }))
            .unwrap(),
        )
        .unwrap();
    session.mark_saved();
    session.save(&path).unwrap();

    // Unsaved turn + decision + compaction checkpoint past the saved boundary
    session.append_turn(turn(1, "unsaved")).unwrap();
    session
        .decide(
            serde_json::from_value(json!({
                "eventId": "dec-1",
                "requestId": "turn-1",
                "outcome": "accepted",
                "targets": ["b1"]
            }))
            .unwrap(),
        )
        .unwrap();
    session
        .checkpoint(session.entries.len(), "unsaved summary".into(), 100)
        .unwrap();
    session.save(&path).unwrap();

    let mut reloaded = Transcript::load(&path, "doc-1").unwrap();
    assert_eq!(reloaded.entries.len(), 4);
    assert_eq!(reloaded.checkpoints.len(), 1);
    assert!(reloaded.discard_unsaved());
    reloaded.save(&path).unwrap();

    let reverted = Transcript::load(&path, "doc-1").unwrap();
    assert_eq!(reloaded.entries.len(), 2);
    assert_eq!(reverted.entries.len(), 2);
    assert!(reverted.checkpoints.is_empty());
    assert_eq!(reverted.history().turns.len(), 1);
    assert_eq!(reverted.history().decisions.len(), 1);
    assert_eq!(reverted.history().decisions[0].event_id, "dec-0");
    assert!(!reverted.clone().discard_unsaved());
}

#[test]
fn clearing_the_chat_hides_turns_from_the_model_but_keeps_undo_history() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("session.json");
    let mut session = Transcript::load(&path, "doc").unwrap();
    session.append_turn(turn(0, "before clear")).unwrap();
    let mut edit = turn(1, "edit before clear");
    if let Entry::Turn { action, .. } = &mut edit {
        *action = Action::Edit;
    }
    session.append_turn(edit).unwrap();
    session
        .decide(
            serde_json::from_value(json!({
                "eventId": "accept-1",
                "requestId": "turn-1",
                "outcome": "accepted",
                "targets": ["b1"]
            }))
            .unwrap(),
        )
        .unwrap();
    session
        .checkpoint(3, "summary of cleared talk".into(), 9)
        .unwrap();
    assert_eq!(session.chat().len(), 1);

    session.clear_chat();
    session.save(&path).unwrap();
    let mut session = Transcript::load(&path, "doc").unwrap();
    assert_eq!(session.chat_start, 3);
    assert!(session.chat().is_empty());
    assert_eq!(session.context(), json!({"summary": null, "entries": []}));
    assert_eq!(session.history().turns.len(), 2);
    assert_eq!(session.history().decisions.len(), 1);

    // An undo of a change made before the clear is still accepted and recorded.
    session
        .decide(
            serde_json::from_value(json!({
                "eventId": "undo-1",
                "requestId": "turn-1",
                "outcome": "undone",
                "targets": ["b1"]
            }))
            .unwrap(),
        )
        .unwrap();
    session.append_turn(turn(2, "after clear")).unwrap();
    let chat = session.chat();
    assert_eq!(chat.len(), 1);
    assert_eq!(chat[0].request_id, "turn-2");
    assert_eq!(chat[0].question, "Preference 2: after clear");
    let entries = session.context()["entries"].as_array().unwrap().clone();
    assert_eq!(entries.len(), 2);
    assert!(
        entries
            .iter()
            .all(|e| e["id"] != "turn-0" && e["id"] != "turn-1")
    );
    assert_eq!(session.cut_with_retention(0).unwrap(), 4);
    session.save(&path).unwrap();
}

#[test]
fn discarding_unsaved_entries_keeps_the_chat_boundary_inside_the_journal() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("session.json");
    let mut session = Transcript::load(&path, "doc").unwrap();
    session.append_turn(turn(0, "saved")).unwrap();
    session.mark_saved();
    session.append_turn(turn(1, "unsaved")).unwrap();
    session.clear_chat();
    assert!(session.discard_unsaved());
    assert_eq!(session.chat_start, 1);
    session.save(&path).unwrap();
    assert!(Transcript::load(&path, "doc").unwrap().chat().is_empty());

    let mut raw: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    raw["chatStart"] = json!(5);
    std::fs::write(&path, serde_json::to_vec(&raw).unwrap()).unwrap();
    assert!(Transcript::load(&path, "doc").is_err());
}
