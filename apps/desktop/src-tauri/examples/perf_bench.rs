use docpilot_lib::{
    agent_session::{AppliedEdit, Decision, Entry, HistoryBlock, Outcome, Transcript, tokens},
    documents::{Documents, package::validate_docx_package},
    prompt::{self, Action},
    providers::Provider,
    state::AppState,
};
use serde_json::{Value, json};
use std::{path::PathBuf, time::Instant};

fn summarize(mut samples: Vec<f64>) -> (f64, f64, f64) {
    samples.sort_by(|a, b| a.total_cmp(b));
    let mid = samples.len() / 2;
    let median = if samples.len() % 2 == 1 {
        samples[mid]
    } else {
        (samples[mid - 1] + samples[mid]) / 2.0
    };
    let p90_idx = (((samples.len() as f64) * 0.9).ceil() as usize).saturating_sub(1);
    let p90 = samples[p90_idx.min(samples.len() - 1)];
    let min = samples[0];
    (median, p90, min)
}

fn build_large_doc_context() -> Value {
    let mut body = String::with_capacity(280_000);
    for s in 1..=110 {
        body.push_str(&format!(
            "# Section {s}: Operational Control Procedure {s:03}\n\n"
        ));
        for p in 1..=5 {
            body.push_str(&format!(
                "Procedure {s:03}.{p}: Operators must document all preparation steps, reagent lot \
                 identifiers, balance verification readings, and environmental temperature observations \
                 in the controlled laboratory notebook prior to initiating run sequence {}.\n\n",
                s * 10 + p
            ));
        }
    }
    let targets: Vec<Value> = (0..128)
        .map(|i| {
            json!({
                "handle": format!("b{i}"),
                "text": format!("Procedure paragraph {i} text for analytical verification."),
                "style": if i % 10 == 0 { "Heading1" } else { "Normal" },
                "allowed": ["replaceText", "setParagraphStyle", "setList", "insertParagraphAfter", "replaceWithTable"]
            })
        })
        .collect();
    json!({
        "fullDocument": {
            "revision": "rev-110p-1",
            "stories": [
                { "kind": "body", "content": body },
                { "kind": "header", "id": "rheader", "content": "DocPilot Performance Benchmark Manual" },
                { "kind": "footer", "id": "rfooter", "content": "Confidential Synthetic Fixture" }
            ],
            "comments": (0..15).map(|i| json!({ "id": format!("c{i}"), "text": format!("Reviewer note {i}") })).collect::<Vec<_>>()
        },
        "selectedText": "Check the value before releasing any analytical batch report.",
        "scope": "Document (bounded)",
        "targets": targets,
        "styles": ["Normal", "Heading1"],
        "coverage": { "covered": 128, "total": 1000 }
    })
}

