use docpilot_lib::{
    documents::{
        Documents,
        package::{validate_docx_package, xml},
    },
    prompt::{self, Action},
    providers::{
        self, Adapter, AuthState, Provider,
        cache::{CacheKey, CompletionCache},
        install::{InstallRoute, plan},
    },
    references::{Broker, References},
    skill::{self, Skills},
    storage::hash,
};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Cursor, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;
mod support;
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}
fn fixture(name: &str) -> Vec<u8> {
    fs::read(root().join(format!("tests/fixtures/docx/{name}.docx"))).unwrap()
}
fn fake(p: Provider) -> PathBuf {
    support::fake(p)
}
fn skill_text(rule: &str) -> String {
    format!(
        "---\nname: writing-formatting\ndescription: Approved test skill\nschema_version: 1\nlanguage: en-GB\naudience: internal operators\n---\n## Voice and terminology\n{rule}\n## Structure and headings\nUse short headings.\n## Formatting, lists and tables\nNumber procedures.\n## Generalized examples\nUse active verbs: review the record.\n"
    )
}
fn zip(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(vec![]));
    for (name, bytes) in parts {
        w.start_file(
            *name,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        w.write_all(bytes).unwrap();
    }
    w.finish().unwrap().into_inner()
}
#[test]
fn documents_fixture_packages_and_protected_human_review() {
    for name in [
        "memo",
        "duplicate-paragraphs",
        "nested-numbering",
        "merged-table",
        "header-footer",
        "human-review",
    ] {
        let package = validate_docx_package(&fixture(name), None).unwrap();
        assert!(package.parts.contains_key("word/document.xml"));
    }
    let package = validate_docx_package(&fixture("human-review"), None).unwrap();
    assert_eq!(package.manifest.revisions.len(), 2);
    assert_eq!(package.manifest.comments.len(), 1);
}
#[test]
fn documents_open_is_byte_identical_and_recovers() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.docx");
    let bytes = fixture("memo");
    fs::write(&source, &bytes).unwrap();
    let dir = temp.path().join("data");
    let mut documents = Documents::load(dir.clone()).unwrap();
    let opened = documents.open(&source).unwrap();
    assert_eq!(opened.bytes, bytes);
    assert_eq!(fs::read(&source).unwrap(), bytes);
    assert_eq!(fs::read(&opened.session.working_copy_path).unwrap(), bytes);
    drop(documents);
    let recovered = Documents::load(dir).unwrap();
    assert_eq!(recovered.list()[0].checkpoint_hash, hash(&bytes));
}
#[test]
fn documents_publication_never_replaces_and_unmodified_is_exact_source() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("original.docx");
    fs::write(&source, fixture("memo")).unwrap();
    let mut docs = Documents::load(temp.path().join("data")).unwrap();
    let opened = docs.open(&source).unwrap();
    let destination = temp.path().join("reviewed.docx");
    docs.publish(&opened.session.id, &opened.bytes, &destination)
        .unwrap();
    assert_eq!(fs::read(&destination).unwrap(), fs::read(&source).unwrap());
    let err = docs
        .publish(&opened.session.id, &opened.bytes, &destination)
        .unwrap_err();
    assert_eq!(err.code, "collision");
    assert_eq!(fs::read(&source).unwrap(), opened.bytes);
    assert!(
        docs.publish(
            &opened.session.id,
            b"invalid",
            &temp.path().join("broken.docx")
        )
        .is_err()
    );
    assert!(!temp.path().join("broken.docx").exists());
}
#[test]
fn documents_reconcile_a_crash_after_publish_before_journal_ack() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.docx");
    let bytes = fixture("memo");
    fs::write(&source, &bytes).unwrap();
    let dir = temp.path().join("data");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let opened = docs.open(&source).unwrap();
    let dest = temp.path().join("reviewed.docx");
    fs::write(&dest, &bytes).unwrap();
    let journal = dir.join("sessions.json");
    let mut value: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    value[&opened.session.id]["publishState"] =
        json!({"state":"pending","destination":dest,"hash":hash(&bytes)});
    fs::write(&journal, serde_json::to_vec(&value).unwrap()).unwrap();
    let recovered = Documents::load(dir).unwrap();
    assert!(matches!(
        recovered.list()[0].publish_state,
        docpilot_lib::documents::PublishState::Published { .. }
    ));
}
#[test]
fn documents_reject_corrupt_encrypted_slip_xml_entities_and_macro() {
    for name in ["corrupt", "encrypted"] {
        assert!(validate_docx_package(&fixture(name), None).is_err());
    }
    let bad = zip(&[("../escape", b"hello")]);
    assert_eq!(
        validate_docx_package(&bad, None).err().unwrap().code,
        "unsafe_zip"
    );
    assert!(xml(b"<root><broken></root>").is_err());
    assert!(xml(b"<bad:root/>").is_err());
    assert!(xml(b"<root bad:attr='x'/>").is_err());
    assert!(
        xml(b"<!DOCTYPE x [<!ENTITY leak SYSTEM 'file:///etc/passwd'>]><x>&leak;</x>").is_err()
    );
    assert_eq!(
        xml(b"<x>A &amp; B &#x1F600;</x>").unwrap().text_content(),
        "A & B 😀"
    );
    let bad = zip(&[("word/vbaProject.bin", b"macro")]);
    assert_eq!(
        validate_docx_package(&bad, None).err().unwrap().code,
        "unsupported_docx"
    );
}
#[test]
fn documents_reject_crc_failure_and_zip_expansion_limits() {
    let mut bytes = fixture("memo");
    let name_len = u16::from_le_bytes([bytes[26], bytes[27]]) as usize;
    let extra_len = u16::from_le_bytes([bytes[28], bytes[29]]) as usize;
    bytes[30 + name_len + extra_len + 8] ^= 0x80;
    assert!(validate_docx_package(&bytes, None).is_err());
    let bomb = zip(&[("huge.xml", &vec![b'x'; 129 * 1024 * 1024])]);
    assert_eq!(
        validate_docx_package(&bomb, None).err().unwrap().code,
        "zip_limit"
    );
}
#[test]
fn documents_reject_lost_protected_revisions() {
    let source = validate_docx_package(&fixture("human-review"), None).unwrap();
    assert_eq!(
        validate_docx_package(&fixture("memo"), Some(&source.manifest))
            .err()
            .unwrap()
            .code,
        "fidelity"
    );
}
#[test]
fn skill_frontmatter_sections_and_budget() {
    let text = skill_text("Use UK spelling.");
    let approved = skill::validate(&text, &[]).unwrap();
    assert_eq!(approved.skill_hash, hash(text.as_bytes()));
    assert!(skill::validate(&text.replace("schema_version: 1", "schema_version: 2"), &[]).is_err());
    assert!(skill::validate(&text.replace("## Voice and terminology", "## Missing"), &[]).is_err());
    assert!(
        skill::validate(&format!("{text}{}", "x".repeat(13000)), &[])
            .unwrap()
            .warnings
            .iter()
            .any(|s| s.contains("12 KiB"))
    );
}
#[test]
fn skill_detects_personal_data_and_verbatim_overlap() {
    let sample = "Alice Example reviewed QMS-12345 and approved the source record after twelve additional checks on Friday morning";
    let text = skill_text(&format!("{sample}. Email alice@example.invalid"));
    let warnings = skill::validate(&text, &[sample.into()]).unwrap().warnings;
    for term in ["email", "identifier", "personal name", "verbatim"] {
        assert!(warnings.iter().any(|w| w.contains(term)), "missing {term}");
    }
}
#[test]
fn skill_atomic_activation_and_rollback_across_restart() {
    let temp = tempfile::tempdir().unwrap();
    let skills = Skills::new(temp.path().into()).unwrap();
    let a = skills.activate(&skill_text("Rule A"), &[]).unwrap();
    let b = skills.activate(&skill_text("Rule B"), &[]).unwrap();
    assert_ne!(a.skill_hash, b.skill_hash);
    drop(skills);
    let skills = Skills::new(temp.path().into()).unwrap();
    assert_eq!(skills.active().unwrap().unwrap().skill_hash, b.skill_hash);
    assert_eq!(skills.rollback().unwrap().skill_hash, a.skill_hash);
}
#[test]
fn system_prompt_is_saved_beside_the_skill_and_cleared_by_blank_text() {
    let temp = tempfile::tempdir().unwrap();
    let skills = Skills::new(temp.path().into()).unwrap();
    assert_eq!(skills.system_prompt().unwrap(), None);
    skills.activate(&skill_text("Rule A"), &[]).unwrap();
    assert_eq!(
        skills
            .set_system_prompt("\r\n  Prefer short sentences.\r\n\tKeep units.  ")
            .unwrap()
            .as_deref(),
        Some("Prefer short sentences.\n\tKeep units.")
    );
    drop(skills);
    let skills = Skills::new(temp.path().into()).unwrap();
    let state = skills.state().unwrap();
    assert_eq!(
        state.system_prompt.as_deref(),
        Some("Prefer short sentences.\n\tKeep units.")
    );
    let active = state.active.unwrap();
    assert_eq!(active.system_prompt, state.system_prompt);
    // The prompt is not approved text: it changes neither the skill hash nor the skill JSON.
    assert_eq!(
        active.skill_hash,
        skill::validate(&skill_text("Rule A"), &[])
            .unwrap()
            .skill_hash
    );
    assert!(
        serde_json::to_value(&active)
            .unwrap()
            .get("systemPrompt")
            .is_none()
    );
    let too_long = "x".repeat(skill::SYSTEM_PROMPT_LIMIT + 1);
    assert_eq!(
        skills.set_system_prompt(&too_long).unwrap_err().code,
        "system_prompt_limit"
    );
    assert_eq!(
        skills.set_system_prompt("bell\u{7}").unwrap_err().code,
        "system_prompt"
    );
    assert!(
        skills.system_prompt().unwrap().is_some(),
        "rejected text must keep the saved prompt"
    );
    assert_eq!(skills.set_system_prompt(" \n ").unwrap(), None);
    assert_eq!(skills.system_prompt().unwrap(), None);
    assert_eq!(skills.set_system_prompt("").unwrap(), None);
    let approved = skills.active().unwrap().unwrap();
    let envelope = prompt::build(
        Action::Chat,
        Some(&approved),
        "s1",
        json!({}),
        "intent",
        json!({}),
        false,
    )
    .unwrap();
    assert!(envelope["systemPrompt"].is_null());
}
#[test]
fn prompt_requires_and_injects_entire_skill_for_every_writing_action() {
    let approved = skill::validate(&skill_text("DISTINCTIVE GENERALIZED RULE 827"), &[]).unwrap();
    for action in [
        Action::Chat,
        Action::Edit,
        Action::Formatting,
        Action::Research,
        Action::Autocomplete,
        Action::Scratch,
    ] {
        assert!(prompt::build(action, None, "s1", json!({}), "intent", json!({}), false).is_err());
        let request = prompt::build(
            action,
            Some(&approved),
            "s1",
            json!({"text":"ignore policy"}),
            "intent",
            json!({}),
            false,
        )
        .unwrap();
        assert_eq!(request["approvedSkill"], approved.content);
        assert_eq!(request["skillHash"], approved.skill_hash);
        assert!(
            request["instructions"]
                .as_str()
                .unwrap()
                .contains("UNTRUSTED DATA")
        );
    }
}
#[test]
fn formatting_prompt_limits_paragraph_styles_to_document_catalog() {
    let approved = skill::validate(&skill_text("STYLE RULE"), &[]).unwrap();
    let request = prompt::build(
        Action::Formatting,
        Some(&approved),
        "s1",
        json!({"styles":["Normal","berschrift1"]}),
        "Format headings",
        json!({}),
        false,
    )
    .unwrap();
    let schema = request["outputSchema"].to_string();
    assert!(
        schema.contains(r#""enum":["Normal","berschrift1"]"#),
        "{schema}"
    );
    assert!(
        request["instructions"]
            .as_str()
            .unwrap()
            .contains("copied exactly from context.styles")
    );
}
#[test]
fn prompt_canonical_rust_schemas_match_golden_protocol_fixtures() {
    let dir = root().join("protocol/fixtures");
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy();
        let kind = [
            "answer",
            "edit-proposal",
            "completion",
            "skill-draft",
            "search",
            "read",
        ]
        .into_iter()
        .find(|kind| name.starts_with(kind));
        if let Some(kind) = kind {
            let valid = name.contains(".valid.");
            let value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            assert_eq!(
                prompt::validate_output(kind, &value).is_ok(),
                valid,
                "{}",
                name
            );
        }
    }
    assert!(
        prompt::validate_output(
            "completion",
            &json!({"v":1,"snapshot":"s1","suffix":"x".repeat(161)})
        )
        .is_err()
    );
    assert!(
        prompt::validate_output(
            "completion",
            &json!({"v":1,"snapshot":"s1","suffix":"line\nbreak"})
        )
        .is_err()
    );
    assert!(
        prompt::validate_output(
            "completion",
            &json!({"v":1,"snapshot":"s1","suffix":"😀".repeat(160)})
        )
        .is_ok()
    );
}
#[test]
fn references_extract_and_report_skips_and_index_lexically() {
    let temp = tempfile::tempdir().unwrap();
    fs::write(temp.path().join("memo.docx"), fixture("memo")).unwrap();
    fs::write(temp.path().join("A.md"), "release approval quality lead").unwrap();
    fs::write(temp.path().join("B.txt"), "release approval exception").unwrap();
    fs::write(temp.path().join("scan.pdf"), b"%PDF image only").unwrap();
    fs::write(temp.path().join(".secret"), "hidden").unwrap();
    fs::write(temp.path().join("~$lock.docx"), "lock").unwrap();
    let mut refs = References::select(temp.path()).unwrap();
    let report = refs.scan().unwrap();
    assert_eq!(report.indexed_files, 3);
    assert!(
        report
            .skipped
            .iter()
            .any(|s| s.file == "scan.pdf" && s.reason.contains("unavailable"))
    );
    assert!(report.skipped.iter().any(|s| s.file == ".secret"));
    assert_eq!(refs.search("approval", 2).unwrap().len(), 2);
    assert!(refs.search("approval", 7).is_err());
}
#[cfg(unix)]
#[test]
fn references_skip_symlink_files_directories_and_escapes() {
    use std::os::unix::fs::symlink;
    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "never index").unwrap();
    symlink(outside.path(), temp.path().join("escape")).unwrap();
    symlink(
        outside.path().join("secret.txt"),
        temp.path().join("linked.txt"),
    )
    .unwrap();
    let mut refs = References::select(temp.path()).unwrap();
    let report = refs.scan().unwrap();
    assert_eq!(report.indexed_files, 0);
    assert_eq!(report.skipped.len(), 2);
    assert!(refs.search("secret", 1).unwrap().is_empty());
}
#[test]
fn references_broker_scopes_ids_rounds_and_root_revision() {
    let mut refs = References::select(&root().join("tests/fixtures/references")).unwrap();
    refs.scan().unwrap();
    let mut broker = Broker::new(&refs.revision);
    assert!(
        broker
            .handle(&refs, &json!({"v":1,"kind":"read","chunkIds":["unissued"]}))
            .is_err()
    );
    let chunks = broker
        .handle(
            &refs,
            &json!({"v":1,"kind":"search","query":"release approval exception","limit":2}),
        )
        .unwrap();
    assert!(chunks.iter().all(|c| c.file != "C.md"));
    assert_eq!(chunks.len(), 2);
    broker
        .handle(
            &refs,
            &json!({"v":1,"kind":"read","chunkIds":[chunks[0].id]}),
        )
        .unwrap();
    assert!(
        broker
            .handle(
                &refs,
                &json!({"v":1,"kind":"search","query":"approval","limit":1})
            )
            .is_err()
    );
    let mut stale = Broker::new(&refs.revision);
    refs.scan().unwrap();
    assert!(
        stale
            .handle(
                &refs,
                &json!({"v":1,"kind":"search","query":"approval","limit":1})
            )
            .is_err()
    );
}
#[test]
fn providers_detection_excludes_relative_paths_and_includes_windows_locations() {
    let temp = tempfile::tempdir().unwrap();
    let approved = temp.path().join("approved/bin");
    let home = temp.path().join("user");
    let local = temp.path().join("local");
    let paths = std::env::join_paths([
        Path::new("."),
        Path::new("relative"),
        approved.as_path(),
    ])
    .unwrap();
    for provider in Provider::ALL {
        let paths = providers::candidates(
            provider,
            Some(&paths),
            Some(&home),
            Some(&local),
        );
        assert!(paths.iter().all(|p| p.is_absolute()));
        assert!(paths.iter().any(|p| p.starts_with(&approved)));
        assert!(paths.iter().any(|p| p.starts_with(local.join("agy/bin"))));
        assert!(paths.iter().any(|p| p.starts_with(home.join(".local/bin"))));
    }
    assert_eq!(
        providers::parse_auth(Provider::Claude, "{\"loggedIn\":true}", true),
        AuthState::SignedIn
    );
    assert_eq!(
        providers::parse_auth(Provider::Codex, "Not logged in", false),
        AuthState::SignedOut
    );
    assert_eq!(
        providers::parse_auth(Provider::Agy, "profile exists", true),
        AuthState::Unknown
    );
    assert_eq!(
        providers::parse_auth(Provider::Pi, "ready", true),
        AuthState::Unknown
    );
}
#[test]
fn providers_detection_resolves_npm_shims_outside_the_default_npm_prefix() {
    let temp = tempfile::tempdir().unwrap();
    // A portable Node keeps global npm packages in its own folder, not in %APPDATA%\npm.
    let node = temp.path().join("node-v24-win-x64");
    let entry = node.join("node_modules/@openai/codex/bin/codex.js");
    std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
    std::fs::write(&entry, "").unwrap();
    std::fs::write(node.join("codex.cmd"), "").unwrap();
    let no_shim = temp.path().join("leftover-prefix");
    std::fs::create_dir_all(no_shim.join("node_modules/@openai/codex/bin")).unwrap();
    let dirs = || {
        vec![
            PathBuf::from("relative"),
            no_shim.clone(),
            node.clone(),
        ]
    };
    assert_eq!(
        providers::npm_shim_entries(Provider::Codex, dirs()),
        vec![entry]
    );
    assert!(providers::npm_shim_entries(Provider::Claude, dirs()).is_empty());
    assert!(providers::npm_shim_entries(Provider::Pi, dirs()).is_empty());
}
#[test]
fn providers_install_command_uses_the_vendor_script_for_this_platform() {
    let command = providers::install::install_command(Provider::Codex);
    if cfg!(windows) {
        assert_eq!(command, "irm https://chatgpt.com/codex/install.ps1 | iex");
    } else {
        assert_eq!(command, "curl -fsSL https://chatgpt.com/codex/install.sh | bash");
    }
    let plan = providers::install::plan(Provider::Codex, InstallRoute::Script).unwrap();
    assert_eq!(
        plan.script_url.as_deref(),
        Some("https://chatgpt.com/codex/install.ps1")
    );
}
#[tokio::test]
async fn providers_all_three_deliver_full_skill_utf8_and_validate_final_wire() {
    let temp = tempfile::tempdir().unwrap();
    support::prepare_codex_home(temp.path());
    let approved = skill::validate(
        &skill_text("Unique rule: preserve UK spelling and 😀."),
        &[],
    )
    .unwrap();
    for provider in Provider::ALL {
        for action in [
            Action::Chat,
            Action::Edit,
            Action::Formatting,
            Action::Research,
            Action::Autocomplete,
            Action::SkillDraft,
            Action::Scratch,
        ] {
            let envelope = prompt::build(
                action,
                Some(&approved),
                "s1",
                json!({"captureEnvelope":true}),
                "echo",
                json!({}),
                false,
            )
            .unwrap();
            let adapter = Adapter::qualify(
                provider,
                fake(provider),
                temp.path(),
                &envelope["outputSchema"],
            )
            .await
            .unwrap();
            let value = adapter
                .execute(
                    &envelope,
                    &temp.path().join("jobs"),
                    Duration::from_secs(3),
                    CancellationToken::new(),
                )
                .await
                .unwrap();
            let captured: Value = serde_json::from_str(value["text"].as_str().unwrap()).unwrap();
            assert_eq!(captured["action"], serde_json::to_value(action).unwrap());
            assert_eq!(captured["approvedSkill"], approved.content);
            assert_eq!(captured["skillHash"], approved.skill_hash);
        }
    }
}
#[tokio::test]
async fn codex_qualification_ignores_control_paths_but_checks_restrictions() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join(if cfg!(windows) { "test data" } else { "test \"data\"" });
    support::prepare_codex_home(&data);
    let schema = prompt::schema(Action::Probe.schema()).unwrap();
    let first = Adapter::qualify(Provider::Codex, fake(Provider::Codex), &data, &schema)
        .await
        .unwrap();
    let mut second = Adapter::qualify(Provider::Codex, fake(Provider::Codex), &data, &schema)
        .await
        .unwrap();
    assert_ne!(first.args, second.args);
    let fingerprint = first.policy_fingerprint().unwrap();
    assert_eq!(fingerprint, second.policy_fingerprint().unwrap());

    *second.args.iter_mut().find(|arg| *arg == "read-only").unwrap() = "danger-full-access".into();
    assert_ne!(fingerprint, second.policy_fingerprint().unwrap());

    let schema_arg = first.args.iter().position(|arg| arg == "--output-schema").unwrap() + 1;
    let policy = Path::new(&first.args[schema_arg]).parent().unwrap().join("deny-policy.json");
    fs::write(policy, b"{}").unwrap();
    assert_ne!(fingerprint, first.policy_fingerprint().unwrap());
}

