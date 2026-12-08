import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import type { SuperDocRef } from "@superdoc/react";
import type {
  Answer,
  Completion,
  EditOp,
  EditProposal,
} from "../../../../protocol/src/index";
import {
  api,
  assertResponse,
  filename,
  message,
  newRequest,
  providerNames,
  type AttachResult,
  type Chunk,
  type ContextFile,
  type OpenedDocument,
  type Provider,
  type Session,
  type SkillState,
  type SessionDecision,
  type AppliedEdit,
  type BlockRemap,
} from "../api";
import { EditorCore, type EditorSnapshot } from "../editor/EditorCore";
import { computeNextZoom } from "../editor/zoom";
import { insertionAnchor, readHistoryBlock, reapplyUndoneEdit, resolveBlockId, undoAppliedEdit, UndoRecoveryError, type HistoryRow } from "../editor/change-history";
import { changedRanges } from "../editor/text-diff";
import { uniqueDraftSessions } from "../editor/drafts";
import {
  AutocompleteController,
  type Suggestion,
} from "../editor/AutocompleteController";
import { docxFile, exportDocx } from "../editor/docx-io";
import { FastSuperDocEditor } from "../editor/FastSuperDocEditor";
import {
  discardStagedDocument,
  hasStagedDocument,
  loadSuperDocModule,
  stageDocument,
  warmSuperDocEngine,
  type DefineSuperDocExtension,
} from "../editor/SuperDocRuntime";
import {
  captureInline,
  scopeTargets,
  type InlineContext,
} from "../editor/InlineContext";
import { captureDocumentContext } from "../editor/DocumentContext";
import type { SuperDocVisualHandle } from "superdoc";
import type { SelectionTarget } from "superdoc/ui";
import { inferenceParams, resolvePromptTemplate, usePreferences, type TranslationKey } from "../preferences";
import {
  IconArrowLeft,
  IconArrowRight,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCheck,
  IconClose,
  IconDocBrand,
  IconEdit,
  IconLocate,
  IconSave,
  IconSettings,
  IconSparkles,
  IconTrash,
  IconUndo,
} from "./icons";
type MarkdownModule = typeof import("./Markdown");
let markdownModulePromise: Promise<MarkdownModule> | undefined;
let loadedMarkdown: MarkdownModule | undefined;
function loadMarkdownModule() {
  // A failed chunk load is not cached, so the next open retries instead of failing until restart.
  return (markdownModulePromise ??= import("./Markdown").then(
    (mod) => {
      loadedMarkdown = mod;
      return mod;
    },
    (error: unknown) => {
      markdownModulePromise = undefined;
      throw error;
    },
  ));
}
const LazyMarkdown = lazy(() =>
  loadMarkdownModule().then((m) => ({ default: m.Markdown })),
);
const LazyMarkdownInput = lazy(() =>
  loadMarkdownModule().then((m) => ({ default: m.MarkdownInput })),
);
// Render synchronously once the chunk is cached so opening chat never hits a
// microtask Suspense fallback before scroll-to-latest runs.
const Markdown = memo(function MarkdownProxy(props: {
  text: string;
  className?: string;
}) {
  if (loadedMarkdown) {
    const SyncMarkdown = loadedMarkdown.Markdown;
    return <SyncMarkdown {...props} />;
  }
  return <LazyMarkdown {...props} />;
});
function MarkdownInput(
  props: Parameters<MarkdownModule["MarkdownInput"]>[0],
) {
  if (loadedMarkdown) {
    const SyncMarkdownInput = loadedMarkdown.MarkdownInput;
    return <SyncMarkdownInput {...props} />;
  }
  return <LazyMarkdownInput {...props} />;
}

let protocolModulePromise: Promise<typeof import("../../../../protocol/src/index")> | undefined;
function loadProtocolModule() {
  return (protocolModulePromise ??= import("../../../../protocol/src/index").catch(
    (error: unknown) => {
      protocolModulePromise = undefined;
      throw error;
    },
  ));
}

function coalesceCards(proposal: EditProposal) {
  const groups = new Map<string, EditOp[]>();
  for (const op of proposal.ops) {
    groups.set(op.target, [...(groups.get(op.target) || []), op]);
  }
  return [...groups].map(([target, ops], index) => ({
    id: `${proposal.snapshot}-card-${index}`,
    target,
    ops,
    sources: proposal.sources,
  }));
}
import {
  AssistantCitationChip,
  AssistantCitationCommentEditor,
  AssistantSelectionToolbar,
  DocumentSelectionCite,
  formatCitedMessage,
} from "./AnswerCitations";
import type { ChatCitation, DocumentCitation } from "../lib/assistantTextSelection";
import {
  AnswerMeta,
  ChatComposer,
  ChatWorkingRow,
  JumpToLatest,
  UserBubble,
} from "./ChatThread";
import { RecoveryBanner } from "./RecoveryBanner";
import { DocumentSessionFooter } from "./DocumentSessionFooter";
import { ContextFiles, FileDropOverlay } from "./ContextFiles";
import {
  CopyButton,
  Feedback,
  HeaderPreferences,
  useTask,
  type ReferenceState,
} from "./shared";
interface Review {
  requestId: string;
  snapshot: EditorSnapshot;
  proposal: EditProposal;
  sources: Chunk[];
}
/** A cited source. Answers restored from the saved chat carry no excerpt text. */
type AnswerSource = Pick<Chunk, "id" | "file" | "section"> & { text?: string };
interface AnswerTurn {
  id: string;
  question: string;
  text: string;
  sources: AnswerSource[];
  askedAt?: number;
  answeredAt?: number;
  /** The turn the composer's instruction produced in this view. Only it shows the editable
   *  instruction; saved and follow-up turns show their own question. */
  instruction?: boolean;
}
/** A follow-up shown in the thread while its answer runs. The draft and
 *  citations come back to the composer if the run is stopped or fails. */
