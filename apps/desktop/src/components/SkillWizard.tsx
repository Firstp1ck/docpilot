import { useEffect, useState, type ReactNode } from "react";
import {
  api,
  assertResponse,
  newRequest,
  providerNames,
  type AiProgress,
  type ApprovedSkill,
  type Provider,
  type ProviderStatus,
  type SkillState,
} from "../api";
import { sha256, skillLanguageOptions, starterSkill } from "../api/skill";
import {
  inferenceParams,
  usePreferences,
  type TranslationKey,
} from "../preferences";
import { IconArrowLeft, IconArrowRight, IconClose } from "./icons";
import { ProviderPanel, ProviderSelect } from "./ProviderPanel";
import {
  Feedback,
  ReferencePicker,
  SectionHeading,
  SkillEditor,
  useTask,
  type ReferenceState,
} from "./shared";

export interface SkillProps {
  provider: Provider;
  onProvider: (p: Provider) => void;
  skill: SkillState;
  onActivate: (value: ApprovedSkill) => Promise<void>;
  references: ReferenceState;
  onReferences: (state: ReferenceState) => void;
  statuses: ProviderStatus[];
}
export function SkillWizard(
  props: SkillProps & {
    onSkip: () => void;
    onStatus: (status: ProviderStatus) => void;
    checkingProviders?: Provider[];
  },
) {
  const { t, inference } = usePreferences();
  const [step, setStep] = useState(0),
    [language, setLanguage] = useState<string>(skillLanguageOptions[0]),
    [notes, setNotes] = useState("");
  const [content, setContent] = useState(""),
    [warnings, setWarnings] = useState<string[]>([]),
    [progress, setProgress] = useState<AiProgress[]>([]),
    [elapsed, setElapsed] = useState(0);
  const task = useTask([
    props.provider,
    props.references.root,
    props.references.consentedProvider,
  ]);
  useEffect(() => {
    if (!task.busy) return;
    setElapsed(0);
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [task.busy]);
  const formatElapsed = (seconds: number) =>
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const consent =
    !props.references.root ||
    props.references.consentedProvider === props.provider;
  const connected = props.statuses.some(
    (s) => s.provider === props.provider && s.healthState === "ready",
  );
  const steps = [
    t("wizard.step.connect"),
    t("wizard.step.references"),
    t("wizard.step.review"),
  ];
  const optionLabel = (option: (typeof skillLanguageOptions)[number]) => {
    const key: TranslationKey =
      option === "Match reference documents"
        ? "wizard.langOption.match"
        : (`wizard.langOption.${option}` as TranslationKey);
    return t(key);
  };
  function goToStep(next: number) {
    if (next === 2 && !content.trim()) {
      setContent(starterSkill(language, notes));
    }
    setStep(next);
  }
  return (
    <div className="page wizard">
      <SectionHeading
        title={t("wizard.title")}
        description={t("wizard.description")}
      >
        <button className="secondary" onClick={props.onSkip}>
          {t("wizard.openWithoutAi")}
        </button>
      </SectionHeading>
      <ol className="wizard-steps" aria-label={t("wizard.stepsAria")}>
        {steps.map((label, i) => (
          <li key={i}>
            <button
              type="button"
              className="wizard-step-button"
              aria-current={i === step ? "step" : undefined}
              disabled={task.busy}
              onClick={() => goToStep(i)}
            >
              <span>{i + 1}</span>
              {label}
            </button>
          </li>
        ))}
      </ol>
      <div className="wizard-sheet">
        {step === 0 && (
          <>
            <h2>{t("wizard.connectHeading")}</h2>
            <p>
              {t("wizard.connectBody1", {
                provider: providerNames[props.provider],
              })}
            </p>
            <p>{t("wizard.connectBody2")}</p>
            <ProviderPanel
              statuses={props.statuses}
              onStatus={props.onStatus}
              checkingProviders={props.checkingProviders}
              compact
            />
            <div className="wizard-footer">
              <p className="muted">{t("wizard.connectManualHint")}</p>
              <button
                type="button"
                className="icon-button-lg"
                aria-label={t("wizard.continueToRefs")}
                title={t("wizard.continueToRefs")}
                onClick={() => setStep(1)}
              >
                <IconArrowRight size={18} />
              </button>
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <h2>{t("wizard.refsHeading")}</h2>
            <p>{t("wizard.refsDesc")}</p>
            <div className="preferences">
              <ProviderSelect
                provider={props.provider}
                onChange={props.onProvider}
                disabled={task.busy}
              />
              <label>
                {t("wizard.docLanguage")}
                <select
                  aria-label={t("wizard.docLanguage")}
                  value={language}
                  disabled={task.busy}
                  onChange={(e) => setLanguage(e.target.value)}
                >
                  {skillLanguageOptions.map((option) => (
                    <option key={option} value={option}>
                      {optionLabel(option)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <ReferencePicker
              state={props.references}
              onChange={props.onReferences}
              provider={props.provider}
              disabled={task.busy}
            />
            <label className="notes-field">
              {t("wizard.extraNotes")}
              <textarea
                rows={2}
                value={notes}
                disabled={task.busy}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t("wizard.extraNotesPlaceholder")}
              />
            </label>
            <p className="muted">{t("wizard.generationNote")}</p>
            {!connected && (
              <p className="feedback warning">{t("wizard.warnNotConnected")}</p>
            )}
            {!consent && (
              <p className="feedback warning">{t("wizard.warnNoConsent")}</p>
            )}
            <Feedback error={task.error} />
            {task.busy && (
              <div
                className="generation-progress"
                role="status"
                aria-live="polite"
              >
                <div className="generation-progress-header">
                  <span className="progress-dot" aria-hidden="true" />
                  <strong>
                    {progress.at(-1)?.detail ??
                      t("wizard.startingProvider", {
                        provider: providerNames[props.provider],
                      })}
                  </strong>
                  <span className="muted generation-elapsed">
                    {formatElapsed(elapsed)}
                  </span>
                  <button
                    type="button"
                    className="secondary small icon-button"
                    aria-label={t("wizard.cancelGeneration")}
                    title={t("wizard.cancelGeneration")}
                    onClick={task.cancel}
                  >
                    <IconClose />
                  </button>
                </div>
                {progress.length > 0 && (
                  <ol className="generation-steps">
                    {progress.map((item, i) => {
                      const active = i === progress.length - 1;
                      return (
                        <li
                          key={`${i}-${item.stage}`}
                          className={active ? "active" : "done"}
                        >
                          <span aria-hidden="true">{active ? "•" : "✓"}</span>
                          <span>{item.detail}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            )}
            <div className="wizard-footer">
              <button
                type="button"
                className="secondary icon-button-lg"
                aria-label={t("wizard.back")}
                title={t("wizard.back")}
                onClick={() => setStep(0)}
                disabled={task.busy}
              >
                <IconArrowLeft size={18} />
              </button>
              <div className="actions">
                <button
                  className="secondary"
                  disabled={task.busy}
                  onClick={() => {
                    setContent(starterSkill(language, notes));
                    setWarnings([]);
                    setStep(2);
                  }}
                >
                  {t("wizard.writeManually")}
                </button>
                <button
                  disabled={task.busy || !connected || !consent}
                  onClick={() =>
                    void task.run(async (id, valid) => {
                      setProgress([
                        {
                          stage: "starting",
                          detail: t("wizard.startingProvider", {
                            provider: providerNames[props.provider],
                          }),
                        },
                      ]);
                      const trimmedNotes = notes.trim();
                      const request = {
                        ...newRequest(
                          props.provider,
                          "skill_draft",
                          "Create generalized reusable company writing and formatting rules inferred from the reference documents (tone, audience, document structure and formatting). Include valid YAML front matter (name: writing-formatting, schema_version: 1, description, language, audience) and at least twelve distinct generalized examples.",
                        ),
                        ...inferenceParams(inference[props.provider].ai),
                        requestId: id,
                        context: {
                          language,
                          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
                        },
                      };
                      const response = await api.generateSkillDraft(
                        request,
                        (event) => {
                          if (!valid()) return;
                          setProgress((old) => {
                            const last = old.at(-1);
                            if (
                              last &&
                              last.stage === event.stage &&
                              last.detail === event.detail
                            )
                              return old;
                            return [...old, event];
                          });
                        },
                      );
                      assertResponse(
                        response,
                        request,
                        props.skill.active?.skillHash ?? null,
                      );
                      const output = response.output as { content: string };
                      if (typeof output.content !== "string")
                        throw new Error(t("wizard.noDraftError"));
                      if (valid()) {
                        setContent(output.content);
                        setWarnings(response.warnings);
                        setStep(2);
                      }
                    })
                  }
                >
                  {task.busy
                    ? t("wizard.generating")
                    : t("wizard.generateDraft")}
                </button>
              </div>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <h2>{t("wizard.reviewHeading")}</h2>
            <p>{t("wizard.reviewDesc")}</p>
            <SkillReview
              {...props}
              content={content}
              onContent={setContent}
              warnings={warnings}
              onRegenerate={() => setStep(1)}
              approveLabel={t("wizard.approveActivate")}
            />
            <div className="wizard-footer">
              <button
                type="button"
                className="secondary icon-button-lg"
                aria-label={t("wizard.backToRefs")}
                title={t("wizard.backToRefs")}
                onClick={() => setStep(1)}
              >
                <IconArrowLeft size={18} />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
export function SkillReview(
  props: SkillProps & {
    content: string;
    onContent: (value: string) => void;
    warnings?: string[];
    onRegenerate: () => void;
    approveLabel: string;
    /** Unsaved system prompt to test with; omitted, the saved prompt is used. */
    systemPrompt?: string;
    /** Rendered between the skill editor and the scratch test. */
    beforeScratch?: ReactNode;
  },
) {
  const { t, inference } = usePreferences();
  const [scratch, setScratch] = useState(() => t("wizard.scratchDefault")),
    [result, setResult] = useState("");
  const task = useTask([
    props.provider,
    props.references.root,
    props.references.consentedProvider,
    props.content,
    props.systemPrompt,
  ]);
  useEffect(() => setResult(""), [props.systemPrompt]);
  const [validation, setValidation] = useState<{
    content: string;
    warnings: string[];
    error: string;
  }>();
  const [operation, setOperation] = useState<"scratch" | "activate">();
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        void api
          .call("validate_skill_draft", { content: props.content })
          .then((result) => {
            if (live)
              setValidation({
                content: props.content,
                warnings: result.warnings,
                error: "",
              });
          })
          .catch((error) => {
            if (live)
              setValidation({
                content: props.content,
                warnings: [],
                error: String(error.message ?? error),
              });
          }),
      250,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [props.content, props.references.report?.revision]);
  const validated = validation?.content === props.content;

  const consent =
    !props.references.root ||
    props.references.consentedProvider === props.provider;
  const ready = props.statuses.some(
    (s) => s.provider === props.provider && s.healthState === "ready",
  );
  return (
    <>
      <SkillEditor
        content={props.content}
        onChange={(value) => {
          task.cancel();
          setResult("");
          props.onContent(value);
        }}
        warnings={[
          ...(props.warnings ?? []),
          ...(validated ? validation.warnings : []),
        ]}
        disabled={task.busy}
      />
      {validated && validation.error && (
        <div role="alert" className="feedback error">
          {validation.error}
        </div>
      )}
      {props.beforeScratch}
      <details className="scratch" open>
        <summary>{t("wizard.scratchTitle")}</summary>
        <p className="muted">{t("wizard.scratchDesc")}</p>
        <label>
          {t("wizard.scratchLabel")}
          <textarea
            value={scratch}
            onChange={(e) => setScratch(e.target.value)}
            disabled={task.busy}
          />
        </label>
        <button
          className="secondary"
          disabled={
            task.busy ||
            !ready ||
            !consent ||
            !scratch.trim() ||
            !validated ||
            !!validation?.error
          }
          onClick={() =>
            void task.run(async (id, valid) => {
              setOperation("scratch");
              const request = {
                ...newRequest(props.provider, "scratch", scratch),
                ...inferenceParams(inference[props.provider].ai),
                requestId: id,
              };
              const response = await api.call("test_skill_scratch", {
                content: props.content,
                systemPrompt: props.systemPrompt,
                request,
              });
              assertResponse(
                response,
                request,
                await sha256(
                  new TextEncoder().encode(
                    props.content.replace(/\r\n/g, "\n"),
                  ),
                ),
              );
              if (valid())
                setResult(String((response.output as { text: string }).text));
            })
          }
        >
          {t("wizard.scratchTitle")}
        </button>
        {result && <blockquote role="status">{result}</blockquote>}
        {!consent && (
          <p className="feedback warning">{t("wizard.scratchNoConsent")}</p>
        )}
      </details>
      <Feedback error={task.error} notice={task.notice} />
      <div className="actions approval">
        <p className="muted">{t("wizard.approvalNote")}</p>
        <button
          className="secondary"
          disabled={task.busy}
          onClick={props.onRegenerate}
        >
          {t("wizard.regenerate")}
        </button>
        <button
          disabled={
            task.busy ||
            !props.content.trim() ||
            !validated ||
            !!validation?.error
          }
          onClick={() =>
            void task.run(async (_, valid) => {
              setOperation("activate");
              const approved = await api.call("save_and_activate_skill", {
                content: props.content,
                approved: true,
              });
              await props.onActivate(approved);
              if (valid()) task.setNotice(t("wizard.activatedNotice"));
            })
          }
        >
          {task.busy ? t("wizard.working") : props.approveLabel}
        </button>
      </div>
      {task.busy && operation === "scratch" && (
        <button className="secondary small" onClick={task.cancel}>
          {t("wizard.cancelRequest")}
        </button>
      )}
    </>
  );
}