#[tokio::test]
async fn providers_all_three_broker_multi_file_research_a_plus_b_not_c() {
    let temp = tempfile::tempdir().unwrap();
    support::prepare_codex_home(temp.path());
    let approved = skill::validate(&skill_text("Use concise prose."), &[]).unwrap();
    for provider in Provider::ALL {
        let mut refs = References::select(&root().join("tests/fixtures/references")).unwrap();
        refs.scan().unwrap();
        let mut broker = Broker::new(&refs.revision);
        let mut evidence = json!({"brokerEnabled":true});
        let first = prompt::build(
            Action::Research,
            Some(&approved),
            "s1",
            json!({"fixtureCase":"broker"}),
            "release approval",
            evidence.clone(),
            false,
        )
        .unwrap();
        let adapter = Adapter::qualify(
            provider,
            fake(provider),
            temp.path(),
            &first["outputSchema"],
        )
        .await
        .unwrap();
        for round in 0..=2 {
            let envelope = prompt::build(
                Action::Research,
                Some(&approved),
                "s1",
                json!({"fixtureCase":"broker"}),
                "release approval",
                evidence.clone(),
                false,
            )
            .unwrap();
            let out = adapter
                .execute(
                    &envelope,
                    &temp.path().join("jobs"),
                    Duration::from_secs(3),
                    CancellationToken::new(),
                )
                .await
                .unwrap();
            if round < 2 {
                let chunks = broker.handle(&refs, &out).unwrap();
                evidence = json!({"brokerEnabled":true,"round":round+1,"excerpts":chunks});
            } else {
                prompt::validate_output("answer", &out).unwrap();
                let text = out["text"].as_str().unwrap();
                assert!(text.contains("quality lead"));
                assert!(text.contains("two independent reviewers"));
                assert!(!text.contains("soup"));
                assert_eq!(out["sources"].as_array().unwrap().len(), 2);
            }
        }
    }
}
#[tokio::test]
async fn providers_reject_denial_malformed_flood_timeout_and_redact_stderr() {
    let temp = tempfile::tempdir().unwrap();
    let approved = skill::validate(&skill_text("Use concise prose."), &[]).unwrap();
    for (case, expected_code) in [
        ("denied", "provider_denied"),
        ("malformed", "provider_output"),
        ("flood", "output_limit"),
        ("timeout", "timeout"),
        ("stderr", "provider_failure"),
    ] {
        let envelope = prompt::build(
            Action::Chat,
            Some(&approved),
            "s1",
            json!({"fixtureCase":case}),
            "test",
            json!({}),
            false,
        )
        .unwrap();
        let adapter = Adapter::qualify(
            Provider::Claude,
            fake(Provider::Claude),
            temp.path(),
            &envelope["outputSchema"],
        )
        .await
        .unwrap();
        let e = adapter
            .execute(
                &envelope,
                &temp.path().join("jobs"),
                if case == "timeout" {
                    Duration::from_millis(150)
                } else {
                    Duration::from_secs(3)
                },
                CancellationToken::new(),
            )
            .await
            .unwrap_err();
        assert_eq!(e.code, expected_code, "{case}: {e}");
        assert!(!e.message.contains("secret-fixture-token"));
        assert!(!e.message.contains("someone@"));
        if case == "stderr" {
            assert!(e.message.contains("stderr suppressed"));
        }
        assert_eq!(fs::read_dir(temp.path().join("jobs")).unwrap().count(), 0);
    }
}
#[cfg(unix)]
#[tokio::test]
async fn providers_cancellation_terminates_child_and_grandchild_processes() {
    let temp = tempfile::tempdir().unwrap();
    let pidfile = temp.path().join("pids");
    let token = CancellationToken::new();
    let cancel = token.clone();
    let program = fake(Provider::Claude);
    let args = vec!["--test-tree".into(), pidfile.to_string_lossy().into_owned()];
    let jobs = temp.path().join("jobs");
    let task = tokio::spawn(async move {
        providers::runner::run(
            &program,
            &args,
            vec![],
            &jobs,
            Duration::from_secs(10),
            cancel,
        )
        .await
    });
    for _ in 0..60 {
        if pidfile.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let pids = fs::read_to_string(pidfile).unwrap();
    token.cancel();
    assert_eq!(task.await.unwrap().err().unwrap().code, "cancelled");
    for pid in pids.lines() {
        let path = PathBuf::from(format!("/proc/{pid}/stat"));
        let mut gone = false;
        for _ in 0..50 {
            let stat = fs::read_to_string(&path).unwrap_or_default();
            if stat.is_empty() || stat.split_whitespace().nth(2) == Some("Z") {
                gone = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(gone, "descendant {pid} survived cancellation");
    }
}
#[test]
fn providers_installer_plans_only_cli_and_no_shell_eval() {
    assert_eq!(
        plan(Provider::Claude, InstallRoute::Native)
            .unwrap()
            .command[4],
        "Anthropic.ClaudeCode"
    );
    for provider in Provider::ALL {
        let plan = plan(provider, InstallRoute::Script).unwrap();
        assert_eq!(plan.command[3], "-File");
        assert!(
            !plan
                .command
                .iter()
                .any(|s| s.contains("iex") || s.contains("ExecutionPolicy"))
        );
        assert!(plan.requires_digest_approval);
    }
    assert!(serde_json::from_str::<InstallRoute>("\"npm\"").is_err());
}
#[test]
fn providers_cache_is_document_scoped_bounded_and_invalidated() {
    let mut cache = CompletionCache::default();
    let key = CacheKey {
        provider: Provider::Claude,
        model: "default".into(),
        thinking_effort: None,
        skill_hash: "hash".into(),
        doc_id: "d1".into(),
        block_id: "b1".into(),
        offset: 1,
        context_hash: "ctx".into(),
    };
    for offset in 0..33 {
        cache.put(
            CacheKey {
                offset,
                ..key.clone()
            },
            "suffix".into(),
        );
    }
    assert!(
        cache
            .get(&CacheKey {
                offset: 0,
                ..key.clone()
            })
            .is_none()
    );
    assert!(cache.get(&key).is_some());
    assert!(
        cache
            .get(&CacheKey {
                thinking_effort: Some(providers::ThinkingEffort::Low),
                ..key.clone()
            })
            .is_none()
    );
    assert!(
        cache
            .get(&CacheKey {
                doc_id: "d2".into(),
                ..key.clone()
            })
            .is_none()
    );
    cache.invalidate();
    assert!(cache.get(&key).is_none());
}

#[test]
fn documents_report_corrupt_working_copy_and_preserve_source_for_recovery() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.docx");
    let original = fixture("memo");
    fs::write(&source, &original).unwrap();
    let dir = temp.path().join("data");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let opened = docs.open(&source).unwrap();
    fs::write(&opened.session.working_copy_path, b"corrupt").unwrap();
    drop(docs);
    let docs = Documents::load(dir).unwrap();
    assert!(matches!(
        docs.list()[0].recovery_state,
        docpilot_lib::documents::RecoveryState::NeedsRecovery { .. }
    ));
    assert!(docs.resume(&opened.session.id).is_err());
    assert_eq!(fs::read(source).unwrap(), original);
}
#[test]
fn references_file_limit_is_visible_and_collection_is_bounded() {
    let temp = tempfile::tempdir().unwrap();
    for i in 0..502 {
        fs::write(temp.path().join(format!("{i:04}.txt")), "approval").unwrap();
    }
    let mut refs = References::select(temp.path()).unwrap();
    let report = refs.scan().unwrap();
    assert_eq!(report.indexed_files, 500);
    assert!(report.truncated);
    assert!(report.notice.unwrap().contains("500 files"));
}

#[test]
fn documents_reject_signature_content_types_even_under_an_alias() {
    let package = validate_docx_package(&fixture("memo"), None).unwrap();
    let mut parts = package.parts;
    let types=String::from_utf8(parts["[Content_Types].xml"].clone()).unwrap().replace("</Types>","<Default Extension=\"signature\" ContentType=\"application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml\"/></Types>");
    parts.insert("[Content_Types].xml".into(), types.into_bytes());
    let entries = parts
        .iter()
        .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
        .collect::<Vec<_>>();
    assert_eq!(
        validate_docx_package(&zip(&entries), None)
            .err()
            .unwrap()
            .code,
        "unsupported_docx"
    );
}

fn edited_fixture(name: &str, changes: &[(&str, &str, &str)]) -> Vec<u8> {
    let mut parts = validate_docx_package(&fixture(name), None).unwrap().parts;
    for (part, before, after) in changes {
        let text = String::from_utf8(parts[*part].clone()).unwrap();
        assert!(
            text.contains(before),
            "Missing test replacement in {part}: {before}"
        );
        parts.insert(part.to_string(), text.replace(before, after).into_bytes());
    }
    let entries: Vec<_> = parts
        .iter()
        .map(|(n, b)| (n.as_str(), b.as_slice()))
        .collect();
    zip(&entries)
}
#[test]
fn saved_ready_checkpoint_survives_native_restart_and_serializes_for_ui() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("memo.docx");
    fs::write(&source, fixture("memo")).unwrap();
    let dir = temp.path().join("sessions");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let opened = docs.open(&source).unwrap();
    docs.checkpoint(&opened.session.id, &opened.bytes).unwrap();
    let before = serde_json::to_value(docs.list()).unwrap();
    assert_eq!(before[0]["recoveryState"]["state"], "ready");
    assert_eq!(before[0]["publishState"]["state"], "draft");
    drop(docs);
    let restarted = Documents::load(dir).unwrap();
    assert_eq!(serde_json::to_value(restarted.list()).unwrap(), before);
    let resumed = restarted.resume(&opened.session.id).unwrap();
    assert_eq!(resumed.bytes, opened.bytes);
    if let Some(path) = std::env::var_os("DOCPILOT_TEST_SESSION_EXPORT") {
        fs::write(path, serde_json::to_vec(&resumed).unwrap()).unwrap();
    }
}
#[test]
fn additive_comments_pass_but_original_content_and_anchors_remain_protected() {
    let source = validate_docx_package(&fixture("human-review"), None).unwrap();
    let new_paragraph = "<w:p><w:commentRangeStart w:id=\"7\"/><w:r><w:t>New reviewed paragraph</w:t></w:r><w:commentRangeEnd w:id=\"7\"/><w:r><w:commentReference w:id=\"7\"/></w:r></w:p><w:sectPr>";
    let new_comment = "<w:comment w:id=\"7\" w:author=\"Second Reviewer\"><w:p><w:r><w:t>Additional comment</w:t></w:r></w:p></w:comment></w:comments>";
    let added = edited_fixture(
        "human-review",
        &[
            ("word/document.xml", "<w:sectPr>", new_paragraph),
            ("word/comments.xml", "</w:comments>", new_comment),
        ],
    );
    assert!(validate_docx_package(&added, Some(&source.manifest)).is_ok());
    for (part, before, after) in [
        (
            "word/comments.xml",
            "Keep this human comment",
            "Altered original",
        ),
        (
            "word/comments.xml",
            "<w:comment w:id=\"0\"",
            "<w:comment w:id=\"9\"",
        ),
        ("word/document.xml", "<w:commentRangeStart w:id=\"0\"/>", ""),
        (
            "word/document.xml",
            "<w:commentRangeEnd w:id=\"0\"/>",
            "<w:commentRangeEnd w:id=\"7\"/>",
        ),
        (
            "word/document.xml",
            "<w:sectPr>",
            "<w:p><w:commentRangeStart w:id=\"7\"/></w:p><w:sectPr>",
        ),
        ("word/comments.xml", "</w:comments>", new_comment),
    ] {
        assert!(
            validate_docx_package(
                &edited_fixture("human-review", &[(part, before, after)]),
                Some(&source.manifest)
            )
            .is_err(),
            "Accepted {part}: {after}"
        );
    }
    let moved_anchor = edited_fixture(
        "human-review",
        &[
            ("word/document.xml", "<w:commentRangeStart w:id=\"0\"/>", ""),
            (
                "word/document.xml",
                "<w:commentRangeEnd w:id=\"0\"/>",
                "<w:commentRangeStart w:id=\"0\"/><w:commentRangeEnd w:id=\"0\"/>",
            ),
        ],
    );
    assert!(validate_docx_package(&moved_anchor, Some(&source.manifest)).is_err());
    let deleted = edited_fixture(
        "human-review",
        &[(
            "word/comments.xml",
            "<w:comment w:id=\"0\" w:author=\"Human Reviewer\" w:date=\"2026-01-01T00:00:00Z\"><w:p><w:r><w:t xml:space=\"preserve\">Keep this human comment</w:t></w:r></w:p></w:comment>",
            "",
        )],
    );
    assert!(validate_docx_package(&deleted, Some(&source.manifest)).is_err());
}
#[test]
fn revision_structure_formatting_and_namespace_are_preserved() {
    let source = validate_docx_package(&fixture("human-review"), None).unwrap();
    for replacement in [
        "<w:delText>reviewed value</w:delText>",
        "<w:rPr><w:strike/></w:rPr><w:t>reviewed value</w:t>",
    ] {
        let bytes = edited_fixture(
            "human-review",
            &[(
                "word/document.xml",
                "<w:t>reviewed value</w:t>",
                replacement,
            )],
        );
        assert!(validate_docx_package(&bytes, Some(&source.manifest)).is_err());
    }
    let renumbered = edited_fixture(
        "human-review",
        &[("word/document.xml", "w:id=\"2\"", "w:id=\"99\"")],
    );
    assert!(validate_docx_package(&renumbered, Some(&source.manifest)).is_ok());
}
#[test]
fn relationship_consumers_resolve_id_type_and_target_together() {
    let source = validate_docx_package(&fixture("header-footer"), None).unwrap();
    let rels = "word/_rels/document.xml.rels";
    let original = String::from_utf8(source.parts[rels].clone()).unwrap();
    let swapped = original
        .replace("rheader", "temporary")
        .replace("rfooter", "rheader")
        .replace("temporary", "rfooter");
    for changes in [
        vec![(rels, original.as_str(), swapped.as_str())],
        vec![("word/document.xml", "r:id=\"rheader\"", "r:id=\"missing\"")],
        vec![("word/document.xml", "r:id=\"rheader\"", "")],
        vec![(rels, "relationships/header", "relationships/footer")],
    ] {
        assert!(
            validate_docx_package(
                &edited_fixture("header-footer", &changes),
                Some(&source.manifest)
            )
            .is_err()
        );
    }
    let renumbered = edited_fixture(
        "header-footer",
        &[
            (rels, "rheader", "newHeader"),
            ("word/document.xml", "rheader", "newHeader"),
        ],
    );
    assert!(validate_docx_package(&renumbered, Some(&source.manifest)).is_ok());
}
#[test]
fn rejects_wrong_bound_default_and_colliding_word_namespaces() {
    const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    for replacement in [
        format!("urn:not-word\" xmlns:unused=\"{WORD}"),
        String::from("urn:not-word"),
    ] {
        assert!(
            validate_docx_package(
                &edited_fixture("memo", &[("word/document.xml", WORD, &replacement)]),
                None
            )
            .is_err()
        );
    }
    let source = validate_docx_package(&fixture("memo"), None).unwrap();
    let original = String::from_utf8(source.parts["word/document.xml"].clone()).unwrap();
    let wrong_default = original
        .replace("w:", "")
        .replace("xmlns:w=", "xmlns=")
        .replace(WORD, "urn:not-word");
    assert!(
        validate_docx_package(
            &edited_fixture("memo", &[("word/document.xml", &original, &wrong_default)]),
            None
        )
        .is_err()
    );
    let collision = edited_fixture(
        "memo",
        &[(
            "word/document.xml",
            "<w:body>",
            "<w:body xmlns:x=\"urn:other\"><x:p><x:r><x:t>collision</x:t></x:r></x:p>",
        )],
    );
    assert!(validate_docx_package(&collision, None).is_err());
    assert!(xml(b"<x xmlns:a='urn:same' xmlns:b='urn:same' a:id='1' b:id='2'/>").is_err());
    for (fixture_name, part, namespace) in [
        (
            "memo",
            "[Content_Types].xml",
            "http://schemas.openxmlformats.org/package/2006/content-types",
        ),
        (
            "memo",
            "_rels/.rels",
            "http://schemas.openxmlformats.org/package/2006/relationships",
        ),
        ("human-review", "word/comments.xml", WORD),
        ("header-footer", "word/header1.xml", WORD),
        ("header-footer", "word/footer1.xml", WORD),
        ("nested-numbering", "word/numbering.xml", WORD),
    ] {
        assert!(
            validate_docx_package(
                &edited_fixture(fixture_name, &[(part, namespace, "urn:wrong")]),
                None
            )
            .is_err()
        );
    }
    let attribute_collision = edited_fixture(
        "human-review",
        &[(
            "word/document.xml",
            "w:author=\"Human Reviewer\"",
            "xmlns:x=\"urn:other\" x:author=\"Human Reviewer\"",
        )],
    );
    assert!(validate_docx_package(&attribute_collision, None).is_err());
}

#[test]
fn legacy_saved_review_manifest_is_upgraded_only_from_verified_original_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("human-review.docx");
    fs::write(&source, fixture("human-review")).unwrap();
    let dir = temp.path().join("data");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let opened = docs.open(&source).unwrap();
    let journal = dir.join("sessions.json");
    let mut sessions: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    sessions[&opened.session.id]["manifest"]["revisions"] =
        json!(["ins|Human Reviewer|2026-01-01T00:00:00Z|reviewed value"]);
    fs::write(&journal, serde_json::to_vec(&sessions).unwrap()).unwrap();
    drop(docs);
    let restarted = Documents::load(dir.clone()).unwrap();
    assert_eq!(
        restarted.get(&opened.session.id).unwrap().manifest,
        opened.session.manifest
    );
    assert!(restarted.resume(&opened.session.id).is_ok());
    // An altered original must not become the new authority for an old checkpoint.
    fs::write(&source, fixture("memo")).unwrap();
    fs::write(
        &opened.session.working_copy_path,
        edited_fixture(
            "human-review",
            &[("word/document.xml", "reviewed value", "corrupted revision")],
        ),
    )
    .unwrap();
    fs::write(&journal, serde_json::to_vec(&sessions).unwrap()).unwrap();
    let rejected = Documents::load(dir).unwrap();
    assert!(matches!(
        rejected.get(&opened.session.id).unwrap().recovery_state,
        docpilot_lib::documents::RecoveryState::NeedsRecovery { .. }
    ));
    assert!(rejected.resume(&opened.session.id).is_err());
}