interface PendingFollowUp {
  question: string;
  draft: string;
  citations: ChatCitation[];
  startedAt: number;
}
interface BubbleSize {
  width: number;
  height: number;
}
const bubbleSizeKey = "docpilot.aiBubbleSize";
const bubbleMinWidth = 280;
const bubbleMinHeight = 200;
// The chosen size is a per-device convenience, so storage failures (private
// windows, blocked site data) silently fall back to the automatic size.
function readBubbleSize(): BubbleSize | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(bubbleSizeKey) ?? "null");
    if (
      value &&
      Number.isFinite(value.width) &&
      Number.isFinite(value.height) &&
      value.width >= bubbleMinWidth &&
      value.height >= bubbleMinHeight
    )
      return { width: value.width, height: value.height };
  } catch {
    /* fall through to the automatic size */
  }
  return undefined;
}
function writeBubbleSize(size: BubbleSize | undefined) {
  try {
    if (size) localStorage.setItem(bubbleSizeKey, JSON.stringify(size));
    else localStorage.removeItem(bubbleSizeKey);
  } catch {
    /* the size still applies for this session */
  }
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
  onSettings,
  onSharing,
  onSetup,
  onShowDocuments,
  references,
  connectionReady,
  visible,
}: {
  skill: SkillState;
  provider: Provider;
  onSettings: (tab?: "general" | "providers") => void;
  onSharing: () => void;
  onSetup: () => void;
  onShowDocuments: () => void;
  references: ReferenceState;
  connectionReady: boolean;
  visible: boolean;
}) {
  const { t, trackAiChanges, autoSaveAiChanges, setAutoSaveAiChanges, aiPanelSide, inference, promptTemplates } = usePreferences();
  const resolvedTemplates = useMemo(
    () => promptTemplates.map((template) => resolvePromptTemplate(template, t)),
    [promptTemplates, t],
  );
  const autoSaveAiRef = useRef(autoSaveAiChanges);
  autoSaveAiRef.current = autoSaveAiChanges;
  const autoSaveQueued = useRef(false);
  const saveError = useRef("");
  const aiProfile = inference[provider].ai;
  const continuationProfile = inference[provider].continuation;
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const [compacting, setCompacting] = useState(false);
  const [memoryError, setMemoryError] = useState("");
  const [contextModel, setContextModel] = useState(aiProfile.model);
  const pendingDecisions = useRef<{ docId: string; decision: SessionDecision }[]>([]);
  const decisionFlush = useRef<Promise<void> | undefined>(undefined);
  const activeContextRequest = useRef("");
  const continuationTurns = useRef(new Map<string, string>());
  const undoTurn = useRef<{ requestId: string; targets: string[]; edits: AppliedEdit[] } | undefined>(undefined);
  async function flushDecisions() {
    if (decisionFlush.current) return decisionFlush.current;
    const flush = (async () => {
      while (pendingDecisions.current.length) {
        await api.call("record_session_decision", pendingDecisions.current[0]);
        pendingDecisions.current.shift();
      }
      setMemoryError("");
      setSessionRefresh((v) => v + 1);
    })();
    decisionFlush.current = flush;
    try { await flush; }
    catch (e) { setMemoryError(message(e)); throw e; }
    finally { decisionFlush.current = undefined; }
  }
  function rememberDecision(docId: string, requestId: string, outcome: SessionDecision["outcome"], targets: string[] = [], metadata: Pick<SessionDecision, "edits" | "undoneEditIds" | "redoneEditIds" | "remaps" | "anchors"> = {}) {
    completion.current?.clearCache();
    pendingDecisions.current.push({ docId, decision: { eventId: crypto.randomUUID(), requestId, outcome, targets, ...metadata } });
    setSessionRefresh((v) => v + 1);
    void flushDecisions().catch(() => {});
  }
  function continuationKey(value: Suggestion) {
    return JSON.stringify([value.context.revision,value.context.blockId,value.context.offset,value.suffix]);
  }
  function dismissContinuation() {
    if (suggestion && opened) {
      const turn = continuationTurns.current.get(continuationKey(suggestion));
      if (turn) rememberDecision(opened.session.id,turn,"rejected");
    }
    completion.current?.invalidate();
  }
  function requestProgress(id: string, stage: string) {
    if (activeContextRequest.current === id) setCompacting(stage === "compacting");
  }
  const [opened, setOpened] = useState<OpenedDocument>(),
    [sessions, setSessions] = useState<Session[]>([]),
    [loadKey, setLoadKey] = useState(0),
    [ready, setReady] = useState(false);
  const openedRef = useRef<OpenedDocument | undefined>(undefined);
  openedRef.current = opened;
  const [closePrompt, setClosePrompt] = useState<false | "open" | "saving" | "discarding">(false);
  const [closePromptError, setClosePromptError] = useState("");
  const closeBackdropDown = useRef(false);
  const closeSaveRef = useRef<HTMLButtonElement>(null);
  const closeDialogRef = useRef<HTMLDivElement>(null);
  const closeReturnFocus = useRef<HTMLElement | null>(null);
  const onShowDocumentsRef = useRef(onShowDocuments);
  onShowDocumentsRef.current = onShowDocuments;
  const [modified, setModified] = useState(false),
    [diskStatus, setDiskStatus] = useState(""),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false),
    [changing, setChanging] = useState(false);
  const [suggestion, setSuggestion] = useState<Suggestion>(),
    [suggestionHovered, setSuggestionHovered] = useState(false),
    [completionPending, setCompletionPending] = useState(false),
    [completionNotice, setCompletionNotice] = useState("");
  const [mode, setMode] = useState<"edit" | "formatting" | "research" | "chat">(
      "edit",
    ),
    [prompt, setPrompt] = useState(""),
    [editingInstruction, setEditingInstruction] = useState(false),
    [instructionDraft, setInstructionDraft] = useState(""),
    [review, setReview] = useState<Review>(),
    [answer, setAnswer] = useState<AnswerTurn>(),
    [answerHistory, setAnswerHistory] = useState<AnswerTurn[]>([]),
    [hydratedFrom, setHydratedFrom] = useState(0),
    [pendingFollowUp, setPendingFollowUp] = useState<PendingFollowUp>(),
    [followUp, setFollowUp] = useState(""),
    [citations, setCitations] = useState<ChatCitation[]>([]),
    [editingCitation, setEditingCitation] = useState<string>(),
    [answerViewport, setAnswerViewport] = useState<HTMLDivElement | null>(null),
    [bubbleSize, setBubbleSize] = useState<BubbleSize | undefined>(readBubbleSize),
    [coverage, setCoverage] = useState<{ covered: number; total: number }>();
  const [popup, setPopup] = useState(false),
    [passive, setPassive] = useState(false),
    [scope, setScope] = useState(false),
    [context, setContext] = useState<InlineContext>(),
    [activeCard, setActiveCard] = useState(0),
    [allChanges, setAllChanges] = useState(false),
    [menu, setMenu] = useState<"file" | "demo">(),
    [pillPosition, setPillPosition] = useState<{ left: number; top: number }>(),
    [bubblePos, setBubblePos] = useState<{
      left: number;
      top: number;
      width: number;
      maxWidth: number;
      height: number | undefined;
      maxHeight: number;
      tailTop: number | null;
      side: "left" | "right";
      // The edge that stays put while resizing; the handle sits on the other one.
      fixedEdge: "left" | "right";
    }>({ left: 12, top: 100, width: 360, maxWidth: 420, height: undefined, maxHeight: 560, tailTop: null, side: "right", fixedEdge: "right" });
  const workspaceRef = useRef<HTMLDivElement>(null),
    scrollportRef = useRef<HTMLElement>(null),
    pageShift = useRef(0),
    savedScroll = useRef({ top: 0, left: 0 });
  const popupRef = useRef<HTMLElement>(null),
    promptRef = useRef<HTMLTextAreaElement>(null),
    followUpRef = useRef<HTMLTextAreaElement>(null),
    scrollToLatest = useRef(false),
    resumedAnswerId = useRef<string | undefined>(undefined),
    conversationKeyRef = useRef<string | undefined>(undefined),
    pendingFollowUpRef = useRef<PendingFollowUp | undefined>(undefined),
    citationCommentRef = useRef<HTMLTextAreaElement>(null),
    bubbleSizeRef = useRef(bubbleSize),
    inlinePromptRef = useRef<HTMLTextAreaElement>(null),
    menuRef = useRef<HTMLDivElement>(null),
    demoRef = useRef<HTMLDivElement>(null),
    fileButton = useRef<HTMLButtonElement>(null),
    resumeComposer = useRef(false),
    popupOpen = useRef(false),
    contextRef = useRef<InlineContext | undefined>(undefined),
    captureEpoch = useRef(0),
    overlayEpoch = useRef(0),
    composing = useRef(false);
  popupOpen.current = popup;
  bubbleSizeRef.current = bubbleSize;
  contextRef.current = context;
  const [undoRevision, setUndoRevision] = useState<string>();
  const undoRevisionRef = useRef<string | undefined>(undefined);
  function recordUndoRevision(revision?: string) {
    undoRevisionRef.current = revision;
    setUndoRevision(revision);
  }
  const editor = useRef<SuperDocRef>(null),
    core = useRef<EditorCore | undefined>(undefined),
    completion = useRef<AutocompleteController | undefined>(undefined),
    paragraphHighlight = useRef<SuperDocVisualHandle | undefined>(undefined),
    changeHighlight = useRef<SuperDocVisualHandle | undefined>(undefined),
    changeHighlightRow = useRef<string | undefined>(undefined),
    pulseTimer = useRef<number | undefined>(undefined),
    pulseParity = useRef(0),
    highlightBlockIds = useRef<string[]>([]);
  const createContinuationExtensions = useCallback(
    (defineExtension: DefineSuperDocExtension) => [
      defineExtension({
        id: "docpilot-continuation-lifecycle",
        activate(ctx) {
          ctx.onMutation({}, (event) => completion.current?.onMutation(event));
        },
      }),
    ],
    [],
  );
  const unsavedRef = useRef(false),
    modifiedRef = useRef(false),
    mutating = useRef(false),
    readyRef = useRef(false),
    switchEpoch = useRef(0),
    savingRef = useRef(false);
  const manualRequest = useRef<number | undefined>(undefined);
  const skillHash = skill.active?.skillHash ?? "";
  const identity = useRef({ provider, skillHash, docId: opened?.session.id });
  identity.current = { provider, skillHash, docId: opened?.session.id };
  useEffect(() => {
    activeContextRequest.current = "";
    setCompacting(false);
    setContextModel(aiProfile.model);
    setSessionRefresh((v) => v + 1);
  }, [opened?.session.id, provider, aiProfile.model, skillHash]);
  const consent = !references.root || references.consentedProvider === provider;
  const consentRef = useRef(consent && connectionReady);
  consentRef.current = consent && connectionReady;
  const file = useMemo(
    () =>
      opened
        ? docxFile(
            opened.bytes instanceof Uint8Array
              ? opened.bytes
              : new Uint8Array(opened.bytes),
            filename(opened.session.originalPath),
          )
        : undefined,
    [loadKey],
  );
  const stageKey = opened
    ? `${opened.session.id}:${opened.session.checkpointHash}`
    : undefined;
  const prefetchedDocs = useRef(
    new Map<string, { fetchedAt: number; promise: Promise<OpenedDocument> }>(),
  );
  function prefetchDraft(sessionId: string) {
    if (savingRef.current || mutating.current) return;
    if (opened?.session.id === sessionId && !modifiedRef.current) return;
    const now = Date.now();
    const existing = prefetchedDocs.current.get(sessionId);
    const promise =
      existing && now - existing.fetchedAt < 1500
        ? existing.promise
        : (() => {
            const nextPromise = api.call("resume_document", { sessionId });
            prefetchedDocs.current.set(sessionId, {
              fetchedAt: now,
              promise: nextPromise,
            });
            while (prefetchedDocs.current.size > 4) {
              prefetchedDocs.current.delete(
                prefetchedDocs.current.keys().next().value!,
              );
            }
            nextPromise.catch(() => {
              if (prefetchedDocs.current.get(sessionId)?.promise === nextPromise) {
                prefetchedDocs.current.delete(sessionId);
              }
            });
            return nextPromise;
          })();
    void promise.then((doc) => {
      if (savingRef.current || mutating.current) return;
      const key = `${doc.session.id}:${doc.session.checkpointHash}`;
      if (hasStagedDocument(key)) return;
      const raw =
        doc.bytes instanceof Uint8Array ? doc.bytes : new Uint8Array(doc.bytes);
      // Avoid speculative offscreen pre-render for very large files (> 4 MiB) to keep memory bounded.
      if (raw.byteLength > 4 * 1024 * 1024) return;
      stageDocument({
        key,
        file: docxFile(raw, filename(doc.session.originalPath)),
        config: {
          documentMode: "editing",
          user: reviewer,
          ui: editorUI,
          zoom: editorZoom,
        },
        createExtensions: (isAdopted, defineExtension) => [
          defineExtension({
            id: "docpilot-continuation-lifecycle",
            activate(ctx) {
              ctx.onMutation({}, (event) => {
                if (isAdopted()) completion.current?.onMutation(event);
              });
            },
          }),
        ],
      });
    }, () => {});
  }
  const task = useTask([
    provider,
    skillHash,
    opened?.session.id,
    references.root,
    references.consentedProvider,
    connectionReady,
    aiProfile,
    continuationProfile,
  ]);
  const [contextFiles, setContextFiles] = useState<ContextFile[]>([]);
  const [attachingFiles, setAttachingFiles] = useState(false);
  const [fileDrag, setFileDrag] = useState<{ files: number; supported: number }>();
  const openedDocId = opened?.session.id;
  useEffect(() => {
    setContextFiles([]);
    if (!openedDocId) return;
    let live = true;
    api
      .call("list_context_files", { docId: openedDocId })
      .then((files) => {
        if (live) setContextFiles(files);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [openedDocId]);
  /** Shows a browse or drop outcome, unless the user switched documents meanwhile. */
  function reportAttached(docId: string, result: AttachResult) {
    if (openedRef.current?.session.id !== docId) return;
    setContextFiles(result.files);
    setSessionRefresh((v) => v + 1);
    const parts: string[] = [];
    if (result.added)
      parts.push(
        t("contextFiles.added", {
          names: result.files
            .slice(result.files.length - result.added)
            .map((file) => file.name)
            .join(", "),
        }),
      );
    if (result.rejected.length)
      parts.push(
        t("contextFiles.rejected", {
          details: result.rejected
            .map((item) => `${item.name} (${item.message})`)
            .join("; "),
        }),
      );
    if (parts.length) task.setNotice(parts.join(" "));
  }
  /** Opens the file picker, or attaches the files of a window drop when `dropId` is given. */
  async function addContextFiles(dropId?: number) {
    const docId = openedRef.current?.session.id;
    if (!docId) {
      task.setNotice(t("contextFiles.noDocument"));
      return;
    }
    setAttachingFiles(true);
    try {
      const result =
        dropId === undefined
          ? await api.call("attach_context_files", { docId })
          : await api.call("attach_dropped_context_files", { docId, dropId });
      if (result) reportAttached(docId, result);
    } catch (e) {
      task.setNotice(message(e));
    } finally {
      setAttachingFiles(false);
    }
  }
  async function removeContextFile(file: ContextFile) {
    const docId = openedRef.current?.session.id;
    if (!docId) return;
    try {
      const files = await api.call("remove_context_file", { docId, fileId: file.id });
      if (openedRef.current?.session.id !== docId) return;
      setContextFiles(files);
      setSessionRefresh((v) => v + 1);
    } catch (e) {
      task.setNotice(message(e));
    }
  }
  const addContextFilesRef = useRef(addContextFiles);
  addContextFilesRef.current = addContextFiles;
  useEffect(
    () =>
      api.watchFileDrops((event) => {
        if (event.type === "enter")
          setFileDrag(
            openedRef.current
              ? { files: event.files, supported: event.supported }
              : undefined,
          );
        else if (event.type === "leave") setFileDrag(undefined);
        else {
          setFileDrag(undefined);
          if (event.names.length) void addContextFilesRef.current(event.dropId);
        }
      }),
    [],
  );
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
    const conversationKey = JSON.stringify([
      provider,
      skillHash,
      opened?.session.id,
      references.root,
      references.consentedProvider,
      aiProfile,
    ]);
    // The startup probe flips connectionReady after a resumed chat is already on screen. A
    // finished connection check changes nothing the open answer or review was based on.
    if (conversationKey !== conversationKeyRef.current) {
      conversationKeyRef.current = conversationKey;
      setReview(undefined);
      setAnswer(undefined);
      setCoverage(undefined);
      recordUndoRevision(undefined);
    }
    setSuggestion(undefined);
    setCompletionNotice("");
    setCompletionPending(false);
    manualRequest.current = undefined;
    setContext(undefined);
    setPassive(false);
    captureEpoch.current++;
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
    connectionReady,
    aiProfile,
    continuationProfile,
  ]);
  useEffect(() => {
    if (!visible) {
      overlayEpoch.current++;
      captureEpoch.current++;
      if (scrollportRef.current)
        savedScroll.current = {
          top: scrollportRef.current.scrollTop,
          left: scrollportRef.current.scrollLeft,
        };
      switchEpoch.current++;
      task.cancel();
      completion.current?.invalidate();
      setPopup(false);
      setPassive(false);
      setMenu(undefined);
    } else if (readyRef.current) {
      connectCompletion();
      if (resumeComposer.current) {
        resumeComposer.current = false;
        void capture().then(() => {
          setPopup(true);
          requestAnimationFrame(() => promptRef.current?.focus());
        });
      } else
        document
          .querySelector<HTMLElement>(
            '.production-editor [aria-label="SuperDoc body (v2)"]',
          )
          ?.focus({ preventScroll: true });
    }
    if (visible && scrollportRef.current)
      requestAnimationFrame(() =>
        scrollportRef.current?.scrollTo(
          savedScroll.current.left,
          savedScroll.current.top,
        ),
      );
  }, [visible]);
  useEffect(() => {
    setSuggestionHovered(false);
    const workspace = workspaceRef.current;
    if (!workspace || !visible || !suggestion || popup) return;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const isSuggestion = (target: EventTarget | null) =>
      target instanceof Element &&
      !!target.closest(".docpilot-continuation-ghost, .production-suggestion");
    const enter = (event: PointerEvent) => {
      if (!isSuggestion(event.target)) return;
      clearTimeout(hideTimer);
      setSuggestionHovered(true);
    };
    const leave = (event: PointerEvent) => {
      if (!isSuggestion(event.target) || isSuggestion(event.relatedTarget)) return;
      clearTimeout(hideTimer);
      // Keep the controls reachable across the gap above the suggestion.
      hideTimer = setTimeout(() => setSuggestionHovered(false), 180);
    };
    workspace.addEventListener("pointerover", enter);
    workspace.addEventListener("pointerout", leave);
    return () => {
      clearTimeout(hideTimer);
      workspace.removeEventListener("pointerover", enter);
      workspace.removeEventListener("pointerout", leave);
    };
  }, [suggestion?.key, visible, popup]);
  useEffect(() => {
    const scrollport = scrollportRef.current;
    if (!scrollport || !opened || !visible) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const instance = editor.current?.getInstance();
      if (!instance || !readyRef.current) return;
      // Prevent browser/WebView page zoom even when clamped at min/max document zoom.
      event.preventDefault();
      if (event.deltaY === 0) return;
      const current = instance.getZoom();
      const next = computeNextZoom(current, event.deltaY, event.deltaMode);
      if (next !== Math.round(current)) {
        instance.setZoom(next);
        completion.current?.reposition();
      }
    };
    scrollport.addEventListener("wheel", onWheel, { passive: false });
    return () => scrollport.removeEventListener("wheel", onWheel);
  }, [opened, visible]);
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
    const requestClose = () => {
      if (!unsavedRef.current || !openedRef.current) {
        void api.call("confirm_app_close").catch(() => {});
        return;
      }
      onShowDocumentsRef.current();
      closeReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPopup(false);
      setPassive(false);
      setMenu(undefined);
      setClosePromptError("");
      setClosePrompt("open");
    };
    window.addEventListener("docpilot:close-requested", requestClose);
    let unlistenClose: (() => void) | undefined;
    if (!api.demo) {
      void listen("docpilot:close-requested", requestClose).then((fn) => {
        unlistenClose = fn;
      }).catch(() => {});
    }
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("docpilot:close-requested", requestClose);
      unlistenClose?.();
      completion.current?.dispose();
      discardStagedDocument();
    };
  }, []);
  useEffect(() => {
    void api.call("set_unsaved_changes", { hasUnsaved: modified }).catch(() => {});
  }, [modified]);
  useEffect(() => {
    if (closePrompt === "open") {
      closeSaveRef.current?.focus();
    }
  }, [closePrompt]);
  function connectCompletion() {
    completion.current?.dispose();
    completion.current = undefined;
    const instance = editor.current?.getInstance();
    const sessionId = identity.current.docId;
    if (!instance || !sessionId || !skillHash || !consentRef.current) return;
    const epoch = switchEpoch.current;
    const completionCore = core.current;
    completion.current = new AutocompleteController(
      instance,
      sessionId,
      skillHash,
      async (context, signal, manual, onCompaction) => {
        await flushDecisions();
        if (
          !consentRef.current ||
          popupOpen.current ||
          epoch !== switchEpoch.current
        )
          throw new Error("AI context changed.");
        const request = {
          ...newRequest(
            provider,
            "autocomplete",
            "Continue at the caret with a short plain-text suffix.",
          ),
          ...inferenceParams(continuationProfile),
          docId: sessionId,
          snapshot: crypto.randomUUID(),
          manual,
          blockId: context.blockId,
          offset: context.offset,
          context: {
            preceding: context.preceding,
            following: context.following,
            fullDocument: context.fullDocument,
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
          activeContextRequest.current = request.requestId;
          setContextModel(continuationProfile.model);
          const response = await api.call("request_completion", { request, onProgress: (event) => { requestProgress(request.requestId,event.stage); onCompaction(event.stage === "compacting"); } });
          if (signal.aborted || epoch !== switchEpoch.current)
            throw new Error("Completion cancelled");
          assertResponse(response, request, skillHash);
          const { validate } = await loadProtocolModule();
          validate("completion", response.output);
          const suffix = (response.output as Completion).suffix;
          continuationTurns.current.set(JSON.stringify([context.revision,context.blockId,context.offset,suffix]),request.requestId);
          setSessionRefresh((v) => v + 1);
          return (response.output as Completion).suffix;
        } finally {
          if (activeContextRequest.current === request.requestId) { setCompacting(false); activeContextRequest.current = ""; }
          signal.removeEventListener("abort", cancel);
        }
      },
      (value) => {
        setSuggestion(value);
        if (value) setPassive(false);
      },
      JSON.stringify([provider, inferenceParams(continuationProfile)]),
      setCompletionNotice,
      (notice) => {
        if (completionCore) completionCore.publicationBlocked = true;
        if (core.current === completionCore) setError(notice);
      },
      (baselineRevision, restoredRevision) => {
        if (core.current !== completionCore) return;
        completionCore?.rebaseAfterPreviewRollback(
          baselineRevision,
          restoredRevision,
        );
        if (undoRevisionRef.current === baselineRevision)
          recordUndoRevision(restoredRevision);
      },
      async (accepted) => {
        const turn = continuationTurns.current.get(continuationKey(accepted));
        let appliedCount = 0;
        if (turn && completionCore) {
          let edits: AppliedEdit[] = [];
          try {
            const after = await readHistoryBlock(completionCore.doc, accepted.context.blockId);
            edits = [{ id: crypto.randomUUID(), target: accepted.context.blockId, createdAt: Date.now(), operations: ["autocomplete"], before: null, after: [after], continuation: { offset: accepted.context.offset, suffix: accepted.suffix } }];
            appliedCount = edits.length;
          } catch (e) { setError(message(e)); }
          if (appliedCount) {
            modifiedRef.current = true;
            unsavedRef.current = true;
            setModified(true);
          }
          rememberDecision(sessionId,turn,"accepted",[accepted.context.blockId],{ edits });
        }
        setSessionRefresh((v) => v + 1);
        if (appliedCount && autoSaveAiRef.current) triggerAutoSave();
      },
    );
  }
  function load(next: OpenedDocument) {
    overlayEpoch.current++;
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
    setHydratedFrom(0);
    setSuggestion(undefined);
    setPopup(false);
    setPassive(false);
    setContext(undefined);
    setScope(false);
    setMenu(undefined);
    setError("");
    setDiskStatus("Working copy opened. Original untouched.");
    setOpened(next);
    setLoadKey((n) => n + 1);
    setSessionRefresh((v) => v + 1);
    setSessions((old) => [
      ...old.filter((s) => s.id !== next.session.id),
      next.session,
    ]);
  }
  async function open(sessionId?: string) {
    if (savingRef.current || mutating.current) return;
    if (
      unsavedRef.current &&
      !window.confirm(
        "Replace the current working copy? Edits since the last saved checkpoint will be lost. Save a checkpoint first to keep them.",
      )
    )
      return;
    if (unsavedRef.current && opened) {
      pendingDecisions.current = pendingDecisions.current.filter((item) => item.docId !== opened.session.id);
      if (decisionFlush.current) {
        await decisionFlush.current.catch(() => {});
      }
      setMemoryError("");
      await api.call("discard_unsaved_session_changes", { docId: opened.session.id }).catch(() => {});
    }
    setError("");
    setSaving(true);
    savingRef.current = true;
    // Preload the SuperDoc module while the open request is in flight; only spin up an
    // offscreen warmup instance in native mode if the OS file dialog stays open.
    let warmupTimer: number | undefined;
    if (!sessionId) {
      void loadSuperDocModule();
      if (!api.demo) {
        warmupTimer = window.setTimeout(() => void warmSuperDocEngine(), 150);
      }
    }
    try {
      let next: OpenedDocument | null;
      if (sessionId) {
        const cached = prefetchedDocs.current.get(sessionId);
        if (cached && Date.now() - cached.fetchedAt < 500) {
          prefetchedDocs.current.delete(sessionId);
          next = await cached.promise;
        } else {
          prefetchedDocs.current.delete(sessionId);
          next = await api.call("resume_document", { sessionId });
        }
      } else {
        next = await api.call("open_document");
      }
      if (next) load(next);
    } catch (e) {
      setError(message(e));
    } finally {
      if (warmupTimer !== undefined) window.clearTimeout(warmupTimer);
      savingRef.current = false;
      setSaving(false);
    }
  }
  function triggerAutoSave() {
    if (!autoSaveAiRef.current || !openedRef.current || core.current?.publicationBlocked) return;
    if (savingRef.current || mutating.current) {
      autoSaveQueued.current = true;
      return;
    }
    void save(false, true);
  }
  async function save(publish: boolean, auto = false): Promise<boolean> {
    const current = openedRef.current;
    if (
      !current ||
      !editor.current ||
      !core.current ||
      savingRef.current ||
      mutating.current ||
      core.current.busy ||
      core.current.publicationBlocked
    )
      return false;
    savingRef.current = true;
    setSaving(true);
    // A background auto-save runs right after an accept, so it may only replace its own
    // earlier failure; wiping other errors would hide why the accept stopped short.
    if (auto) setError((shown) => (shown === saveError.current ? "" : shown));
    else setError("");
    setDiskStatus(publish ? "Preparing reviewed copy…" : "Saving checkpoint…");
    completion.current?.invalidate();
    task.cancel();
    try {
      await AutocompleteController.settledFor(editor.current?.getInstance());
      if (!publish && decisionFlush.current) {
        await decisionFlush.current.catch(() => {});
      }
      const bytes = modifiedRef.current
        ? await exportDocx(editor.current)
        : current.bytes;
      prefetchedDocs.current.delete(current.session.id);
      discardStagedDocument();
      const session = publish
        ? await api.call("publish_reviewed_copy", {
            sessionId: current.session.id,
            bytes,
          })
        : await api.call("save_working_copy_bytes", {
            sessionId: current.session.id,
            bytes,
          });
      if (!session) {
        setDiskStatus("Save cancelled. Edits kept.");
        return false;
      }
      setOpened((prev) => (prev && prev.session.id === session.id ? { ...prev, session } : prev));
      setSessions((old) => [
        ...old.filter((s) => s.id !== session.id),
        session,
      ]);
      setDiskStatus(
        publish ? "Reviewed copy saved." : "Working checkpoint saved.",
      );
      // Keep modifiedRef set: future exports must include live edits, rather than reusing the opening bytes.
      if (!publish) {
        setModified(false);
        unsavedRef.current = false;
      }
      return true;
    } catch (e) {
      setDiskStatus("Not saved. Your edits are still open.");
      saveError.current = `${message(e)}${String((e as { code?: string })?.code) === "collision" ? " Save Reviewed Copy again and choose a different filename." : ""}`;
      setError(saveError.current);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (autoSaveQueued.current) {
        autoSaveQueued.current = false;
        if (autoSaveAiRef.current && unsavedRef.current && !core.current?.publicationBlocked) {
          void save(false, true);
        }
      }
    }
  }
  function cancelClosePrompt() {
    setClosePrompt(false);
    setClosePromptError("");
    const target = closeReturnFocus.current;
    closeReturnFocus.current = null;
    target?.focus();
  }
  async function handleCloseSave() {
    if (closePrompt !== "open") return;
    setClosePrompt("saving");
    setClosePromptError("");
    try {
      await flushDecisions();
      const saved = await save(false);
      if (!saved) {
        setClosePrompt("open");
        setClosePromptError(t("editor.blockedAlert"));
        return;
      }
      setClosePrompt(false);
      await api.call("confirm_app_close");
    } catch (e) {
      setClosePrompt("open");
      setClosePromptError(message(e));
    }
  }
  async function handleCloseDiscard() {
    if (closePrompt !== "open") return;
    setClosePrompt("discarding");
    setClosePromptError("");
    try {
      const current = openedRef.current;
      if (current) {
        pendingDecisions.current = pendingDecisions.current.filter((item) => item.docId !== current.session.id);
        if (decisionFlush.current) {
          await decisionFlush.current.catch(() => {});
        }
        setMemoryError("");
        await api.call("discard_unsaved_session_changes", { docId: current.session.id });
        setSessionRefresh((v) => v + 1);
      }
      unsavedRef.current = false;
      setModified(false);
      if (api.demo && current) {
        const reverted = await api.call("resume_document", { sessionId: current.session.id });
        load(reverted);
      }
      setClosePrompt(false);
      await api.call("confirm_app_close");
    } catch (e) {
      setClosePrompt("open");
      setClosePromptError(message(e));
    }
  }
  async function run(
    instructionText = prompt,
    options?: { keepView?: boolean; followUp?: boolean },
  ) {
    if (
      !core.current ||
      !opened ||
      !skill.active ||
      !instructionText.trim() ||
      !connectionReady ||
      !consent ||
      task.busy ||
      savingRef.current ||
      mutating.current
    )
      return;
    completion.current?.invalidate();
    const previousAnswer = answer;
    if (!options?.keepView) {
      setReview(undefined);
      setAnswer(undefined);
    }
    setEditingInstruction(false);
    setError("");
    const epoch = switchEpoch.current;
    const askedAt = Date.now();
    await task.run(async (id, valid) => {
      await flushDecisions();
      await AutocompleteController.settledFor(editor.current?.getInstance());
      const scopedIds =
        !scope && context?.ids.length ? new Set(context.ids) : undefined;
      const [fullSnapshot, fullDocument] = await Promise.all([
        core.current!.snapshot(scopedIds),
        captureDocumentContext(core.current!.doc),
      ]);
      if (fullDocument.revision !== fullSnapshot.revision)
        throw new Error("The document changed while capturing AI context. Try again.");
      const snapshot = core.current!.restrictSnapshot(
        fullSnapshot,
        scopeTargets(fullSnapshot, context, scope, mode === "formatting"),
      );
      if (!valid() || epoch !== switchEpoch.current) return;
      setCoverage({ covered: snapshot.covered, total: snapshot.total });
      if (
        (mode === "edit" || mode === "formatting") &&
        !snapshot.targets.some((target) => target.allowed.length)
      )
        throw new Error(
          "This scope has no eligible paragraph. Human revisions, comments and unsupported paragraphs remain protected. Choose another scope.",
        );
      const action =
        mode === "chat" && references.root && consent ? "research" : mode;
      const request = {
        ...newRequest(provider, action, instructionText),
        ...inferenceParams(aiProfile),
        requestId: id,
        docId: opened.session.id,
        snapshot: snapshot.id,
        context: {
          fullDocument,
          selectedText: scope
            ? snapshot.targets.map((t) => t.text).join("\n")
            : (context?.excerpt ?? ""),
          scope: scope
            ? "Document (bounded)"
            : context?.collapsed
              ? "This paragraph"
              : `Selected paragraphs (${snapshot.targets.length})`,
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
      activeContextRequest.current = id;
      setContextModel(aiProfile.model);
      const response = await api.call("request_proposal", { request, onProgress: (event) => requestProgress(id,event.stage) }).finally(() => {
        completion.current?.clearCache();
        if (activeContextRequest.current === id) { setCompacting(false); activeContextRequest.current = ""; }
        setSessionRefresh((v) => v + 1);
      });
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
        const { validateProposal } = await loadProtocolModule();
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
        setActiveCard(0);
        setAllChanges(false);
        setReview({ requestId: request.requestId, snapshot, proposal, sources: response.sources });
        if (response.warnings?.length) task.setNotice(response.warnings.join(" "));
      } else {
        const { validate } = await loadProtocolModule();
        validate("answer", response.output);
        const output = response.output as Answer;
        if (
          output.snapshot !== snapshot.id ||
          output.sources.some(
            (id) => !response.sources.some((s) => s.id === id),
          )
        )
          throw new Error("AI returned an unverified citation.");
        const earlier = options?.followUp
          ? undefined
          : await savedChat(request.docId, request.requestId);
        if (!valid() || epoch !== switchEpoch.current) return;
        if (options?.followUp && previousAnswer) {
          setAnswerHistory((turns) => [...turns, previousAnswer]);
          pendingFollowUpRef.current = undefined;
          setPendingFollowUp(undefined);
        }
        if (earlier) setAnswerHistory(earlier);
        setAnswer({
          id: request.requestId,
          question: instructionText,
          instruction: !options?.followUp,
          askedAt,
          answeredAt: Date.now(),
          text: output.text,
          sources: response.sources.filter((s) =>
            output.sources.includes(s.id),
          ),
        });
      }
    });
  }
  useEffect(() => {
    if (answer) return;
    setAnswerHistory([]);
    setCitations([]);
    setFollowUp("");
    setEditingCitation(undefined);
    pendingFollowUpRef.current = undefined;
    setPendingFollowUp(undefined);
  }, [answer]);
  useEffect(() => {
    if (editingCitation) citationCommentRef.current?.focus();
  }, [editingCitation]);
  useLayoutEffect(() => {
    // The popover body mounts in the same render as a resumed chat, so pin before paint.
    if (!scrollToLatest.current || !answer || !answerViewport) return;
    const viewport = answerViewport;
    const thread = viewport.querySelector(".chat-thread");
    // Wait until the chat thread has actually mounted (not a Suspense fallback) before consuming.
    if (!thread) return;
    scrollToLatest.current = false;
    const pin = () => {
      viewport.scrollTop = viewport.scrollHeight;
    };
    pin();
    // The bubble takes its saved size and the answers their final layout after this render,
    // which would leave the reader at the top. Stay on the newest turn until that settles, unless
    // the reader starts scrolling first.
    const resize = new ResizeObserver(pin);
    resize.observe(viewport);
    resize.observe(thread);
    const stop = () => {
      resize.disconnect();
      window.clearTimeout(timer);
      for (const type of ["wheel", "pointerdown", "keydown", "touchstart"])
        viewport.removeEventListener(type, stop);
    };
    const timer = window.setTimeout(stop, 1500);
    for (const type of ["wheel", "pointerdown", "keydown", "touchstart"])
      viewport.addEventListener(type, stop, { passive: true });
    return stop;
  }, [answerViewport, answer?.id]);
  useEffect(() => {
    // A resumed chat opens at its end instead; showing the start of a long newest answer would
    // leave the reader above the follow-up box.
    if (!answer || !answerHistory.length || answer.id === resumedAnswerId.current) return;
    answerViewport
      ?.querySelector(".answer-turn:last-of-type")
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
    // Only a newly arrived follow-up answer should move the reading position.
  }, [answer?.id]);
  // For long resumed chats, render the visible newest tail immediately on frame 1 so the
  // dialog paints and pins at O(1) cost, then hydrate older offscreen turns in small slices
  // while preserving scroll position with zero jump.
  const hydrationScrollAnchor = useRef<{
    scrollHeight: number;
    pinnedBottom: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const anchor = hydrationScrollAnchor.current;
    const vp = answerViewport;
    if (!anchor || !vp) return;
    hydrationScrollAnchor.current = null;
    if (anchor.pinnedBottom) {
      vp.scrollTop = vp.scrollHeight;
    } else {
      const delta = vp.scrollHeight - anchor.scrollHeight;
      if (delta !== 0) vp.scrollTop += delta;
    }
  }, [hydratedFrom, answerViewport]);
  useEffect(() => {
    if (!popup || !answer || hydratedFrom <= 0) return;
    let cancelled = false;
    let timer: number | undefined;
    let raf: number | undefined;
    const captureAnchor = () => {
      const vp = answerViewport;
      if (!vp) return;
      const pinnedBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight <= 24;
      hydrationScrollAnchor.current = { scrollHeight: vp.scrollHeight, pinnedBottom };
    };
    const schedule = () => {
      raf = window.requestAnimationFrame(() => {
        if (cancelled) return;
        timer = window.setTimeout(() => {
          if (cancelled) return;
          captureAnchor();
          setHydratedFrom((prev) => Math.max(0, prev - 6));
        }, 16);
      });
    };
    schedule();
    const vp = answerViewport;
    const onScroll = () => {
      if (!vp || cancelled) return;
      if (vp.scrollTop < vp.scrollHeight * 0.5) {
        captureAnchor();
        setHydratedFrom(0);
      }
    };
    vp?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelled = true;
      if (raf !== undefined) window.cancelAnimationFrame(raf);
      if (timer !== undefined) window.clearTimeout(timer);
      vp?.removeEventListener("scroll", onScroll);
    };
  }, [popup, answer, hydratedFrom, answerViewport]);
  const editingCitationItem = citations.find(
    (item) => item.id === editingCitation,
  );
  const canCiteRef = useRef(true);
  canCiteRef.current = !task.busy && !saving && !changing;
  /** Adds a quote from the answer or the document to the follow-up and opens its comment. */
  const citeIntoFollowUp = useCallback((citation: ChatCitation) => {
    if (!canCiteRef.current) return false;
    setCitations((current) => [...current, citation]);
    setEditingCitation(citation.id);
    return true;
  }, []);
  /** Scrolls the editor to a document quote and selects it again. */
  async function revealDocumentCitation(citation: DocumentCitation) {
    const instance = editor.current?.getInstance();
    if (!instance) return;
    try {
      const shown = await instance.ui.viewport.scrollIntoView({
        target: citation.scrollTarget,
        block: "center",
        behavior: "smooth",
      });
      const selected = shown.success
        ? await instance.ui.selection.applyAndWait(citation.documentTarget)
        : undefined;
      if (!selected?.ok) task.setNotice(t("editor.documentQuoteUnavailable"));
    } catch {
      task.setNotice(t("editor.documentQuoteUnavailable"));
    }
  }
  function saveCitationComment(id: string, comment: string) {
    const trimmed = comment.trim();
    const next = citations.map((item) =>
      item.id === id ? { ...item, comment: trimmed || undefined } : item,
    );
    setCitations(next);
    setEditingCitation(undefined);
    followUpRef.current?.focus();
    return next;
  }
  function clampBubbleSize(size: BubbleSize): BubbleSize {
    const maxWidth = bubblePos.maxWidth;
    return {
      width: Math.round(
        Math.max(Math.min(bubbleMinWidth, maxWidth), Math.min(size.width, maxWidth)),
      ),
      height: Math.round(
        Math.max(bubbleMinHeight, Math.min(size.height, bubblePos.maxHeight)),
      ),
    };
  }
  function startBubbleResize(event: ReactPointerEvent<HTMLDivElement>) {
    const bubble = popupRef.current;
    if (!bubble || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const rect = bubble.getBoundingClientRect();
    // Dragging away from the fixed edge grows the bubble, so the horizontal
    // direction flips when the bubble is anchored on its right side.
    const grow = bubblePos.fixedEdge === "left" ? 1 : -1;
    const start = { x: event.clientX, y: event.clientY };
    let next: BubbleSize | undefined;
    const move = (moveEvent: PointerEvent) => {
      next = clampBubbleSize({
        width: rect.width + grow * (moveEvent.clientX - start.x),
        height: rect.height + (moveEvent.clientY - start.y),
      });
      setBubbleSize(next);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (next) writeBubbleSize(next);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }
  function sendFollowUp(pending = citations) {
    const message = formatCitedMessage(
      pending,
      followUp,
      t("editor.documentQuoteLabel"),
    );
    if (!message.trim() || !answer || task.busy) return false;
    const entry: PendingFollowUp = {
      question: message,
      draft: followUp,
      citations: pending,
      startedAt: Date.now(),
    };
    pendingFollowUpRef.current = entry;
    setPendingFollowUp(entry);
    setFollowUp("");
    setCitations([]);
    setEditingCitation(undefined);
    requestAnimationFrame(() =>
      answerViewport?.scrollTo({
        top: answerViewport.scrollHeight,
        behavior: "smooth",
      }),
    );
    void run(message, { keepView: true, followUp: true }).finally(() =>
      restoreFollowUp(entry),
    );
    return true;
  }
  /** Puts an unanswered follow-up back into the composer. A run that
   *  answered it has already cleared the pending entry, so this is a no-op. */
  function restoreFollowUp(entry: PendingFollowUp) {
    if (pendingFollowUpRef.current !== entry) return;
    pendingFollowUpRef.current = undefined;
    setPendingFollowUp(undefined);
    // The composer stays editable during a run, so keep anything typed since.
    setFollowUp((current) =>
      current.trim() ? `${entry.draft}\n\n${current}` : entry.draft,
    );
    setCitations((current) => [...entry.citations, ...current]);
    requestAnimationFrame(() => followUpRef.current?.focus());
  }
  function stopAnswer() {
    task.cancel();
    task.setNotice(t("editor.cancelledNotice"));
    const entry = pendingFollowUpRef.current;
    if (entry) restoreFollowUp(entry);
  }
  async function accept(targets?: string[]) {
    if (!review || !core.current || mutating.current || savingRef.current)
      return;
    setChanging(true);
    mutating.current = true;
    setError("");
    completion.current?.invalidate();
    let appliedEdits = false;
    try {
      await AutocompleteController.settledFor(editor.current?.getInstance());
      const selected = review.proposal.ops.filter(
        (op) => !targets || targets.includes(op.target),
      );
      const edits = await core.current.apply(
        { ...review.proposal, ops: selected },
        trackAiChanges,
        new Set(review.sources.map((s) => s.id)),
      );
      if (edits.length) {
        appliedEdits = true;
        modifiedRef.current = true;
        unsavedRef.current = true;
        setModified(true);
      }
      if (opened) rememberDecision(opened.session.id,review.requestId,"accepted",selected.map((op) => op.target),{ edits });
      undoTurn.current = edits.length ? { requestId: review.requestId, targets: selected.map((op) => op.target), edits } : undefined;
      recordUndoRevision(edits.length ? (await core.current.doc.blocks.list({ limit: 1 })).revision : undefined);
      const remaining = review.proposal.ops.filter(
        (op) => targets && !targets.includes(op.target),
      );
      if (appliedEdits && !remaining.length) setContext(undefined);
      setReview(undefined);
      task.setNotice(
        t(edits.length ? "history.accepted" : "history.noChanges"),
      );
      if (remaining.length) {
        const full = await core.current.snapshot();
        const next = core.current.restrictSnapshot(
          full,
          full.targets.filter((t) =>
            review.snapshot.targets.some(
              (before) => before.nativeId === t.nativeId,
            ),
          ),
        );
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
          after.allowed = after.allowed.filter((operation) =>
            before.allowed.includes(operation),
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
    if (appliedEdits && autoSaveAiRef.current) triggerAutoSave();
  }
  async function undo() {
    if (!core.current || !undoRevision || mutating.current || savingRef.current)
      return;
    mutating.current = true;
    setChanging(true);
    setError("");
    completion.current?.invalidate();
    setReview(undefined);
    let undoneOk = false;
    try {
      await AutocompleteController.settledFor(editor.current?.getInstance());
      if (
        (await core.current.doc.blocks.list({ limit: 1 })).revision !==
        undoRevisionRef.current
      )
        throw new Error(
          "The document changed after the DocPilot edit. Use the editor history to undo manually.",
        );
      const turnAnchors = [];
      for (const edit of undoTurn.current?.edits ?? []) {
        const anchor = await insertionAnchor(core.current.doc, edit, []);
        if (anchor) turnAnchors.push(anchor);
      }
      await core.current.undo();
      if (opened && undoTurn.current) rememberDecision(opened.session.id,undoTurn.current.requestId,"undone",undoTurn.current.targets,{undoneEditIds:undoTurn.current.edits.map((edit) => edit.id),anchors:turnAnchors.length ? turnAnchors : undefined});
      modifiedRef.current = true;
      unsavedRef.current = true;
      setModified(true);
      recordUndoRevision(undefined);
      undoneOk = true;
    } catch (e) {
      setError(message(e));
    } finally {
      mutating.current = false;
      setChanging(false);
    }
    if (undoneOk && autoSaveAiRef.current) triggerAutoSave();
  }
  async function undoHistory(row: HistoryRow, remaps: BlockRemap[]) {
    const activeCore = core.current;
    if (!opened || !activeCore || !row.edit || mutating.current || savingRef.current) return;
    if (changeHighlightRow.current === row.id) clearChangeHighlight();
    mutating.current = true;
    setChanging(true);
    setError("");
    task.cancel();
    completion.current?.invalidate();
    setReview(undefined);
    setAnswer(undefined);
    setHydratedFrom(0);
    setPopup(false);
    setPassive(false);
    setMenu(undefined);
    let undoneOk = false;
    try {
      await AutocompleteController.settledFor(editor.current?.getInstance());
      await flushDecisions();
      if (core.current !== activeCore) throw new Error("history.missing");
      const anchor = await insertionAnchor(activeCore.doc, row.edit, remaps);
      const restored = await undoAppliedEdit(activeCore.doc, row.edit, remaps);
      activeCore.invalidateSnapshots();
      rememberDecision(opened.session.id, row.turn.requestId, "undone", [row.edit.target], { undoneEditIds: [row.edit.id], remaps: restored, anchors: anchor ? [anchor] : undefined });
      modifiedRef.current = true;
      unsavedRef.current = true;
      setModified(true);
      recordUndoRevision(undefined);
      task.setNotice(t("history.undoSuccess"));
      undoneOk = true;
    } catch (e) {
      if (e instanceof UndoRecoveryError) activeCore.publicationBlocked = true;
      const detail = message(e);
      setError(detail.startsWith("history.") ? t(detail as TranslationKey) : detail);
      throw e;
    } finally {
      mutating.current = false;
      setChanging(false);
      setSessionRefresh((v) => v + 1);
    }
    if (undoneOk && autoSaveAiRef.current) triggerAutoSave();
  }
  async function redoHistory(row: HistoryRow, remaps: BlockRemap[]) {
    const activeCore = core.current;
    if (!opened || !activeCore || !row.edit || mutating.current || savingRef.current) return;
    if (changeHighlightRow.current === row.id) clearChangeHighlight();
    mutating.current = true;
    setChanging(true);
    setError("");
    task.cancel();
    completion.current?.invalidate();
    setReview(undefined);
    setAnswer(undefined);
    setHydratedFrom(0);
    setPopup(false);
    setPassive(false);
    setMenu(undefined);
    let redoneOk = false;
    try {
      await AutocompleteController.settledFor(editor.current?.getInstance());
      await flushDecisions();
      if (core.current !== activeCore) throw new Error("history.redoMissing");
      const redone = await reapplyUndoneEdit(activeCore.doc, row.edit, row.anchor, remaps);
      activeCore.invalidateSnapshots();
      rememberDecision(opened.session.id, row.turn.requestId, "redone", [row.edit.target], { redoneEditIds: [row.edit.id], edits: [redone.edit], remaps: redone.remaps });
      modifiedRef.current = true;
      unsavedRef.current = true;
      setModified(true);
      recordUndoRevision(undefined);
      task.setNotice(t("history.redoSuccess"));
      redoneOk = true;
    } catch (e) {
      if (e instanceof UndoRecoveryError) activeCore.publicationBlocked = true;
      const detail = message(e);
      setError(detail.startsWith("history.") ? t(detail as TranslationKey) : detail);
      throw e;
    } finally {
      mutating.current = false;
      setChanging(false);
      setSessionRefresh((v) => v + 1);
    }
    if (redoneOk && autoSaveAiRef.current) triggerAutoSave();
  }
  const locked = saving || changing;
  const blocked = core.current?.publicationBlocked;
  const cards = review
    ? coalesceCards(review.proposal).sort(
        (a, b) =>
          review.snapshot.targets.find((t) => t.handle === a.target)!.ordinal -
          review.snapshot.targets.find((t) => t.handle === b.target)!.ordinal,
      )
    : [];
  useEffect(
    () =>
      setActiveCard((index) => Math.min(index, Math.max(0, cards.length - 1))),
    [cards.length],
  );
  const selectedCard =
    cards[Math.min(activeCard, Math.max(0, cards.length - 1))];
  const target =
    selectedCard &&
    review?.snapshot.targets.find((t) => t.handle === selectedCard.target);
  const scopeLabel = scope
    ? t("editor.scope.document")
    : context?.collapsed
      ? t("editor.scope.thisParagraph")
      : context
        ? t("editor.scope.selectedParagraphs", { count: context.ids.length })
        : t("editor.scope.chooseBody");
  function editorFocus() {
    const instance = editor.current?.getInstance();
    if (context) instance?.ui.selection.apply(context.target);
    document
      .querySelector<HTMLElement>(
        '.production-editor [role="textbox"][aria-label="SuperDoc body (v2)"]',
      )
      ?.focus();
  }
  function reviewSharing() {
    resumeComposer.current = true;
    onSharing();
  }
  function collapse() {
    overlayEpoch.current++;
    setPopup(false);
    setPassive(false);
    editorFocus();
  }
  const canFollowCursor =
    popup &&
    !review &&
    !answer &&
    !task.busy &&
    !locked;
  const canFollowCursorRef = useRef(canFollowCursor);
  canFollowCursorRef.current = canFollowCursor;
  async function capture(
    mode: "explicit" | "passive" | "follow" = "explicit",
    quiet = false,
  ) {
    const instance = editor.current?.getInstance();
    if (!instance || !readyRef.current || composing.current) return;
    const generation = ++captureEpoch.current;
    if (mode === "explicit") setContext(undefined);
    try {
      await AutocompleteController.settledFor(editor.current?.getInstance());
      const next = await captureInline(instance);
      if (
        generation !== captureEpoch.current ||
        (popupOpen.current && mode === "passive") ||
        (mode === "follow" && !canFollowCursorRef.current)
      )
        return;
      setCoverage(next.coverage);
      const native = instance.ui.selection.getSnapshot();
      if (native.activeCommentIds.length || native.activeChangeIds.length) {
        setPassive(false);
        if (mode === "explicit" && !quiet)
          task.setNotice(
            "This paragraph contains a human revision or comment. Choose another body paragraph, or explicitly choose Document (bounded).",
          );
        else if (mode === "follow") setContext(undefined);
        return;
      }
      setContext(next);
      setCoverage(next.coverage);
      if (mode === "passive") setPassive(true);
    } catch (e) {
      if (mode === "explicit") {
        setContext(undefined);
        if (!quiet) task.setNotice(message(e));
      } else if (mode === "follow") {
        setContext(undefined);
      }
    }
  }
  useEffect(() => {
    if (!popup || (!review && !answer)) setEditingInstruction(false);
  }, [popup, review, answer]);
  useEffect(() => {
    if (!ready || !visible || !canFollowCursor) return;
    const instance = editor.current?.getInstance();
    if (!instance) return;
    const keyOf = (snapshot: ReturnType<typeof instance.ui.selection.getSnapshot>) =>
      JSON.stringify({
        target: snapshot.selectionTarget,
        comments: snapshot.activeCommentIds,
        changes: snapshot.activeChangeIds,
        table: snapshot.tableSelection ?? null,
      });
    const initial = instance.ui.selection.getSnapshot();
    let lastKey = initial.status === "ready" ? keyOf(initial) : "";
    if (initial.status === "ready") {
      const currentTarget = JSON.stringify(contextRef.current?.target ?? null);
      const liveTarget = JSON.stringify(initial.selectionTarget ?? null);
      if (
        liveTarget !== "null" &&
        currentTarget !== liveTarget &&
        canFollowCursorRef.current
      ) {
        void capture("follow");
      }
    }
    const unsubscribe = instance.ui.selection.subscribe(({ snapshot }) => {
      if (snapshot.status !== "ready") return;
      const key = keyOf(snapshot);
      if (key === lastKey) return;
      lastKey = key;
      if (canFollowCursorRef.current) void capture("follow");
    });
    return () => unsubscribe();
  }, [ready, visible, canFollowCursor]);
  function toggleMenu(next: "file" | "demo") {
    overlayEpoch.current++;
    completion.current?.invalidate();
    setPassive(false);
    setPopup(false);
    setMenu(menu === next ? undefined : next);
  }
  /** Opens the AI composer. The toolbar button starts in Document (bounded)
   *  scope; the inline pill keeps the current paragraph or selection. */
  /** Saved chat answers for a document, oldest first. A read failure shows a notice and yields
   *  none, so a lost history never blocks a new question. */
  async function savedChat(docId: string, except?: string): Promise<AnswerTurn[]> {
    try {
      const turns = await api.call("get_session_chat", { docId });
      return turns
        .filter((turn) => turn.requestId !== except)
        .map((turn) => ({
          id: turn.requestId,
          question: turn.question,
          text: turn.text,
          sources: turn.sources,
        }));
    } catch (error) {
      task.setNotice(t("editor.chatHistoryUnavailable", { error: message(error) }));
      return [];
    }
  }
  /** Opens the AI popup. From the document bar it resumes the saved chat when there is one. */
  async function showComposer(documentScope = false) {
    const generation = ++overlayEpoch.current;
    completion.current?.invalidate();
    setPassive(false);
    setMenu(undefined);
    try {
      let resumed = false;
      if (!review && !answer && !task.busy) {
        setScope(documentScope);
        // Reading the saved chat needs no provider, so it resumes before the startup connection
        // probe finishes; the thread's footer says what blocks a follow-up until then.
        const resumable = documentScope && opened && skill.active;
        const activeCore = core.current;
        if (resumable) {
          // The caret paragraph anchors the bubble's tail; capture it without making the resumed
          // chat wait for the paragraph projection.
          const captured = capture("explicit", documentScope);
          // Load Markdown in parallel with savedChat so <Suspense> never suspends during chat resume.
          const [earlier] = await Promise.all([
            savedChat(opened.session.id),
            loadMarkdownModule(),
          ]);
          if (generation !== overlayEpoch.current) return;
          const latest = earlier.at(-1);
          if (latest) {
            if (activeCore) {
              // Refresh coverage asynchronously so opening a resumed chat never waits on blocks.list.
              void activeCore.getCoverage().then((cov) => {
                if (generation === overlayEpoch.current) setCoverage(cov);
              }).catch(() => {});
            }
            // A follow-up runs in the current mode, so a resumed chat must not continue as an edit.
            setMode((current) => (current === "research" ? current : "chat"));
            setHydratedFrom(earlier.length > 4 ? earlier.length - 4 : 0);
            setAnswerHistory(earlier.slice(0, -1));
            setAnswer(latest);
            scrollToLatest.current = true;
            resumedAnswerId.current = latest.id;
            resumed = true;
          } else {
            await captured;
            if (generation !== overlayEpoch.current) return;
            if (activeCore && !contextRef.current?.coverage) {
              const cov = await activeCore.getCoverage();
              if (generation === overlayEpoch.current) setCoverage(cov);
            }
          }
        } else {
          await Promise.all([
            capture("explicit", documentScope),
            loadMarkdownModule(),
          ]);
          if (generation !== overlayEpoch.current) return;
          if (activeCore && !contextRef.current?.coverage) {
            const cov = await activeCore.getCoverage();
            if (generation === overlayEpoch.current) setCoverage(cov);
          }
        }
      } else {
        await loadMarkdownModule();
      }
      if (generation !== overlayEpoch.current) return;
      // Pre-size bubble width before mounting so a long resumed chat lays out once at its
      // final docked width instead of reflowing every turn and table after useLayoutEffect.
      const preferredMax = review || answer || resumed ? 420 : 372;
      const chosen = bubbleSizeRef.current;
      const expectedWidth = chosen
        ? Math.max(bubbleMinWidth, Math.min(chosen.width, Math.max(240, window.innerWidth - 24)))
        : Math.min(preferredMax, Math.max(240, window.innerWidth - 24));
      setBubblePos((prev) =>
        prev.width === expectedWidth && prev.side === aiPanelSide
          ? prev
          : { ...prev, width: expectedWidth, side: aiPanelSide },
      );
      setPopup(true);
      // When opening a fresh composer, warm full-document projection after paint while the
      // user types their instruction so Ask / Preview changes hits the cache or coalesces.
      // Resumed chats already get context measurement from DocumentSessionFooter.
      const warmDoc = !resumed ? core.current?.doc : undefined;
      if (warmDoc) {
        window.setTimeout(() => {
          if (generation === overlayEpoch.current && core.current?.doc === warmDoc) {
            void captureDocumentContext(warmDoc).catch(() => {});
          }
        }, 50);
      }
      requestAnimationFrame(() => {
        if (generation !== overlayEpoch.current) return;
        (resumed ? followUpRef : promptRef).current?.focus();
      });
    } catch (error) {
      if (generation === overlayEpoch.current) task.setNotice(message(error));
    }
  }
  async function manualContinuation(savedContext?: InlineContext) {
    if (!consent || !connectionReady || !skill.active || locked || task.busy)
      return;
    const instance = editor.current?.getInstance(),
      activeCore = core.current,
      controller = completion.current;
    if (manualRequest.current !== undefined) return;
    if (!instance || !activeCore || !controller) {
      setCompletionNotice(t("editor.continuationUnavailable"));
      return;
    }
    const generation = ++overlayEpoch.current;
    manualRequest.current = generation;
    setCompletionPending(true);
    setCompletionNotice("");
    const selectionGeneration = captureEpoch.current;
    try {
      if (savedContext) {
        if (!savedContext.collapsed)
          throw new Error(t("editor.continuationNeedsCaret"));
        if (
          (await activeCore.doc.blocks.list({ limit: 1 })).revision !==
          savedContext.revision
        )
          throw new Error(t("editor.continuationNeedsCaret"));
        // Focus first: focusing the editor can restore its previous browser selection.
        document
          .querySelector<HTMLElement>(
            '.production-editor [aria-label="SuperDoc body (v2)"]',
          )
          ?.focus({ preventScroll: true });
        const applied = await instance.ui.selection.applyAndWait(
          savedContext.target,
        );
        if (!applied.ok) throw new Error(t("editor.continuationNeedsCaret"));
      }
      const caret = await controller.capture();
      if (!caret) throw new Error(t("editor.continuationNeedsCaret"));
      if (
        generation !== overlayEpoch.current ||
        activeCore !== core.current ||
        selectionGeneration !== captureEpoch.current
      )
        return;
      setPopup(false);
      popupOpen.current = false;
      setPassive(false);
      await controller.trigger();
    } catch (error) {
      if (generation === overlayEpoch.current)
        setCompletionNotice(message(error));
    } finally {
      if (manualRequest.current === generation) {
        manualRequest.current = undefined;
        setCompletionPending(false);
      }
    }
  }
  function cancelContinuation() {
    overlayEpoch.current++;
    dismissContinuation();
    manualRequest.current = undefined;
    setCompletionPending(false);
  }
  function clearHighlight() {
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = undefined;
    highlightBlockIds.current = [];
    try {
      paragraphHighlight.current?.clear();
    } catch {
      paragraphHighlight.current = undefined;
    }
  }
  function clearChangeHighlight() {
    changeHighlightRow.current = undefined;
    try {
      changeHighlight.current?.clear();
    } catch {
      changeHighlight.current = undefined;
    }
  }
  /**
   * Paints a history change's added text green and marks where removed text
   * used to be. Removed text no longer exists in the document, so it cannot be
   * painted itself; the edge of the neighbouring character carries a red bar
   * and the history bubble shows the removed words.
   */
  function paintChangeHighlight(
    rowId: string,
    blocks: { blockId: string; added: { start: number; end: number }[]; removed: number[]; length: number }[],
  ) {
    clearChangeHighlight();
    const instance = editor.current?.getInstance();
    if (!instance || !readyRef.current) return;
    const targets = blocks.flatMap(({ blockId, added, removed, length }) => [
      ...added
        .filter(({ start, end }) => end > start)
        .map((range) => ({
          target: { kind: "text" as const, blockId, range },
          className: "docpilot-change-added",
        })),
      ...removed
        .filter(() => length > 0)
        .map((offset) =>
          offset > 0
            ? {
                target: { kind: "text" as const, blockId, range: { start: offset - 1, end: offset } },
                className: "docpilot-change-removed-after",
              }
            : {
                target: { kind: "text" as const, blockId, range: { start: 0, end: 1 } },
                className: "docpilot-change-removed-before",
              },
        ),
    ]);
    if (!targets.length) return;
    try {
      // Registering a decoration layer repaints the page and drops the block
      // highlight painted just before, so the layer is created once and reused.
      changeHighlight.current ??= instance.ui.decorations.highlight(
        "docpilot-history-change",
        { scope: "text" },
      );
      changeHighlight.current.replace(targets);
      changeHighlightRow.current = rowId;
    } catch {
      changeHighlight.current = undefined;
    }
  }
  function focusHistoryRow(rowId?: string) {
    if (changeHighlightRow.current && changeHighlightRow.current !== rowId)
      clearChangeHighlight();
  }
  function disposeHighlight() {
    changeHighlightRow.current = undefined;
    try {
      changeHighlight.current?.dispose();
    } catch {
      // Ignore cleanup failures after the underlying SuperDoc instance is torn down.
    }
    changeHighlight.current = undefined;
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = undefined;
    highlightBlockIds.current = [];
    try {
      paragraphHighlight.current?.dispose();
    } catch {
      // Ignore cleanup failures after the underlying SuperDoc instance is torn down.
    }
    paragraphHighlight.current = undefined;
  }
  function paintParagraphHighlight(blockIds: string[], pulse: boolean) {
    const instance = editor.current?.getInstance();
    if (!instance || !readyRef.current || !blockIds.length) {
      clearHighlight();
      return;
    }
    try {
      if (!paragraphHighlight.current) {
        paragraphHighlight.current = instance.ui.decorations.highlight(
          "docpilot-paragraph-reveal",
          {
            className: "docpilot-paragraph-highlight",
            scope: "block",
          },
        );
      }
      window.clearTimeout(pulseTimer.current);
      pulseTimer.current = undefined;
      highlightBlockIds.current = [...blockIds];
      const pulseClass = pulse
        ? `docpilot-paragraph-highlight docpilot-paragraph-pulse-${(pulseParity.current ^= 1)}`
        : "docpilot-paragraph-highlight";
      paragraphHighlight.current.replace(
        blockIds.map((blockId) => ({
          target: {
            kind: "text" as const,
            blockId,
            range: { start: 0, end: 0 },
          },
          className: pulseClass,
        })),
      );
      if (pulse) {
        const expected = [...blockIds];
        pulseTimer.current = window.setTimeout(() => {
          pulseTimer.current = undefined;
          if (
            popupOpen.current &&
            highlightBlockIds.current.length === expected.length &&
            highlightBlockIds.current.every((id, i) => id === expected[i])
          ) {
            paintParagraphHighlight(expected, false);
          } else if (!popupOpen.current) {
            clearHighlight();
          }
        }, 1400);
      }
    } catch {
      paragraphHighlight.current = undefined;
    }
  }
  async function revealParagraphs(
    blockIds: string[],
    primaryRange: { start: number; end: number },
    errorMessage: string,
  ) {
    const instance = editor.current?.getInstance();
    const primaryId = blockIds[0];
    if (!instance || !primaryId) return;
    const rectAddress: SelectionTarget = {
      kind: "selection",
      start: { kind: "text", blockId: primaryId, offset: primaryRange.start },
      end: { kind: "text", blockId: primaryId, offset: primaryRange.end },
    };
    const pageRect = document
      .querySelector<HTMLElement>(".production-editor .superdoc-page")
      ?.getBoundingClientRect();
    const paragraphBox = (rect: {
      left: number;
      right: number;
      top: number;
      bottom: number;
    }) => ({
      left: pageRect ? Math.min(rect.left, pageRect.left) : rect.left,
      right: pageRect ? Math.max(rect.right, pageRect.right) : rect.right,
      top: rect.top,
      bottom: rect.bottom,
    });
    const isUnobstructed = (rect: {
      left: number;
      right: number;
      top: number;
      bottom: number;
    }) => {
      const scrollport = scrollportRef.current;
      if (!scrollport) return false;
      const vp = scrollport.getBoundingClientRect();
      const box = paragraphBox(rect);
      if (box.top < vp.top + 16 || box.bottom > vp.bottom - 16) return false;
      const obstacles = [
        popupRef.current?.getBoundingClientRect(),
        ...Array.from(
          document.querySelectorAll<HTMLElement>(
            "#document-change-history .session-history-browser, #document-change-history .session-history-bubble",
          ),
        ).map((el) => el.getBoundingClientRect()),
      ];
      for (const pop of obstacles) {
        if (
          pop &&
          pop.width > 0 &&
          pop.height > 0 &&
          box.left < pop.right + 8 &&
          box.right > pop.left - 8 &&
          box.top < pop.bottom + 8 &&
          box.bottom > pop.top - 8
        )
          return false;
      }
      return true;
    };
    try {
      const initialRect = instance.ui.viewport.getRect({
        target: rectAddress,
      }).rect;
      const alreadyClear = !!initialRect && isUnobstructed(initialRect);
      const result = await instance.ui.viewport.scrollIntoView({
        target: {
          kind: "text",
          blockId: primaryId,
          range: primaryRange,
        },
        block: alreadyClear ? "nearest" : "start",
        behavior: "auto",
      });
      if (!result.success) {
        task.setNotice(errorMessage);
        return;
      }
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const scrollport = scrollportRef.current;
      const paintedRect = instance.ui.viewport.getRect({
        target: rectAddress,
      }).rect;
      if (scrollport && paintedRect && !isUnobstructed(paintedRect)) {
        const vp = scrollport.getBoundingClientRect();
        const desiredTop = vp.top + 56;
        scrollport.scrollTop = Math.max(
          0,
          scrollport.scrollTop + (paintedRect.top - desiredTop),
        );
      }
      paintParagraphHighlight(blockIds, true);
    } catch (e) {
      task.setNotice(errorMessage || message(e));
    }
  }
  async function showTarget(next = target) {
    if (!next) return;
    await revealParagraphs(
      [next.nativeId],
      { start: 0, end: next.text.length },
      t("editor.paragraphRevealReviewError"),
    );
  }
  async function jumpToHistoryEdit(row: HistoryRow, remaps: BlockRemap[]) {
    const activeCore = core.current;
    if (!activeCore) return;
    const afterIds = [...new Set(row.edit.after.map((block) => resolveBlockId(block.nodeId, remaps)))];
    const beforeIds = row.edit.before
      ? [resolveBlockId(row.edit.before.nodeId, remaps)]
      : row.undone && row.anchor ? [resolveBlockId(row.anchor, remaps)] : [];
    const candidates = row.undone && beforeIds.length
      ? [...new Set([...beforeIds, ...afterIds])]
      : [...new Set([...afterIds, ...beforeIds])];
    if (!candidates.length) {
      task.setNotice(t("history.missing"));
      return;
    }
    try {
      const listed = await activeCore.doc.blocks.list({ nodeIds: candidates, includeText: true, limit: 128 });
      const byId = new Map(listed.blocks.map((block) => [block.nodeId, block]));
      const found = candidates.map((id) => byId.get(id)).filter((b): b is NonNullable<typeof b> => !!b);
      if (!found.length) {
        task.setNotice(t("history.missing"));
        return;
      }
      const primary = found[0];
      const text = primary.text ?? primary.textPreview ?? "";
      const cont = !row.undone ? row.edit.continuation : undefined;
      const continued = !!cont && text.slice(cont.offset, cont.offset + cont.suffix.length) === cont.suffix;
      const range = continued
        ? { start: cont.offset, end: cont.offset + cont.suffix.length }
        : { start: 0, end: text.length };
      const blockText = (block: (typeof found)[number]) => block.text ?? block.textPreview ?? "";
      // A continuation records its exact suffix; other edits are diffed against
      // the paragraph as it reads now, so later typing never shifts the marks.
      const changed = continued
        ? [{ blockId: primary.nodeId, added: [range], removed: [], length: text.length }]
        : !row.edit.before
          ? found
              .filter((block) => afterIds.includes(block.nodeId))
              .map((block) => ({ blockId: block.nodeId, added: [{ start: 0, end: blockText(block).length }], removed: [], length: blockText(block).length }))
          : row.edit.after.length === 1 && afterIds.includes(primary.nodeId)
            ? (() => {
                const diff = changedRanges(row.edit.before!.text, text);
                return [{ blockId: primary.nodeId, added: diff.added, removed: diff.removed.map((item) => item.offset), length: text.length }];
              })()
            : [];
      if (row.undone) clearChangeHighlight();
      else paintChangeHighlight(row.id, changed);
      await revealParagraphs(
        found.map((block) => block.nodeId),
        range,
        t("history.missing"),
      );
    } catch {
      task.setNotice(t("history.missing"));
    }
  }
  useEffect(() => {
    return () => disposeHighlight();
  }, [loadKey]);
  useEffect(() => {
    if (!ready || !visible || !popup) {
      clearHighlight();
      return;
    }
    const activeIds = target
      ? [target.nativeId]
      : !review && !answer && !scope && context?.ids.length
        ? context.ids
        : [];
    if (!activeIds.length) {
      clearHighlight();
      return;
    }
    paintParagraphHighlight(activeIds, false);
  }, [ready, visible, popup, target?.nativeId, review, answer, scope, context]);
  const hasResult = Boolean(review || answer);
  useLayoutEffect(() => {
    // Positive values move the page and its comment column right, negative values left.
    function shiftPage(px: number) {
      if (pageShift.current === px) return;
      pageShift.current = px;
      scrollportRef.current?.style.setProperty("--ai-page-shift", `${px}px`);
    }
    if (!ready || !visible) {
      setPillPosition(undefined);
      shiftPage(0);
      return;
    }
    const instance = editor.current?.getInstance();
    if (!instance) return;
    function place() {
      const ui = instance!.ui;
      const host = ui.viewport.getHost()?.getBoundingClientRect();
      const commentRects = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".production-editor .comment-placeholder",
        ),
      )
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      const commentEdges = commentRects
        .filter((rect) => rect.left > window.innerWidth / 2)
        .map((rect) => rect.left - 12);
      const right = Math.min(
        window.innerWidth - 12,
        host?.right ?? window.innerWidth - 12,
        ...commentEdges,
      );
      if (passive) {
        const end = ui.selection.getAnchorRect({ placement: "end" });
        if (end && end.bottom >= 96 && end.top < window.innerHeight - 12) {
          setPillPosition({
            left: Math.max(12, Math.min(end.left, right - 100)),
            top:
              end.bottom + 46 <= window.innerHeight
                ? end.bottom + 8
                : Math.max(96, end.top - 38),
          });
        } else setPillPosition(undefined);
      } else {
        setPillPosition(undefined);
      }

      if (!popup) {
        shiftPage(0);
        return;
      }
      const bubble = popupRef.current;
      const scrollport = scrollportRef.current;
      if (!scrollport) return;

      const pageRect = document
        .querySelector<HTMLElement>(".production-editor .superdoc-page")
        ?.getBoundingClientRect();
      // Measured as if the page were unshifted, so the decision does not feed back on itself.
      const applied = pageShift.current;
      const basePage = pageRect && pageRect.width > 0
        ? { left: pageRect.left - applied, right: pageRect.right - applied }
        : undefined;
      const commentsRight = basePage
        ? Math.max(
            basePage.right,
            ...commentRects
              .filter((rect) => rect.left - applied >= basePage.right - 4)
              .map((rect) => rect.right - applied),
          )
        : undefined;
      const toolbarRect = document
        .querySelector<HTMLElement>(".production-editor .superdoc-toolbar-container")
        ?.getBoundingClientRect();
      const footerRect = document
        .querySelector<HTMLElement>(".document-footer")
        ?.getBoundingClientRect();

      const edgePad = 12;
      const pageGap = 16;
      const preferredMax = review || answer ? 420 : 372;
      const viewportLimit = Math.max(240, window.innerWidth - edgePad * 2);
      const chosen = bubbleSizeRef.current;
      // A user-sized bubble may grow up to the free strip beside the page;
      // only when that strip is too narrow does it fall back to overlapping.
      const sized = (maxWidth: number) =>
        chosen
          ? Math.max(Math.min(bubbleMinWidth, maxWidth), Math.min(chosen.width, maxWidth))
          : Math.min(preferredMax, maxWidth);

      let maxWidth = viewportLimit;
      let width = sized(maxWidth);
      let fixedEdge: "left" | "right" = aiPanelSide === "right" ? "right" : "left";
      let left = aiPanelSide === "right"
        ? Math.max(edgePad, window.innerWidth - width - edgePad)
        : edgePad;
      let overlapsPage = false;
      let shift = 0;

      // The bubble must not cover the page or its comment cards. It docks beside them,
      // and the page slides away only when the free strip is narrower than the bubble.
      if (basePage && commentsRight !== undefined) {
        const wanted = chosen ? Math.max(bubbleMinWidth, chosen.width) : preferredMax;
        if (aiPanelSide === "right") {
          const free = Math.floor(window.innerWidth - commentsRight - pageGap - edgePad);
          const room = Math.max(0, Math.floor(basePage.left - edgePad));
          const moved = Math.min(room, Math.max(0, wanted - free));
          if (free + moved >= bubbleMinWidth) {
            shift = -moved;
            maxWidth = free + moved;
            width = sized(maxWidth);
            left = Math.round(commentsRight - moved + pageGap);
            fixedEdge = "left";
          } else {
            width = sized(maxWidth);
            left = Math.max(edgePad, Math.round(window.innerWidth - width - edgePad));
            overlapsPage = left < basePage.right + 4;
          }
        } else {
          const free = Math.floor(basePage.left - pageGap - edgePad);
          const room = Math.max(0, Math.floor(window.innerWidth - edgePad - commentsRight));
          const moved = Math.min(room, Math.max(0, wanted - free));
          if (free + moved >= bubbleMinWidth) {
            shift = moved;
            maxWidth = free + moved;
            width = sized(maxWidth);
            left = Math.round(basePage.left + moved - pageGap - width);
            fixedEdge = "right";
          } else {
            width = sized(maxWidth);
            left = edgePad;
            overlapsPage = left + width > basePage.left - 4;
          }
        }
      }
      shiftPage(shift);

      const minTop = Math.max(
        58,
        toolbarRect && toolbarRect.height > 0 ? Math.round(toolbarRect.bottom + 10) : 58,
      );
      const maxBottom = Math.min(
        window.innerHeight - edgePad,
        footerRect && footerRect.height > 0 ? Math.round(footerRect.top - edgePad) : window.innerHeight - edgePad,
      );
      const maxHeight = Math.max(bubbleMinHeight, maxBottom - minTop);
      const height = chosen
        ? Math.max(bubbleMinHeight, Math.min(chosen.height, maxHeight))
        : undefined;
      const bubbleHeight = Math.min(
        height ?? (bubble ? Math.round(bubble.getBoundingClientRect().height) : 420),
        maxHeight,
      );
      const maxTop = Math.max(minTop, maxBottom - bubbleHeight);

      const address: SelectionTarget | undefined = target
        ? {
            kind: "selection",
            start: { kind: "text", blockId: target.nativeId, offset: 0 },
            end: {
              kind: "text",
              blockId: target.nativeId,
              offset: target.text.length,
            },
          }
        : context?.target;
      const targetRect = address
        ? ui.viewport.getRect({ target: address }).rect
        : undefined;
      const pageTop = pageRect ? Math.max(minTop, Math.round(pageRect.top)) : minTop;

      let top = Math.min(maxTop, pageTop);
      let tailTop: number | null = null;
      if (targetRect && targetRect.height > 0) {
        const targetCenter = targetRect.top + targetRect.height / 2;
        const visibleInEditor = targetCenter >= minTop && targetCenter <= maxBottom;
        const desiredTop = Math.round(targetCenter - Math.min(120, bubbleHeight / 3));
        top = Math.max(minTop, Math.min(maxTop, desiredTop));
        if (visibleInEditor && !overlapsPage) {
          const maxTail = Math.max(26, bubbleHeight - 68);
          tailTop = Math.round(Math.max(26, Math.min(maxTail, targetCenter - top)));
        }
      } else if (pageRect && pageRect.height > 0 && !overlapsPage) {
        const anchorY = Math.max(minTop + 32, Math.min(maxBottom - 32, pageRect.top + 48));
        const maxTail = Math.max(26, bubbleHeight - 68);
        tailTop = Math.round(Math.max(26, Math.min(maxTail, anchorY - top)));
      }

      setBubblePos((prev) =>
        prev.left === left &&
        prev.top === top &&
        prev.width === width &&
        prev.maxWidth === maxWidth &&
        prev.height === height &&
        prev.maxHeight === maxHeight &&
        prev.tailTop === tailTop &&
        prev.side === aiPanelSide &&
        prev.fixedEdge === fixedEdge
          ? prev
          : { left, top, width, maxWidth, height, maxHeight, tailTop, side: aiPanelSide, fixedEdge },
      );
    }
    if (!popup && !passive) {
      setPillPosition(undefined);
      shiftPage(0);
      return;
    }
    place();
    let scheduledRaf = 0;
    const schedulePlace = () => {
      if (!scheduledRaf) {
        scheduledRaf = requestAnimationFrame(() => {
          scheduledRaf = 0;
          place();
        });
      }
    };
    const raf1 = requestAnimationFrame(place);
    const stop = instance.ui.viewport.observe(schedulePlace);
    const resize = new ResizeObserver(schedulePlace);
    if (popupRef.current) resize.observe(popupRef.current);
    if (scrollportRef.current) resize.observe(scrollportRef.current);
    const pageEl = document.querySelector<HTMLElement>(".production-editor .superdoc-page");
    if (pageEl) resize.observe(pageEl);
    const scrollport = scrollportRef.current;
    scrollport?.addEventListener("scroll", schedulePlace, { passive: true });
    window.addEventListener("resize", schedulePlace);
    return () => {
      cancelAnimationFrame(raf1);
      if (scheduledRaf) cancelAnimationFrame(scheduledRaf);
      stop();
      resize.disconnect();
      scrollport?.removeEventListener("scroll", schedulePlace);
      window.removeEventListener("resize", schedulePlace);
    };
  }, [ready, visible, popup, passive, scope, context, target, hasResult, aiPanelSide, bubbleSize]);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: PointerEvent) => {
      if (
        !menuRef.current?.contains(event.target as Node) &&
        !demoRef.current?.contains(event.target as Node)
      )
        setMenu(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenu(undefined);
        if (menu === "file") fileButton.current?.focus();
        else
          demoRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      }
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape);
    };
  }, [menu]);
  useEffect(() => {
    const clear = () => {
      captureEpoch.current++;
      overlayEpoch.current++;
      setPassive(false);
    };
    window.addEventListener("blur", clear);
    return () => window.removeEventListener("blur", clear);
  }, []);
  const draftSessions = useMemo(() => uniqueDraftSessions(sessions), [sessions]);
  const topReadyDraft = useMemo(
    () =>
      draftSessions.find(
        (s) =>
          s.recoveryState.state === "ready" && s.publishState.state === "draft",
      ),
    [draftSessions],
  );
  useEffect(() => {
    if (opened || !visible || !topReadyDraft) return;
    let cancelled = false;
    void warmSuperDocEngine().then(() => {
      if (!cancelled && !savingRef.current && !mutating.current) {
        prefetchDraft(topReadyDraft.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [opened, visible, topReadyDraft?.id, topReadyDraft?.checkpointHash]);
  const warnings = draftSessions.filter(
    (s) =>
      s.recoveryState.state === "needs_recovery" ||
      ["pending", "conflict"].includes(s.publishState.state),
  );
  function reject(all = false) {
    if (!review || !selectedCard) return;
    if (opened) rememberDecision(opened.session.id,review.requestId,"rejected",review.proposal.ops.filter((op) => all || op.target === selectedCard.target).map((op) => op.target));
    const ops = all
      ? []
      : review.proposal.ops.filter((op) => op.target !== selectedCard.target);
    setReview(
      ops.length
        ? { ...review, proposal: { ...review.proposal, ops } }
        : undefined,
    );
  }
  const promptValueRef = useRef(prompt);
  promptValueRef.current = prompt;
  const startInlineInstructionEdit = useCallback(() => {
    setInstructionDraft(promptValueRef.current);
    setEditingInstruction(true);
    requestAnimationFrame(() => {
      const el = inlinePromptRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, []);
  function submitInlineInstruction() {
    if (
      !ready ||
      task.busy ||
      locked ||
      blocked ||
      !instructionDraft.trim() ||
      !consent ||
      !connectionReady ||
      (!context && !scope)
    )
      return;
    const nextPrompt = instructionDraft;
    setPrompt(nextPrompt);
    setEditingInstruction(false);
    void run(nextPrompt, { keepView: true });
  }
  const instructionEditor = (
    <div className="instruction-inline-editor">
      <MarkdownInput
        textareaRef={inlinePromptRef}
        aria-label={t("editor.editInstructionAria")}
        value={instructionDraft}
        onChange={setInstructionDraft}
        placeholder={t("editor.instructionPlaceholder")}
        rows={3}
        disabled={task.busy || locked}
      />
      <div className="instruction-inline-actions">
        <button
          type="button"
          className="small"
          disabled={
            !ready ||
            task.busy ||
            locked ||
            blocked ||
            !instructionDraft.trim() ||
            !consent ||
            !connectionReady ||
            (!context && !scope)
          }
          onClick={submitInlineInstruction}
        >
          {t("editor.updateInstruction")}
        </button>
        <button
          type="button"
          className="secondary small"
          disabled={task.busy}
          onClick={() => setEditingInstruction(false)}
        >
          {t("editor.cancel")}
        </button>
        <small>{t("editor.ctrlEnterHint")}</small>
      </div>
    </div>
  );
  const errorFeedback = (
    <>
      <Feedback error={task.error} />
      {task.error && (
        <button className="text-button" onClick={() => onSettings("providers")}>
          {t("editor.aiConnectionSettings")}
        </button>
      )}
    </>
  );
  const answerTurns = answer ? [...answerHistory, answer] : [];
  const effectiveHydratedFrom =
    answerTurns.length > 4
      ? Math.min(hydratedFrom, answerTurns.length - 4)
      : 0;
  /** What keeps the selected provider from receiving a request, shown in the composer and above
   *  a resumed chat's follow-up box. */
  const readinessWarnings = (
    <>
      {!connectionReady && (
        <div className="feedback warning">
          {t("editor.warnTestConnection", {
            provider: providerNames[provider],
          })}
          <button className="text-button" onClick={() => onSettings("providers")}>
            {t("editor.aiConnectionSettings")}
          </button>
        </div>
      )}
      {!consent && (
        <div className="feedback warning">
          {t("editor.warnAllowSharing", {
            provider: providerNames[provider],
          })}
          <button className="text-button" onClick={reviewSharing}>
            {t("editor.reviewSharing")}
          </button>
        </div>
      )}
    </>
  );
  async function clearChat() {
    if (!opened || task.busy || !window.confirm(t("editor.clearChatConfirm"))) return;
    try {
      // Decisions still queued for this chat belong before the boundary, not after it.
      await flushDecisions();
      await api.call("clear_session_chat", { docId: opened.session.id });
      changeInstruction();
      setSessionRefresh((v) => v + 1);
    } catch (error) {
      task.setNotice(message(error));
    }
  }
  function changeInstruction() {
    setEditingInstruction(false);
    setReview(undefined);
    setAnswer(undefined);
    setHydratedFrom(0);
    setCoverage(undefined);
    requestAnimationFrame(() => promptRef.current?.focus());
  }
  return (
    <div ref={workspaceRef} className="workspace">
      {fileDrag && <FileDropOverlay files={fileDrag.files} supported={fileDrag.supported} />}
      <header className="document-bar" aria-label="Document bar">
        <span className="desk-brand" title="DocPilot" aria-label="DocPilot">
          <IconDocBrand size={26} />
        </span>
        <div
          className="file-control"
          ref={menuRef}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setMenu(undefined);
              fileButton.current?.focus();
            }
            if (e.key === "ArrowDown" && !menu) {
              e.preventDefault();
              toggleMenu("file");
              requestAnimationFrame(() =>
                menuRef.current
                  ?.querySelector<HTMLButtonElement>(".file-menu button")
                  ?.focus(),
              );
              return;
            }
            if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) &&
              menu
            ) {
              const buttons = Array.from(
                menuRef.current!.querySelectorAll<HTMLButtonElement>(
                  ".file-menu button:not(:disabled)",
                ),
              );
              const index = buttons.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const next =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? buttons.length - 1
                    : e.key === "ArrowDown"
                      ? (index + 1) % buttons.length
                      : (index - 1 + buttons.length) % buttons.length;
              e.preventDefault();
              buttons[next]?.focus();
            }
          }}
        >
          <button
            ref={fileButton}
            className="bar-button file-trigger"
            aria-haspopup="dialog"
            aria-expanded={menu === "file"}
            onClick={() => {
              toggleMenu("file");
            }}
          >
            <span>{t("editor.file")}</span>
            <IconChevronDown className="bar-chevron" />
            {draftSessions.length > 0 && (
              <span
                className={warnings.length ? "draft-cue warning" : "draft-cue"}
              >
                {warnings.length
                  ? t("editor.recoveryCount", { count: warnings.length })
                  : t("editor.draftsCount", { count: draftSessions.length })}
              </span>
            )}
          </button>
          {menu === "file" && (
            <div
              className="file-menu"
              role="dialog"
              aria-label={t("editor.fileMenuAria")}
            >
              <button
                className="menu-action"
                disabled={locked}
                onClick={() => void open()}
              >
                {t("editor.openDocx")}
              </button>
              <button
                className="menu-action"
                disabled={!ready || locked || blocked}
                onClick={() => {
                  setMenu(undefined);
                  void save(false);
                }}
              >
                {t("editor.saveWorkingCheckpoint")}
              </button>
              {undoRevision && (
                <button
                  className="menu-action"
                  disabled={locked}
                  onClick={() => {
                    setMenu(undefined);
                    void undo();
                  }}
                >
                  {t("editor.undoEdit")}
                </button>
              )}
              <RecoveryBanner
                sessions={draftSessions}
                disabled={locked}
                onPrefetch={prefetchDraft}
                onResume={(id) => void open(id)}
              />
              {!draftSessions.length && (
                <p className="muted">{t("editor.noSavedDrafts")}</p>
              )}
            </div>
          )}
        </div>
        {opened && (
          <>
            <span className="bar-divider" aria-hidden="true" />
            <div className="bar-quick-save">
              <button
                type="button"
                role="switch"
                aria-checked={autoSaveAiChanges}
                aria-label={t("editor.autoSaveAi")}
                title={t("editor.autoSaveHelp")}
                className={`bar-switch${autoSaveAiChanges ? " is-on" : ""}`}
                onClick={() => setAutoSaveAiChanges(!autoSaveAiChanges)}
              >
                <span className="bar-switch-track" aria-hidden="true">
                  <span className="bar-switch-thumb" />
                </span>
                <span className="bar-switch-label">{t("editor.autoSaveShort")}</span>
              </button>
              <button
                type="button"
                className="bar-button icon-button bar-utility checkpoint-button"
                aria-label={t("editor.saveCheckpoint")}
                title={t("editor.saveCheckpoint")}
                disabled={!ready || locked || blocked}
                onClick={() => void save(false)}
              >
                <IconSave />
              </button>
            </div>
            <span className="bar-divider" aria-hidden="true" />
          </>
        )}
        <div className="document-name">
          {opened && (
            <>
              <strong
                tabIndex={0}
                title={filename(opened.session.originalPath)}
              >
                {filename(opened.session.originalPath)}
              </strong>
              <span className="working-label">{t("editor.workingCopy")}</span>
            </>
          )}
          {api.demo && (
            <div className="demo-control" ref={demoRef}>
              <button
                className="demo-badge"
                aria-expanded={menu === "demo"}
                onClick={() => {
                  toggleMenu("demo");
                }}
              >
                {t("editor.demo")}
              </button>
              {menu === "demo" && (
                <div
                  className="demo-disclosure"
                  role="dialog"
                  aria-label={t("editor.demoAria")}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setMenu(undefined);
                  }}
                >
                  {t("editor.demoText")}
                  <button
                    className="text-button"
                    onClick={() => setMenu(undefined)}
                  >
                    {t("editor.close")}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {modified && (
          <span
            className="checkpoint-status"
            title={t("editor.changesSinceCheckpoint")}
          >
            {t("editor.changesSinceCheckpoint")}
          </span>
        )}
        <span
          role="status"
          aria-label={t("editor.documentStatusAria")}
          className={`disk-status ${diskStatus.startsWith("Working copy opened.") ? "initial-status" : ""}`}
          tabIndex={0}
          title={diskStatus}
        >
          {diskStatus}
        </span>
        <div className="bar-actions">
          {opened && (
            <>
              {undoRevision && (
                <button
                  type="button"
                  className="bar-button icon-button bar-utility undo-button"
                  disabled={locked}
                  title={t("editor.undoEdit")}
                  aria-label={t("editor.undoEdit")}
                  onClick={() => void undo()}
                >
                  <IconUndo />
                </button>
              )}
              <button
                className={`bar-button ai-bar-button${cards.length ? " has-review" : ""}`}
                disabled={!ready || locked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void showComposer(true)}
              >
                <IconSparkles />
                <span>
                  {cards.length
                    ? t("editor.reviewCount", { count: cards.length })
                    : t("editor.ai")}
                </span>
              </button>
              <button
                className="reviewed-save"
                disabled={!ready || locked || blocked}
                onClick={() => void save(true)}
              >
                {t("editor.saveReviewedCopy")}
              </button>
              <span className="bar-divider" aria-hidden="true" />
            </>
          )}
          <div className="bar-utilities">
            {visible && <HeaderPreferences className="editor-bar-prefs" />}
            <button
              type="button"
              className="bar-button icon-button bar-utility settings-button"
              title={t("app.settings")}
              aria-label={t("app.settings")}
              onClick={() => onSettings("general")}
            >
              <IconSettings />
            </button>
          </div>
        </div>
      </header>
      <div className="workspace-alerts">
        <Feedback error={error} />
        {completionPending && (
          <div role="status" className="workspace-notice">
            <span>{t("editor.continuationWorking")}</span>
            <button className="text-button" onClick={cancelContinuation}>
              {t("editor.cancel")}
            </button>
          </div>
        )}
        {task.notice && (
          <div role="status" className="workspace-notice">
            {task.notice}
          </div>
        )}
        {completionNotice && (
          <div role="status" className="workspace-notice">
            {completionNotice}
            {completion.current?.manualOnly && (
              <button
                className="text-button"
                onClick={() => {
                  completion.current?.retryAutomatic();
                  setCompletionNotice("");
                }}
              >
                {t("editor.retryAutomatic")}
              </button>
            )}
          </div>
        )}
      </div>
      {blocked && (
        <div role="alert" className="blocking-alert feedback error">
          {t("editor.blockedAlert")}
          <button
            className="secondary"
            onClick={() => {
              if (window.confirm(t("editor.blockedConfirm"))) {
                unsavedRef.current = false;
                void open(opened!.session.id);
              }
            }}
          >
            {t("editor.resumeVerified")}
          </button>
        </div>
      )}
      {!file ? (
        <div className="document-landing">
          <div className="document-empty">
            <div className="paper-illustration" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </div>
            <h1>{t("editor.landingTitle")}</h1>
            <p>
              {t("editor.landingLine1")}
              <br />
              {t("editor.landingLine2")}
            </p>
            <button disabled={locked} onClick={() => void open()}>
              {t("editor.openDocx")}
            </button>
            {!skill.active && (
              <button className="text-button" onClick={onSetup}>
                {t("editor.setupSkill")}
              </button>
            )}
            {api.demo && <small>{t("editor.demoFixtureHint")}</small>}
          </div>
          <div className="landing-drafts">
            <RecoveryBanner
              sessions={draftSessions}
              disabled={locked}
              onPrefetch={prefetchDraft}
              onResume={(id) => void open(id)}
            />
            {!draftSessions.length && (
              <div className="empty-drafts">
                <h2>{t("recovery.savedDrafts")}</h2>
                <p>{t("editor.emptyDraftsDesc")}</p>
                <h2>{t("recovery.draftRecovery")}</h2>
                <p>{t("editor.noDraftsAttention")}</p>
              </div>
            )}
          </div>
        </div>
      ) : (
        <section
          ref={scrollportRef}
          aria-label={t("editor.editorAria")}
          className="production-editor"
          inert={locked}
          onBlurCapture={(e) => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            if (
              (e.relatedTarget as HTMLElement | null)?.closest(
                ".inline-ai-actions, .production-suggestion",
              )
            )
              return;
            completion.current?.invalidate();
            setPassive(false);
            captureEpoch.current++;
          }}
          onCompositionStart={() => {
            composing.current = true;
            setPassive(false);
            completion.current?.composition(true);
          }}
          onCompositionEnd={() => {
            composing.current = false;
            completion.current?.composition(false);
          }}
          onContextMenu={() => {
            setPassive(false);
            captureEpoch.current++;
            completion.current?.invalidate();
          }}
          onPointerDownCapture={() => {
            captureEpoch.current++;
            setPassive(false);
            completion.current?.invalidate();
          }}
          onPointerUp={(e) => {
            if (
              !(e.target as HTMLElement).closest(
                '[role="textbox"][aria-label="SuperDoc body (v2)"], .superdoc-page',
              )
            )
              return;
            const epoch = ++captureEpoch.current;
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                if (epoch === captureEpoch.current && !popupOpen.current)
                  void capture("passive");
              }),
            );
          }}
          onKeyDownCapture={(e) => {
            if (e.nativeEvent.isComposing) return;
            const element = e.target as HTMLElement;
            const eligible =
              !!element.closest(
                '[role="textbox"][aria-label="SuperDoc body (v2)"]',
              ) &&
              !element.closest(
                ".superdoc-comment,.comment-input, .superdoc-toolbar",
              );
            if (!eligible) return;
            setPassive(false);
            captureEpoch.current++;
            if (e.key === "Escape") {
              cancelContinuation();
              if (popup) collapse();
              return;
            }
            if (e.ctrlKey && e.key.toLowerCase() === "k") {
              e.preventDefault();
              e.stopPropagation();
              void showComposer();
              return;
            }
            if (e.key === "Enter" && suggestion) {
              e.preventDefault();
              e.stopPropagation();
              void completion.current
                ?.accept()
                .catch((e) => setError(message(e)));
              return;
            }
            if (e.ctrlKey && e.code === "Space") {
              e.preventDefault();
              if (consent && connectionReady && !task.busy && !locked) {
                void manualContinuation();
              }
              return;
            }
            completion.current?.invalidate();
          }}
        >
          <FastSuperDocEditor
            key={loadKey}
            ref={editor}
            document={file}
            stageKey={stageKey}
            documentMode="editing"
            createExtensions={createContinuationExtensions}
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
              // Preload Markdown & protocol validators on the next task after ready paints so
              // document load stays dedicated to SuperDoc while chat/AI chunks are warm early.
              window.setTimeout(() => {
                void loadMarkdownModule();
                void loadProtocolModule();
              }, 0);
            }}
            onEditorUpdate={() => {
              if (readyRef.current) {
                setSessionRefresh((v) => v + 1);
                modifiedRef.current = true;
                unsavedRef.current = true;
                setModified(true);
                if (!mutating.current) {
                  captureEpoch.current++;
                  task.cancel();
                  core.current?.invalidateSnapshots();
                  setReview(undefined);
                  setAnswer(undefined);
                  setCoverage(undefined);
                  recordUndoRevision(undefined);
                  setPassive(false);
                  setContext(undefined);
                  if (canFollowCursorRef.current) void capture("follow");
                  task.setNotice(t("editor.docChanged"));
                  if (!savingRef.current && !popupOpen.current)
                    completion.current?.input();
                }
              }
            }}
            onContentError={(e) => setError(String(e.error))}
            onException={(e) => setError(JSON.stringify(e))}
          />
        </section>
      )}
      {opened && <DocumentSessionFooter docId={opened.session.id} provider={provider} model={contextModel || undefined} core={ready ? core.current : undefined} refresh={sessionRefresh} compacting={compacting} memoryError={memoryError} retry={() => { void flushDecisions().catch(() => {}); }} pendingDecisions={pendingDecisions.current.filter((item) => item.docId === opened.session.id).map((item) => item.decision)} onUndo={undoHistory} onRedo={redoHistory} onJumpTo={jumpToHistoryEdit} onFocusChange={focusHistoryRow} locked={locked || !!blocked} visible={visible} onExpand={() => { setPopup(false); setPassive(false); dismissContinuation(); setMenu(undefined); }} />}
      {visible && popup && (
        <aside
          ref={popupRef}
          role="dialog"
          aria-modal="false"
          aria-label={
            review
              ? t("editor.reviewDialogAria")
              : answer
                ? t("editor.answerDialogAria")
                : t("editor.composerDialogAria")
          }
          className={`inline-popover ai-chat-bubble ai-side-${bubblePos.side} ${review || answer ? "review-popover" : ""}${bubblePos.tailTop === null ? " no-tail" : ""}${bubblePos.height ? " bubble-sized" : ""} docked`}
          style={{
            left: bubblePos.left,
            top: bubblePos.top,
            width: bubblePos.width,
            height: bubblePos.height,
            maxHeight: bubblePos.maxHeight,
            ["--ai-tail-top" as string]: `${bubblePos.tailTop ?? 32}px`,
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (editingInstruction) setEditingInstruction(false);
              else collapse();
            }
            if (e.ctrlKey && e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (editingInstruction) submitInlineInstruction();
              else if (answer) sendFollowUp();
              else if (!review) void run();
            }
          }}
        >
          <header className="popover-header">
            <div className="popover-header-title">
              {(review || answer) && (
                <button
                  type="button"
                  className="bar-button icon-button"
                  aria-label={t("editor.changeInstruction")}
                  title={t("editor.changeInstruction")}
                  disabled={locked || task.busy}
                  onClick={changeInstruction}
                >
                  <IconArrowLeft size={14} />
                </button>
              )}
              <strong>
                {review
                  ? t("editor.changeOf", {
                      current: Math.min(activeCard + 1, cards.length),
                      total: cards.length,
                    })
                  : answer
                    ? t("editor.chatTitle")
                    : t("editor.writeWithAi")}
              </strong>
            </div>
            <div className="popover-header-actions">
              {answer && !review && (
                <button
                  type="button"
                  className="bar-button icon-button"
                  aria-label={t("editor.clearChat")}
                  title={t("editor.clearChat")}
                  disabled={locked || task.busy}
                  onClick={() => void clearChat()}
                >
                  <IconTrash size={14} />
                </button>
              )}
              <button
                type="button"
                className="bar-button icon-button"
                aria-label={t("editor.collapseAi")}
                title={t("editor.collapseAi")}
                onClick={collapse}
              >
                <IconClose />
              </button>
            </div>
          </header>
          <div
            className="popover-body"
            ref={setAnswerViewport}
            // Hydration keeps the reading position itself; the browser's own scroll anchoring
            // would add the same offset a second time.
            style={hydratedFrom > 0 ? { overflowAnchor: "none" } : undefined}
            data-assistant-citation-viewport={answer ? "true" : undefined}
          >
            <Suspense fallback={null}>
            {!skill.active ? (
              <div>
                <h3>{t("editor.noSkillTitle")}</h3>
                <p>{t("editor.noSkillDesc")}</p>
                <button onClick={onSetup}>{t("editor.setupSkill")}</button>
              </div>
            ) : (
              <>
                {!review && !answer && (
                  <>
                    <div
                      className="mode-tabs"
                      role="group"
                      aria-label={t("editor.aiModeAria")}
                    >
                      <button
                        className={
                          mode === "edit" || mode === "formatting"
                            ? "selected"
                            : ""
                        }
                        aria-pressed={mode === "edit" || mode === "formatting"}
                        disabled={task.busy}
                        onClick={() => setMode("edit")}
                      >
                        {t("editor.mode.edit")}
                      </button>
                      <button
                        className={
                          mode === "chat" || mode === "research"
                            ? "selected"
                            : ""
                        }
                        aria-pressed={mode === "chat" || mode === "research"}
                        disabled={task.busy}
                        onClick={() => setMode("chat")}
                      >
                        {t("editor.mode.ask")}
                      </button>
                    </div>
                    <div className="scope-options">
                      <label htmlFor="ai-scope-select">
                        {t("editor.textToSend")}
                      </label>
                      <div className="scope-select-row">
                        <select
                          id="ai-scope-select"
                          aria-label={t("editor.textToSend")}
                          disabled={task.busy}
                          value={scope ? "document" : "selection"}
                          onChange={(e) =>
                            setScope(e.target.value === "document")
                          }
                        >
                          <option value="selection">
                            {context?.collapsed
                              ? t("editor.scope.thisParagraph")
                              : context
                                ? t("editor.scope.selectedParagraphs", {
                                    count: context.ids.length,
                                  })
                                : t("editor.scope.chooseBody")}
                          </option>
                          <option value="document">
                            {t("editor.scope.document")}
                          </option>
                        </select>
                        {context && (
                          <button
                            type="button"
                            className="bar-button icon-button show-paragraph-btn"
                            aria-label={t("editor.showParagraph")}
                            title={t("editor.showParagraph")}
                            onClick={() =>
                              void revealParagraphs(
                                context.ids,
                                { start: 0, end: 0 },
                                t("editor.paragraphRevealError"),
                              )
                            }
                          >
                            <IconLocate size={15} />
                          </button>
                        )}
                      </div>
                    </div>
                    {context?.excerpt && !scope && (
                      <blockquote className="selection-excerpt">
                        {t("editor.selectedExcerpt", {
                          excerpt: context.excerpt,
                        })}
                      </blockquote>
                    )}
                    {opened && (
                      <ContextFiles
                        files={contextFiles}
                        provider={provider}
                        adding={attachingFiles}
                        disabled={locked}
                        onAdd={() => void addContextFiles()}
                        onRemove={(file) => void removeContextFile(file)}
                      />
                    )}
                    <div className="instruction-field">
                      <div className="instruction-field-head">
                        <label htmlFor="ai-instruction-input">
                          {t("editor.instruction")}
                        </label>
                        {resolvedTemplates.length > 0 && (
                          <select
                            className="template-picker"
                            aria-label={t("editor.templatePicker")}
                            value=""
                            disabled={task.busy || locked}
                            onChange={(e) => {
                              const picked = resolvedTemplates.find(
                                (item) => item.id === e.target.value,
                              );
                              if (!picked) return;
                              setMode(picked.mode);
                              setPrompt(picked.prompt);
                              requestAnimationFrame(() => {
                                const el = promptRef.current;
                                if (!el) return;
                                el.focus();
                                const end = el.value.length;
                                el.setSelectionRange(end, end);
                              });
                            }}
                          >
                            <option value="">
                              {t("editor.templatePlaceholder")}
                            </option>
                            {resolvedTemplates.map((template) => (
                              <option key={template.id} value={template.id}>
                                {template.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <MarkdownInput
                        id="ai-instruction-input"
                        textareaRef={promptRef}
                        aria-label={t("editor.instructionAria")}
                        value={prompt}
                        onChange={setPrompt}
                        placeholder={t("editor.instructionPlaceholder")}
                        rows={3}
                        disabled={task.busy || locked}
                      />
                    </div>
                    {readinessWarnings}
                  </>
                )}
                {review && (
                  <div className="instruction-summary">
                    <div className="instruction-quote">
                      <div className="instruction-quote-header">
                        <strong>{t("editor.yourInstruction")}</strong>
                        {!editingInstruction && (
                          <button
                            type="button"
                            className="secondary icon-button instruction-edit-button"
                            aria-label={t("editor.editInstruction")}
                            title={t("editor.editInstruction")}
                            onClick={startInlineInstructionEdit}
                            disabled={locked || task.busy}
                          >
                            <IconEdit />
                          </button>
                        )}
                      </div>
                      {editingInstruction ? (
                        instructionEditor
                      ) : (
                        <blockquote className="instruction-quote-text">
                          <Markdown text={prompt} />
                        </blockquote>
                      )}
                      {task.busy && (
                        <div className="instruction-updating" role="status">
                          <span>{t("wizard.working")}</span>
                          <button
                            type="button"
                            className="secondary small"
                            onClick={() => {
                              task.cancel();
                              task.setNotice(t("editor.cancelledNotice"));
                            }}
                          >
                            {t("editor.cancel")}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {coverage &&
                  (review ||
                    (scope && (!answer || coverage.covered < coverage.total))) && (
                  <div
                    className={
                      coverage.covered < coverage.total
                        ? "coverage warning"
                        : "coverage"
                    }
                  >
                    {coverage.covered < coverage.total && (
                      <p>
                        {t("editor.blocksInspected", {
                          covered: coverage.covered,
                          total: coverage.total,
                        })}{" "}
                        {t("editor.partialReview")}
                      </p>
                    )}
                    {!answer && <p>{t("editor.humanProtected")}</p>}
                    {review && (
                      <p>
                        {scopeLabel} ·{" "}
                        {t("editor.eligibleTargets", {
                          count: review.snapshot.targets.filter(
                            (t) => t.allowed.length,
                          ).length,
                        })}
                      </p>
                    )}
                  </div>
                )}
                {!answer && errorFeedback}
                {answer && (
                  <section className="answer chat-thread">
                    {answerTurns.map((turn, index) =>
                      index < effectiveHydratedFrom ? (
                        <article
                          key={turn.id}
                          className="answer-turn answer-turn-deferred"
                          aria-hidden="true"
                        />
                      ) : (
                        <AnswerTurnCard
                          key={turn.id}
                          turn={turn}
                          isFirst={index === 0}
                          prompt={turn.instruction ? prompt : undefined}
                          editingInstruction={turn.instruction ? editingInstruction : false}
                          instructionEditor={
                            turn.instruction && editingInstruction
                              ? instructionEditor
                              : undefined
                          }
                          editDisabled={turn.instruction ? locked || task.busy : false}
                          onStartEditInstruction={
                            turn.instruction ? startInlineInstructionEdit : undefined
                          }
                        />
                      ),
                    )}
                    {pendingFollowUp && (
                      <article className="answer-turn pending">
                        <UserBubble label={t("editor.yourFollowUp")} pending>
                          <div className="answer-question">
                            <Markdown text={pendingFollowUp.question} />
                          </div>
                        </UserBubble>
                      </article>
                    )}
                    {task.busy && (
                      <ChatWorkingRow
                        key={pendingFollowUp?.startedAt ?? "instruction"}
                        startedAt={pendingFollowUp?.startedAt}
                      />
                    )}
                    {errorFeedback}
                    <AssistantSelectionToolbar
                      viewport={answerViewport}
                      onCite={citeIntoFollowUp}
                    />
                    {!task.busy && !locked && (
                      <DocumentSelectionCite
                        instance={(ready && editor.current?.getInstance()) || undefined}
                        scrollport={scrollportRef.current}
                        citations={citations}
                        onCite={citeIntoFollowUp}
                      />
                    )}
                    <JumpToLatest viewport={answerViewport} />
                  </section>
                )}
                {review && selectedCard && target && (
                  <section aria-label={t("editor.proposedChangesAria")}>
                    <div className="review-navigation">
                      <button
                        type="button"
                        className="secondary small icon-button"
                        aria-label={t("editor.previous")}
                        title={t("editor.previous")}
                        disabled={activeCard <= 0 || locked}
                        onClick={() => {
                          setActiveCard((i) => i - 1);
                          void showTarget(
                            review.snapshot.targets.find(
                              (t) => t.handle === cards[activeCard - 1]?.target,
                            ),
                          );
                        }}
                      >
                        <IconChevronLeft />
                      </button>
                      <button
                        type="button"
                        className="secondary small icon-button"
                        aria-label={t("editor.next")}
                        title={t("editor.next")}
                        disabled={activeCard >= cards.length - 1 || locked}
                        onClick={() => {
                          setActiveCard((i) => i + 1);
                          void showTarget(
                            review.snapshot.targets.find(
                              (t) => t.handle === cards[activeCard + 1]?.target,
                            ),
                          );
                        }}
                      >
                        <IconChevronRight />
                      </button>
                      <button
                        className="text-button"
                        aria-expanded={allChanges}
                        onClick={() => setAllChanges(!allChanges)}
                      >
                        {t("editor.allChanges", { count: cards.length })}
                      </button>
                    </div>
                    {allChanges && (
                      <ol className="all-changes">
                        {cards.map((card, i) => {
                          const row = review.snapshot.targets.find(
                            (t) => t.handle === card.target,
                          )!;
                          return (
                            <li key={card.id}>
                              <button
                                className="menu-action"
                                aria-current={
                                  i === activeCard ? "true" : undefined
                                }
                                onClick={() => {
                                  setActiveCard(i);
                                  void showTarget(row);
                                }}
                              >
                                {t("editor.paragraphNum", {
                                  num: row.ordinal + 1,
                                })}{" "}
                                ·{" "}
                                {row.text.slice(0, 72) ||
                                  t("editor.emptyParagraph")}
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                    <article className="proposal" key={selectedCard.id}>
                      <div className="proposal-head">
                        <h4>
                          {t("editor.paragraphNum", { num: target.ordinal + 1 })}
                        </h4>
                        <button
                          type="button"
                          className="bar-button icon-button show-paragraph-btn"
                          aria-label={t("editor.showParagraph")}
                          title={t("editor.showParagraph")}
                          onClick={() => void showTarget()}
                        >
                          <IconLocate size={15} />
                        </button>
                      </div>
                      <div className="before">
                        <span>
                          {t("editor.beforeStyle", { style: target.style })}
                        </span>
                        <p>{target.text || t("editor.emptyParagraphParen")}</p>
                      </div>
                      <div className="after">
                        <span>{t("editor.proposed")}</span>
                        {selectedCard.ops.map((op, i) => (
                          <OperationPreview
                            key={i}
                            op={op}
                            before={target.text}
                          />
                        ))}
                      </div>
                    </article>
                    <Citations sources={review.sources} />
                  </section>
                )}
              </>
            )}
            </Suspense>
          </div>
          {skill.active && (
            <footer
              className={`popover-footer${answer && !review ? " chat-footer" : ""}`}
            >
              {review ? (
                <>
                  <div className="actions">
                    <button
                      disabled={locked || task.busy}
                      onClick={() => void accept([selectedCard.target])}
                    >
                      {t("editor.accept")}
                    </button>
                    <button
                      className="secondary"
                      disabled={locked || task.busy}
                      onClick={() => reject()}
                    >
                      {t("editor.reject")}
                    </button>
                  </div>
                  <div className="actions">
                    <button
                      className="secondary small"
                      disabled={locked || task.busy}
                      onClick={() => void accept()}
                    >
                      {t("editor.acceptAll", { count: cards.length })}
                    </button>
                    <button
                      className="text-button small"
                      disabled={locked || task.busy}
                      onClick={() => reject(true)}
                    >
                      {t("editor.rejectAll", { count: cards.length })}
                    </button>
                  </div>
                </>
              ) : answer ? (
                <>
                {readinessWarnings}
                <ChatComposer
                  value={followUp}
                  onChange={setFollowUp}
                  textareaRef={followUpRef}
                  attachments={
                    opened && (
                      <ContextFiles
                        compact
                        files={contextFiles}
                        provider={provider}
                        adding={attachingFiles}
                        disabled={locked}
                        onAdd={() => void addContextFiles()}
                        onRemove={(file) => void removeContextFile(file)}
                      />
                    )
                  }
                  placeholder={t("editor.followUpPlaceholder")}
                  disabled={locked}
                  running={task.busy}
                  onStop={stopAnswer}
                  canSend={
                    !task.busy &&
                    !locked &&
                    !blocked &&
                    consent &&
                    connectionReady &&
                    (!!followUp.trim() || citations.length > 0)
                  }
                  onSend={() => sendFollowUp()}
                  chips={
                    citations.length > 0 && (
                      <div
                        className="citation-chips"
                        role="group"
                        aria-label={t("editor.citations")}
                      >
                        {citations.map((citation) => (
                          <AssistantCitationChip
                            key={citation.id}
                            citation={citation}
                            onEdit={() => setEditingCitation(citation.id)}
                            onRevealDocument={(item) =>
                              void revealDocumentCitation(item)
                            }
                            onRemove={() => {
                              setCitations((current) =>
                                current.filter((item) => item.id !== citation.id),
                              );
                              if (editingCitation === citation.id)
                                setEditingCitation(undefined);
                            }}
                          />
                        ))}
                      </div>
                    )
                  }
                  editor={
                    editingCitationItem && (
                      <AssistantCitationCommentEditor
                        key={editingCitationItem.id}
                        citation={editingCitationItem}
                        inputRef={citationCommentRef}
                        onSubmit={(comment) => {
                          saveCitationComment(editingCitationItem.id, comment);
                          return true;
                        }}
                        onSubmitAndSend={(comment) =>
                          sendFollowUp(
                            saveCitationComment(editingCitationItem.id, comment),
                          )
                        }
                        onCancel={() => {
                          setEditingCitation(undefined);
                          followUpRef.current?.focus();
                        }}
                      />
                    )
                  }
                />
                </>
              ) : (
                !answer && (
                  <div className="actions">
                    <button
                      disabled={
                        !ready ||
                        task.busy ||
                        locked ||
                        blocked ||
                        !prompt.trim() ||
                        !consent ||
                        !connectionReady ||
                        (!context && !scope)
                      }
                      onClick={() => void run()}
                    >
                      {task.busy
                        ? t("wizard.working")
                        : mode === "edit" || mode === "formatting"
                          ? t("editor.previewChanges")
                          : t("editor.mode.ask")}
                    </button>
                    {task.busy ? (
                      <button
                        className="secondary"
                        onClick={() => {
                          task.cancel();
                          task.setNotice(t("editor.cancelledNotice"));
                        }}
                      >
                        {t("editor.cancel")}
                      </button>
                    ) : (
                      <small>{t("editor.ctrlEnterHint")}</small>
                    )}
                  </div>
                )
              )}
            </footer>
          )}
          <div
            role="button"
            tabIndex={0}
            className={`ai-bubble-resize fixed-${bubblePos.fixedEdge}`}
            aria-label={t("editor.resizeAi")}
            title={t("editor.resizeAi")}
            onPointerDown={startBubbleResize}
            onDoubleClick={() => {
              setBubbleSize(undefined);
              writeBubbleSize(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                setBubbleSize(undefined);
                writeBubbleSize(undefined);
                return;
              }
              const step = event.shiftKey ? 64 : 16;
              const grow = bubblePos.fixedEdge === "left" ? 1 : -1;
              const delta =
                event.key === "ArrowRight" ? { w: step * grow, h: 0 }
                : event.key === "ArrowLeft" ? { w: -step * grow, h: 0 }
                : event.key === "ArrowDown" ? { w: 0, h: step }
                : event.key === "ArrowUp" ? { w: 0, h: -step }
                : undefined;
              if (!delta) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = popupRef.current?.getBoundingClientRect();
              if (!rect) return;
              const next = clampBubbleSize({
                width: rect.width + delta.w,
                height: rect.height + delta.h,
              });
              setBubbleSize(next);
              writeBubbleSize(next);
            }}
          />
        </aside>
      )}
      {visible && passive && !popup && !suggestion && !menu && pillPosition && (
        <div
          className="inline-ai-actions"
          style={{ position: "fixed", ...pillPosition }}
          role="group"
          aria-label={t("editor.aiActionsAria")}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setPassive(false);
          }}
        >
          <button
            className="inline-ai-pill"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void showComposer()}
            aria-label={t("editor.aiForSelectionAria")}
          >
            <IconSparkles size={12} /> <span>{t("editor.ai")}</span>
          </button>
          <button
            type="button"
            className="inline-ai-pill icon-button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void manualContinuation(context)}
            aria-label={t("editor.suggestContinuation")}
            title={
              !context?.collapsed
                ? t("editor.continuationNeedsCaret")
                : !consent
                  ? t("editor.warnAllowSharing", {
                      provider: providerNames[provider],
                    })
                  : !connectionReady
                    ? t("editor.warnTestConnection", {
                        provider: providerNames[provider],
                      })
                    : t("editor.suggestContinuation")
            }
            disabled={
              !context?.collapsed ||
              !consent ||
              !connectionReady ||
              !skill.active ||
              task.busy ||
              locked ||
              completionPending
            }
          >
            <IconArrowRight size={14} />
          </button>
        </div>
      )}
      {visible && suggestion && !popup && (
        <div
          role="status"
          aria-label={t("editor.continuationAria")}
          className={`suggestion production-suggestion${suggestionHovered ? " is-hovered" : ""}`}
          style={{
            position: "fixed",
            left: suggestion.anchor?.left ?? 16,
            top: suggestion.anchor?.top ?? 200,
            zIndex: 1000,
          }}
        >
          <span className="sr-only">{suggestion.suffix}</span>
          <div className="actions">
            <button
              aria-label={t("editor.insertSuggestion")}
              title={`${t("editor.insertSuggestion")} (Enter)`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                void completion.current
                  ?.accept()
                  .catch((e) => setError(message(e)))
              }
            >
              <IconCheck size={16} />
            </button>
            <button
              className="secondary"
              aria-label={t("editor.dismissSuggestion")}
              title={`${t("editor.dismissSuggestion")} (Esc)`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={dismissContinuation}
            >
              <IconClose size={16} />
            </button>
          </div>
        </div>
      )}
      {closePrompt !== false && (
        <div
          className="modal-backdrop"
          onPointerDown={(e) => {
            closeBackdropDown.current = e.target === e.currentTarget && e.button === 0;
          }}
          onPointerUp={(e) => {
            if (closeBackdropDown.current && e.target === e.currentTarget && closePrompt === "open") {
              e.stopPropagation();
              cancelClosePrompt();
            }
            closeBackdropDown.current = false;
          }}
        >
          <div
            ref={closeDialogRef}
            className="close-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-prompt-title"
            aria-describedby="close-prompt-body"
            onKeyDown={(e) => {
              if (e.key === "Escape" && closePrompt === "open") {
                e.preventDefault();
                e.stopPropagation();
                cancelClosePrompt();
                return;
              }
              if (e.key === "Tab" && closeDialogRef.current) {
                const focusables = Array.from(
                  closeDialogRef.current.querySelectorAll<HTMLElement>(
                    'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
                  ),
                );
                if (!focusables.length) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                  e.preventDefault();
                  last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                  e.preventDefault();
                  first.focus();
                }
              }
            }}
          >
            <div className="close-confirm-header">
              <h2 id="close-prompt-title">{t("editor.closePromptTitle")}</h2>
              <button
                type="button"
                className="bar-button icon-button"
                aria-label={t("editor.cancel")}
                disabled={closePrompt !== "open"}
                onClick={cancelClosePrompt}
              >
                <IconClose />
              </button>
            </div>
            <p id="close-prompt-body">{t("editor.closePromptBody")}</p>
            {closePromptError && (
              <div className="feedback error" role="alert">
                {closePromptError}
              </div>
            )}
            <div className="close-confirm-actions">
              <button
                type="button"
                className="secondary"
                disabled={closePrompt !== "open"}
                onClick={cancelClosePrompt}
              >
                {t("editor.cancel")}
              </button>
              <button
                type="button"
                className="secondary close-discard-btn"
                disabled={closePrompt !== "open"}
                aria-busy={closePrompt === "discarding"}
                onClick={() => void handleCloseDiscard()}
              >
                {t(closePrompt === "discarding" ? "editor.closeDiscarding" : "editor.closeDiscard")}
              </button>
              <button
                ref={closeSaveRef}
                type="button"
                disabled={closePrompt !== "open" || blocked}
                aria-busy={closePrompt === "saving"}
                onClick={() => void handleCloseSave()}
              >
                {t(closePrompt === "saving" ? "editor.closeSaving" : "editor.closeSave")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const AnswerTurnCard = memo(function AnswerTurnCard({
  turn,
  isFirst,
  prompt,
  editingInstruction,
  instructionEditor,
  editDisabled,
  onStartEditInstruction,
}: {
  turn: AnswerTurn;
  isFirst: boolean;
  prompt?: string;
  editingInstruction: boolean;
  instructionEditor?: ReactNode;
  editDisabled: boolean;
  onStartEditInstruction?: () => void;
}) {
  const { t } = usePreferences();
  return (
    <article className="answer-turn">
      {turn.instruction ? (
        <UserBubble
          label={t("editor.yourInstruction")}
          actions={
            !editingInstruction && (
              <button
                type="button"
                className="chat-icon-button"
                aria-label={t("editor.editInstruction")}
                title={t("editor.editInstruction")}
                onClick={onStartEditInstruction}
                disabled={editDisabled}
              >
                <IconEdit size={13} />
              </button>
            )
          }
        >
          {editingInstruction ? (
            instructionEditor
          ) : (
            <div className="instruction-quote-text">
              <Markdown text={prompt ?? turn.question} />
            </div>
          )}
        </UserBubble>
      ) : (
        <UserBubble
          label={isFirst ? t("editor.yourInstruction") : t("editor.yourFollowUp")}
        >
          <div className="answer-question">
            <Markdown text={turn.question} />
          </div>
        </UserBubble>
      )}
      <div
        className="chat-answer"
        role="group"
        aria-label={t("editor.aiAnswer")}
      >
        <div data-assistant-citation-source={turn.id}>
          <Markdown text={turn.text} />
        </div>
        <Citations sources={turn.sources} />
        <AnswerMeta askedAt={turn.askedAt} answeredAt={turn.answeredAt}>
          <CopyButton text={turn.text} label={t("editor.copyResponse")} />
        </AnswerMeta>
      </div>
    </article>
  );
});

const Citations = memo(function Citations({ sources }: { sources: AnswerSource[] }) {
  const { t } = usePreferences();
  if (!sources.length) return null;
  return (
    <details className="citations" open>
      <summary>{t("editor.sourcesTitle")}</summary>
      {sources.map((source) => (
        <div key={source.id}>
          <strong>
            {source.file} · {source.section}
          </strong>
          {source.text && <p>{source.text}</p>}
        </div>
      ))}
    </details>
  );
});
function OperationPreview({ op, before }: { op: EditOp; before: string }) {
  const { t } = usePreferences();
  switch (op.op) {
    case "replaceText":
      return <p>{op.text}</p>;
    case "insertParagraphAfter":
      return (
        <div>
          <p>{before}</p>
          <p>{t("editor.newParagraph", { style: op.style })}</p>
          <p>{op.text}</p>
        </div>
      );
    case "setParagraphStyle":
      return (
        <div>
          <p>{t("editor.paragraphStyle", { style: op.style })}</p>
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
