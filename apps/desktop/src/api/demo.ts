import humanReviewUrl from "../../../../tests/fixtures/docx/human-review.docx?url";
import memoUrl from "../../../../tests/fixtures/docx/memo.docx?url";
import type { EditProposal } from "../../../../protocol/src/index";
import { sha256, starterSkill, validateDemoSkill } from "./skill";

let demoProtocolPromise: Promise<typeof import("../../../../protocol/src/index")> | undefined;
function loadDemoProtocol() {
  return (demoProtocolPromise ??= import("../../../../protocol/src/index"));
}
import type {
  AiRequest,
  AiResponse,
  AiProgress,
  AttachResult,
  ContextFile,
  ContextFileRejection,
  ContextStatus,
  FileDropEvent,
  HistoryTurn,
  SessionDecision,
  ApprovedSkill,
  Bridge,
  Chunk,
  Commands,
  InstallPlan,
  InstallRoute,
  OpenedDocument,
  Provider,
  ProviderStatus,
  Session,
  SkillState,
} from "./types";
import { providers } from "./types";

const key = "docpilot-browser-demo-v1";
interface DemoData {
  conversations?: Record<string, { savedEntries?: number; chatStart?: number; entries: { id: string; instruction?: string; response?: unknown; provider?: Provider; action?: string; model?: string | null; inference?: HistoryTurn["inference"]; decision?: SessionDecision }[] }>;
  defaultProvider?: Provider;
  referenceRoot?: boolean;
  referenceConsentedProvider?: Provider | null;
  skill: SkillState;
  previous: ApprovedSkill | null;
  providers: ProviderStatus[];
  documents: OpenedDocument[];
  published: string[];
}
interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
const auth: Record<Provider, string> = {
  claude: "claude auth login",
  codex: "codex login",
  agy: "agy",
  pi: "pi",
};
/** The Windows commands the desktop app reports for a missing CLI. */
const demoInstallCommands: Record<Provider, string> = {
  claude: "irm https://claude.ai/install.ps1 | iex",
  codex: "irm https://chatgpt.com/codex/install.ps1 | iex",
  agy: "irm https://antigravity.google/cli/install.ps1 | iex",
  pi: "irm https://pi.dev/install.ps1 | iex",
};
const samples = [
  "# Release approval\nRelease approval requires review by the quality lead before publication.",
  "Release approval exception: urgent safety corrections require two independent reviewers.",
];
const sources: Chunk[] = samples.map((text, i) => ({
  id: `reference-${i}`,
  file: i ? "B.txt" : "A.md",
  section: i ? "Text" : "Release approval",
  text,
  fileHash: "a".repeat(64),
  rootRevision: "demo-reference-root",
}));
const failure = (code: string, message: string): never => {
  throw { code, message };
};
export function demoInstallPlan(
  provider: Provider,
  route: InstallRoute,
): InstallPlan {
  if (route !== "native" && route !== "script")
    failure("installer_route", "Unsupported installer route");
  const script =
    route === "script" || (route === "native" && provider !== "claude");
  return {
    provider,
    route,
    command: script
      ? [
          "powershell.exe",
          "-NoLogo",
          "-NoProfile",
          "-File",
          "<private-staging>/installer.ps1",
        ]
      : [
            "winget",
            "install",
            "--exact",
            "--id",
            "Anthropic.ClaudeCode",
            "--source",
            "winget",
          ],
    scriptUrl: script
      ? {
          claude: "https://claude.ai/install.ps1",
          codex: "https://chatgpt.com/codex/install.ps1",
          agy: "https://antigravity.google/cli/install.ps1",
          pi: "https://pi.dev/install.ps1",
        }[provider]
      : null,
    requiresDigestApproval: script,
  };
}
/** Deterministic browser-only demonstration. It never invokes a CLI or writes user files. */
export function createDemoBridge(
  storage: Storage = localStorage,
  loadFixture: (name: string) => Promise<number[]> = async (name) => {
    const response = await fetch(name === "memo" ? memoUrl : humanReviewUrl);
    if (!response.ok) throw new Error("Cannot load the demo document");
    return [...new Uint8Array(await response.arrayBuffer())];
  },
): Bridge {
  const saved = storage.getItem(key);
  const data: DemoData = saved
    ? JSON.parse(saved)
    : {
        skill: { active: null, canRollback: false, systemPrompt: null },
        previous: null,
        documents: [],
        published: [],
        providers: providers.map(
          (provider) => ({
            provider,
            executable: `/demo/${provider}`,
            installedVersion: "demo-1.0",
            authState: "unknown",
            healthState: "untested",
            lastChecked: 0,
            authCommand: auth[provider],
            detail: "Browser demonstration. No CLI connection has been made.",
          }),
        ),
      };
  let rootSelected = data.referenceRoot ?? false,
    scanned = false,
    generation = 0;
  const jobs = new Map<
    string,
    { generation: number; slot: string; cancelled: boolean }
  >();
  const persist = () => storage.setItem(key, JSON.stringify(data));
  const conversation = (docId: string) => {
    document(docId);
    data.conversations ??= {};
    return data.conversations[docId] ??= { savedEntries: 0, entries: [] };
  };
  const contextStatus = (docId: string, provider: Provider, model: string | null | undefined, context: Record<string, unknown>): ContextStatus => {
    const session = conversation(docId);
    return {
      usedTokens: Math.ceil(JSON.stringify({ context, approvedSkill: data.skill.active?.content, history: session.entries.slice(session.chatStart ?? 0).map((entry) => entry.decision ? { ...entry, decision: { eventId: entry.decision.eventId, requestId: entry.decision.requestId, outcome: entry.decision.outcome, targets: entry.decision.targets } } : entry) }).length / 4),
      contextWindow: provider === "pi" ? null : !model || /^(opus|sonnet|haiku|fable|gpt-6|gemini-4)/.test(model) ? provider === "claude" ? 1000000 : provider === "codex" ? 872000 : 512000 : null,
      estimated: true, model: model || ({ claude: "sonnet", codex: "gpt-6.2-sol", agy: "gemini-4-neon", pi: "Provider default" }[provider]),
      entries: session.entries.length, compactions: 0, lastUsage: null,
    };
  };
  const invalidate = () => {
    for (const job of jobs.values()) job.cancelled = true;
    generation++;
  };
  const begin = (id: string, slot: string) => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || jobs.has(id))
      failure(
        "request_id",
        "Use a unique request ID with 1–64 ASCII letters, digits, hyphens or underscores",
      );
    for (const job of jobs.values())
      if (
        job.slot === slot ||
        (!slot.endsWith("completion") && job.slot.endsWith("completion"))
      )
        job.cancelled = true;
    const job = { generation: ++generation, slot, cancelled: false };
    jobs.set(id, job);
    return job;
  };
  const status = (provider: Provider) =>
    data.providers.find((p) => p.provider === provider)!;
  const document = (id: string) =>
    data.documents.find((d) => d.session.id === id) ??
    failure("session", "The document session is unavailable. Open it again.");
  const wait = (ms = 180) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));
  // Context files live in memory only, as in the native app. Extraction is simulated.
  const contextFiles = new Map<string, (ContextFile & { key: string })[]>();
  const pendingDrops = new Map<number, File[]>();
  let nextDrop = 0;
  const contextKind = (name: string) =>
    /\.docx$/i.test(name) ? "docx" : /\.pdf$/i.test(name) ? "pdf" : null;
  const demoExtract = (name: string) => `Demo text extracted from ${name}.`;
  const listContextFiles = (docId: string): ContextFile[] =>
    (contextFiles.get(docId) ?? []).map(({ key: _key, ...file }) => file);
  const attachDemoFiles = (docId: string, files: File[]): AttachResult => {
    document(docId);
    const list = contextFiles.get(docId) ?? [];
    const rejected: ContextFileRejection[] = [];
    let added = 0;
    for (const file of files) {
      const kind = contextKind(file.name);
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      const reject = (code: string, message: string) =>
        rejected.push({ name: file.name, code, message });
      if (!kind) reject("unsupported_attachment", "Only DOCX and PDF files can be attached");
      else if (file.size > 25 * 1024 * 1024) reject("file_limit", "Context files may be at most 25 MiB");
      else if (list.some((item) => item.key === key)) reject("duplicate_attachment", "This file is already attached");
      else if (list.length >= 20) reject("attachment_limit", "A document can have at most 20 context files");
      else {
        list.push({
          id: crypto.randomUUID(),
          name: file.name,
          kind,
          pages: kind === "pdf" ? 1 : null,
          chars: demoExtract(file.name).length,
          key,
        });
        added++;
      }
    }
    contextFiles.set(docId, list);
    return { files: listContextFiles(docId), added, rejected };
  };
  const pickFiles = () =>
    new Promise<File[] | null>((resolve) => {
      const input = globalThis.document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = ".docx,.pdf";
      input.hidden = true;
      const settle = (files: File[] | null) => {
        input.remove();
        resolve(files);
      };
      input.addEventListener("change", () => settle(input.files?.length ? [...input.files] : null), { once: true });
      input.addEventListener("cancel", () => settle(null), { once: true });
      globalThis.document.body.append(input);
      input.click();
    });
  async function ai(request: AiRequest, draft?: string, onProgress?: (event: AiProgress) => void): Promise<AiResponse> {
    if (request.docId) document(request.docId);
    const approved = draft
      ? await validateDemoSkill(draft, scanned ? samples : [])
      : data.skill.active;
    if (!approved && !["skill_draft", "probe"].includes(request.action))
      failure("skill_required", "Approve a writing skill before using AI.");
    if (
      request.action === "autocomplete" &&
      (!request.docId || !request.blockId || request.offset == null)
    )
      failure(
        "completion",
        "Completion requires an open document, block ID and caret offset",
      );
    const job = begin(
      request.requestId,
      `${request.docId ?? "setup"}:${request.action === "autocomplete" ? "completion" : "proposal"}`,
    );
    try {
      onProgress?.({ stage: "generating", detail: "Generating a browser demonstration response…" });
      await wait();
      if (
        job.cancelled ||
        (data.skill.active?.skillHash !== approved?.skillHash &&
          request.action !== "scratch")
      )
        failure(
          "cancelled",
          "Request generation changed; late response discarded",
        );
      const evidence =
        scanned && !["autocomplete", "probe"].includes(request.action)
          ? sources
          : [];
      const attached =
        request.docId && ["chat", "edit", "formatting", "research"].includes(request.action)
          ? listContextFiles(request.docId).map((file) => file.name)
          : [];
      let output: unknown;
      if (request.action === "skill_draft") {
        const prefs = request.context as Record<string, string>;
        output = {
          v: 1,
          kind: "skill-draft",
          content: starterSkill(prefs.language, prefs.notes),
        };
      } else if (request.action === "autocomplete")
        output = {
          v: 1,
          snapshot: request.snapshot,
          suffix: " Continue carefully.",
        };
      else if (["edit", "formatting"].includes(request.action)) {
        const targets = request.context.targets as {
          handle: string;
          text: string;
          allowed: string[];
        }[];
        const target = targets
          ?.filter((t) => t.allowed.includes(request.action === "formatting" ? "setParagraphStyle" : "replaceText"))
          .at(-1);
        if (!target)
          failure(
            "targets",
            "There is no ordinary paragraph available for AI editing.",
          );
        const selected = /all ordinary/i.test(request.intent)
          ? targets.filter((t) => t.allowed.includes("replaceText"))
          : [target!];
        const proposal: EditProposal = {
          v: 1,
          snapshot: request.snapshot,
          sources: evidence.map((s) => s.id),
          ops: selected.map((t) => ({
            op: "replaceText",
            target: t.handle,
            text: "Review the released value",
          })),
        };
        if (request.action === "formatting")
          proposal.ops = [
            {
              op: "setParagraphStyle",
              target: target!.handle,
              style: (request.context.styles as string[]).includes("Heading1")
                ? "Heading1"
                : "Normal",
            },
          ];
        if (
          /bullet list/i.test(request.intent) &&
          target!.allowed.includes("setList")
        )
          proposal.ops = [
            { op: "setList", target: target!.handle, kind: "bullet" },
          ];
        if (
          /simple table/i.test(request.intent) &&
          target!.allowed.includes("replaceWithTable")
        )
          proposal.ops = [
            {
              op: "replaceWithTable",
              target: target!.handle,
              rows: [
                ["Step", "Owner"],
                ["Review", "Quality lead"],
              ],
            },
          ];
        output = proposal;
      } else
        output = {
          v: 1,
          snapshot: request.snapshot,
          text:
            request.action === "scratch"
              ? "Review the result before release."
              : request.action === "probe"
                ? "DOCPILOT_READY"
                : "Release approval requires the quality lead. Urgent safety corrections require two independent reviewers." +
                  (attached.length ? ` Context files used: ${attached.join(", ")}.` : "") +
                  // Tests ask for "(detailed)" to get an answer taller than the chat bubble.
                  (/\(detailed\)/.test(request.intent)
                    ? Array.from({ length: 14 }, (_, i) => `\n\nDetail ${i + 1}: the quality lead records the decision.`).join("")
                    : ""),
          sources: evidence.map((s) => s.id),
        };
      const { validate } = await loadDemoProtocol();
      validate(
        request.action === "skill_draft"
          ? "skill-draft"
          : request.action === "autocomplete"
            ? "completion"
            : ["edit", "formatting"].includes(request.action)
              ? "edit-proposal"
              : "answer",
        output,
      );
      if (request.docId) {
        const session = conversation(request.docId);
        if (session.entries.some((e) => e.id === request.requestId)) failure("agent_session", "Request ID already belongs to another turn");
        session.entries.push({ id: request.requestId, instruction: request.intent, response: output, provider: request.provider, action: request.action, model: contextStatus(request.docId, request.provider, request.model, {}).model, inference: { thinkingEffort: request.thinkingEffort ?? null } });
        persist();
      }
      return {
        requestId: request.requestId,
        generation: job.generation,
        docId: request.docId ?? null,
        snapshot: request.snapshot,
        skillHash: approved?.skillHash ?? null,
        output,
        sources: evidence,
        warnings: [],
        session: request.docId ? contextStatus(request.docId,request.provider,request.model,request.context) : null,
      };
    } finally {
      jobs.delete(request.requestId);
    }
  }
  const handlers: {
    [K in keyof Commands]: (
      args: Commands[K][0],
    ) => Commands[K][1] | Promise<Commands[K][1]>;
  } = {
    get_default_provider: () => data.defaultProvider ?? "claude",
    get_pi_models: () => ({
      models: ["anthropic/claude-opus-5-5", "openai-codex/gpt-6.2-sol", "lmstudio/qwen4-35b-a3b", "openai/gpt-6-astra"],
      // Pi starts with the first enabledModels entry, as the native reader reports.
      defaultModel: "anthropic/claude-opus-5-5",
    }),
    set_default_provider: ({provider}) => {
      if (!providers.includes(provider)) failure("provider", "Unknown provider");
      invalidate(); data.defaultProvider = provider; persist();
    },
    inspect_providers: () =>
      structuredClone(data.providers).map((status) => ({
        ...status,
        installCommand: status.installedVersion
          ? null
          : demoInstallCommands[status.provider],
      })),
    update_provider: async ({ provider, requestId }) => {
      const job = begin(requestId, `update:${provider}`);
      try {
        await wait();
        if (job.cancelled) failure("cancelled", "Update cancelled");
        Object.assign(status(provider), {
          installedVersion: "demo-2.0",
          updateAvailable: false,
          healthState: "untested",
          lastChecked: Math.floor(Date.now() / 1000),
          detail:
            "Demo CLI updated. Click Check connections to verify.",
        });
        persist();
        return structuredClone(status(provider));
      } finally {
        jobs.delete(requestId);
      }
    },
    get_install_plan: ({ provider, route }) => demoInstallPlan(provider, route),
    probe_provider: async ({ provider, requestId }) => {
      const job = begin(requestId, `probe:${provider}`);
      try {
        await wait();
        if (job.cancelled) failure("cancelled", "Connection test cancelled");
        Object.assign(status(provider), {
          authState: "signed_in",
          healthState: "ready",
          lastChecked: Math.floor(Date.now() / 1000),
          detail:
            "Demo connection ready. Real CLI qualification is required in the desktop app.",
          // One expired login shows how the desktop app reports Pi's per-provider sign-ins.
          ...(provider === "pi" && {
            logins: [
              { provider: "anthropic", state: "ready", authType: "oauth", reason: null },
              { provider: "lmstudio", state: "ready", authType: "api_key", reason: null },
              { provider: "openai", state: "invalid", authType: null, reason: "invalid_state" },
              { provider: "openai-codex", state: "ready", authType: "oauth", reason: null },
            ],
          }),
        });
        persist();
        return structuredClone(status(provider));
      } finally {
        jobs.delete(requestId);
      }
    },
    open_auth_terminal: () => undefined,
    select_reference_root: () => {
      invalidate();
      rootSelected = true;
      data.referenceRoot = true;
      data.referenceConsentedProvider = null;
      persist();
      scanned = false;
      return "Demo reference folder";
    },
    clear_reference_root: () => {
      invalidate();
      rootSelected = false;
      data.referenceRoot = false;
      data.referenceConsentedProvider = null;
      persist();
      scanned = false;
    },
    set_reference_consent: ({ provider }) => {
      data.referenceConsentedProvider = rootSelected ? provider : null;
      persist();
    },
    scan_references: () => {
      if (!rootSelected) failure("references", "Choose a reference root first");
      invalidate();
      scanned = true;
      return {
        revision: "demo-reference-root",
        indexedFiles: 3,
        indexedPaths: ["A.md", "B.txt", "C.md"],
        files: [
          {
            file: "A.md",
            chunks: 1,
            indexedChars: samples[0].length,
            totalChars: samples[0].length,
            indexedPercent: 100,
            complete: true,
          },
          {
            file: "B.txt",
            chunks: 1,
            indexedChars: samples[1].length,
            totalChars: samples[1].length,
            indexedPercent: 100,
            complete: true,
          },
          {
            file: "C.md",
            chunks: 1,
            indexedChars: samples[2]?.length ?? 120,
            totalChars: samples[2]?.length ?? 120,
            indexedPercent: 100,
            complete: true,
          },
        ],
        chunks: 3,
        overallPercent: 60,
        fullyIndexed: false,
        skipped: [
          { file: "scanned.pdf", reason: "unextractable_pdf" },
          { file: "linked-folder", reason: "symlink_or_reparse_point" },
          { file: "~$draft.docx", reason: "lock_file" },
        ],
        truncated: false,
        notice: null,
      };
    },
    attach_context_files: async ({ docId }) => {
      document(docId);
      const files = await pickFiles();
      return files ? attachDemoFiles(docId, files) : null;
    },
    attach_dropped_context_files: ({ docId, dropId }) => {
      const files = pendingDrops.get(dropId);
      if (!files)
        failure("drop_expired", "These dropped files are no longer available; drop them again");
      pendingDrops.delete(dropId);
      return attachDemoFiles(docId, files!);
    },
    remove_context_file: ({ docId, fileId }) => {
      const list = contextFiles.get(docId) ?? [];
      const index = list.findIndex((file) => file.id === fileId);
      if (index < 0) failure("attachment", "This context file is no longer attached");
      list.splice(index, 1);
      return listContextFiles(docId);
    },
    list_context_files: ({ docId }) => listContextFiles(docId),
    get_skill_state: () =>
      structuredClone({ ...data.skill, systemPrompt: data.skill.systemPrompt ?? null }),
    save_system_prompt: ({ text }) => {
      const next = text.replace(/\r\n/g, "\n").trim();
      if (new TextEncoder().encode(next).length > 32 * 1024)
        failure(
          "system_prompt_limit",
          "System prompt exceeds 32 KiB; shorten it before saving",
        );
      data.skill = { ...data.skill, systemPrompt: next || null };
      invalidate();
      persist();
      return data.skill.systemPrompt;
    },
    generate_skill_draft: ({ request }) =>
      ai({ ...request, action: "skill_draft", docId: null }),
    validate_skill_draft: ({ content }) =>
      validateDemoSkill(content, scanned ? samples : []),
    save_and_activate_skill: async ({ content, approved }) => {
      if (!approved)
        failure(
          "approval",
          "Human approval is required before activating a writing skill",
        );
      const next = await validateDemoSkill(content, scanned ? samples : []);
      if (next.skillHash !== data.skill.active?.skillHash) {
        data.previous = data.skill.active;
        data.skill = {
          active: next,
          canRollback: !!data.previous,
          systemPrompt: data.skill.systemPrompt ?? null,
        };
        invalidate();
        persist();
      }
      return next;
    },
    rollback_skill: () => {
      const previous =
        data.previous ?? failure("io", "No previous approved skill exists");
      data.previous = data.skill.active;
      data.skill = {
        active: previous,
        canRollback: !!data.previous,
        systemPrompt: data.skill.systemPrompt ?? null,
      };
      invalidate();
      persist();
      return structuredClone(previous);
    },
    test_skill_scratch: ({ content, request }) =>
      ai({ ...request, action: "scratch", docId: null }, content),
    open_document: async () => {
      const fixture =
        typeof location !== "undefined" &&
        new URLSearchParams(location.search).get("fixture") === "memo"
          ? "memo"
          : "human-review";
      const bytes = await loadFixture(fixture);
      const hash = await sha256(new Uint8Array(bytes));
      const previous = data.documents.find((d) => d.session.originalPath === `/demo/${fixture}.docx` && d.session.originalHash === hash);
      if (previous) return structuredClone(previous);
      const id = crypto.randomUUID();
      const session: Session = {
        id,
        originalPath: `/demo/${fixture}.docx`,
        workingCopyPath: `/demo/sessions/${id}/working.docx`,
        originalHash: hash,
        checkpointHash: hash,
        manifest: {
          protected_parts: {},
          revisions: [],
          comments: [],
          comment_anchors: {},
          headers_footers: {},
          relationships: [],
          numbering_definitions: [],
          section_count: 1,
        },
        publishState: { state: "draft" },
        recoveryState: { state: "ready" },
      };
      const opened = { session, bytes };
      data.documents.push(opened);
      persist();
      return structuredClone(opened);
    },
    resume_document: ({ sessionId }) => structuredClone(document(sessionId)),
    save_working_copy_bytes: async ({ sessionId, bytes }) => {
      const d = document(sessionId);
      const raw = bytes instanceof Uint8Array ? [...bytes] : bytes;
      d.bytes = raw;
      d.session.checkpointHash = await sha256(new Uint8Array(raw));
      d.session.publishState = { state: "draft" };
      d.session.recoveryState = { state: "ready" };
      const session = conversation(sessionId);
      session.savedEntries = session.entries.length;
      persist();
      return structuredClone(d.session);
    },
    publish_reviewed_copy: async ({ sessionId, bytes }) => {
      const d = document(sessionId);
      const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const destination = "/demo/reviewed-copy.docx";
      if (data.published.includes(destination))
        failure(
          "collision",
          "A file already exists at this destination. Choose a new name.",
        );
      d.session.publishState = {
        state: "published",
        destination,
        hash: await sha256(raw),
      };
      data.published.push(destination);
      persist();
      if (typeof window !== "undefined") {
        const url = URL.createObjectURL(new Blob([raw as BlobPart]));
        const link = window.document.createElement("a");
        link.href = url;
        link.download = "reviewed-copy.docx";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      return structuredClone(d.session);
    },
    list_sessions: () => structuredClone(data.documents.map((d) => d.session)),
    request_completion: ({ request, onProgress }) =>
      ai({ ...request, action: "autocomplete" }, undefined, onProgress),
    request_proposal: ({ request, onProgress }) => {
      if (!["edit", "formatting", "research", "chat"].includes(request.action))
        failure("action", "Use the dedicated command for this action");
      return ai(request, undefined, onProgress);
    },
    get_context_status: ({ docId, provider, model, context }) => contextStatus(docId,provider,model,context),
    get_session_history: ({ docId }) => {
      const session = conversation(docId);
      return structuredClone({
        turns: session.entries.filter(e => !e.decision).map(e => ({requestId:e.id,instruction:e.instruction ?? "",provider:e.provider ?? "claude",action:e.action ?? "edit",model:e.model,inference:e.inference})),
        decisions: session.entries.flatMap(e => e.decision ? [e.decision] : []),
      });
    },
    get_session_chat: ({ docId }) => {
      const session = conversation(docId);
      return structuredClone(session.entries.slice(session.chatStart ?? 0).flatMap((e) => {
        const text = (e.response as { text?: unknown } | undefined)?.text;
        return !e.decision && (e.action === "chat" || e.action === "research") && typeof text === "string"
          ? [{ requestId: e.id, action: e.action, question: e.instruction ?? "", text, sources: [] }]
          : [];
      }));
    },
    clear_session_chat: ({ docId }) => {
      const session = conversation(docId);
      session.chatStart = session.entries.length;
      persist();
    },
    record_session_decision: ({ docId, decision }) => {
      const session = conversation(docId);
      const existing = session.entries.find((e) => e.id === decision.eventId);
      if (existing) {
        if (JSON.stringify(existing.decision) !== JSON.stringify(decision)) failure("agent_session", "Event ID already belongs to another decision");
        return;
      }
      if (!session.entries.some((e) => e.id === decision.requestId && !e.decision)) failure("agent_session", "Decision does not belong to a completed turn in this document");
      session.entries.push({ id: decision.eventId, decision });
      persist();
    },
    discard_unsaved_session_changes: ({ docId }) => {
      const session = conversation(docId);
      const target = Math.min(session.savedEntries ?? 0, session.entries.length);
      session.entries.length = target;
      session.savedEntries = target;
      session.chatStart = Math.min(session.chatStart ?? 0, target);
      persist();
    },
    set_unsaved_changes: () => {},
    confirm_app_close: () => {},
    cancel_request: ({ requestId }) => {
      const job = jobs.get(requestId);
      if (job) job.cancelled = true;
    },
    get_diagnostics: () => ({
      version: "0.1.0",
      os: "browser-demo",
      sessionCount: data.documents.length,
      providers: data.providers,
      hasApprovedSkill: !!data.skill.active,
      referenceRoot: rootSelected ? "Demo reference folder" : null,
      referenceConsentedProvider: rootSelected
        ? (data.referenceConsentedProvider ?? null)
        : null,
      pdfExtraction: "context files only",
      windowsQualification: "not executed on Linux",
    }),
  };
  return {
    demo: true,
    call: async (command, ...args) => {
      // Browser tests set this promise to hold the startup screen on its provider check.
      if (command === "inspect_providers")
        await (globalThis as { docpilotDemoStartupHold?: Promise<void> })
          .docpilotDemoStartupHold;
      // The map is exhaustive; indexing a correlated generic loses its argument relationship in TS.
      const handler = handlers[command] as (
        arg: (typeof args)[0],
      ) => Promise<Commands[typeof command][1]>;
      return handler(args[0]);
    },
    install: async (provider, route, requestId, approvedDigest, progress) => {
      const plan = demoInstallPlan(provider, route);
      const job = begin(requestId, `install:${provider}`);
      try {
        progress({
          stage: "preparing",
          detail: "Preparing the demo installer",
          digest: null,
        });
        await wait(1000);
        if (job.cancelled) failure("cancelled", "Installation cancelled");
        if (plan.requiresDigestApproval && approvedDigest !== "a".repeat(64)) {
          progress({
            stage: "integrity",
            detail: "Demo digest only; no script executed",
            digest: "a".repeat(64),
          });
          failure(
            "installer_integrity",
            "No matching IT-approved digest; no script was executed",
          );
        }
        progress({
          stage: "complete",
          detail: "Demo installation complete. No CLI was installed.",
          digest: null,
        });
        return structuredClone(status(provider));
      } finally {
        jobs.delete(requestId);
      }
    },
    watchFileDrops: (handler: (event: FileDropEvent) => void) => {
      if (typeof window === "undefined") return () => {};
      // Only drags that carry files are handled, so text dragged inside the editor is untouched.
      const carriesFiles = (event: DragEvent) =>
        !!event.dataTransfer && [...event.dataTransfer.types].includes("Files");
      let depth = 0;
      const enter = (event: DragEvent) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        if (depth++ > 0) return;
        const items = [...event.dataTransfer!.items].filter((item) => item.kind === "file");
        handler({
          type: "enter",
          files: items.length,
          supported: items.filter((item) =>
            ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(item.type),
          ).length,
        });
      };
      const over = (event: DragEvent) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer!.dropEffect = "copy";
      };
      const leave = (event: DragEvent) => {
        if (!carriesFiles(event) || --depth > 0) return;
        depth = 0;
        handler({ type: "leave" });
      };
      const drop = (event: DragEvent) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        depth = 0;
        const files = [...event.dataTransfer!.files];
        const dropId = ++nextDrop;
        pendingDrops.clear();
        pendingDrops.set(dropId, files);
        handler({
          type: "drop",
          dropId,
          names: files.map((file) => file.name),
          supported: files.filter((file) => contextKind(file.name)).length,
        });
      };
      const listeners = [["dragenter", enter], ["dragover", over], ["dragleave", leave], ["drop", drop]] as const;
      for (const [name, listener] of listeners) window.addEventListener(name, listener, true);
      return () => {
        for (const [name, listener] of listeners) window.removeEventListener(name, listener, true);
      };
    },
    generateSkillDraft: async (request, progress) => {
      progress({
        stage: "references",
        detail: scanned
          ? "Loaded 2 representative excerpts from 2 reference files."
          : "No reference excerpts selected; preparing style instructions…",
      });
      progress({
        stage: "generating",
        detail: "Waiting for demo provider to draft your writing skill…",
      });
      const response = await ai({
        ...request,
        action: "skill_draft",
        docId: null,
      });
      progress({
        stage: "validating",
        detail:
          "Validating YAML front matter, required sections, and 12 generalized examples…",
      });
      return response;
    },
  };
}