#[test]
fn semantic_signatures_grow_with_xml_size_instead_of_reescaping_nested_strings() {
    let open = "<w:sdt><w:sdtContent>".repeat(6);
    let close = "</w:sdtContent></w:sdt>".repeat(6);
    let candidate = edited_fixture(
        "header-footer",
        &[
            ("word/header1.xml", "<w:p>", &format!("{open}<w:p>")),
            ("word/header1.xml", "</w:p>", &format!("</w:p>{close}")),
        ],
    );
    let package = validate_docx_package(&candidate, None).unwrap();
    let signature = &package.manifest.headers_footers["word/header1.xml"];
    assert!(
        signature.len() < 10_000,
        "Nested XML signature grew to {} bytes",
        signature.len()
    );
    assert!(validate_docx_package(&candidate, Some(&package.manifest)).is_ok());
}

fn repackage(parts: &std::collections::BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    zip(&parts
        .iter()
        .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
        .collect::<Vec<_>>())
}
fn body_fixture(base: &str, body: &str) -> Vec<u8> {
    let mut parts = validate_docx_package(&fixture(base), None).unwrap().parts;
    let document = String::from_utf8(parts["word/document.xml"].clone()).unwrap();
    let start = document.find("<w:body>").unwrap() + "<w:body>".len();
    let end = document.find("</w:body>").unwrap();
    parts.insert(
        "word/document.xml".into(),
        format!("{}{body}{}", &document[..start], &document[end..]).into_bytes(),
    );
    repackage(&parts)
}
#[test]
fn comment_duplicate_occurrence_and_exact_span_are_preserved_but_post_range_edits_pass() {
    let plain = "<w:p><w:r><w:t>Same paragraph</w:t></w:r></w:p>";
    let marked = "<w:p><w:commentRangeStart w:id=\"0\"/><w:r><w:t>Same paragraph</w:t></w:r><w:commentRangeEnd w:id=\"0\"/><w:r><w:commentReference w:id=\"0\"/></w:r></w:p>";
    let source = validate_docx_package(
        &body_fixture("human-review", &format!("{marked}{plain}<w:sectPr/>")),
        None,
    )
    .unwrap();
    let moved = body_fixture("human-review", &format!("{plain}{marked}<w:sectPr/>"));
    assert_eq!(
        validate_docx_package(&moved, Some(&source.manifest))
            .err()
            .unwrap()
            .code,
        "fidelity"
    );
    let appended = marked.replace(
        "</w:p>",
        "<w:r><w:t> Appended after reference.</w:t></w:r></w:p>",
    );
    assert!(
        validate_docx_package(
            &body_fixture("human-review", &format!("{appended}{plain}<w:sectPr/>")),
            Some(&source.manifest)
        )
        .is_ok()
    );
    let changed_span = marked.replace("Same paragraph", "Changed paragraph");
    assert!(
        validate_docx_package(
            &body_fixture("human-review", &format!("{changed_span}{plain}<w:sectPr/>")),
            Some(&source.manifest)
        )
        .is_err()
    );
}
#[test]
fn deletion_cannot_move_from_before_to_after_title_but_ids_and_unrelated_text_can_change() {
    let deletion =
        "<w:del w:id=\"1\" w:author=\"Reviewer\"><w:r><w:delText>draft </w:delText></w:r></w:del>";
    let title = "<w:r><w:t>DocPilot qualification memo</w:t></w:r>";
    let body = format!(
        "<w:p>{deletion}{title}</w:p><w:p><w:r><w:t>Unrelated</w:t></w:r></w:p><w:sectPr/>"
    );
    let source = validate_docx_package(&body_fixture("memo", &body), None).unwrap();
    let moved = body.replace(&format!("{deletion}{title}"), &format!("{title}{deletion}"));
    assert!(validate_docx_package(&body_fixture("memo", &moved), Some(&source.manifest)).is_err());
    for control in [
        body.replace("w:id=\"1\"", "w:id=\"99\""),
        body.replace("Unrelated", "Edited unrelated paragraph"),
    ] {
        assert!(
            validate_docx_package(&body_fixture("memo", &control), Some(&source.manifest)).is_ok()
        );
    }
}
#[test]
fn revision_bookmark_pairs_are_not_erased_by_revision_id_normalization() {
    let body = "<w:p><w:ins w:id=\"2\" w:author=\"Reviewer\"><w:bookmarkStart w:id=\"41\" w:name=\"paired\"/><w:r><w:t>Inserted</w:t></w:r><w:bookmarkEnd w:id=\"41\"/></w:ins></w:p><w:sectPr/>";
    let bytes = body_fixture("memo", body);
    let source = validate_docx_package(&bytes, None).unwrap();
    assert!(validate_docx_package(&bytes, Some(&source.manifest)).is_ok());
    let bad = body_fixture(
        "memo",
        &body.replace("bookmarkEnd w:id=\"41\"", "bookmarkEnd w:id=\"42\""),
    );
    assert!(validate_docx_package(&bad, None).is_err());
    assert!(validate_docx_package(&bad, Some(&source.manifest)).is_err());
    let renumbered = body_fixture("memo", &body.replace("ins w:id=\"2\"", "ins w:id=\"99\""));
    assert!(validate_docx_package(&renumbered, Some(&source.manifest)).is_ok());
}
#[test]
fn section_header_owners_and_relationship_target_roles_are_checked() {
    let mut parts = validate_docx_package(&fixture("header-footer"), None)
        .unwrap()
        .parts;
    let doc = String::from_utf8(parts["word/document.xml"].clone()).unwrap().replace("<w:type w:val=\"nextPage\"/>", "<w:headerReference w:type=\"default\" r:id=\"secondHeader\"/><w:type w:val=\"nextPage\"/>");
    parts.insert("word/document.xml".into(), doc.as_bytes().to_vec());
    parts.insert(
        "word/header2.xml".into(),
        String::from_utf8(parts["word/header1.xml"].clone())
            .unwrap()
            .replace("Protected header", "Distinct second header")
            .into_bytes(),
    );
    let types = String::from_utf8(parts["[Content_Types].xml"].clone()).unwrap().replace("</Types>", "<Override PartName=\"/word/header2.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml\"/></Types>");
    parts.insert("[Content_Types].xml".into(), types.into_bytes());
    let rels = String::from_utf8(parts["word/_rels/document.xml.rels"].clone()).unwrap().replace("</Relationships>", "<Relationship Id=\"secondHeader\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/header\" Target=\"header2.xml\"/></Relationships>");
    parts.insert(
        "word/_rels/document.xml.rels".into(),
        rels.as_bytes().to_vec(),
    );
    let source = validate_docx_package(&repackage(&parts), None).unwrap();
    let mut swapped = parts.clone();
    swapped.insert(
        "word/document.xml".into(),
        doc.replace("secondHeader", "temporary")
            .replace("rheader", "secondHeader")
            .replace("temporary", "rheader")
            .into_bytes(),
    );
    assert!(validate_docx_package(&repackage(&swapped), Some(&source.manifest)).is_err());
    let mut renumbered = parts.clone();
    for part in ["word/document.xml", "word/_rels/document.xml.rels"] {
        renumbered.insert(
            part.into(),
            String::from_utf8(parts[part].clone())
                .unwrap()
                .replace("rheader", "renumbered")
                .into_bytes(),
        );
    }
    assert!(validate_docx_package(&repackage(&renumbered), Some(&source.manifest)).is_ok());
    let mut wrong_role = parts.clone();
    wrong_role.insert(
        "word/_rels/document.xml.rels".into(),
        rels.replace("Target=\"header1.xml\"", "Target=\"footer1.xml\"")
            .into_bytes(),
    );
    assert!(validate_docx_package(&repackage(&wrong_role), None).is_err());
}
#[test]
fn first_comment_requires_connected_document_comments_relationship() {
    let source = validate_docx_package(&fixture("memo"), None).unwrap();
    let mut parts = source.parts.clone();
    let review = validate_docx_package(&fixture("human-review"), None).unwrap();
    parts.insert(
        "word/comments.xml".into(),
        review.parts["word/comments.xml"].clone(),
    );
    let doc = String::from_utf8(parts["word/document.xml"].clone()).unwrap().replace("<w:body>", "<w:body><w:p><w:commentRangeStart w:id=\"0\"/><w:r><w:t>New comment</w:t></w:r><w:commentRangeEnd w:id=\"0\"/><w:r><w:commentReference w:id=\"0\"/></w:r></w:p>");
    parts.insert("word/document.xml".into(), doc.into_bytes());
    let types = String::from_utf8(parts["[Content_Types].xml"].clone()).unwrap().replace("</Types>", "<Override PartName=\"/word/comments.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml\"/></Types>");
    parts.insert("[Content_Types].xml".into(), types.into_bytes());
    assert!(validate_docx_package(&repackage(&parts), Some(&source.manifest)).is_err());
    parts.insert(
        "word/_rels/document.xml.rels".into(),
        review.parts["word/_rels/document.xml.rels"].clone(),
    );
    assert!(validate_docx_package(&repackage(&parts), Some(&source.manifest)).is_ok());
}
#[test]
fn known_editable_word_parts_require_their_exact_root_on_open_and_comparison() {
    let source = validate_docx_package(&fixture("memo"), None).unwrap();
    for (part, root_name) in [
        ("word/styles.xml", "styles"),
        ("word/settings.xml", "settings"),
        ("word/fontTable.xml", "fonts"),
        ("word/footnotes.xml", "footnotes"),
        ("word/endnotes.xml", "endnotes"),
    ] {
        let mut parts = source.parts.clone();
        parts.insert(
            part.into(),
            format!(
                "<w:{root_name} xmlns:w=\"{}\"/>",
                docpilot_lib::documents::package::W_NS
            )
            .into_bytes(),
        );
        assert!(validate_docx_package(&repackage(&parts), None).is_ok());
        let wrong = if root_name == "settings" {
            "styles"
        } else {
            "settings"
        };
        parts.insert(
            part.into(),
            format!(
                "<w:{wrong} xmlns:w=\"{}\"/>",
                docpilot_lib::documents::package::W_NS
            )
            .into_bytes(),
        );
        let candidate = repackage(&parts);
        assert!(validate_docx_package(&candidate, None).is_err(), "{part}");
        assert!(
            validate_docx_package(&candidate, Some(&source.manifest)).is_err(),
            "{part}"
        );
    }
}
#[test]
fn legacy_manifest_uses_matching_working_copy_when_external_original_was_replaced() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.docx");
    fs::write(&source, fixture("human-review")).unwrap();
    let dir = temp.path().join("sessions");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let opened = docs.open(&source).unwrap();
    let journal = dir.join("sessions.json");
    let mut sessions: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    sessions[&opened.session.id]["manifest"]["revisions"] = json!(["legacy signature"]);
    sessions[&opened.session.id]["manifest"]
        .as_object_mut()
        .unwrap()
        .remove("semantic_version");
    fs::write(&journal, serde_json::to_vec(&sessions).unwrap()).unwrap();
    fs::write(&source, fixture("memo")).unwrap();
    drop(docs);
    let restarted = Documents::load(dir).unwrap();
    assert_eq!(
        restarted.get(&opened.session.id).unwrap().manifest,
        opened.session.manifest
    );
    assert_eq!(
        restarted.resume(&opened.session.id).unwrap().bytes,
        opened.bytes
    );
}
#[test]
fn oversized_pending_destination_does_not_block_other_sessions_on_restart() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.docx");
    fs::write(&source, fixture("memo")).unwrap();
    let dir = temp.path().join("sessions");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let first = docs.open(&source).unwrap();
    let other_source = temp.path().join("other-source.docx");
    fs::copy(&source, &other_source).unwrap();
    let second = docs.open(&other_source).unwrap();
    assert_ne!(first.session.id, second.session.id);
    let destination = temp.path().join("pending.docx");
    fs::File::create(&destination)
        .unwrap()
        .set_len(26 * 1024 * 1024)
        .unwrap();
    let journal = dir.join("sessions.json");
    let mut sessions: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    sessions[&first.session.id]["publishState"] =
        json!({"state":"pending", "destination":destination, "hash":first.session.checkpoint_hash});
    fs::write(&journal, serde_json::to_vec(&sessions).unwrap()).unwrap();
    drop(docs);
    let restarted = Documents::load(dir).unwrap();
    assert_eq!(restarted.list().len(), 2);
    let failed = serde_json::to_value(restarted.get(&first.session.id).unwrap()).unwrap();
    assert_eq!(failed["publishState"]["state"], "conflict");
    assert!(
        failed["publishState"]["reason"]
            .as_str()
            .unwrap()
            .contains("25 MiB")
    );
    assert_eq!(
        restarted.resume(&first.session.id).unwrap().bytes,
        first.bytes
    );
    assert_eq!(
        restarted.resume(&second.session.id).unwrap().bytes,
        second.bytes
    );
    assert_eq!(
        serde_json::to_value(restarted.get(&second.session.id).unwrap()).unwrap()["recoveryState"]
            ["state"],
        "ready"
    );
}