fn build_large_transcript(doc_id: &str) -> Transcript {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("seed.json");
    let mut t = Transcript::load(&path, doc_id).expect("new transcript");
    for i in 1..=36 {
        let req_id = format!("req-chat-{i}");
        let answer = format!(
            "### Section {i} Review\n\nDetailed review of procedure {i} covering calibration, \
             traceability, deviation escalation, and audit trail archiving. {}",
            "Analytical control requirement verified. ".repeat(35)
        );
        t.append_turn(Entry::Turn {
            id: req_id,
            provider: Provider::Claude,
            model: Some("sonnet".into()),
            inference: None,
            action: Action::Chat,
            instruction: format!("Summarize compliance controls for Section {i}."),
            revision: Some("rev-110p-1".into()),
            response: json!({ "v": 1, "snapshot": format!("s-{i}"), "text": answer, "sources": [] }),
            sources: json!([]),
        })
        .expect("append chat turn");
    }
    // Add 10 edit turns + accepted decisions with realistic undo block snapshots
    for i in 1..=10 {
        let req_id = format!("req-edit-{i}");
        t.append_turn(Entry::Turn {
            id: req_id.clone(),
            provider: Provider::Claude,
            model: Some("sonnet".into()),
            inference: None,
            action: Action::Edit,
            instruction: format!("Tighten phrasing in paragraph {i}."),
            revision: Some("rev-110p-1".into()),
            response: json!({
                "v": 1,
                "snapshot": format!("se-{i}"),
                "sources": [],
                "ops": [{ "op": "replaceText", "target": format!("b{i}"), "text": "Tightened phrasing." }]
            }),
            sources: json!([]),
        })
        .expect("append edit turn");
        let node = json!({
            "kind": "paragraph",
            "id": format!("node-{i}"),
            "inlines": (0..20).map(|r| json!({ "kind": "run", "text": format!("Segment {i}.{r} ") })).collect::<Vec<_>>()
        });
        t.decide(Decision {
            event_id: format!("ev-edit-{i}"),
            request_id: req_id,
            outcome: Outcome::Accepted,
            targets: vec![format!("b{i}")],
            edits: vec![AppliedEdit {
                reviews: vec![],
                id: format!("ed-{i}"),
                target: format!("b{i}"),
                created_at: 1_760_000_000_000,
                operations: vec!["replaceText".into()],
                before: Some(HistoryBlock {
                    revisions: vec![],
                    node_id: format!("node-{i}"),
                    node_type: "paragraph".into(),
                    text: "Before text.".into(),
                    node: node.clone(),
                }),
                after: vec![HistoryBlock {
                    revisions: vec![],
                    node_id: format!("node-{i}"),
                    node_type: "paragraph".into(),
                    text: "Tightened phrasing.".into(),
                    node,
                }],
                continuation: None,
            }],
            undone_edit_ids: vec![],
            redone_edit_ids: vec![],
            remaps: vec![],
            anchors: vec![],
        })
        .expect("record decision");
    }
    t
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let docx_path = args
        .get(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("docpilot-perf/large-100p.docx"));
    let iterations: usize = args
        .get(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(15);

    let skill_text = "---\nname: writing-formatting\ndescription: Bench\nschema_version: 1\nlanguage: English\naudience: Engineers\n---\n\n\
        ## Voice and terminology\nClear.\n\n## Structure and headings\nHierarchical.\n\n\
        ## Formatting, lists and tables\nTables.\n\n## Generalized examples\n"
        .to_string()
        + &(1..=12)
            .map(|i| format!("### Example {i}\nRule {i}.\n"))
            .collect::<String>();
    let skill = docpilot_lib::skill::validate(&skill_text, &[]).expect("valid skill");

    let tmp = tempfile::tempdir().expect("tempdir");
    let docx_bytes = std::fs::read(&docx_path).expect("read large-100p.docx");

    // 1. validate_docx_package (cold open validation)
    let mut validate_ms = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let t0 = Instant::now();
        let _ = validate_docx_package(&docx_bytes, None).expect("validate docx");
        validate_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }

    // 2. AppState setup + transcript save/load/context/build/validate_output/context_status
    let state = AppState::new(tmp.path().to_path_buf()).expect("AppState");
    state
        .skills
        .lock()
        .unwrap()
        .activate(&skill_text, &[])
        .expect("activate skill");
    let opened = state.documents.lock().unwrap().open(&docx_path).expect("open doc");
    let doc_id = opened.session.id.clone();
    let transcript_path = opened
        .session
        .working_copy_path
        .with_file_name("agent-session.json");
    let transcript = build_large_transcript(&doc_id);
    transcript.save(&transcript_path).expect("save seed transcript");

    let base_context = build_large_doc_context();
    let evidence = json!({ "brokerEnabled": false, "round": 0, "remainingRounds": 0, "excerpts": [] });

    let mut load_transcript_ms = Vec::with_capacity(iterations);
    let mut transcript_context_ms = Vec::with_capacity(iterations);
    let mut prompt_build_ms = Vec::with_capacity(iterations);
    let mut tokens_envelope_ms = Vec::with_capacity(iterations);
    let mut context_status_ms = Vec::with_capacity(iterations);
    let mut validate_edit_out_ms = Vec::with_capacity(iterations);
    let mut validate_answer_out_ms = Vec::with_capacity(iterations);
    let mut save_transcript_ms = Vec::with_capacity(iterations);

    let sample_edit_out = json!({
        "v": 1,
        "snapshot": "snap-1",
        "sources": [],
        "ops": [
            { "op": "replaceText", "target": "b1", "text": "Tightened paragraph text." },
            { "op": "setParagraphStyle", "target": "b2", "style": "Heading1" }
        ]
    });
    let sample_answer_out = json!({
        "v": 1,
        "snapshot": "snap-1",
        "text": "Release approval requires review by the quality lead.",
        "sources": []
    });

    for _ in 0..iterations {
        let t0 = Instant::now();
        let loaded = Transcript::load(&transcript_path, &doc_id).expect("load");
        load_transcript_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t0 = Instant::now();
        let agent_ctx = loaded.context();
        transcript_context_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let mut ctx = base_context.clone();
        ctx["agentSession"] = agent_ctx;

        let t0 = Instant::now();
        let env = prompt::build(
            Action::Edit,
            Some(&skill),
            "snap-1",
            ctx,
            "Tighten phrasing in paragraph 1.",
            evidence.clone(),
            false,
        )
        .expect("build");
        prompt_build_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t0 = Instant::now();
        let _tok = tokens(&env).expect("tokens");
        tokens_envelope_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t0 = Instant::now();
        let _ = state
            .context_status(&doc_id, Provider::Claude, Some("sonnet"), base_context.clone())
            .expect("context_status");
        context_status_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t0 = Instant::now();
        prompt::validate_output("edit-proposal", &sample_edit_out).expect("validate edit");
        validate_edit_out_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t0 = Instant::now();
        prompt::validate_output("answer", &sample_answer_out).expect("validate answer");
        validate_answer_out_ms.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t0 = Instant::now();
        loaded.save(&transcript_path).expect("save");
        save_transcript_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }

    // Simulate a full local Rust pre+post pipeline pass (equivalent to request_with_progress local work without CLI):
    // Pre: load transcript + context + build + compact_session load+build+tokens + work loop build+tokens
    // Post: validate_output + load transcript + append/save + context_status
    let mut docs_reopen_ms = Vec::with_capacity(iterations);
    let docs = Documents::load(tmp.path().join("sessions")).expect("Documents::load");
    for _ in 0..iterations {
        let t0 = Instant::now();
        let _ = docs.resume(&doc_id).expect("resume");
        docs_reopen_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
    }

    let rows: [(&str, Vec<f64>); 10] = [
        ("validate_docx_package_110p", validate_ms),
        ("documents_resume_110p", docs_reopen_ms),
        ("transcript_load_46_entries", load_transcript_ms),
        ("transcript_context_46_entries", transcript_context_ms),
        ("prompt_build_110p_edit", prompt_build_ms),
        ("tokens_envelope_110p", tokens_envelope_ms),
        ("context_status_110p", context_status_ms),
        ("validate_output_edit_proposal", validate_edit_out_ms),
        ("validate_output_answer", validate_answer_out_ms),
        ("transcript_save_46_entries", save_transcript_ms),
    ];

    println!("=== DocPilot Rust Backend Perf (n={iterations}) ===");
    for (name, samples) in rows {
        let (med, p90, min) = summarize(samples);
        println!("{name:<32} median={med:8.3} ms   p90={p90:8.3} ms   min={min:8.3} ms");
    }
}
