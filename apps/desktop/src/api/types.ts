export type Provider = "claude" | "codex" | "agy" | "pi";
export const providerNames: Record<Provider, string> = {
  claude: "Claude Code",
  codex: "OpenAI Codex",
  agy: "Antigravity",
  pi: "Pi",
};
/** Every supported provider, in display order. */
export const providers = Object.keys(providerNames) as Provider[];
export type InstallRoute = "native" | "script";
/** Models from Pi's own `settings.json`: single-model `enabledModels` entries and the startup default. */
export interface PiModels {
  models: string[];
  defaultModel: string | null;
}
/** One Pi model-provider login, as `pi auth check` reports it. */
export interface PiLogin {
  provider: string;
  state: "ready" | "not_ready" | "invalid";
  authType: string | null;
  reason: string | null;
}
export interface ProviderStatus {
  provider: Provider;
  executable: string | null;
  installedVersion: string | null;
  authState: "unknown" | "signed_out" | "signed_in";
  healthState:
    | "untested"
    | "ready"
    | "offline"
    | "quota"
    | "policy_blocked"
    | "incompatible";
  lastChecked: number;
  authCommand: string;
  /** The vendor's install command; null or absent once the CLI is found. */
  installCommand?: string | null;
  detail: string | null;
  updateAvailable?: boolean;
  /** Pi only; absent or null when the logins could not be read. */
  logins?: PiLogin[] | null;
}
export interface InstallPlan {
  provider: Provider;
  route: InstallRoute;
  command: string[];
  scriptUrl: string | null;
  requiresDigestApproval: boolean;
}
export interface InstallProgress {
  stage: string;
  detail: string;
  digest: string | null;
}
export interface AiProgress {
  stage: string;
  detail: string;
}
export interface ApprovedSkill {
  content: string;
  skillHash: string;
  metadata: Record<string, string>;
  warnings: string[];
}
export interface SkillState {
  active: ApprovedSkill | null;
  canRollback: boolean;
  /** The user's optional standing instruction, sent with every AI action. */
  systemPrompt: string | null;
}
export interface Chunk {
  id: string;
  file: string;
  section: string;
  text: string;
  fileHash: string;
  rootRevision: string;
}
export interface IndexedFile {
  file: string;
  chunks: number;
  indexedChars: number;
  totalChars: number;
  indexedPercent: number;
  complete: boolean;
}
export interface ScanReport {
  revision: string;
  indexedFiles: number;
  indexedPaths?: string[];
  files?: IndexedFile[];
  chunks: number;
  overallPercent?: number;
  fullyIndexed?: boolean;
  skipped: { file: string; reason: string }[];
  truncated: boolean;
  notice: string | null;
}
export type PublishState =
  | { state: "draft" }
  | { state: "pending" | "published"; destination: string; hash: string }
  | { state: "conflict"; destination: string; reason?: string | null };
export type RecoveryState =
  | { state: "ready" | "recovered_checkpoint" }
  | { state: "needs_recovery"; reason: string };
export interface Manifest {
  protected_parts: Record<string, string>;
  revisions: string[];
  comments: string[];
  comment_anchors: Record<string, number>;
  headers_footers: Record<string, string>;
  relationships: string[];
  numbering_definitions: string[];
  section_count: number;
}
export interface Session {
  id: string;
  originalPath: string;
  originalHash: string;
  workingCopyPath: string;
  checkpointHash: string;
  manifest?: Manifest;
  publishState: PublishState;
  recoveryState: RecoveryState;
}
export type DocumentBytes = Uint8Array | number[];
export interface OpenedDocument {
  session: Session;
  bytes: DocumentBytes;
}
export type Action =
  | "chat"
  | "edit"
  | "formatting"
  | "research"
  | "autocomplete"
  | "skill_draft"
  | "scratch"
  | "probe";