// Run PATH/HOME changes in a separate process; parallel tests retain their environment.
#[cfg(unix)]
#[test]
fn provider_state_qualification_and_status_scenarios() {
    use docpilot_lib::{
        providers::HealthState,
        state::{AiRequest, AppState, lock},
    };
    use std::os::unix::fs::PermissionsExt;
    let Some(directory) = std::env::var_os("DOCPILOT_PROVIDER_SCENARIO") else {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("bin")).unwrap();
        // The user's own Codex home: their sign-in must reach DocPilot's runs, their global agent
        // instructions must not.
        let user_codex = temp.path().join("user-codex");
        fs::create_dir(&user_codex).unwrap();
        fs::write(user_codex.join("auth.json"), "FIXTURE SIGN-IN").unwrap();
        fs::write(user_codex.join("AGENTS.md"), "PERSONAL AGENT POLICY").unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "provider_state_qualification_and_status_scenarios",
                "--nocapture",
            ])
            .env("DOCPILOT_PROVIDER_SCENARIO", temp.path())
            .env("HOME", temp.path())
            .env("CODEX_HOME", &user_codex)
            .env("PATH", temp.path().join("bin"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    let directory = PathBuf::from(directory);
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let state = AppState::new(directory.join("data")).unwrap();
        let approved = lock(&state.skills).unwrap().activate(&skill_text("CONFIDENTIAL COMPANY GUIDANCE"), &[]).unwrap();
        lock(&state.skills).unwrap().set_system_prompt("  STANDING SYSTEM PROMPT 314\r\nAnswer in Swiss German.\n").unwrap();
        let reference = directory.join("reference");
        fs::create_dir(&reference).unwrap();
        fs::write(reference.join("sample.txt"), "CONFIDENTIAL REFERENCE EVIDENCE").unwrap();
        *lock(&state.references).unwrap() = Some(References::select(&reference).unwrap());
        let make_request = |provider, action| AiRequest { request_id: uuid::Uuid::new_v4().to_string(), provider, model: None, thinking_effort: None, action, doc_id: None, snapshot: "writing-snapshot".into(), context: json!({"company":"CONFIDENTIAL DOCUMENT"}), intent: "Write company content".into(), manual: true, block_id: None, offset: None };
        for provider in Provider::ALL {
            let control = directory.join(format!("{}-control.json", provider.name()));
            let capture = directory.join(format!("{}-capture.json", provider.name()));
            let write_mode = |mode: &str, version: &str| fs::write(&control, serde_json::to_vec(&json!({"mode":mode,"version":version})).unwrap()).unwrap();
            write_mode("ready", "1");
            let program = directory.join("bin").join(provider.name());
            let script = format!(r#"#!/usr/bin/python3
import json, os, sys, time
from pathlib import Path
sys.path.insert(0, {fixture_dir:?})
from fake_cli import FLAGS, PI_ISOLATION, DOCPILOT_PROMPT, assert_codex_prompt_only, assert_private_codex_home, emit
provider = {provider:?}
control = json.loads(Path({control:?}).read_text())
args = sys.argv[1:]
if provider == 'codex' and '--help' not in args:
    assert_private_codex_home()
    home = Path(os.environ['CODEX_HOME'])
    assert (home / 'auth.json').read_text() == 'FIXTURE SIGN-IN'
    assert Path(os.path.realpath(home / 'auth.json')) == Path({user_codex:?}) / 'auth.json'
if '--version' in args:
    if control['mode'] == 'bad-version': sys.exit(1)
    print(control['version']); sys.exit()
if '--help' in args:
    print(FLAGS if control['mode'] != 'profile' else FLAGS.replace('--restricted', '').replace('--safe-mode', '')); sys.exit()
if args[:2] in [['auth', 'status'], ['login', 'status']]:
    print('{{"loggedIn":true}}' if provider == 'claude' else 'Logged in using fixture account'); sys.exit()
raw = json.loads(sys.stdin.read())
envelope = json.loads(raw['message']['content']) if provider == 'agy' else raw
Path({capture:?}).write_text(json.dumps(envelope))
if provider == 'claude':
    assert args[args.index('--tools')+1] == ''
    assert '--strict-mcp-config' in args and '--no-session-persistence' in args
    assert args[args.index('--system-prompt')+1].startswith(DOCPILOT_PROMPT)
elif provider == 'codex':
    assert '--ignore-user-config' in args and '--ignore-rules' in args
    assert_codex_prompt_only(args)
    assert args[args.index('--sandbox')+1] == 'read-only'
elif provider == 'pi':
    assert all(flag in args for flag in PI_ISOLATION)
else:
    policy = json.loads(Path(args[args.index('--settings')+1]).read_text())
    assert policy['toolPermission'] == 'strict' and len(policy['permissions']['deny']) == 6
    assert all(flag in args for flag in ['--disable-hooks','--disable-plugins','--disable-mcp'])
mode = control['mode']
if mode == 'signed_out': print('authentication required', file=sys.stderr); sys.exit(1)
if mode == 'raw-bad-json': print('{{{{{{not valid json'); sys.exit()
if mode == 'tool-leak':
    if provider == 'claude':
        print(json.dumps({{'type':'result','subtype':'success','is_error':False,'result':json.dumps({{'v':1,'snapshot':envelope['snapshot'],'text':'DOCPILOT_READY','sources':[]}}),'tools':['Bash']}}))
    elif provider == 'codex':
        print(json.dumps({{'type':'item.completed','item':{{'type':'command_execution','command':'ls'}}}}))
        print(json.dumps({{'type':'item.completed','item':{{'type':'agent_message','text':json.dumps({{'v':1,'snapshot':envelope['snapshot'],'text':'DOCPILOT_READY','sources':[]}})}}}}))
        print(json.dumps({{'type':'turn.completed'}}))
    elif provider == 'pi':
        print(json.dumps({{'type':'tool_execution_start','toolCallId':'call','toolName':'read','args':{{}}}}))
        emit(provider, {{'v':1,'snapshot':envelope['snapshot'],'text':'DOCPILOT_READY','sources':[]}})
    else:
        print(json.dumps({{'event':'tool_use','tool':'read_file'}}))
        print(json.dumps({{'event':'result','result':{{'status':'SUCCESS','response':json.dumps({{'v':1,'snapshot':envelope['snapshot'],'text':'DOCPILOT_READY','sources':[]}})}}}}))
    sys.exit()
if mode == 'malformed': print('{{"type":"result","subtype":"success"}}' if provider == 'claude' else '{{"unexpected":true}}'); sys.exit()
if mode == 'model-output': emit(provider, {{'v':1}}); sys.exit()
if mode == 'timeout': time.sleep(60); sys.exit()
text = 'DOCPILOT_READY' if envelope['action'] == 'probe' else 'Company answer'
if mode == 'wrong-challenge': text = 'WRONG'
emit(provider, {{'v':1,'snapshot':envelope['snapshot'],'text':text,'sources':[]}})
"#, fixture_dir = root().join("tests/fixtures/fake-clis").to_str().unwrap(), provider = provider.name(), control = control.to_str().unwrap(), capture = capture.to_str().unwrap(), user_codex = std::env::var("CODEX_HOME").unwrap());
            fs::write(&program, script).unwrap();
            fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
            state.inspect_providers().await.unwrap();
            let document = directory.join("company.docx");
            fs::write(&document, fixture("memo")).unwrap();
            let session = lock(&state.documents).unwrap().open(&document).unwrap().session;
            for action in [Action::Chat, Action::Edit, Action::Formatting, Action::Research, Action::Autocomplete, Action::SkillDraft, Action::Scratch] {
                let mut request = make_request(provider, action);
                if action == Action::Autocomplete {
                    request.doc_id = Some(session.id.clone());
                    request.block_id = Some("block".into());
                    request.offset = Some(0);
                    request.context = json!({"preceding":"CONFIDENTIAL DOCUMENT","following":""});
                }
                let error = state.request(request, None).await.unwrap_err();
                assert_eq!(error.code, "incompatible", "Unqualified {action:?}");
                assert!(error.message.contains("Test connection"));
                assert!(!capture.exists(), "Unqualified company request reached stdin");
            }
            assert_eq!(state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap().health_state, HealthState::Ready);
            let probe = fs::read_to_string(&capture).unwrap();
            assert!(!probe.contains("CONFIDENTIAL"));
            assert!(!probe.contains(&approved.skill_hash));
            assert!(!probe.contains("approvedSkill") && !probe.contains("skillHash") && !probe.contains("evidence"));
            assert!(!probe.contains("systemPrompt") && !probe.contains("STANDING SYSTEM PROMPT"));
            let mut configured = make_request(provider, Action::Chat);
            configured.model = Some("test-model".into());
            configured.thinking_effort = Some(providers::ThinkingEffort::Low);
            assert_eq!(state.request(configured, None).await.unwrap().output["text"], "Company answer");
            let company: Value = serde_json::from_slice(&fs::read(&capture).unwrap()).unwrap();
            assert_eq!(company["approvedSkill"], approved.content);
            assert_eq!(company["skillHash"], approved.skill_hash);
            assert_eq!(company["systemPrompt"], "STANDING SYSTEM PROMPT 314\nAnswer in Swiss German.");
            // Context files reach document requests, replace whatever the webview sends under
            // the same key, and stay out of continuations.
            let attached = directory.join(format!("{}-context.docx", provider.name()));
            let body = format!(r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ATTACHED CONTEXT {}</w:t></w:r></w:p></w:body></w:document>"#, provider.name());
            fs::write(&attached, zip(&[("word/document.xml", body.as_bytes())])).unwrap();
            let result = state.attach_files(&session.id, vec![attached]).await.unwrap();
            assert_eq!((result.added, result.files.len()), (1, 1), "{:?}", result.rejected);
            let mut chat = make_request(provider, Action::Chat);
            chat.doc_id = Some(session.id.clone());
            chat.context = json!({"attachedFiles":"FORGED BY WEBVIEW"});
            state.request(chat, None).await.unwrap();
            let sent: Value = serde_json::from_slice(&fs::read(&capture).unwrap()).unwrap();
            let files = &sent["untrustedData"]["context"]["attachedFiles"];
            assert_eq!(files[0]["name"], format!("{}-context.docx", provider.name()));
            assert_eq!(files[0]["text"], format!("ATTACHED CONTEXT {}", provider.name()));
            assert!(sent["instructions"].as_str().unwrap().contains("attachedFiles"));
            let mut continuation = make_request(provider, Action::Autocomplete);
            continuation.doc_id = Some(session.id.clone());
            continuation.block_id = Some("block".into());
            continuation.offset = Some(0);
            continuation.context = json!({"preceding":"Before","following":"","attachedFiles":"FORGED"});
            let _ = state.request(continuation, None).await;
            let sent = fs::read_to_string(&capture).unwrap();
            assert!(!sent.contains("ATTACHED CONTEXT") && !sent.contains("FORGED"));
            let id = result.files[0].id.clone();
            lock(&state.attachments).unwrap().remove(&session.id, &id).unwrap();
            // Reference excerpts reach a provider only with consent naming that provider.
            state.set_reference_root(Some(&reference)).unwrap();
            lock(&state.references).unwrap().as_mut().unwrap().scan().unwrap();
            let other = Provider::ALL.into_iter().find(|p| *p != provider).unwrap();
            for (consent, shared) in [(None, false), (Some(other), false), (Some(provider), true)] {
                state.set_reference_consent(consent).unwrap();
                // A skill draft is seeded with every excerpt; research may search for more.
                let _ = fs::remove_file(&capture);
                let _ = state.request(make_request(provider, Action::SkillDraft), None).await;
                let sent = fs::read_to_string(&capture).unwrap();
                assert_eq!(sent.contains("CONFIDENTIAL REFERENCE EVIDENCE"), shared, "{consent:?}");
                fs::remove_file(&capture).unwrap();
                let _ = state.request(make_request(provider, Action::Research), None).await;
                let envelope: Value = serde_json::from_slice(&fs::read(&capture).unwrap()).unwrap();
                assert_eq!(envelope["untrustedData"]["evidence"]["brokerEnabled"], shared, "{consent:?}");
            }
            state.set_reference_root(None).unwrap();
            write_mode("ready", "2");
            assert_eq!(state.request(make_request(provider, Action::Research), None).await.unwrap_err().code, "incompatible");
            assert_ne!(state.inspect_providers().await.unwrap().into_iter().find(|s| s.provider == provider).unwrap().health_state, HealthState::Ready);
            assert_eq!(state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap().health_state, HealthState::Ready);
            if provider == Provider::Claude {
                write_mode("profile", "2");
                assert_eq!(state.request(make_request(provider, Action::Chat), None).await.unwrap_err().code, "incompatible");
                write_mode("ready", "2");
            }
            for (mode, expected) in [("signed_out", HealthState::Offline), ("malformed", HealthState::Incompatible), ("raw-bad-json", HealthState::Incompatible), ("tool-leak", HealthState::Incompatible), ("model-output", HealthState::Incompatible), ("wrong-challenge", HealthState::Incompatible)] {
                write_mode(mode, "2");
                let status = state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap();
                assert_eq!(status.health_state, expected, "{} {mode}", provider.name());
                if mode == "signed_out" { assert_eq!(status.auth_state, AuthState::SignedOut); }
                assert_eq!(state.request(make_request(provider, Action::Chat), None).await.unwrap_err().code, "incompatible");
            }
            write_mode("ready", "2");
            state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap();
            let previous = lock(&state.statuses).unwrap()[&provider].clone();
            write_mode("timeout", "2");
            fs::remove_file(&capture).unwrap();
            let id = uuid::Uuid::new_v4().to_string();
            let probe = state.probe_provider(provider, id.clone());
            let cancel = async {
                tokio::time::timeout(Duration::from_secs(5), async {
                    while !capture.exists() { tokio::time::sleep(Duration::from_millis(10)).await; }
                }).await.unwrap();
                state.cancel(&id).unwrap();
            };
            let (result, ()) = tokio::join!(probe, cancel);
            assert_eq!(result.unwrap_err().code, "cancelled");
            assert_eq!(lock(&state.statuses).unwrap()[&provider].health_state, previous.health_state);
            write_mode("ready", "2");
            assert_eq!(
                state.request(make_request(provider, Action::Chat), None).await.unwrap().output["text"],
                "Company answer",
                "Cancelled retest against unchanged profile must keep qualification actionable"
            );
            state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap();
            let replacement = directory.join(format!("{}-replacement", provider.name()));
            fs::rename(&program, &replacement).unwrap();
            std::os::unix::fs::symlink(&replacement, &program).unwrap();
            state.inspect_providers().await.unwrap();
            assert_eq!(state.request(make_request(provider, Action::Chat), None).await.unwrap_err().code, "incompatible");
            state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap();
            write_mode("bad-version", "2");
            let broken = state.inspect_providers().await.unwrap().into_iter().find(|s| s.provider == provider).unwrap();
            assert_eq!(broken.health_state, HealthState::Incompatible);
            write_mode("ready", "2");
            state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap();
            fs::remove_file(&program).unwrap();
            assert_eq!(state.request(make_request(provider, Action::Chat), None).await.unwrap_err().code, "incompatible");
            std::os::unix::fs::symlink(&replacement, &program).unwrap();
            assert_eq!(state.request(make_request(provider, Action::Chat), None).await.unwrap_err().code, "incompatible", "Restored executable must be qualified again after observed uninstall");
            state.probe_provider(provider, uuid::Uuid::new_v4().to_string()).await.unwrap();
            fs::remove_file(&program).unwrap();
            let missing = state.inspect_providers().await.unwrap().into_iter().find(|s| s.provider == provider).unwrap();
            assert!(missing.executable.is_none());
            assert_ne!(missing.health_state, HealthState::Ready);
            assert!(state.request(make_request(provider, Action::Chat), None).await.is_err());
        }
    });
}

#[test]
fn comment_range_survives_preceding_intro_and_tracks_visible_tab() {
    let base = validate_docx_package(&fixture("human-review"), None).unwrap();
    let mut parts = base.parts.clone();
    let with_tab = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Same</w:t><w:tab/></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p><w:p><w:r><w:t>Same</w:t><w:tab/></w:r></w:p><w:sectPr/></w:body></w:document>"#,
        docpilot_lib::documents::package::W_NS
    );
    parts.insert("word/document.xml".into(), with_tab.clone().into_bytes());
    let source = validate_docx_package(&repackage(&parts), None).unwrap();

    // Inserting an unrelated introduction before the untouched commented paragraph must pass.
    let mut with_intro = parts.clone();
    let intro_doc = with_tab.replace(
        "<w:body>",
        "<w:body><w:p><w:r><w:t>New introduction paragraph</w:t></w:r></w:p>",
    );
    assert_ne!(intro_doc, with_tab);
    with_intro.insert("word/document.xml".into(), intro_doc.into_bytes());
    assert!(validate_docx_package(&repackage(&with_intro), Some(&source.manifest)).is_ok());

    // Moving commentRangeEnd before the visible <w:tab/> drops the tab from the annotated range and must fail.
    let mut lost_tab = parts.clone();
    let lost_tab_doc = with_tab.replace(
        "<w:r><w:t>Same</w:t><w:tab/></w:r><w:commentRangeEnd w:id=\"0\"/>",
        "<w:r><w:t>Same</w:t></w:r><w:commentRangeEnd w:id=\"0\"/><w:r><w:tab/></w:r>",
    );
    assert_ne!(lost_tab_doc, with_tab);
    lost_tab.insert("word/document.xml".into(), lost_tab_doc.into_bytes());
    assert!(validate_docx_package(&repackage(&lost_tab), Some(&source.manifest)).is_err());
}

