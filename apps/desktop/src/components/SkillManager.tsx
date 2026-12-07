import { useState } from "react";
import { api } from "../api";
import { usePreferences } from "../preferences";
import { SkillReview, type SkillProps } from "./SkillWizard";
import { Feedback, SectionHeading, useTask } from "./shared";

const SYSTEM_PROMPT_LIMIT = 32 * 1024;

export function SkillManager(
  props: SkillProps & {
    onSetup: () => void;
    onSystemPrompt: (saved: string | null) => void;
  },
) {
  const { t } = usePreferences();
  const [content, setContent] = useState(props.skill.active?.content ?? "");
  const [systemPrompt, setSystemPrompt] = useState(
    props.skill.systemPrompt ?? "",
  );
  const task = useTask();
  return (
    <div className="page">
      <SectionHeading
        title={t("skillManager.title")}
        description={t("skillManager.description")}
      ></SectionHeading>
      <div className="skill-meta">
        <div>
          <strong>{t("skillManager.activeHash")}</strong>
          <code aria-label={t("skillManager.activeHashAria")}>
            {props.skill.active?.skillHash ?? t("skillManager.noApprovedSkill")}
          </code>
        </div>
        <button
          className="secondary"
          disabled={!props.skill.canRollback || task.busy}
          onClick={() => {
            if (
              content !== props.skill.active?.content &&
              !window.confirm(t("skillManager.rollbackConfirm"))
            )
              return;
            void task.run(async (_, valid) => {
              const approved = await api.call("rollback_skill");
              if (valid()) {
                setContent(approved.content);
                await props.onActivate(approved);
                task.setNotice(t("skillManager.rollbackNotice"));
              }
            });
          }}
        >
          {t("skillManager.rollback")}
        </button>
      </div>
      <Feedback error={task.error} notice={task.notice} />
      <div className="wizard-sheet">
        <SkillReview
          {...props}
          content={content}
          onContent={setContent}
          warnings={props.skill.active?.warnings}
          approveLabel={t("skillManager.saveActivate")}
          systemPrompt={systemPrompt}
          beforeScratch={
            <SystemPromptEditor
              value={systemPrompt}
              saved={props.skill.systemPrompt ?? ""}
              onChange={setSystemPrompt}
              onSaved={(saved) => {
                setSystemPrompt(saved ?? "");
                props.onSystemPrompt(saved);
              }}
            />
          }
          onRegenerate={() => {
            if (
              content !== props.skill.active?.content &&
              !window.confirm(t("skillManager.regenerateConfirm"))
            )
              return;
            props.onSetup();
          }}
        />
      </div>
    </div>
  );
}

function SystemPromptEditor(props: {
  value: string;
  saved: string;
  onChange: (value: string) => void;
  onSaved: (saved: string | null) => void;
}) {
  const { t } = usePreferences();
  const task = useTask();
  const bytes = new TextEncoder().encode(props.value.trim()).length;
  const tooLong = bytes > SYSTEM_PROMPT_LIMIT;
  const dirty = props.value.trim() !== props.saved;
  return (
    <section className="system-prompt" aria-labelledby="system-prompt-title">
      <div className="system-prompt-head">
        <h3 id="system-prompt-title">
          {t("systemPrompt.title")}{" "}
          <span className="muted">{t("systemPrompt.optional")}</span>
        </h3>
        <span
          className={tooLong ? "system-prompt-size over" : "system-prompt-size"}
        >
          {t("systemPrompt.size", { kb: (bytes / 1024).toFixed(1) })}
        </span>
      </div>
      <p className="muted">{t("systemPrompt.description")}</p>
      <textarea
        aria-label={t("systemPrompt.title")}
        aria-describedby={dirty ? "system-prompt-state" : undefined}
        placeholder={t("systemPrompt.placeholder")}
        value={props.value}
        disabled={task.busy}
        onChange={(e) => {
          task.setNotice("");
          props.onChange(e.target.value);
        }}
      />
      {tooLong ? (
        <p role="alert" className="feedback error" id="system-prompt-state">
          {t("systemPrompt.tooLong")}
        </p>
      ) : (
        dirty && (
          <p className="system-prompt-state muted" id="system-prompt-state">
            {t("systemPrompt.unsaved")}
          </p>
        )
      )}
      <Feedback error={task.error} notice={task.notice} />
      <div className="actions">
        <button
          className="secondary"
          disabled={!dirty || task.busy}
          onClick={() => {
            task.setNotice("");
            props.onChange(props.saved);
          }}
        >
          {t("systemPrompt.discard")}
        </button>
        <button
          disabled={!dirty || tooLong || task.busy}
          onClick={() =>
            void task.run(async (_, valid) => {
              const saved = await api.call("save_system_prompt", {
                text: props.value,
              });
              if (!valid()) return;
              props.onSaved(saved);
              task.setNotice(
                t(saved ? "systemPrompt.saved" : "systemPrompt.cleared"),
              );
            })
          }
        >
          {t("systemPrompt.save")}
        </button>
      </div>
    </section>
  );
}
