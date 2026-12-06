import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SuperDocEditor, type SuperDocRef } from "@superdoc/react";
import "superdoc/style.css";
import {
  coalesceCards,
  validate,
  validateProposal,
  type Answer,
  type Completion,
  type EditOp,
  type EditProposal,
} from "../../../../protocol/src/index";
import {
  api,
  assertResponse,
  filename,
  message,
  newRequest,
  type Chunk,
  type OpenedDocument,
  type Provider,
  type Session,
  type SkillState,
} from "../api";
import { EditorCore, type EditorSnapshot } from "../editor/EditorCore";
import {
  AutocompleteController,
  type Suggestion,
} from "../editor/AutocompleteController";
import { docxFile, exportDocx } from "../editor/SuperDocHost";
import { ProviderSelect } from "./ProviderPanel";
import { RecoveryBanner } from "./RecoveryBanner";
import { CopyButton, Feedback, useTask, type ReferenceState } from "./shared";
interface Review {
  snapshot: EditorSnapshot;
  proposal: EditProposal;
  sources: Chunk[];
}
const editorUI = {
  toolbar: {
    responsiveTo: "container" as const,
    overflow: "menu" as const,
    excludeItems: ["ai"],
  },
  comments: { layout: "auto" as const, responsive: { breakpoint: 1200 } },
};
const editorZoom = {
  mode: "fit-width" as const,
  fitWidth: { min: 40, max: 100, padding: 24 },
};
const reviewer = {
  name: "DocPilot Reviewer",
  email: "reviewer@example.invalid",
};

