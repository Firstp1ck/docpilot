import { useEffect, useState } from "react";
import { api } from "../api";
import { SkillReview, type SkillProps } from "./SkillWizard";
import { ProviderSelect } from "./ProviderPanel";
import { Feedback, ReferencePicker, SectionHeading, useTask } from "./shared";
export function SkillManager(props: SkillProps & { onSetup: () => void }) {
  const [content, setContent] = useState(props.skill.active?.content ?? "");
  const [referencesOpen, setReferencesOpen] = useState(false);
  useEffect(() => {
    if (props.references.root && props.references.consentedProvider !== props.provider) setReferencesOpen(true);
  }, [props.references.root, props.references.consentedProvider, props.provider]);
  const task = useTask();
  return (
    <div className="page">
      <SectionHeading
        title="Writing skill"
        description="One approved set of writing and formatting rules, used for every AI action."
      >
        <ProviderSelect provider={props.provider} onChange={props.onProvider} />
      </SectionHeading>
      <div className="skill-meta">
        <div>
          <strong>Active SHA-256</strong>
          <code aria-label="Active skill hash">
            {props.skill.active?.skillHash ?? "No approved skill"}
          </code>
        </div>
        <button
          className="secondary"
          disabled={!props.skill.canRollback || task.busy}
          onClick={() => {
            if (
              content !== props.skill.active?.content &&
              !window.confirm(
                "Discard the unsaved skill edits and restore the previous approved version?",
              )
            )
              return;
            void task.run(async (_, valid) => {
              const approved = await api.call("rollback_skill");
              if (valid()) {
                setContent(approved.content);
                await props.onActivate(approved);
                task.setNotice("Previous approved skill restored.");
              }
            });
          }}
        >
          Rollback to previous approved version
        </button>
      </div>
      <Feedback error={task.error} notice={task.notice} />
      <div className="wizard-sheet">
        <SkillReview
          {...props}
          content={content}
          onContent={setContent}
          warnings={props.skill.active?.warnings}
          approveLabel="Save & Activate"
          onRegenerate={() => {
            if (
              content !== props.skill.active?.content &&
              !window.confirm(
                "Discard unsaved skill edits and start a new skill draft?",
              )
            )
              return;
            props.onSetup();
          }}
        />
      </div>
      <details
        className="reference-settings"
        open={referencesOpen}
        onToggle={(e) => setReferencesOpen(e.currentTarget.open)}
      >
        <summary>Reference folder & sharing</summary>
        <ReferencePicker
          state={props.references}
          onChange={props.onReferences}
          provider={props.provider}
        />
        <button className="secondary" onClick={props.onSetup}>
          Regenerate from Reference Folder
        </button>
      </details>
    </div>
  );
}