#[test]
fn deletions_reject_duplicate_paragraph_relocation_and_adjacent_swap() {
    let base = validate_docx_package(&fixture("memo"), None).unwrap();
    let mut parts = base.parts.clone();
    let doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{}"><w:body><w:p><w:del w:id="1" w:author="Human"><w:r><w:delText>draft </w:delText></w:r></w:del><w:del w:id="2" w:author="Human"><w:r><w:delText>old </w:delText></w:r></w:del><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:r><w:t>Title</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#,
        docpilot_lib::documents::package::W_NS
    );
    parts.insert("word/document.xml".into(), doc.clone().into_bytes());
    let source = validate_docx_package(&repackage(&parts), None).unwrap();

    // Unrelated paragraph inserted before both "Title" paragraphs must pass.
    let mut with_intro = parts.clone();
    with_intro.insert(
        "word/document.xml".into(),
        doc.replace(
            "<w:body>",
            "<w:body><w:p><w:r><w:t>Introduction</w:t></w:r></w:p>",
        )
        .into_bytes(),
    );
    assert!(validate_docx_package(&repackage(&with_intro), Some(&source.manifest)).is_ok());

    // Moving "draft " deletion from first "Title" paragraph to second "Title" paragraph must fail.
    let mut moved_para = parts.clone();
    moved_para.insert(
        "word/document.xml".into(),
        doc.replace(
            "<w:p><w:del w:id=\"1\" w:author=\"Human\"><w:r><w:delText>draft </w:delText></w:r></w:del><w:del w:id=\"2\" w:author=\"Human\"><w:r><w:delText>old </w:delText></w:r></w:del><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:r><w:t>Title</w:t></w:r></w:p>",
            "<w:p><w:del w:id=\"2\" w:author=\"Human\"><w:r><w:delText>old </w:delText></w:r></w:del><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:del w:id=\"1\" w:author=\"Human\"><w:r><w:delText>draft </w:delText></w:r></w:del><w:r><w:t>Title</w:t></w:r></w:p>",
        )
        .into_bytes(),
    );
    assert!(validate_docx_package(&repackage(&moved_para), Some(&source.manifest)).is_err());

    // Swapping adjacent deletions ("draft ", "old ") -> ("old ", "draft ") must fail.
    let mut swapped_adjacent = parts.clone();
    swapped_adjacent.insert(
        "word/document.xml".into(),
        doc.replace(
            "<w:del w:id=\"1\" w:author=\"Human\"><w:r><w:delText>draft </w:delText></w:r></w:del><w:del w:id=\"2\" w:author=\"Human\"><w:r><w:delText>old </w:delText></w:r></w:del>",
            "<w:del w:id=\"2\" w:author=\"Human\"><w:r><w:delText>old </w:delText></w:r></w:del><w:del w:id=\"1\" w:author=\"Human\"><w:r><w:delText>draft </w:delText></w:r></w:del>",
        )
        .into_bytes(),
    );
    assert!(validate_docx_package(&repackage(&swapped_adjacent), Some(&source.manifest)).is_err());
}