export function EditorWorkspace({
  skill,
  provider,
  onProvider,
  onSetup,
  references,
  visible,
}: {
  skill: SkillState;
  provider: Provider;
  onProvider: (p: Provider) => void;
  onSetup: () => void;
  references: ReferenceState;
  visible: boolean;
}) {
  const [opened, setOpened] = useState<OpenedDocument>(),
    [sessions, setSessions] = useState<Session[]>([]),
    [loadKey, setLoadKey] = useState(0),
    [ready, setReady] = useState(false);
  const [modified, setModified] = useState(false),
    [diskStatus, setDiskStatus] = useState(""),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false),
    [changing, setChanging] = useState(false);
  const [suggestion, setSuggestion] = useState<Suggestion>(),
    [completionNotice, setCompletionNotice] = useState("");
  const [mode, setMode] = useState<"edit" | "formatting" | "research" | "chat">(
      "edit",
    ),
    [prompt, setPrompt] = useState(""),
    [tracked, setTracked] = useState(true),
    [review, setReview] = useState<Review>(),
    [answer, setAnswer] = useState<{ text: string; sources: Chunk[] }>(),
    [coverage, setCoverage] = useState<{ covered: number; total: number }>();
  const [undoRevision, setUndoRevision] = useState<string>();
  const editor = useRef<SuperDocRef>(null),
    core = useRef<EditorCore | undefined>(undefined),
    completion = useRef<AutocompleteController | undefined>(undefined);
  const unsavedRef = useRef(false),
    modifiedRef = useRef(false),
    mutating = useRef(false),
    readyRef = useRef(false),
    switchEpoch = useRef(0),
    savingRef = useRef(false);
  const skillHash = skill.active?.skillHash ?? "";
  const identity = useRef({ provider, skillHash, docId: opened?.session.id });
  identity.current = { provider, skillHash, docId: opened?.session.id };
  const consent = !references.root || references.consentedProvider === provider;
  const consentRef = useRef(consent);
  consentRef.current = consent;
  const file = useMemo(
    () =>
      opened
        ? docxFile(
            new Uint8Array(opened.bytes),
            filename(opened.session.originalPath),
          )
        : undefined,
    [loadKey],
  );
  const task = useTask([
    provider,
    skillHash,
    opened?.session.id,
    references.root,
    references.consentedProvider,
  ]);
  useEffect(() => {
    let live = true;
    api
      .call("list_sessions")
      .then((value) => {
        if (live) setSessions(value);
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, []);
  useLayoutEffect(() => {
    switchEpoch.current++;
    setReview(undefined);
    setAnswer(undefined);
    setCoverage(undefined);
    setSuggestion(undefined);
    setUndoRevision(undefined);
    setCompletionNotice("");
    completion.current?.dispose();
    completion.current = undefined;
    core.current?.setSkillHash(skillHash);
    if (readyRef.current) connectCompletion();
    return () => {
      completion.current?.dispose();
    };
  }, [
    provider,
    skillHash,
    opened?.session.id,
    references.root,
    references.consentedProvider,
  ]);
  useEffect(() => {
    if (!visible) {
      switchEpoch.current++;
      task.cancel();
      completion.current?.invalidate();
      setReview(undefined);
      setAnswer(undefined);
    }
  }, [visible]);
  useEffect(() => {
    const clear = () => completion.current?.invalidate(),
      position = () => completion.current?.reposition();
    window.addEventListener("blur", clear);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (unsavedRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("beforeunload", beforeUnload);
      completion.current?.dispose();
    };
  }, []);
  function connectCompletion() {
    completion.current?.dispose();
    completion.current = undefined;
    const instance = editor.current?.getInstance();
    const sessionId = identity.current.docId;
    if (!instance || !sessionId || !skillHash || !consentRef.current) return;
    const epoch = switchEpoch.current;
    completion.current = new AutocompleteController(
      instance,
      sessionId,
      skillHash,
      async (context, signal, manual) => {
        if (!consentRef.current || epoch !== switchEpoch.current)
          throw new Error("AI context changed.");
        const request = {
          ...newRequest(
            provider,
            "autocomplete",
            "Continue at the caret with a short plain-text suffix.",
          ),
          docId: sessionId,
          snapshot: crypto.randomUUID(),
          manual,
          blockId: context.blockId,
          offset: context.offset,
          context: {
            preceding: context.preceding,
            following: context.following,
          },
        };
        const cancel = () => {
          void api
            .call("cancel_request", { requestId: request.requestId })
            .catch((e) => setCompletionNotice(message(e)));
        };
        if (signal.aborted) throw new Error("Completion cancelled");
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const response = await api.call("request_completion", { request });
          if (signal.aborted || epoch !== switchEpoch.current)
            throw new Error("Completion cancelled");
          assertResponse(response, request, skillHash);
          validate("completion", response.output);
          return (response.output as Completion).suffix;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      },
      setSuggestion,
      `${provider}:default`,
      setCompletionNotice,
    );
  }
  function load(next: OpenedDocument) {
    switchEpoch.current++;
    completion.current?.dispose();
    task.cancel();
    core.current = undefined;
    readyRef.current = false;
    modifiedRef.current = false;
    unsavedRef.current = false;
    setReady(false);
    setModified(false);
    setReview(undefined);
    setAnswer(undefined);
    setSuggestion(undefined);
    setError("");
    setDiskStatus("Working copy opened. Original untouched.");
    setOpened(next);
    setLoadKey((n) => n + 1);
    setSessions((old) => [...old.filter((s) => s.id !== next.session.id), next.session]);
  }
  async function open(sessionId?: string) {
    if (savingRef.current || mutating.current) return;
    if (
      unsavedRef.current &&
      !window.confirm(
        "Open another document? Edits since the last saved checkpoint will be lost. Save a checkpoint first to keep them.",
      )
    )
      return;
    setError("");
    setSaving(true);
    savingRef.current = true;
    try {
      const next = sessionId
        ? await api.call("resume_document", { sessionId })
        : await api.call("open_document");
      if (next) load(next);
    } catch (e) {
      setError(message(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  async function save(publish: boolean) {
    if (
      !opened ||
      !editor.current ||
      !core.current ||
      savingRef.current ||
      mutating.current ||
      core.current.busy ||
      core.current.publicationBlocked
    )
      return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    setDiskStatus(publish ? "Preparing reviewed copy…" : "Saving checkpoint…");
    completion.current?.invalidate();
    task.cancel();
    try {
      const bytes = modifiedRef.current
        ? [...(await exportDocx(editor.current))]
        : opened.bytes;
      const session = publish
        ? await api.call("publish_reviewed_copy", {
            sessionId: opened.session.id,
            bytes,
          })
        : await api.call("save_working_copy_bytes", {
            sessionId: opened.session.id,
            bytes,
          });
      if (!session) {
        setDiskStatus("Save cancelled. Your working copy stays open.");
        return;
      }
      setOpened({ ...opened, session });
      setSessions((old) => [...old.filter((s) => s.id !== session.id), session]);
      setDiskStatus(
        publish
          ? "Reviewed copy saved. Original untouched."
          : "Working checkpoint saved.",
      );
      // Keep modifiedRef set: future exports must include live edits, rather than reusing the opening bytes.
      setModified(false);
      unsavedRef.current = false;
    } catch (e) {
      setDiskStatus("Not saved. Your edits are still open.");
      setError(
        `${message(e)}${String((e as { code?: string })?.code) === "collision" ? " Save Reviewed Copy again and choose a different filename." : ""}`,
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  async function run() {
    if (!core.current || !opened || !skill.active || !consent) return;
    completion.current?.invalidate();
    setReview(undefined);
    setAnswer(undefined);
    setError("");
    const epoch = switchEpoch.current;
    await task.run(async (id, valid) => {
      const snapshot = await core.current!.snapshot();
      if (!valid() || epoch !== switchEpoch.current) return;
      setCoverage({ covered: snapshot.covered, total: snapshot.total });
      const request = {
        ...newRequest(provider, mode, prompt),
        requestId: id,
        docId: opened.session.id,
        snapshot: snapshot.id,
        context: {
          targets: snapshot.targets.map(({ handle, text, style, allowed }) => ({
            handle,
            text,
            style,
            allowed,
          })),
          styles: snapshot.styles,
          coverage: { covered: snapshot.covered, total: snapshot.total },
        },
      };
      const response = await api.call("request_proposal", { request });
      if (!valid() || epoch !== switchEpoch.current) return;
      assertResponse(response, request, skillHash);
      if (
        (await core.current!.doc.blocks.list({ limit: 1 })).revision !==
        snapshot.revision
      )
        throw new Error(
          "Your document changed while AI was working. Run again for a fresh preview.",
        );
      if (!valid() || epoch !== switchEpoch.current) return;
      if (mode === "edit" || mode === "formatting") {
        const proposal = validateProposal(response.output, {
          snapshot: snapshot.id,
          styles: new Set(snapshot.styles),
          issuedSources: new Set(response.sources.map((s) => s.id)),
          targets: Object.fromEntries(
            snapshot.targets.map((t) => [
              t.handle,
              {
                allowed: t.allowed,
                start: t.ordinal * 2,
                end: t.ordinal * 2 + 1,
                story: "body",
              },
            ]),
          ),
        });
        setReview({ snapshot, proposal, sources: response.sources });
      } else {
        validate("answer", response.output);
        const output = response.output as Answer;
        if (
          output.snapshot !== snapshot.id ||
          output.sources.some(
            (id) => !response.sources.some((s) => s.id === id),
          )
        )
          throw new Error("AI returned an unverified citation.");
        setAnswer({
          text: output.text,
          sources: response.sources.filter((s) =>
            output.sources.includes(s.id),
          ),
        });
      }
    });
  }
  async function accept(targets?: string[]) {
    if (!review || !core.current || mutating.current || savingRef.current)
      return;
    setChanging(true);
    mutating.current = true;
    setError("");
    completion.current?.invalidate();
    try {
      const selected = review.proposal.ops.filter(
        (op) => !targets || targets.includes(op.target),
      );
      await core.current.apply(
        { ...review.proposal, ops: selected },
        tracked,
        new Set(review.sources.map((s) => s.id)),
      );
      modifiedRef.current = true;
      unsavedRef.current = true;
      setModified(true);
      setUndoRevision(
        (await core.current.doc.blocks.list({ limit: 1 })).revision,
      );
      const remaining = review.proposal.ops.filter(
        (op) => targets && !targets.includes(op.target),
      );
      setReview(undefined);
      if (remaining.length) {
        const next = await core.current.snapshot();
        const remapped = remaining.map((op) => {
          const before = review.snapshot.targets.find(
            (t) => t.handle === op.target,
          )!;
          const after = next.targets.find(
            (t) =>
              t.nativeId === before.nativeId &&
              t.fingerprint === before.fingerprint &&
              t.ordinal === before.ordinal &&
              t.beforeId === before.beforeId &&
              t.afterId === before.afterId,
          );
          if (!after)
            throw new Error(
              "An edit changed a remaining target. Run again for fresh previews.",
            );
          return { ...op, target: after.handle };
        });
        setReview({
          ...review,
          snapshot: next,
          proposal: { ...review.proposal, snapshot: next.id, ops: remapped },
        });
      }
    } catch (e) {
      setError(message(e));
      setReview(undefined);
    } finally {
      mutating.current = false;
      setChanging(false);
    }
  }
  async function undo() {
    if (!core.current || !undoRevision || mutating.current || savingRef.current)
      return;
    mutating.current = true;
    setChanging(true);
    setError("");
    completion.current?.invalidate();
    setReview(undefined);
    try {
      if (
        (await core.current.doc.blocks.list({ limit: 1 })).revision !==
        undoRevision
      )
        throw new Error(
          "The document changed after the DocPilot edit. Use the editor history to undo manually.",
        );
      await core.current.undo();
      modifiedRef.current = true;
      unsavedRef.current = true;
      setModified(true);
      setUndoRevision(undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      mutating.current = false;
      setChanging(false);
    }
  }
  const locked = saving || changing;
  const blocked = core.current?.publicationBlocked;
  const cards = review ? coalesceCards(review.proposal) : [];
  return (
    <div className="workspace">
      <RecoveryBanner
        sessions={sessions.filter(s => s.id !== opened?.session.id)}
        disabled={locked}
        onResume={(id) => void open(id)}
      />
      <div className="document-bar">
        <div className="document-name">
          <span className="doc-icon" aria-hidden="true">
            W
          </span>
          <div>
            <strong>
              {opened ? filename(opened.session.originalPath) : "Your document"}
            </strong>
            <div>
              <span className="badge">Working Copy</span>
              <span className="muted">
                {modified
                  ? " Unsaved edits"
                  : opened
                    ? " Original untouched"
                    : " Open a Word document to begin"}
              </span>
            </div>
          </div>
        </div>
        <div className="actions">
          <button
            className="secondary"
            disabled={locked}
            onClick={() => void open()}
          >
            Open .docx
          </button>
          <button
            className="secondary"
            disabled={!ready || locked || blocked}
            onClick={() => void save(false)}
          >
            Save Working Checkpoint
          </button>
          <button
            disabled={!ready || locked || blocked}
            onClick={() => void save(true)}
          >
            {saving ? "Saving…" : "Save Reviewed Copy"}
          </button>
        </div>
      </div>
      <div className="context-bar">
        <ProviderSelect
          provider={provider}
          onChange={onProvider}
          disabled={locked}
        />
        <span
          className="hash-pill"
          title={skillHash || "Create a writing skill to enable AI"}
        >
          {skillHash
            ? `Skill ${skillHash.slice(0, 12)}`
            : "AI off · no approved skill"}
        </span>
        <span role="status" aria-label="Document status">
          {opened
            ? ready
              ? diskStatus
              : "Opening document…"
            : "Ready to open a document"}
        </span>
      </div>
      <Feedback error={error} />
      {blocked && (
        <div role="alert" className="feedback error">
          An AI edit could not be safely restored. Saving is blocked. Resume the
          last verified checkpoint to recover.
          <button
            className="secondary"
            onClick={() => {
              if (
                window.confirm(
                  "Discard edits and resume the last verified checkpoint?",
                )
              ) {
                unsavedRef.current = false;
                void open(opened!.session.id);
              }
            }}
          >
            Resume verified checkpoint
          </button>
        </div>
      )}
      <div className="work-grid">
        <div className="document-area">
          {!file ? (
            <div className="document-empty">
              <div className="paper-illustration" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </div>
              <h1>A clear page for your next document</h1>
              <p>
                Open a .docx file to edit, refine and review.
                <br />
                DocPilot keeps your original file untouched.
              </p>
              <button disabled={locked} onClick={() => void open()}>
                Open .docx
              </button>
              {api.demo && (
                <small>
                  Browser demo opens the synthetic human-review fixture.
                </small>
              )}
            </div>
          ) : (
            <>
              <div className="continuation-bar">
                <button
                  className="secondary small"
                  disabled={
                    !ready || !skill.active || !consent || locked || task.busy
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void completion.current?.trigger()}
                >
                  Suggest continuation
                </button>
                <span className="muted">
                  Ctrl + Space · Enter to insert · Esc to dismiss
                </span>
                {undoRevision && (
                  <button
                    className="secondary small"
                    disabled={locked}
                    onClick={() => void undo()}
                  >
                    Undo DocPilot edit
                  </button>
                )}
              </div>
              {completionNotice && (
                <div role="status" className="feedback warning">
                  {completionNotice}
                  {completion.current?.manualOnly && (
                    <button
                      className="secondary small"
                      onClick={() => {
                        completion.current?.retryAutomatic();
                        setCompletionNotice("");
                      }}
                    >
                      Retry automatic suggestions
                    </button>
                  )}
                </div>
              )}
              <section
                aria-label="Document editor"
                className="production-editor"
                inert={locked}
                onBlurCapture={() => completion.current?.invalidate()}
                onCompositionStart={() => completion.current?.composition(true)}
                onCompositionEnd={() => completion.current?.composition(false)}
                onPointerDownCapture={() => completion.current?.invalidate()}
                onKeyDownCapture={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") {
                    completion.current?.invalidate();
                    return;
                  }
                  if (e.key === "Enter" && suggestion) {
                    e.preventDefault();
                    e.stopPropagation();
                    void completion.current
                      ?.accept()
                      .catch((error) => setError(message(error)));
                    return;
                  }
                  if (e.ctrlKey && e.code === "Space") {
                    e.preventDefault();
                    if (!task.busy) void completion.current?.trigger();
                    return;
                  }
                  completion.current?.invalidate();
                }}
              >
                <SuperDocEditor
                  key={loadKey}
                  ref={editor}
                  document={file}
                  documentMode="editing"
                  user={reviewer}
                  ui={editorUI}
                  zoom={editorZoom}
                  onReady={() => {
                    const instance = editor.current!.getInstance()!;
                    core.current = new EditorCore(
                      instance,
                      opened!.session.id,
                      identity.current.skillHash,
                    );
                    readyRef.current = true;
                    setReady(true);
                    connectCompletion();
                  }}
                  onEditorUpdate={() => {
                    if (readyRef.current) {
                      modifiedRef.current = true;
                      unsavedRef.current = true;
                      setModified(true);
                      if (!mutating.current) {
                        task.cancel();
                        core.current?.invalidateSnapshots();
                        setReview(undefined);
                        setAnswer(undefined);
                        setCoverage(undefined);
                        setUndoRevision(undefined);
                        if (!savingRef.current) completion.current?.input();
                      }
                    }
                  }}
                  onContentError={(e) => setError(String(e.error))}
                  onException={(e) => setError(JSON.stringify(e))}
                />
              </section>
            </>
          )}
        </div>
        <aside className="copilot" aria-label="AI Copilot & Review">
          <div className="copilot-title">
            <span aria-hidden="true">✦</span>
            <h2>AI Copilot & Review</h2>
          </div>
          {!skill.active ? (
            <div className="blocked-ai">
              <h3>Your words, your rules</h3>
              <p>
                Create and approve a writing skill to enable AI. You can edit
                and save your document now.
              </p>
              <button onClick={onSetup}>Set up writing skill</button>
            </div>
          ) : (
            <>
              {!review && !answer && (
                <>
                  <p className="muted">
                    AI uses your approved skill. Review each suggestion before
                    it changes your document.
                  </p>
                  <label>
                    Action mode
                    <select
                      aria-label="Action mode"
                      value={mode}
                      disabled={task.busy || locked}
                      onChange={(e) => {
                        setMode(e.target.value as typeof mode);
                        setReview(undefined);
                        setAnswer(undefined);
                      }}
                    >
                      <option value="edit">Edit & Format</option>
                      <option value="formatting">
                        Format headings & lists
                      </option>
                      <option value="research">Research & Draft</option>
                      <option value="chat">Ask about document</option>
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={tracked}
                      disabled={locked}
                      onChange={(e) => setTracked(e.target.checked)}
                    />
                    Track AI Changes
                  </label>
                  <label>
                    What would you like to do?
                    <textarea
                      aria-label="AI instruction"
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder="For example: make the final paragraph clearer."
                      rows={4}
                      disabled={locked}
                    />
                  </label>
                  <p className="privacy-note">
                    Selected document text and your skill are sent to your AI
                    provider.
                    {references.root
                      ? " Consented reference excerpts may also be sent."
                      : ""}
                  </p>
                  {!consent && (
                    <div className="feedback warning">
                      Reference sharing is not approved for this provider.{" "}
                      <button className="text-button" onClick={onSetup}>
                        Review sharing in Writing skill
                      </button>
                    </div>
                  )}
                  <div className="actions">
                    <button
                      disabled={
                        !ready ||
                        task.busy ||
                        locked ||
                        blocked ||
                        !prompt.trim() ||
                        !consent
                      }
                      onClick={() => void run()}
                    >
                      {task.busy ? "Working…" : "Run"}
                    </button>
                    {task.busy && (
                      <button
                        className="secondary"
                        onClick={() => {
                          task.cancel();
                          task.setNotice(
                            "Request cancelled. Late results will be ignored.",
                          );
                        }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </>
              )}
              {(review || answer) && (
                <div className="instruction-summary">
                  <strong>Your instruction</strong>
                  <p>{prompt}</p>
                  <button
                    className="secondary small"
                    onClick={() => {
                      setReview(undefined);
                      setAnswer(undefined);
                    }}
                  >
                    Change instruction
                  </button>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={tracked}
                      disabled={locked}
                      onChange={(e) => setTracked(e.target.checked)}
                    />
                    Track AI Changes
                  </label>
                </div>
              )}
              {coverage && (
                <p
                  className={
                    coverage.covered < coverage.total
                      ? "feedback warning"
                      : "coverage"
                  }
                >
                  {coverage.covered} / {coverage.total} blocks covered
                  {coverage.covered < coverage.total
                    ? ". This is a partial document review."
                    : ". Human revisions and unsupported paragraphs are protected from AI edits."}
                </p>
              )}
              <Feedback error={task.error} notice={task.notice} />
              {answer && (
                <section className="answer">
                  <h3>Response</h3>
                  <p>{answer.text}</p>
                  <CopyButton text={answer.text} label="Copy response" />
                  <Citations sources={answer.sources} />
                </section>
              )}
              {review && (
                <section aria-label="Proposed changes">
                  <div className="review-heading">
                    <h3>
                      {cards.length} proposed{" "}
                      {cards.length === 1 ? "change" : "changes"}
                    </h3>
                    <div className="actions">
                      <button
                        className="secondary small"
                        disabled={locked}
                        onClick={() => void accept()}
                      >
                        Accept All
                      </button>
                      <button
                        className="secondary small"
                        disabled={locked}
                        onClick={() => setReview(undefined)}
                      >
                        Reject All
                      </button>
                    </div>
                  </div>
                  {cards.map((card) => {
                    const target = review.snapshot.targets.find(
                      (t) => t.handle === card.target,
                    )!;
                    return (
                      <article className="proposal" key={card.id}>
                        <h4>Paragraph {target.ordinal + 1}</h4>
                        <div className="before">
                          <span>Before</span>
                          <p>{target.text || "(Empty paragraph)"}</p>
                        </div>
                        <div className="after">
                          <span>Proposed</span>
                          {card.ops.map((op, i) => (
                            <OperationPreview
                              key={i}
                              op={op}
                              before={target.text}
                            />
                          ))}
                        </div>
                        <Citations
                          sources={review.sources.filter((s) =>
                            card.sources.includes(s.id),
                          )}
                        />
                        <div className="actions">
                          <button
                            disabled={locked}
                            onClick={() => void accept([card.target])}
                          >
                            Accept
                          </button>
                          <button
                            className="secondary"
                            disabled={locked}
                            onClick={() => {
                              const ops = review.proposal.ops.filter(
                                (op) => op.target !== card.target,
                              );
                              setReview(
                                ops.length
                                  ? {
                                      ...review,
                                      proposal: { ...review.proposal, ops },
                                    }
                                  : undefined,
                              );
                            }}
                          >
                            Reject
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </section>
              )}
              {!review && !answer && !task.busy && (
                <div className="review-empty">
                  <span aria-hidden="true">✓</span>
                  <p>
                    Suggestions appear here.
                    <br />
                    You choose what to keep.
                  </p>
                </div>
              )}
            </>
          )}
        </aside>
      </div>
      {suggestion && (
        <div
          role="status"
          aria-label="Continuation suggestion"
          className="suggestion production-suggestion"
          style={{
            position: "fixed",
            left: suggestion.anchor?.left ?? 16,
            top: suggestion.anchor?.top ?? 200,
            zIndex: 1000,
          }}
        >
          <p>{suggestion.suffix}</p>
          <div className="actions">
            <button
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                void completion.current
                  ?.accept()
                  .catch((e) => setError(message(e)))
              }
            >
              Insert suggestion
            </button>
            <button
              className="secondary"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => completion.current?.invalidate()}
            >
              Dismiss suggestion
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
function Citations({ sources }: { sources: Chunk[] }) {
  if (!sources.length) return null;
  return (
    <details className="citations" open>
      <summary>Reference sources · untrusted excerpts</summary>
      {sources.map((source) => (
        <div key={source.id}>
          <strong>
            {source.file} · {source.section}
          </strong>
          <p>{source.text}</p>
        </div>
      ))}
    </details>
  );
}
function OperationPreview({ op, before }: { op: EditOp; before: string }) {
  switch (op.op) {
    case "replaceText":
      return <p>{op.text}</p>;
    case "insertParagraphAfter":
      return (
        <div>
          <p>{before}</p>
          <p>New paragraph · {op.style}</p>
          <p>{op.text}</p>
        </div>
      );
    case "setParagraphStyle":
      return (
        <div>
          <p>Paragraph style: {op.style}</p>
          <h3>{before}</h3>
        </div>
      );
    case "setList":
      return op.kind === "number" ? (
        <ol>
          <li>{before}</li>
        </ol>
      ) : (
        <ul>
          <li>{before}</li>
        </ul>
      );
    case "replaceWithTable":
      return (
        <div className="table-preview">
          <table>
            <tbody>
              {op.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}
