import { useState } from "react";
import { api } from "../api";
import { usePreferences } from "../preferences";
import { SkillReview, type SkillProps } from "./SkillWizard";
import { Feedback, SectionHeading, useTask } from "./shared";
export function SkillManager(props: SkillProps & { onSetup: () => void }) {
  const { t } = usePreferences();
  const [content, setContent] = useState(props.skill.active?.content ?? "");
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