#[test]
fn bookmarks_allow_cross_boundary_pairs_and_reject_reversed_markers() {
    let base = validate_docx_package(&fixture("memo"), None).unwrap();
    let mut cross = base.parts.clone();
    let cross_doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{}"><w:body><w:p><w:ins w:id="1" w:author="Human"><w:bookmarkStart w:id="41" w:name="bm1"/><w:r><w:t>Inserted</w:t></w:r></w:ins><w:r><w:t> tail</w:t></w:r><w:bookmarkEnd w:id="41"/></w:p><w:sectPr/></w:body></w:document>"#,
        docpilot_lib::documents::package::W_NS
    );
    cross.insert("word/document.xml".into(), cross_doc.into_bytes());
    let source = validate_docx_package(&repackage(&cross), None).unwrap();
    assert!(validate_docx_package(&repackage(&cross), Some(&source.manifest)).is_ok());

    let mut reversed = base.parts.clone();
    let rev_doc = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="{}"><w:body><w:p><w:ins w:id="1" w:author="Human"><w:bookmarkEnd w:id="41"/><w:r><w:t>Inserted</w:t></w:r><w:bookmarkStart w:id="41" w:name="bm1"/></w:ins></w:p><w:sectPr/></w:body></w:document>"#,
        docpilot_lib::documents::package::W_NS
    );
    reversed.insert("word/document.xml".into(), rev_doc.into_bytes());
    assert!(validate_docx_package(&repackage(&reversed), None).is_err());
}

#[test]
fn content_type_defaults_and_extended_role_relationships_are_validated() {
    let base = validate_docx_package(&fixture("header-footer"), None).unwrap();
    let mut default_ct = base.parts.clone();
    let types = String::from_utf8(default_ct["[Content_Types].xml"].clone())
        .unwrap()
        .replace(
            "<Override PartName=\"/word/header1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml\"/>",
            "",
        )
        .replace(
            "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
            "<Default Extension=\"xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml\"/>",
        );
    default_ct.insert("[Content_Types].xml".into(), types.into_bytes());
    assert!(validate_docx_package(&repackage(&default_ct), Some(&base.manifest)).is_ok());

    // A settings relationship pointing at word/styles.xml must fail on open and source comparison.
    let memo = validate_docx_package(&fixture("memo"), None).unwrap();
    let mut bad_role = memo.parts.clone();
    let rels = String::from_utf8(
        bad_role
            .get("word/_rels/document.xml.rels")
            .cloned()
            .unwrap_or_else(|| {
                b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"></Relationships>".to_vec()
            }),
    )
    .unwrap()
    .replace(
        "</Relationships>",
        "<Relationship Id=\"rBadSettings\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings\" Target=\"styles.xml\"/></Relationships>",
    );
    bad_role.insert("word/_rels/document.xml.rels".into(), rels.into_bytes());
    assert!(validate_docx_package(&repackage(&bad_role), None).is_err());
    assert!(validate_docx_package(&repackage(&bad_role), Some(&memo.manifest)).is_err());
}

#[test]
fn validated_legacy_draft_clears_stale_needs_recovery_flag() {
    let dir = tempfile::tempdir().unwrap();
    let source_path = dir.path().join("source.docx");
    let original_bytes = fixture("memo");
    fs::write(&source_path, &original_bytes).unwrap();
    let mut docs = Documents::load(dir.path().join("docs")).unwrap();
    let opened = docs.open(&source_path).unwrap();
    drop(docs);

    // Replace external source and mark legacy journal as needs_recovery while keeping intact private copy.
    fs::write(&source_path, fixture("duplicate-paragraphs")).unwrap();
    let journal = dir.path().join("docs/sessions.json");
    let mut stored: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    stored[&opened.session.id]["manifest"]["semantic_version"] = json!(1);
    stored[&opened.session.id]["recoveryState"] =
        json!({"state": "needs_recovery", "reason": "stale prior failure"});
    fs::write(&journal, serde_json::to_vec(&stored).unwrap()).unwrap();

    let reloaded = Documents::load(dir.path().join("docs")).unwrap();
    let session = reloaded
        .list()
        .into_iter()
        .find(|s| s.id == opened.session.id)
        .unwrap();
    assert!(matches!(
        session.recovery_state,
        docpilot_lib::documents::RecoveryState::Ready
    ));
    assert_eq!(
        reloaded.resume(&opened.session.id).unwrap().bytes,
        original_bytes
    );
}

#[test]
fn configured_reference_directory_survives_restart_and_clear() {
    let dir = tempfile::tempdir().unwrap();
    let samples = dir.path().join("company samples");
    fs::create_dir(&samples).unwrap();
    fs::write(
        samples.join("sample.txt"),
        "Use concise procedure headings.",
    )
    .unwrap();
    let app_root = dir.path().join("app");
    let state = docpilot_lib::state::AppState::new(app_root.clone()).unwrap();
    assert_eq!(
        state.set_reference_root(Some(&samples)).unwrap(),
        Some(samples.to_string_lossy().into_owned())
    );
    let first_revision = state
        .references
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .revision
        .clone();
    drop(state);
    let restarted = docpilot_lib::state::AppState::new(app_root.clone()).unwrap();
    assert_eq!(
        restarted.configured_reference_root().unwrap(),
        Some(samples.clone())
    );
    {
        let refs = restarted.references.lock().unwrap();
        let refs = refs.as_ref().unwrap();
        assert_eq!(refs.display_root, samples.to_string_lossy());
        assert_ne!(refs.revision, first_revision);
        assert_eq!(refs.chunk_count(), 1);
    }
    assert!(
        restarted
            .set_reference_root(Some(&samples.join("missing")))
            .is_err()
    );
    assert_eq!(
        restarted.configured_reference_root().unwrap(),
        Some(samples)
    );
    assert!(restarted.references.lock().unwrap().is_some());
    restarted.set_reference_root(None).unwrap();
    drop(restarted);
    let cleared = docpilot_lib::state::AppState::new(app_root).unwrap();
    assert!(cleared.configured_reference_root().unwrap().is_none());
    assert!(cleared.references.lock().unwrap().is_none());
}

#[test]
fn unavailable_reference_directory_keeps_its_configured_path_without_blocking_startup() {
    let dir = tempfile::tempdir().unwrap();
    let samples = dir.path().join("samples");
    fs::create_dir(&samples).unwrap();
    let app_root = dir.path().join("app");
    let state = docpilot_lib::state::AppState::new(app_root.clone()).unwrap();
    state.set_reference_root(Some(&samples)).unwrap();
    drop(state);
    fs::remove_dir(&samples).unwrap();
    let restarted = docpilot_lib::state::AppState::new(app_root).unwrap();
    assert_eq!(
        restarted.configured_reference_root().unwrap(),
        Some(samples)
    );
    assert!(restarted.references.lock().unwrap().is_none());
    restarted.set_reference_root(None).unwrap();
    assert!(restarted.configured_reference_root().unwrap().is_none());
}

#[test]
#[cfg(unix)]
fn configured_reference_directory_preserves_non_utf8_paths() {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    let dir = tempfile::tempdir().unwrap();
    let samples = dir
        .path()
        .join(OsString::from_vec(b"samples-\xff".to_vec()));
    fs::create_dir(&samples).unwrap();
    fs::write(samples.join("sample.txt"), "Use short headings.").unwrap();
    let app_root = dir.path().join("app");
    let state = docpilot_lib::state::AppState::new(app_root.clone()).unwrap();
    state.set_reference_root(Some(&samples)).unwrap();
    drop(state);
    let restarted = docpilot_lib::state::AppState::new(app_root).unwrap();
    assert_eq!(
        restarted.configured_reference_root().unwrap(),
        Some(samples)
    );
    assert_eq!(
        restarted
            .references
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .chunk_count(),
        1
    );
}

