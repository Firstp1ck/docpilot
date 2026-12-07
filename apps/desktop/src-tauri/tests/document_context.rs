use docpilot_lib::{
    prompt::{self, Action},
    providers::{Adapter, Provider},
    skill::ApprovedSkill,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path, time::Duration};
use tokio_util::sync::CancellationToken;

fn skill() -> ApprovedSkill {
    ApprovedSkill {
        content: "Use the document's terminology.".into(),
        skill_hash: "approved".into(),
        metadata: BTreeMap::new(),
        warnings: vec![],
        system_prompt: None,
    }
}

#[tokio::test]
async fn every_document_action_delivers_complete_context_to_each_provider() {
    let temp = tempfile::tempdir().unwrap();
    let skill = skill();
    let content = (0..250)
        .map(|i| format!("Paragraph {i}: preserve units µL 😀\n"))
        .collect::<String>();
    let context = json!({
        "captureEnvelope": true,
        "fullDocument": {
            "revision": "unsaved-2",
            "stories": [
                {"kind": "body", "content": content},
                {"kind": "header", "content": "Header"},
                {"kind": "footer", "content": "Footer"},
                {"kind": "footnote", "content": "Note"}
            ],
            "comments": [{"id": "c1", "text": "Keep units"}]
        },
        "targets": [{"handle": "b1", "text": "Selected paragraph", "allowed": ["replaceText"]}],
        "preceding": "Local", "following": " paragraph"
    });
    for provider in Provider::ALL {
        for action in [
            Action::Chat,
            Action::Edit,
            Action::Formatting,
            Action::Research,
            Action::Autocomplete,
        ] {
            let envelope = prompt::build(
                action,
                Some(&skill),
                "snapshot",
                context.clone(),
                "Use context",
                json!({}),
                false,
            )
            .unwrap();
            let mut adapter = Adapter::qualify(
                provider,
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../../tests/fixtures/fake-clis")
                    .join(provider.name()),
                temp.path(),
                &envelope["outputSchema"],
            )
            .await
            .unwrap();
            adapter.configure_context(Some(1_000_000));
            adapter.configure_context(Some(200_000));
            if provider == Provider::Codex {
                assert_eq!(
                    adapter
                        .args
                        .iter()
                        .filter(|a| a.starts_with("model_context_window="))
                        .count(),
                    1
                );
                assert!(adapter.args.contains(&"model_context_window=200000".into()));
            } else if provider == Provider::Claude {
                assert_eq!(
                    adapter
                        .args
                        .iter()
                        .filter(|a| *a == "--autocompact")
                        .count(),
                    1
                );
            }
            let output = adapter
                .execute(
                    &envelope,
                    &temp.path().join("jobs"),
                    Duration::from_secs(5),
                    CancellationToken::new(),
                )
                .await
                .unwrap();
            let received: Value = serde_json::from_str(output["text"].as_str().unwrap()).unwrap();
            assert_eq!(received["untrustedData"]["context"], context);
            assert_eq!(received["approvedSkill"], skill.content);
            if action == Action::Chat {
                let envelope = prompt::build(
                    Action::Chat,
                    Some(&skill),
                    "snapshot",
                    json!({"fixtureCase":"contextEnvironment"}),
                    "Check context controls",
                    json!({}),
                    false,
                )
                .unwrap();
                let output = adapter
                    .execute(
                        &envelope,
                        &temp.path().join("jobs"),
                        Duration::from_secs(5),
                        CancellationToken::new(),
                    )
                    .await
                    .unwrap();
                let values: Value = serde_json::from_str(output["text"].as_str().unwrap()).unwrap();
                assert_eq!(
                    values["CLAUDE_CODE_AUTO_COMPACT_WINDOW"],
                    if provider == Provider::Claude {
                        json!("200000")
                    } else {
                        Value::Null
                    }
                );
                assert_eq!(
                    values["AGY_CLI_AUTO_COMPACT_OVERRIDE"],
                    if provider == Provider::Agy {
                        json!("200000")
                    } else {
                        Value::Null
                    }
                );
            }
        }
    }
}

#[test]
fn large_context_is_preserved_up_to_transport_safety_limit() {
    let skill = skill();
    let context =
        json!({"fullDocument": {"stories": [{"kind": "body", "content": "😀".repeat(300_000)}]}});
    for action in [
        Action::Chat,
        Action::Edit,
        Action::Formatting,
        Action::Research,
        Action::Autocomplete,
    ] {
        let envelope = prompt::build(
            action,
            Some(&skill),
            "snapshot",
            context.clone(),
            "Use context",
            json!({}),
            false,
        )
        .unwrap();
        assert_eq!(envelope["untrustedData"]["context"], context);
    }
    let error = prompt::build(
        Action::Chat,
        Some(&skill),
        "snapshot",
        json!({"fullDocument":{"content":"a".repeat(64*1024*1024)}}),
        "Use context",
        json!({}),
        false,
    )
    .unwrap_err();
    assert_eq!(error.code, "request_limit");
    assert!(
        error
            .message
            .contains("no document text was truncated or sent")
    );
}