export type ThinkingEffort = "low" | "medium" | "high" | "xhigh" | "max";
export interface AiRequest {
  requestId: string;
  provider: Provider;
  model?: string | null;
  thinkingEffort?: ThinkingEffort | null;
  action: Action;
  docId?: string | null;
  snapshot: string;
  context: Record<string, unknown>;
  intent: string;
  manual: boolean;
  blockId?: string | null;
  offset?: number | null;
}
export interface AiResponse {
  requestId: string;
  generation: number;
  docId: string | null;
  snapshot: string;
  skillHash: string | null;
  output: unknown;
  sources: Chunk[];
  warnings: string[];
  session?: ContextStatus | null;
}
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  contextWindow: number | null;
}
export interface ContextStatus {
  usedTokens: number;
  contextWindow: number | null;
  estimated: boolean;
  model: string;
  entries: number;
  compactions: number;
  lastUsage: TokenUsage | null;
}
export interface SessionDecision {
  eventId: string;
  requestId: string;
  outcome: "accepted" | "rejected" | "undone" | "redone";
  targets: string[];
  edits?: AppliedEdit[];
  undoneEditIds?: string[];
  redoneEditIds?: string[];
  remaps?: BlockRemap[];
  /** Where an undone insertion stood, so a redo can put it back. */
  anchors?: EditAnchor[];
}
export interface EditAnchor { editId: string; blockId: string }
export interface HistoryBlock {
  revisions?: string[];
  nodeId: string;
  nodeType: "paragraph" | "heading" | "listItem" | "table";
  text: string;
  node: unknown;
}
export interface AppliedEdit {
  reviews?: { id: string; state: string }[];
  id: string;
  target: string;
  createdAt: number;
  operations: string[];
  before: HistoryBlock | null;
  after: HistoryBlock[];
  continuation?: { offset: number; suffix: string };
}
export interface BlockRemap { from: string; to: string }
export interface HistoryTurn {
  model?: string | null;
  inference?: { thinkingEffort: ThinkingEffort | null };
  requestId: string;
  instruction: string;
  provider: Provider;
  action: string;
}
export interface SessionHistory { turns: HistoryTurn[]; decisions: SessionDecision[] }
/** A stored chat or research answer. Sources keep their identity but not the excerpt text. */
export interface ChatHistoryTurn {
  requestId: string;
  action: "chat" | "research";
  question: string;
  text: string;
  sources: Pick<Chunk, "id" | "file" | "section">[];
}
/** A DOCX or PDF file attached to a document as read-only AI context. Its text stays native. */
export interface ContextFile {
  id: string;
  name: string;
  kind: "docx" | "pdf";
  /** PDF page count; null for DOCX. */
  pages: number | null;
  /** Characters of extracted text. */
  chars: number;
}
export interface ContextFileRejection {
  name: string;
  code: string;
  message: string;
}
/** Outcome of one browse or drop: the document's complete list afterwards. */
export interface AttachResult {
  files: ContextFile[];
  added: number;
  rejected: ContextFileRejection[];
}
/** Files dragged over the window. Only names and a drop id, never paths. */
export type FileDropEvent =
  | { type: "enter"; files: number; supported: number }
  | { type: "leave" }
  | { type: "drop"; dropId: number; names: string[]; supported: number };