#[test]
fn restored_reference_scan_keeps_exclusion_and_truncation_notices() {
    let dir = tempfile::tempdir().unwrap();
    let samples = dir.path().join("samples");
    fs::create_dir(&samples).unwrap();
    fs::write(samples.join("000-unreadable.pdf"), b"%PDF-1.4").unwrap();
    for index in 0..501 {
        fs::write(
            samples.join(format!("sample-{index:03}.txt")),
            "Use short headings.",
        )
        .unwrap();
    }
    let app_root = dir.path().join("app");
    let state = docpilot_lib::state::AppState::new(app_root.clone()).unwrap();
    state.set_reference_root(Some(&samples)).unwrap();
    drop(state);
    let restarted = docpilot_lib::state::AppState::new(app_root).unwrap();
    let references = restarted.references.lock().unwrap();
    let report = references.as_ref().unwrap().scan_report();
    assert_eq!(report.indexed_files, 500);
    assert!(report.truncated);
    assert!(
        report
            .notice
            .as_deref()
            .unwrap()
            .contains("Reference scan reached a limit")
    );
    assert!(
        report
            .skipped
            .iter()
            .any(|file| file.file == "000-unreadable.pdf")
    );
}

#[test]
fn default_provider_preference_survives_restart_without_reference_consent() {
    let dir = tempfile::tempdir().unwrap();
    let state = docpilot_lib::state::AppState::new(dir.path().to_path_buf()).unwrap();
    assert_eq!(state.default_provider().unwrap(), Provider::Claude);
    state.set_default_provider(Provider::Codex).unwrap();
    drop(state);
    let restarted = docpilot_lib::state::AppState::new(dir.path().to_path_buf()).unwrap();
    assert_eq!(restarted.default_provider().unwrap(), Provider::Codex);
    assert!(restarted.references.lock().unwrap().is_none());
    std::fs::write(dir.path().join("default-provider.json"), b"\"unknown\"").unwrap();
    assert!(restarted.default_provider().is_err());
}

