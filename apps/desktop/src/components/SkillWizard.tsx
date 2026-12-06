import { useEffect, useState } from "react";
import {
  api,
  assertResponse,
  newRequest,
  providerNames,
  type ApprovedSkill,
  type Provider,
  type ProviderStatus,
  type SkillState,
} from "../api";
import { sha256, starterSkill } from "../api/skill";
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
  const [step, setStep] = useState(0),
    [language, setLanguage] = useState("English"),
    [audience, setAudience] = useState("Company colleagues"),
    [tone, setTone] = useState("Clear and professional"),
    [types, setTypes] = useState("Memos, procedures and reports");
  const [content, setContent] = useState(""),
    [warnings, setWarnings] = useState<string[]>([]);
  const task = useTask([
    props.provider,
    props.references.root,
    props.references.consentedProvider,
  ]);
  const consent =
    !props.references.root ||
    props.references.consentedProvider === props.provider;
  const connected = props.statuses.some(
    (s) => s.provider === props.provider && s.healthState === "ready",
  );
  const steps = [
    "Connect AI",
    "Reference folder",
    "Your preferences",
    "Review & approve",
  ];
  function goToStep(next: number) {
    if (next === 3 && !content.trim()) {
      setContent(starterSkill(language, audience, tone, types));
    }
    setStep(next);
  }
  return (
    <div className="page wizard">
      <SectionHeading
        title="Create your writing and formatting skill"
        description="Give DocPilot reusable guidance for your company's documents. You review every rule before AI uses it."
      >
        <button className="secondary" onClick={props.onSkip}>
          Open a document without AI
        </button>
      </SectionHeading>
      <ol className="wizard-steps" aria-label="Skill setup steps">
        {steps.map((label, i) => (
          <li key={label}>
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
            <h2>Connect an AI tool</h2>
            <p>
              After approval, automatic suggestions send up to 1,500 preceding
              and 300 following characters and your writing skill to{" "}
              {providerNames[props.provider]} when you pause typing. Manual
              continuation uses the same context. Review the named provider and
              reference sharing in Settings.
            </p>
            <p>
              Use an existing account. Signing in and testing a connection are
              separate steps.
            </p>
            <ProviderPanel
              statuses={props.statuses}
              onStatus={props.onStatus}
              checkingProviders={props.checkingProviders}
              compact
            />
            <div className="wizard-footer">
              <p className="muted">
                Prefer to write your own rules? You can continue without a
                connection.
              </p>
              <button onClick={() => setStep(1)}>Continue to references</button>
            </div>
          </>
        )}
        {step === 1 && (
          <>
            <h2>Choose reference samples</h2>
            <p>
              Use a small folder of representative documents. Empty folders and
              no references are both supported.
            </p>
            <ProviderSelect
              provider={props.provider}
              onChange={props.onProvider}
            />
            <ReferencePicker
              state={props.references}
              onChange={props.onReferences}
              provider={props.provider}
            />
            <div className="wizard-footer">
              <button className="secondary" onClick={() => setStep(0)}>
                Back
              </button>
              <button onClick={() => setStep(2)}>
                Continue to preferences
              </button>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <h2>Describe your writing style</h2>
            <div className="preferences">
              <label>
                Language
                <input
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                />
              </label>
              <label>
                Audience
                <input
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                />
              </label>
              <label>
                Tone
                <input value={tone} onChange={(e) => setTone(e.target.value)} />
              </label>
              <label>
                Document types
                <input
                  value={types}
                  onChange={(e) => setTypes(e.target.value)}
                />
              </label>
            </div>
            <ProviderSelect
              provider={props.provider}
              onChange={props.onProvider}
            />
            <p className="muted">
              Generation sends your preferences and any consented reference
              excerpts to the selected provider. The draft includes at least 12
              generalized examples.
            </p>
            {!connected && (
              <p className="feedback warning">
                Test your selected AI connection first, or write the skill
                manually.
              </p>
            )}
            {!consent && (
              <p className="feedback warning">
                Return to Reference folder and approve sharing with the selected
                provider before using AI.
              </p>
            )}
            <Feedback error={task.error} />
            <div className="wizard-footer">
              <button
                className="secondary"
                onClick={() => setStep(1)}
                disabled={task.busy}
              >
                Back
              </button>
              <div className="actions">
                <button
                  className="secondary"
                  disabled={task.busy}
                  onClick={() => {
                    setContent(starterSkill(language, audience, tone, types));
                    setWarnings([]);
                    setStep(3);
                  }}
                >
                  Write Manually
                </button>
                <button
                  disabled={
                    task.busy ||
                    !connected ||
                    !consent ||
                    !language.trim() ||
                    !audience.trim()
                  }
                  onClick={() =>
                    void task.run(async (id, valid) => {
                      const request = {
                        ...newRequest(
                          props.provider,
                          "skill_draft",
                          "Create generalized reusable company writing rules. Include at least twelve distinct generalized examples.",
                        ),
                        requestId: id,
                        context: {
                          language,
                          audience,
                          tone,
                          documentTypes: types,
                        },
                      };
                      const response = await api.call("generate_skill_draft", {
                        request,
                      });
                      assertResponse(
                        response,
                        request,
                        props.skill.active?.skillHash ?? null,
                      );
                      const output = response.output as { content: string };
                      if (typeof output.content !== "string")
                        throw new Error(
                          "The provider did not return a skill draft.",
                        );
                      if (valid()) {
                        setContent(output.content);
                        setWarnings(response.warnings);
                        setStep(3);
                      }
                    })
                  }
                >
                  {task.busy ? "Generating…" : "Generate Skill Draft"}
                </button>
              </div>
            </div>
            {task.busy && (
              <button className="secondary" onClick={task.cancel}>
                Cancel generation
              </button>
            )}
          </>
        )}
        {step === 3 && (
          <>
            <h2>Review and approve your skill</h2>
            <p>
              Remove names, identifiers and copied passages. Your approved skill
              is included in every writing request.
            </p>
            <SkillReview
              {...props}
              content={content}
              onContent={setContent}
              warnings={warnings}
              onRegenerate={() => setStep(2)}
              approveLabel="Approve & Activate Skill"
            />
            <div className="wizard-footer">
              <button className="secondary" onClick={() => setStep(2)}>
                Back to preferences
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
  },
) {
  const [scratch, setScratch] = useState(
      "The result was checked by the reviewer before release.",
    ),
    [result, setResult] = useState("");
  const task = useTask([
    props.provider,
    props.references.root,
    props.references.consentedProvider,
    props.content,
  ]);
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
      <details className="scratch" open>
        <summary>Test on a scratch paragraph</summary>
        <p className="muted">
          This sends the draft skill and this paragraph to your selected
          provider. It never changes your document.
        </p>
        <label>
          Scratch paragraph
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
                requestId: id,
              };
              const response = await api.call("test_skill_scratch", {
                content: props.content,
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
          Test on a scratch paragraph
        </button>
        {result && <blockquote role="status">{result}</blockquote>}
        {!consent && (
          <p className="feedback warning">
            Approve reference sharing with this provider before testing.
          </p>
        )}
      </details>
      <Feedback error={task.error} notice={task.notice} />
      <div className="actions approval">
        <p className="muted">
          Activating confirms that you reviewed and approve these rules.
        </p>
        <button
          className="secondary"
          disabled={task.busy}
          onClick={props.onRegenerate}
        >
          Regenerate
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
              if (valid()) task.setNotice("Writing skill activated.");
            })
          }
        >
          {task.busy ? "Working…" : props.approveLabel}
        </button>
      </div>
      {task.busy && operation === "scratch" && (
        <button className="secondary small" onClick={task.cancel}>
          Cancel request
        </button>
      )}
    </>
  );
}