export interface Commands {
  get_default_provider: [undefined, Provider];
  get_pi_models: [undefined, PiModels];
  set_default_provider: [{ provider: Provider }, void];
  inspect_providers: [undefined, ProviderStatus[]];
  update_provider: [{ provider: Provider; requestId: string }, ProviderStatus];
  get_install_plan: [{ provider: Provider; route: InstallRoute }, InstallPlan];
  probe_provider: [{ provider: Provider; requestId: string }, ProviderStatus];
  open_auth_terminal: [{ provider: Provider }, void];
  select_reference_root: [undefined, string | null];
  scan_references: [undefined, ScanReport];
  clear_reference_root: [undefined, void];
  set_reference_consent: [{ provider: Provider | null }, void];
  /** Opens a native multi-file picker; null when cancelled. */
  attach_context_files: [{ docId: string }, AttachResult | null];
  attach_dropped_context_files: [{ docId: string; dropId: number }, AttachResult];
  remove_context_file: [{ docId: string; fileId: string }, ContextFile[]];
  list_context_files: [{ docId: string }, ContextFile[]];
  get_skill_state: [undefined, SkillState];
  generate_skill_draft: [{ request: AiRequest }, AiResponse];
  validate_skill_draft: [{ content: string }, ApprovedSkill];
  save_and_activate_skill: [
    { content: string; approved: boolean },
    ApprovedSkill,
  ];
  rollback_skill: [undefined, ApprovedSkill];
  save_system_prompt: [{ text: string }, string | null];
  /** `systemPrompt` is unsaved editor text; omitted, the saved prompt is used. */
  test_skill_scratch: [
    { content: string; systemPrompt?: string | null; request: AiRequest },
    AiResponse,
  ];
  open_document: [undefined, OpenedDocument | null];
  resume_document: [{ sessionId: string }, OpenedDocument];
  save_working_copy_bytes: [{ sessionId: string; bytes: DocumentBytes }, Session];
  publish_reviewed_copy: [
    { sessionId: string; bytes: DocumentBytes },
    Session | null,
  ];
  list_sessions: [undefined, Session[]];
  request_completion: [{ request: AiRequest; onProgress?: (event: AiProgress) => void }, AiResponse];
  request_proposal: [{ request: AiRequest; onProgress?: (event: AiProgress) => void }, AiResponse];
  get_context_status: [{ docId: string; provider: Provider; model?: string | null; context: Record<string, unknown> }, ContextStatus];
  record_session_decision: [{ docId: string; decision: SessionDecision }, void];
  get_session_history: [{ docId: string }, SessionHistory];
  get_session_chat: [{ docId: string }, ChatHistoryTurn[]];
  clear_session_chat: [{ docId: string }, void];
  discard_unsaved_session_changes: [{ docId: string }, void];
  set_unsaved_changes: [{ hasUnsaved: boolean }, void];
  confirm_app_close: [undefined, void];
  cancel_request: [{ requestId: string }, void];
  get_diagnostics: [undefined, unknown];
}
export interface Bridge {
  readonly demo: boolean;
  call<K extends keyof Commands>(
    command: K,
    ...args: Commands[K][0] extends undefined ? [] : [Commands[K][0]]
  ): Promise<Commands[K][1]>;
  install(
    provider: Provider,
    route: InstallRoute,
    requestId: string,
    approvedDigest: string | null,
    progress: (event: InstallProgress) => void,
  ): Promise<ProviderStatus>;
  generateSkillDraft(
    request: AiRequest,
    progress: (event: AiProgress) => void,
  ): Promise<AiResponse>;
  /** Reports files dragged over the window until the returned function is called. */
  watchFileDrops(handler: (event: FileDropEvent) => void): () => void;
}
export function requestId() {
  return crypto.randomUUID();
}
export function newRequest(
  provider: Provider,
  action: Action,
  intent: string,
): AiRequest {
  return {
    requestId: requestId(),
    provider,
    action,
    snapshot: requestId(),
    context: {},
    intent,
    manual: true,
  };
}
export function assertResponse(
  response: AiResponse,
  request: AiRequest,
  skillHash: string | null,
) {
  if (
    response.requestId !== request.requestId ||
    response.snapshot !== request.snapshot ||
    response.docId !== (request.docId ?? null) ||
    response.skillHash !== skillHash ||
    !Number.isSafeInteger(response.generation) ||
    response.generation < 1
  )
    throw new Error(
      "The document or writing skill changed. Request a fresh suggestion.",
    );
}
export function message(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const code = "code" in error ? `[${String(error.code)}] ` : "";
    return code + String(error.message);
  }
  return String(error);
}
export function filename(path: string) {
  return path.split(/[\\/]/).at(-1) ?? path;
}