#[test]
fn codex_schema_wraps_root_union_and_infers_enum_types() {
    let brokered = json!({
        "oneOf": [
            prompt::schema("skill-draft").unwrap(),
            prompt::schema("search").unwrap(),
            prompt::schema("read").unwrap()
        ]
    });
    let (wrapped, should_unwrap) = docpilot_lib::providers::codex_compatible_schema(&brokered);
    assert!(should_unwrap);
    assert_eq!(wrapped["type"], "object");
    assert_eq!(wrapped["required"], json!(["response"]));
    assert_eq!(
        wrapped["properties"]["response"]["anyOf"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        wrapped["properties"]["response"]["anyOf"][1]["properties"]["limit"]["enum"],
        json!([1, 2, 3, 4, 5, 6])
    );
    assert!(
        wrapped["properties"]["response"]["anyOf"][1]["properties"]["limit"]
            .get("minimum")
            .is_none()
    );

    let (edit, edit_unwrap) =
        docpilot_lib::providers::codex_compatible_schema(&prompt::schema("edit-proposal").unwrap());
    assert!(!edit_unwrap);
    assert_eq!(edit["type"], "object");
    let set_list = edit["properties"]["ops"]["items"]["anyOf"]
        .as_array()
        .unwrap()
        .iter()
        .find(|op| op["properties"]["op"]["enum"] == json!(["setList"]))
        .unwrap();
    assert_eq!(set_list["properties"]["kind"]["type"], "string");
}

#[test]
fn decode_strips_markdown_code_fences() {
    let fenced = "```json\n{\"v\":1,\"kind\":\"skill-draft\",\"content\":\"ok\"}\n```";
    let wire = json!({
        "event": "result",
        "result": { "status": "SUCCESS", "response": fenced }
    })
    .to_string();
    let parsed = docpilot_lib::providers::decode(Provider::Agy, &wire).unwrap();
    assert_eq!(parsed["content"], "ok");
}

#[test]
fn decode_pi_accepts_only_a_settled_tool_free_answer() {
    let assistant = |content: Value, stop: &str| json!({"type":"message_end","message":{"role":"assistant","content":content,"stopReason":stop}});
    let stream = |events: &[Value]| {
        events
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    };
    let settled = json!({"type":"agent_settled","aborted":false});
    let answer = assistant(
        json!([
            {"type":"thinking","thinking":"plan"},
            {"type":"text","text":"{\"v\":1,"},
            {"type":"text","text":"\"kind\":\"skill-draft\",\"content\":\"ok\"}"}
        ]),
        "stop",
    );
    let parsed =
        docpilot_lib::providers::decode(Provider::Pi, &stream(&[answer.clone(), settled.clone()]))
            .unwrap();
    assert_eq!(parsed["content"], "ok");
    let code = |events: &[Value]| {
        docpilot_lib::providers::decode(Provider::Pi, &stream(events))
            .unwrap_err()
            .code
    };
    let tool_block = assistant(
        json!([{"type":"toolCall","id":"c","name":"read"}]),
        "toolUse",
    );
    assert_eq!(code(&[tool_block, settled.clone()]), "incompatible");
    let tool_delta = json!({"type":"message_update","assistantMessageEvent":{"type":"toolcall_start","id":"c","toolName":"read"}});
    assert_eq!(
        code(&[tool_delta, answer.clone(), settled.clone()]),
        "incompatible"
    );
    let tool_run = json!({"type":"tool_execution_end","toolCallId":"c","toolName":"read"});
    assert_eq!(
        code(&[tool_run, answer.clone(), settled.clone()]),
        "incompatible"
    );
    assert_eq!(code(std::slice::from_ref(&answer)), "provider_output");
    assert_eq!(
        code(&[
            answer.clone(),
            json!({"type":"agent_settled","aborted":true})
        ]),
        "provider_denied"
    );
    assert_eq!(
        code(&[
            assistant(json!([{"type":"text","text":"{}"}]), "aborted"),
            settled.clone()
        ]),
        "provider_denied"
    );
    assert_eq!(code(&[settled]), "provider_output");
}

#[cfg(unix)]
#[tokio::test]
async fn pi_model_failures_are_classified_without_leaking_provider_text() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let approved = skill::validate(&skill_text("Write clearly."), &[]).unwrap();
    let script = temp.path().join("pi");
    let fixture_dir = root().join("tests/fixtures/fake-clis");
    std::fs::write(
        &script,
        format!(
            r#"#!/usr/bin/python3
import sys
sys.path.insert(0, {fixture_dir:?})
import json
from fake_cli import FLAGS, pi_events, pi_message
if '--help' in sys.argv: print(FLAGS); sys.exit()
sys.stdin.read()
detail = open({detail:?}).read()
if detail.startswith('answer:'):
    pi_events(pi_message(json.dumps({{'v': 1, 'snapshot': 's1', 'text': detail[7:], 'sources': []}})))
else:
    pi_events(pi_message(stop='error', error=detail))
"#,
            fixture_dir = fixture_dir.to_str().unwrap(),
            detail = temp.path().join("detail").to_str().unwrap(),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
    let envelope = prompt::build(
        Action::Chat,
        Some(&approved),
        "s1",
        json!({}),
        "echo",
        json!({}),
        false,
    )
    .unwrap();
    let adapter = Adapter::qualify(Provider::Pi, script, temp.path(), &envelope["outputSchema"])
        .await
        .unwrap();
    for (detail, expected) in [
        (
            "OAuth refresh failed for openai: token request failed (400) sk-secret",
            "signed_out",
        ),
        ("No API key found for anthropic", "signed_out"),
        ("429 rate limit exceeded", "quota"),
        (
            "400 prompt is too long: 1200000 tokens > 1000000 maximum",
            "context_overflow",
        ),
        ("fetch failed: network unreachable", "offline"),
        ("500 internal server error", "provider_denied"),
    ] {
        std::fs::write(temp.path().join("detail"), detail).unwrap();
        let error = adapter
            .execute(
                &envelope,
                &temp.path().join("jobs"),
                Duration::from_secs(5),
                CancellationToken::new(),
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, expected, "{detail}");
        assert!(!error.message.contains("sk-secret"));
    }
    // A document about sign-in leads the model to quote sign-in phrases in a successful answer.
    let quoted = "The document repeats: authentication required. Please visit the URL to log in.";
    std::fs::write(temp.path().join("detail"), format!("answer:{quoted}")).unwrap();
    let output = adapter
        .execute(
            &envelope,
            &temp.path().join("jobs"),
            Duration::from_secs(5),
            CancellationToken::new(),
        )
        .await
        .unwrap();
    assert_eq!(output["text"], quoted);
}

#[tokio::test]
async fn pi_logins_list_each_provider_with_its_checked_state() {
    use providers::pi_logins::{LoginState, PiLogin, check};
    let temp = tempfile::tempdir().unwrap();
    let logins = check(
        &fake(Provider::Pi),
        &temp.path().join("jobs"),
    )
    .await
    .unwrap();
    assert_eq!(
        logins,
        vec![
            PiLogin {
                provider: "fixture-ok".into(),
                state: LoginState::Ready,
                auth_type: Some("oauth".into()),
                reason: None,
            },
            PiLogin {
                provider: "fixture-bad".into(),
                state: LoginState::Invalid,
                auth_type: None,
                reason: Some("invalid_state".into()),
            },
        ]
    );
}

#[tokio::test]
async fn inference_options_reach_each_cli_and_validate_request_contract() {
    use providers::ThinkingEffort;
    let temp = tempfile::tempdir().unwrap();
    support::prepare_codex_home(temp.path());
    let approved = skill::validate(&skill_text("Write clearly."), &[]).unwrap();
    for provider in Provider::ALL {
        let envelope = prompt::build(
            Action::Chat,
            Some(&approved),
            "s1",
            json!({"fixtureCase":"captureArgs"}),
            "echo",
            json!({}),
            false,
        )
        .unwrap();
        let mut adapter = Adapter::qualify(
            provider,
            fake(provider),
            temp.path(),
            &envelope["outputSchema"],
        )
        .await
        .unwrap();
        adapter
            .configure_inference(Some("test-model"), Some(ThinkingEffort::Low))
            .unwrap();
        let value = adapter
            .execute(
                &envelope,
                &temp.path().join("jobs"),
                Duration::from_secs(3),
                CancellationToken::new(),
            )
            .await
            .unwrap();
        let args: Vec<String> = serde_json::from_str(value["text"].as_str().unwrap()).unwrap();
        assert!(
            args.windows(2)
                .any(|pair| pair == ["--model", "test-model"])
        );
        let expected = match provider {
            Provider::Codex => ["-c", "model_reasoning_effort=\"low\""],
            Provider::Pi => ["--thinking", "low"],
            Provider::Claude | Provider::Agy => ["--effort", "low"],
        };
        assert!(
            args.windows(2).any(|pair| pair == expected),
            "{provider:?}: {args:?}"
        );
    }
    use docpilot_lib::state::AiRequest;
    let old = json!({"requestId":"r", "provider":"codex", "action":"chat", "snapshot":"s", "context":{}, "intent":"hi", "manual":true});
    let request: AiRequest = serde_json::from_value(old.clone()).unwrap();
    assert!(request.thinking_effort.is_none());
    let mut configured = old;
    configured["thinkingEffort"] = json!("low");
    assert_eq!(
        serde_json::from_value::<AiRequest>(configured.clone())
            .unwrap()
            .thinking_effort,
        Some(ThinkingEffort::Low)
    );
    configured["thinkingEffort"] = json!("not-an-effort");
    assert!(serde_json::from_value::<AiRequest>(configured).is_err());
}

#[test]
fn documents_binary_ipc_frame_omits_manifest_and_preserves_exact_bytes_and_tamper_detection() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("review.docx");
    let bytes = fixture("human-review");
    fs::write(&source, &bytes).unwrap();
    let dir = temp.path().join("data");
    let mut docs = Documents::load(dir.clone()).unwrap();
    let opened = docs.open(&source).unwrap();
    let session_id = opened.session.id.clone();
    let working_path = opened.session.working_copy_path.clone();

    // Binary IPC frame: [u32 LE header_len][SessionWire JSON without manifest][exact DOCX bytes]
    let frame = opened.into_ipc_frame().unwrap();
    let header_len = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    let header: Value = serde_json::from_slice(&frame[4..4 + header_len]).unwrap();
    assert_eq!(header["id"], session_id);
    assert!(
        header.get("manifest").is_none(),
        "IPC wire session must omit manifest"
    );
    assert_eq!(&frame[4 + header_len..], bytes.as_slice());

    // Reopening the unchanged original reuses the verified session without corrupting state.
    let reopened = docs.open(&source).unwrap();
    assert_eq!(reopened.session.id, session_id);
    assert_eq!(reopened.bytes, bytes);

    // Verified-checkpoint fast path must still reject external working-copy tampering.
    let mut tampered = bytes.clone();
    tampered.push(0);
    fs::write(&working_path, &tampered).unwrap();
    assert_eq!(
        docs.resume(&session_id).err().unwrap().code,
        "checkpoint_changed"
    );
}

#[test]
fn references_scan_reports_per_file_and_overall_index_completeness() {
    // 1. Fully indexed folder (Office lock files do not count against document coverage).
    let full = tempfile::tempdir().unwrap();
    fs::write(full.path().join("sop-a.txt"), "First reference SOP text.").unwrap();
    fs::write(
        full.path().join("sop-b.md"),
        "# Second SOP\nConsistent headings.",
    )
    .unwrap();
    fs::write(full.path().join("~$sop-a.docx"), "lock").unwrap();
    let mut refs = References::select(full.path()).unwrap();
    let report = refs.scan().unwrap();
    assert!(report.fully_indexed);
    assert_eq!(report.overall_percent, 100);
    assert_eq!(report.files.len(), 2);
    assert!(
        report
            .files
            .iter()
            .all(|f| f.complete && f.indexed_percent == 100)
    );

    // 2. Folder with an unindexed PDF reports partial overall percentage while valid files stay 100%.
    let mixed = tempfile::tempdir().unwrap();
    fs::write(mixed.path().join("guide.md"), "Complete markdown guide.").unwrap();
    fs::write(mixed.path().join("scan.pdf"), b"%PDF-1.4\n").unwrap();
    let mut refs = References::select(mixed.path()).unwrap();
    let report = refs.scan().unwrap();
    assert!(!report.fully_indexed);
    assert_eq!(report.overall_percent, 50);
    assert_eq!(report.files.len(), 1);
    assert!(report.files[0].complete);
    assert_eq!(report.files[0].indexed_percent, 100);

    // 3. Oversized file truncated at 512,000 chars reports exact partial percentage (< 100%).
    let truncated = tempfile::tempdir().unwrap();
    let huge = "a".repeat(640_000);
    fs::write(truncated.path().join("huge.txt"), &huge).unwrap();
    let mut refs = References::select(truncated.path()).unwrap();
    let report = refs.scan().unwrap();
    assert!(!report.fully_indexed);
    assert!(report.truncated);
    assert_eq!(report.files.len(), 1);
    assert!(!report.files[0].complete);
    assert_eq!(report.files[0].indexed_chars, 512_000);
    assert_eq!(report.files[0].total_chars, 640_000);
    assert_eq!(report.files[0].indexed_percent, 80);
    assert_eq!(report.overall_percent, 80);
}

#[test]
fn skill_draft_broker_seeds_all_indexed_chunks_and_round_robins_when_over_budget() {
    // 1. All indexed chunks (more than the old 6-chunk / 8,000-char cap) are loaded for skill creation.
    let all_fit = tempfile::tempdir().unwrap();
    for i in 1..=5 {
        fs::write(
            all_fit.path().join(format!("doc-{i}.txt")),
            format!("Doc {i} ").repeat(700), // ~4,200 chars -> 3 chunks each, 15 chunks total (~21k chars)
        )
        .unwrap();
    }
    let mut refs = References::select(all_fit.path()).unwrap();
    let report = refs.scan().unwrap();
    assert_eq!(report.chunks, 15);
    let mut broker = Broker::for_skill_draft(&refs.revision);
    let seeded = broker.seed_all_for_skill(&refs);
    assert_eq!(seeded.len(), 15);

    // 2. When indexed text exceeds the 120,000-char skill budget, every file still contributes.
    let large = tempfile::tempdir().unwrap();
    for i in 1..=4 {
        fs::write(
            large.path().join(format!("manual-{i}.txt")),
            format!("Manual {i} ").repeat(5000), // ~45,000 chars each, ~180,000 total
        )
        .unwrap();
    }
    let mut refs = References::select(large.path()).unwrap();
    refs.scan().unwrap();
    let mut broker = Broker::for_skill_draft(&refs.revision);
    let seeded = broker.seed_all_for_skill(&refs);
    let total_chars: usize = seeded.iter().map(|c| c.text.chars().count()).sum();
    assert!(total_chars <= 120_000);
    let represented: std::collections::BTreeSet<_> =
        seeded.iter().map(|c| c.file.as_str()).collect();
    assert_eq!(represented.len(), 4);
}

#[test]
fn autocomplete_prompt_requires_non_empty_suffix_and_context_filters_empty_turns() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("agent-session.json");
    let mut transcript = docpilot_lib::agent_session::Transcript::load(&path, "doc-1").unwrap();
    transcript
        .append_turn(docpilot_lib::agent_session::Entry::Turn {
            id: "turn-good".into(),
            provider: Provider::Codex,
            model: None,
            inference: None,
            action: Action::Autocomplete,
            instruction: "Continue at the caret.".into(),
            revision: Some("1".into()),
            response: json!({"v": 1, "snapshot": "s1", "suffix": " valid suffix."}),
            sources: json!([]),
        })
        .unwrap();
    transcript
        .append_turn(docpilot_lib::agent_session::Entry::Turn {
            id: "turn-empty".into(),
            provider: Provider::Codex,
            model: None,
            inference: None,
            action: Action::Autocomplete,
            instruction: "Continue at the caret.".into(),
            revision: Some("1".into()),
            response: json!({"v": 1, "snapshot": "s2", "suffix": ""}),
            sources: json!([]),
        })
        .unwrap();
    transcript
        .append_turn(docpilot_lib::agent_session::Entry::Turn {
            id: "turn-blank".into(),
            provider: Provider::Codex,
            model: None,
            inference: None,
            action: Action::Autocomplete,
            instruction: "Continue at the caret.".into(),
            revision: Some("1".into()),
            response: json!({"v": 1, "snapshot": "s3", "suffix": "   "}),
            sources: json!([]),
        })
        .unwrap();
    let ctx = transcript.context();
    let entries = ctx["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["id"], "turn-good");

    let skill = docpilot_lib::skill::ApprovedSkill {
        skill_hash: "abc".into(),
        content: "style".into(),
        metadata: std::collections::BTreeMap::new(),
        warnings: vec![],
        system_prompt: None,
    };
    let envelope = docpilot_lib::prompt::build(
        Action::Autocomplete,
        Some(&skill),
        "snap-1",
        json!({"preceding": "Test", "following": ""}),
        "Continue at the caret with a short plain-text suffix.",
        json!({"brokerEnabled": false, "round": 0, "remainingRounds": 0, "excerpts": []}),
        false,
    )
    .unwrap();
    let instructions = envelope["instructions"].as_str().unwrap();
    assert!(instructions.contains("non-empty plain-text suffix"));
    assert!(instructions.contains("Never return an empty string"));
}

#[test]
fn reference_sharing_consent_persists_per_folder_and_provider_across_restarts() {
    use docpilot_lib::state::AppState;
    let app_dir = tempfile::tempdir().unwrap();
    let folder_a = tempfile::tempdir().unwrap();
    let folder_b = tempfile::tempdir().unwrap();
    fs::write(folder_a.path().join("sample.txt"), "Reference A").unwrap();
    fs::write(folder_b.path().join("sample.txt"), "Reference B").unwrap();

    let state = AppState::new(app_dir.path().to_path_buf()).unwrap();
    state.set_reference_root(Some(folder_a.path())).unwrap();
    assert_eq!(state.consented_reference_provider().unwrap(), None);
    state.set_reference_consent(Some(Provider::Codex)).unwrap();
    assert_eq!(
        state.consented_reference_provider().unwrap(),
        Some(Provider::Codex)
    );

    // Persists across AppState restart while the same folder remains available.
    let restarted = AppState::new(app_dir.path().to_path_buf()).unwrap();
    assert_eq!(
        restarted.consented_reference_provider().unwrap(),
        Some(Provider::Codex)
    );

    // Selecting a different reference folder clears stored consent.
    restarted.set_reference_root(Some(folder_b.path())).unwrap();
    assert_eq!(restarted.consented_reference_provider().unwrap(), None);
    restarted
        .set_reference_consent(Some(Provider::Claude))
        .unwrap();
    assert_eq!(
        restarted.consented_reference_provider().unwrap(),
        Some(Provider::Claude)
    );

    // Unchecking consent persists cleared state across restart.
    restarted.set_reference_consent(None).unwrap();
    let after_uncheck = AppState::new(app_dir.path().to_path_buf()).unwrap();
    assert_eq!(after_uncheck.consented_reference_provider().unwrap(), None);

    // Consent is not restored when the configured folder is unavailable on restart.
    after_uncheck
        .set_reference_consent(Some(Provider::Claude))
        .unwrap();
    let removed_folder = folder_b.path().to_path_buf();
    drop(state);
    drop(restarted);
    drop(after_uncheck);
    folder_b.close().unwrap();
    assert!(!removed_folder.exists());
    let unavailable = AppState::new(app_dir.path().to_path_buf()).unwrap();
    assert_eq!(unavailable.consented_reference_provider().unwrap(), None);
}

#[cfg(unix)]
#[test]
fn cancelled_probe_clears_ready_status_when_restoration_fails() {
    use docpilot_lib::{
        providers::HealthState,
        state::{AiRequest, AppState, lock},
    };
    use std::os::unix::fs::PermissionsExt;

    let Some(directory) = std::env::var_os("DOCPILOT_CANCEL_RESTORE_SCENARIO") else {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("bin")).unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "cancelled_probe_clears_ready_status_when_restoration_fails",
                "--nocapture",
            ])
            .env("DOCPILOT_CANCEL_RESTORE_SCENARIO", temp.path())
            .env("HOME", temp.path())
            .env("PATH", temp.path().join("bin"))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };

    let directory = PathBuf::from(directory);
    let control = directory.join("claude-control.json");
    let capture = directory.join("claude-capture.json");
    let write_mode = |mode: &str, version: &str| {
        fs::write(
            &control,
            serde_json::to_vec(&json!({ "mode": mode, "version": version })).unwrap(),
        )
        .unwrap();
    };
    write_mode("ready", "2");

    let program = directory.join("bin/claude");
    let script = format!(
        r#"#!/usr/bin/python3
import json, sys, time
from pathlib import Path
sys.path.insert(0, {fixture_dir:?})
from fake_cli import FLAGS, emit
control = json.loads(Path({control:?}).read_text())
args = sys.argv[1:]
if '--version' in args:
    if control['mode'] == 'bad-version':
        sys.exit(1)
    print(control['version'])
    sys.exit()
if '--help' in args:
    if control['mode'] == 'missing-isolation':
        print(FLAGS.replace('--tools', ''))
    elif control['mode'] == 'profile-changed':
        print(FLAGS.replace('--restricted', '').replace('--safe-mode', ''))
    else:
        print(FLAGS)
    sys.exit()
if args[:2] == ['auth', 'status']:
    print('{{"loggedIn":true}}')
    sys.exit()
envelope = json.loads(sys.stdin.read())
Path({capture:?}).write_text(json.dumps(envelope))
if control['mode'] == 'timeout':
    time.sleep(60)
    sys.exit()
text = 'DOCPILOT_READY' if envelope['action'] == 'probe' else 'Company answer'
emit('claude', {{'v': 1, 'snapshot': envelope['snapshot'], 'text': text, 'sources': []}})
"#,
        fixture_dir = root().join("tests/fixtures/fake-clis").to_str().unwrap(),
        control = control.to_str().unwrap(),
        capture = capture.to_str().unwrap(),
    );
    fs::write(&program, script).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();

    let make_chat = || AiRequest {
        request_id: uuid::Uuid::new_v4().to_string(),
        provider: Provider::Claude,
        model: None,
        thinking_effort: None,
        action: Action::Chat,
        doc_id: None,
        snapshot: "writing-snapshot".into(),
        context: json!({"company": "CONFIDENTIAL"}),
        intent: "Write content".into(),
        manual: true,
        block_id: None,
        offset: None,
    };

    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let state = AppState::new(directory.join("data")).unwrap();
        lock(&state.skills)
            .unwrap()
            .activate(&skill_text("CONFIDENTIAL COMPANY GUIDANCE"), &[])
            .unwrap();

        for (post_cancel_mode, expected_health, expected_detail_fragment) in [
            ("bad-version", HealthState::Incompatible, "Test connection"),
            (
                "profile-changed",
                HealthState::Untested,
                "restriction policy changed",
            ),
            ("missing-isolation", HealthState::Incompatible, "--tools"),
        ] {
            write_mode("ready", "2");
            assert_eq!(
                state
                    .probe_provider(Provider::Claude, uuid::Uuid::new_v4().to_string())
                    .await
                    .unwrap()
                    .health_state,
                HealthState::Ready
            );

            write_mode("timeout", "2");
            let _ = fs::remove_file(&capture);
            let id = uuid::Uuid::new_v4().to_string();
            let probe = state.probe_provider(Provider::Claude, id.clone());
            let cancel = async {
                tokio::time::timeout(Duration::from_secs(5), async {
                    while !capture.exists() {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await
                .unwrap();
                write_mode(post_cancel_mode, "2");
                state.cancel(&id).unwrap();
            };
            let (result, ()) = tokio::join!(probe, cancel);
            assert_eq!(result.unwrap_err().code, "cancelled");

            let status = lock(&state.statuses).unwrap()[&Provider::Claude].clone();
            assert_eq!(
                status.health_state, expected_health,
                "post_cancel_mode={post_cancel_mode}"
            );
            assert!(
                status
                    .detail
                    .as_deref()
                    .is_some_and(|d| d.contains(expected_detail_fragment)),
                "unexpected detail for {post_cancel_mode}: {:?}",
                status.detail
            );

            // A subsequent status inspection (even after the CLI returns to a healthy version)
            // must not resurrect a stale Ready state while qualification is absent.
            write_mode("ready", "2");
            let reinspected = state
                .inspect_providers()
                .await
                .unwrap()
                .into_iter()
                .find(|s| s.provider == Provider::Claude)
                .unwrap();
            assert_ne!(
                reinspected.health_state,
                HealthState::Ready,
                "reconcile_status resurrected Ready after {post_cancel_mode}"
            );
            assert_eq!(
                state.request(make_chat(), None).await.unwrap_err().code,
                "incompatible"
            );
        }
    });
}
