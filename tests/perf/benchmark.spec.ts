import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { perfTmpDir } from "./perf.config";

const root = resolve(import.meta.dirname, "../..");
const distDir = process.env.PERF_OUT_DIR
  ? resolve(process.env.PERF_OUT_DIR)
  : resolve(root, "apps/desktop/dist");
const distAssetsDir = resolve(distDir, "assets");
const largeDocxPath = join(perfTmpDir, "large-100p.docx");
const samplesCount = Number(process.env.PERF_SAMPLES ?? "5");
const runLabel = process.env.PERF_LABEL ?? "current";
const demoKey = "docpilot-browser-demo-v1";

interface Stats {
  samples: number[];
  min: number;
  median: number;
  p90: number;
  mean: number;
  max: number;
}

function summarize(raw: number[]): Stats {
  const sorted = [...raw].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  const p90Idx = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * 0.9) - 1,
  );
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    samples: raw.map(round),
    min: round(sorted[0]),
    median: round(median),
    p90: round(sorted[p90Idx]),
    mean: round(mean),
    max: round(sorted[sorted.length - 1]),
  };
}

function makeRichMarkdownAnswer(turnIndex: number): string {
  return [
    `### Section ${turnIndex} Review Summary`,
    "",
    `The review of **Procedure ${String(turnIndex).padStart(3, "0")}** highlights three concrete requirements for batch release and \`ISO-17025\` traceability:`,
    "",
    "1. **Calibration checks:** Confirm all pipettes and temperature probes are within the active verification window before run start.",
    "2. **Deviation handling:** Escalate any excursion outside the acceptance band to the *Quality Lead* and document corrective disposition.",
    "3. **Audit trail archiving:** Store both primary and duplicate injection records alongside signed lot identifiers.",
    "",
    "| Control Item | Target Band | Evidence Required | Status |",
    "| :--- | :--- | :--- | :--- |",
    `| Volume check ${turnIndex}.1 | 10.0 +/- 0.2 mL | Calibrated pipette log | Verified |`,
    `| Thermal log ${turnIndex}.2 | 20.0 +/- 1.0 C | Continuous probe chart | Verified |`,
    `| Precision ${turnIndex}.3 | RSD <= 1.5% | Duplicate injection sheet | Pending review |`,
    "",
    "```text",
    `checklist_id: QA-${String(turnIndex).padStart(3, "0")}`,
    `signoff_roles: [analytical_qa, lab_operations, quality_lead]`,
    "```",
    "",
    `> Release approval requires the quality lead for standard batches and two independent reviewers for urgent safety corrections in turn ${turnIndex}.`,
    "",
    `Additional context for turn ${turnIndex}: keep original sample custody IDs intact, preserve human comments and tracked changes verbatim, and cross-reference footnote tolerances whenever numeric limits are cited.`,
  ].join("\n");
}

function makeSeedSkill() {
  const content = [
    "---",
    "name: writing-formatting",
    "description: Performance benchmark writing skill",
    "schema_version: 1",
    "language: English",
    "audience: Quality engineers",
    "---",
    "",
    "## Voice and terminology",
    "Use clear, direct active voice.",
    "",
    "## Structure and headings",
    "Keep headings concise and hierarchical.",
    "",
    "## Formatting, lists and tables",
    "Use numbered steps for procedures and tables for specifications.",
    "",
    "## Generalized examples",
    ...Array.from(
      { length: 12 },
      (_, i) => `### Example ${i + 1}\nUse exact parameter names in step ${i + 1}.`,
    ),
  ].join("\n");
  const skillHash = createHash("sha256").update(content).digest("hex");
  return {
    active: {
      content,
      skillHash,
      warnings: [],
    },
    canRollback: false,
    systemPrompt: null,
  };
}

function makeBaseDemoState(options?: {
  docxBytes?: Uint8Array;
  docxPath?: string;
  chatTurns?: number;
}) {
  const skill = makeSeedSkill();
  const providers = (["claude", "codex", "agy", "pi"] as const).map((provider) => ({
    provider,
    executable: `/demo/${provider}`,
    installedVersion: "demo-1.0",
    authState: "signed_in",
    healthState: "ready",
    lastChecked: 1_760_000_000,
    authCommand: provider,
    detail: "Demo connection ready.",
  }));
  const documents: unknown[] = [];
  const conversations: Record<string, unknown> = {};

  if (options?.docxBytes) {
    const hash = createHash("sha256").update(options.docxBytes).digest("hex");
    const docId = "perf-session-100p";
    documents.push({
      session: {
        id: docId,
        originalPath: options.docxPath ?? "/demo/human-review.docx",
        workingCopyPath: `/demo/sessions/${docId}/working.docx`,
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
      },
      bytes: Array.from(options.docxBytes),
    });
    const turnCount = options.chatTurns ?? 0;
    const entries = Array.from({ length: turnCount }, (_, idx) => {
      const n = idx + 1;
      return {
        id: `perf-turn-${n}`,
        instruction: `Summarize compliance controls and calibration rules for **Section ${n}** in this manual.`,
        response: {
          v: 1,
          snapshot: `snap-${n}`,
          text: makeRichMarkdownAnswer(n),
          sources: [],
        },
        provider: "claude",
        action: "chat",
        model: "sonnet",
        inference: { thinkingEffort: null },
      };
    });
    conversations[docId] = {
      savedEntries: entries.length,
      chatStart: 0,
      entries,
    };
  }

  return {
    defaultProvider: "claude",
    skill,
    previous: null,
    providers,
    documents,
    published: [],
    conversations,
  };
}

async function preparePage(
  context: BrowserContext,
  options: {
    seedState: unknown;
    largeDocxBytes?: Buffer;
    installDemoWaitProbe?: boolean;
  },
): Promise<{ page: Page; errors: string[] }> {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route("https://ingest.superdoc.dev/v1/collect", (route) =>
    route.fulfill({ status: 204 }),
  );
  const largeDocxBase64 = options.largeDocxBytes
    ? options.largeDocxBytes.toString("base64")
    : null;
  const serializedSeed = JSON.stringify(options.seedState);
  await page.addInitScript(
    ({ key, stateJson, probe, docxB64 }) => {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, stateJson);
      }
      if (docxB64) {
        const binary = atob(docxB64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const origFetch = window.fetch.bind(window);
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (
            url.startsWith("data:application/octet-stream;base64,") ||
            /human-review.*\.docx(\?.*)?$/.test(url)
          ) {
            return Promise.resolve(
              new Response(bytes.slice().buffer, {
                status: 200,
                headers: {
                  "content-type":
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                },
              }),
            );
          }
          return origFetch(input, init);
        }) as typeof window.fetch;
      }
      if (probe) {
        const origSetTimeout = window.setTimeout.bind(window);
        const perfState = {
          armed: false,
          enterWaitAt: 0,
          exitWaitAt: 0,
        };
        (window as unknown as { __perfDemoWait: typeof perfState }).__perfDemoWait = perfState;
        window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
          if (perfState.armed && timeout === 180 && typeof handler === "function") {
            perfState.armed = false;
            perfState.enterWaitAt = performance.now();
            return origSetTimeout(() => {
              perfState.exitWaitAt = performance.now();
              handler(...args);
            }, timeout);
          }
          return origSetTimeout(handler, timeout, ...args);
        }) as typeof window.setTimeout;
      }
    },
    {
      key: demoKey,
      stateJson: serializedSeed,
      probe: Boolean(options.installDemoWaitProbe),
      docxB64: largeDocxBase64,
    },
  );
  return { page, errors };
}

async function waitForLandingReady(page: Page) {
  await page.waitForFunction(
    () => {
      const h1 = document.querySelector("h1");
      return (
        !!h1 &&
        h1.textContent?.includes("A clear page for your next document") &&
        h1.getBoundingClientRect().height > 0
      );
    },
    undefined,
    { polling: "raf", timeout: 30_000 },
  );
}

async function waitForEditorReady(page: Page, expectedText?: string) {
  await page.waitForFunction(
    (expected) => {
      const status = document.querySelector('[role="status"][aria-label="Document status"]');
      if (!status?.textContent?.includes("Working copy opened.")) return false;
      const body = document.querySelector<HTMLElement>(
        '[role="textbox"][aria-label="SuperDoc body (v2)"]',
      );
      if (!body || body.getBoundingClientRect().height === 0) return false;
      const doc = body.querySelector('[role="document"]');
      const text = doc?.textContent ?? "";
      if (expected ? !text.includes(expected) : text.trim().length === 0) return false;
      const aiBtn = document.querySelector<HTMLButtonElement>("button.ai-bar-button");
      return !!aiBtn && !aiBtn.disabled;
    },
    expectedText ?? "",
    { polling: "raf", timeout: 60_000 },
  );
}

async function measureBundleMetrics(browser: Browser) {
  const entries = await readdir(distAssetsDir);
  const assets: { name: string; bytes: number }[] = [];
  for (const name of entries) {
    const info = await stat(join(distAssetsDir, name));
    assets.push({ name, bytes: info.size });
  }
  assets.sort((a, b) => b.bytes - a.bytes);
  const totalBytes = assets.reduce((sum, a) => sum + a.bytes, 0);

  // Measure what a cold start actually fetches & parses before the landing screen is ready.
  const context = await browser.newContext();
  const { page, errors } = await preparePage(context, {
    seedState: makeBaseDemoState(),
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForLandingReady(page);
  const perfMetrics = await cdp.send("Performance.getMetrics");
  const resources = await page.evaluate(() =>
    performance.getEntriesByType("resource").map((entry) => {
      const r = entry as PerformanceResourceTiming;
      return {
        name: r.name.split("/").pop() ?? r.name,
        initiatorType: r.initiatorType,
        decodedBodySize: r.decodedBodySize,
        transferSize: r.transferSize,
        duration: Math.round(r.duration * 100) / 100,
      };
    }),
  );
  expect(errors).toEqual([]);
  await context.close();

  const metricsMap = Object.fromEntries(
    perfMetrics.metrics.map((m) => [m.name, m.value]),
  );
  const initialJsBytes = resources
    .filter((r) => r.name.endsWith(".js"))
    .reduce((sum, r) => sum + r.decodedBodySize, 0);
  const initialCssBytes = resources
    .filter((r) => r.name.endsWith(".css"))
    .reduce((sum, r) => sum + r.decodedBodySize, 0);

  return {
    totalDistBytes: totalBytes,
    assetCount: assets.length,
    topAssets: assets.slice(0, 12),
    coldStartResources: resources,
    initialJsDecodedBytes: initialJsBytes,
    initialCssDecodedBytes: initialCssBytes,
    cdpColdStart: {
      scriptDurationMs: Math.round((metricsMap.ScriptDuration ?? 0) * 1000 * 100) / 100,
      taskDurationMs: Math.round((metricsMap.TaskDuration ?? 0) * 1000 * 100) / 100,
      layoutDurationMs: Math.round((metricsMap.LayoutDuration ?? 0) * 1000 * 100) / 100,
      recalcStyleDurationMs: Math.round((metricsMap.RecalcStyleDuration ?? 0) * 1000 * 100) / 100,
      jsHeapUsedMB: Math.round(((metricsMap.JSHeapUsedSize ?? 0) / (1024 * 1024)) * 100) / 100,
    },
  };
}

test("DocPilot headless performance benchmark (4 workflows)", async ({ browser }) => {
  await mkdir(perfTmpDir, { recursive: true });
  execFileSync("python3", [
    resolve(root, "tests/perf/generate_large_docx.py"),
    largeDocxPath,
    "110",
  ]);
  const largeDocxBytes = await readFile(largeDocxPath);

  const results: Record<string, unknown> = {
    label: runLabel,
    timestamp: new Date().toISOString(),
    samplesPerCase: samplesCount,
    largeDocxCompressedBytes: largeDocxBytes.byteLength,
  };

  // 0. Bundle & cold-start JS parse/compile metrics
  results.bundle = await measureBundleMetrics(browser);

  // 1a. App cold start vs warm start (landing screen)
  const coldStartSamples: number[] = [];
  const warmStartSamples: number[] = [];
  for (let i = 0; i < samplesCount; i++) {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
    });
    const t0 = performance.now();
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForLandingReady(page);
    coldStartSamples.push(performance.now() - t0);
    expect(errors).toEqual([]);
    await context.close();
  }
  {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForLandingReady(page);
    for (let i = 0; i < samplesCount; i++) {
      const t0 = performance.now();
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForLandingReady(page);
      warmStartSamples.push(performance.now() - t0);
    }
    expect(errors).toEqual([]);
    await context.close();
  }

  // 1b. Document load (110-page DOCX): Cold (fresh context, immediate open) + Total Cold Start->Loaded + Warm (second open in warmed context)
  const docLoadLargeColdSamples: number[] = [];
  const totalColdStartToLargeDocSamples: number[] = [];
  for (let i = 0; i < samplesCount; i++) {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
      largeDocxBytes,
    });
    const tTotal = performance.now();
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const openBtn = page.getByRole("button", { name: "Open .docx", exact: true }).first();
    await expect(openBtn).toBeVisible({ timeout: 30_000 });
    const tOpen = performance.now();
    await openBtn.click();
    await waitForEditorReady(page, "Quality Manual and Standard Operating Procedures");
    const now = performance.now();
    docLoadLargeColdSamples.push(now - tOpen);
    totalColdStartToLargeDocSamples.push(now - tTotal);
    expect(errors).toEqual([]);
    await context.close();
  }

  const docLoadLargeWarmSamples: number[] = [];
  {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
      largeDocxBytes,
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);
    for (let i = 0; i < samplesCount; i++) {
      // Reopen via File -> Open .docx in the already-warmed page/runtime.
      await page.getByRole("button", { name: /^File/ }).click();
      const openBtn = page.getByRole("button", { name: "Open .docx", exact: true });
      await expect(openBtn).toBeVisible();
      const tOpen = performance.now();
      await openBtn.click();
      await waitForEditorReady(page);
      docLoadLargeWarmSamples.push(performance.now() - tOpen);
    }
    expect(errors).toEqual([]);
    await context.close();
  }

  // 1c. Document load (standard small human-review.docx): Cold & Warm
  const docLoadSmallColdSamples: number[] = [];
  const totalColdStartToSmallDocSamples: number[] = [];
  for (let i = 0; i < samplesCount; i++) {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
    });
    const tTotal = performance.now();
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const openBtn = page.getByRole("button", { name: "Open .docx", exact: true }).first();
    await expect(openBtn).toBeVisible({ timeout: 30_000 });
    const tOpen = performance.now();
    await openBtn.click();
    await waitForEditorReady(page, "Check the value");
    const now = performance.now();
    docLoadSmallColdSamples.push(now - tOpen);
    totalColdStartToSmallDocSamples.push(now - tTotal);
    expect(errors).toEqual([]);
    await context.close();
  }

  const docLoadSmallWarmSamples: number[] = [];
  {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);
    for (let i = 0; i < samplesCount; i++) {
      await page.getByRole("button", { name: /^File/ }).click();
      const openBtn = page.getByRole("button", { name: "Open .docx", exact: true });
      await expect(openBtn).toBeVisible();
      const tOpen = performance.now();
      await openBtn.click();
      await waitForEditorReady(page);
      docLoadSmallWarmSamples.push(performance.now() - tOpen);
    }
    expect(errors).toEqual([]);
    await context.close();
  }

  // 3. Chat resume (36 saved turns with long Markdown answers on 110-page DOCX): Cold & Warm
  const chatResumeColdSamples: number[] = [];
  const chatResumeWarmSamples: number[] = [];
  const chatResumeColdAllRenderedSamples: number[] = [];
  const chatResumeWarmAllRenderedSamples: number[] = [];
  const chatTurnCount = 36;

  // Progressive hydration paints the newest turns first and leaves older ones as placeholders,
  // which already satisfy the turn count; this waits until every turn has real content.
  const waitForChatFullyRendered = async (page: Page) => {
    await page.waitForFunction(
      () => {
        const dialog = document.querySelector<HTMLElement>(
          '[role="dialog"][aria-label="AI response"]',
        );
        const vp = dialog?.querySelector<HTMLElement>(
          '[data-assistant-citation-viewport="true"]',
        );
        if (!dialog || !vp || dialog.querySelector(".answer-turn-deferred")) return false;
        return vp.scrollHeight - vp.scrollTop - vp.clientHeight <= 24;
      },
      undefined,
      { polling: "raf", timeout: 30_000 },
    );
  };

  const waitForChatPinned = async (page: Page) => {
    await page.waitForFunction(
      (expectedTurns) => {
        const dialog = document.querySelector<HTMLElement>(
          '[role="dialog"][aria-label="AI response"]',
        );
        if (!dialog || dialog.getBoundingClientRect().height === 0) return false;
        if (dialog.querySelectorAll(".answer-turn").length !== expectedTurns) return false;
        const vp = dialog.querySelector<HTMLElement>(
          '[data-assistant-citation-viewport="true"]',
        );
        if (!vp) return false;
        return (
          vp.scrollHeight > vp.clientHeight &&
          vp.scrollHeight - vp.scrollTop - vp.clientHeight <= 24
        );
      },
      chatTurnCount,
      { polling: "raf", timeout: 30_000 },
    );
  };

  for (let i = 0; i < samplesCount; i++) {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState({
        docxBytes: largeDocxBytes,
        chatTurns: chatTurnCount,
      }),
      largeDocxBytes,
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);
    const aiBtn = page.getByRole("button", { name: "AI", exact: true });
    const t0 = performance.now();
    await aiBtn.click();
    await waitForChatPinned(page);
    chatResumeColdSamples.push(performance.now() - t0);
    await waitForChatFullyRendered(page);
    chatResumeColdAllRenderedSamples.push(performance.now() - t0);
    expect(errors).toEqual([]);
    await context.close();
  }

  {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState({
        docxBytes: largeDocxBytes,
        chatTurns: chatTurnCount,
      }),
      largeDocxBytes,
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);
    const aiBtn = page.getByRole("button", { name: "AI", exact: true });
    // First open to warm
    await aiBtn.click();
    await waitForChatPinned(page);
    await waitForChatFullyRendered(page);
    for (let i = 0; i < samplesCount; i++) {
      await page.getByRole("button", { name: "Change instruction", exact: true }).click();
      await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "AI response" })).toHaveCount(0);
      const t0 = performance.now();
      await aiBtn.click();
      await waitForChatPinned(page);
      chatResumeWarmSamples.push(performance.now() - t0);
      await waitForChatFullyRendered(page);
      chatResumeWarmAllRenderedSamples.push(performance.now() - t0);
    }
    expect(errors).toEqual([]);
    await context.close();
  }

  // 2. Selection-to-cite (with 110-page DOCX + 36-turn chat open)
  const docSelectToCiteBtnSamples: number[] = [];
  const docCiteClickToPreviewSamples: number[] = [];
  const answerSelectToCiteBtnSamples: number[] = [];
  const answerCiteClickToPreviewSamples: number[] = [];
  const chatTyping5KeysSamples: number[] = [];

  {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState({
        docxBytes: largeDocxBytes,
        chatTurns: chatTurnCount,
      }),
      largeDocxBytes,
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);
    await page.getByRole("button", { name: "AI", exact: true }).click();
    await waitForChatPinned(page);
    await waitForChatFullyRendered(page);

    const chat = page.getByRole("dialog", { name: "AI response" });
    const body = page.getByRole("textbox", {
      name: "SuperDoc body (v2)",
      exact: true,
    });
    const line = body
      .locator(".superdoc-text-run", { hasText: "Check the value" })
      .first();

    // 2a & 2b: Document selection -> Cite button -> Click Cite -> Chip + preview
    for (let i = 0; i < samplesCount; i++) {
      await line.click();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      // Ensure no cite button is visible before selecting
      const docCiteBtn = page.getByRole("button", {
        name: "Cite document selection in follow-up",
        exact: true,
      });
      await expect(docCiteBtn).toHaveCount(0);

      const tSelect = performance.now();
      await page.keyboard.press("Control+Shift+ArrowRight");
      await page.keyboard.press("Control+Shift+ArrowRight");
      await page.waitForFunction(
        () => {
          const btn = document.querySelector<HTMLElement>(
            'button[aria-label="Cite document selection in follow-up"]',
          );
          return !!btn && btn.getBoundingClientRect().height > 0;
        },
        undefined,
        { polling: "raf", timeout: 15_000 },
      );
      docSelectToCiteBtnSamples.push(performance.now() - tSelect);

      const tClick = performance.now();
      await docCiteBtn.click();
      await page.waitForFunction(
        () => {
          const chip = document.querySelector(".citation-chip");
          const mark = document.querySelector(
            'blockquote[aria-label="Cited text in context"] mark',
          );
          return (
            !!chip &&
            !!mark &&
            (mark.textContent?.trim().length ?? 0) > 0 &&
            mark.getBoundingClientRect().height > 0
          );
        },
        undefined,
        { polling: "raf", timeout: 15_000 },
      );
      docCiteClickToPreviewSamples.push(performance.now() - tClick);

      // Clean up chip for next sample
      await chat.getByRole("button", { name: "Cancel", exact: true }).click();
      await chat.getByRole("button", { name: "Remove citation", exact: true }).click();
      await expect(chat.locator(".citation-chip")).toHaveCount(0);
    }

    // 2c & 2d: AI answer selection -> Cite button -> Click Cite -> Chip + preview
    const lastTurn = chat.locator(".answer-turn").last();
    const targetStrong = lastTurn.locator("li strong").first();
    await targetStrong.scrollIntoViewIfNeeded();
    for (let i = 0; i < samplesCount; i++) {
      // Clear selection first
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      const answerCiteBtn = page.getByRole("button", {
        name: "Cite selection in follow-up",
        exact: true,
      });
      await expect(answerCiteBtn).toHaveCount(0);

      await targetStrong.scrollIntoViewIfNeeded();
      const box = (await targetStrong.boundingBox())!;
      const tSelect = performance.now();
      await page.mouse.move(box.x + 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, {
        steps: 3,
      });
      await page.mouse.up();
      await page.waitForFunction(
        () => {
          const btn = document.querySelector<HTMLElement>(
            'button[aria-label="Cite selection in follow-up"]',
          );
          return !!btn && btn.getBoundingClientRect().height > 0;
        },
        undefined,
        { polling: "raf", timeout: 15_000 },
      );
      answerSelectToCiteBtnSamples.push(performance.now() - tSelect);

      const tClick = performance.now();
      await answerCiteBtn.click();
      await page.waitForFunction(
        () => {
          const chip = document.querySelector(".citation-chip");
          const preview = document.querySelector<HTMLElement>(
            'blockquote[aria-label="Cited text in context"]',
          );
          return !!chip && !!preview && preview.getBoundingClientRect().height > 0;
        },
        undefined,
        { polling: "raf", timeout: 15_000 },
      );
      answerCiteClickToPreviewSamples.push(performance.now() - tClick);

      await chat.getByRole("button", { name: "Cancel", exact: true }).click();
      await chat.getByRole("button", { name: "Remove citation", exact: true }).click();
      await expect(chat.locator(".citation-chip")).toHaveCount(0);
    }

    // 2e: Follow-up typing latency with 36-turn chat open (5 characters)
    const followUpInput = page.getByRole("textbox", {
      name: "Follow-up question",
    });
    for (let i = 0; i < samplesCount; i++) {
      await followUpInput.fill("");
      await followUpInput.focus();
      const tType = performance.now();
      await page.keyboard.type("hello", { delay: 0 });
      await expect(followUpInput).toHaveValue("hello");
      // Wait one paint frame after final keystroke
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => r(undefined))),
      );
      chatTyping5KeysSamples.push(performance.now() - tType);
    }

    expect(errors).toEqual([]);
    await context.close();
  }

  // 4a. AI Request Preparation (Frontend local prep & post-apply, 110-page DOCX)
  // Measure BOTH cold (first request after open) and warm (subsequent requests)
  // for Document (bounded) scope and Single-paragraph scope, anchored at the real DOM click
  // and RAF-accurate review render so Playwright poll backoff is excluded.
  const runMeasuredPreview = async (page: Page) => {
    await page.evaluate(() => {
      const p = (window as unknown as {
        __perfDemoWait: {
          armed: boolean;
          clickAt: number;
          enterWaitAt: number;
          exitWaitAt: number;
        };
      }).__perfDemoWait;
      p.armed = true;
      p.clickAt = 0;
      p.enterWaitAt = 0;
      p.exitWaitAt = 0;
      const btn = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "Preview changes",
      );
      btn?.addEventListener(
        "click",
        () => {
          p.clickAt = performance.now();
        },
        { capture: true, once: true },
      );
    });
    await page.getByRole("button", { name: "Preview changes", exact: true }).click();
    const doneAt = await page
      .waitForFunction(
        () => {
          const dlg = document.querySelector<HTMLElement>(
            '[role="dialog"][aria-label="Review AI changes"]',
          );
          return dlg && dlg.getBoundingClientRect().height > 0 ? performance.now() : 0;
        },
        undefined,
        { polling: "raf", timeout: 30_000 },
      )
      .then((h) => h.jsonValue() as Promise<number>);
    const probe = await page.evaluate(
      () =>
        (window as unknown as {
          __perfDemoWait: {
            clickAt: number;
            enterWaitAt: number;
            exitWaitAt: number;
          };
        }).__perfDemoWait,
    );
    return {
      pre: probe.enterWaitAt - probe.clickAt,
      post: doneAt - probe.exitWaitAt,
    };
  };

  const aiPrepDocScopeColdPre: number[] = [];
  const aiPrepDocScopeColdPost: number[] = [];
  const aiPrepDocScopeWarmPre: number[] = [];
  const aiPrepDocScopeWarmPost: number[] = [];
  const aiPrepSingleParaWarmPre: number[] = [];
  const aiPrepSingleParaWarmPost: number[] = [];

  for (let i = 0; i < samplesCount; i++) {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
      largeDocxBytes,
      installDemoWaitProbe: true,
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);

    // The composer starts the document projection 50 ms after it opens, so this measures a
    // realistic open-type-send on a fresh document, not a cold projection cache.
    await page.getByRole("button", { name: "AI", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Inline AI composer" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox", { name: "AI instruction" }).fill("Tighten phrasing.");

    const measured = await runMeasuredPreview(page);
    aiPrepDocScopeColdPre.push(measured.pre);
    aiPrepDocScopeColdPost.push(measured.post);
    expect(errors).toEqual([]);
    await context.close();
  }

  // Warm Document-bounded & Warm Single-paragraph prep on same loaded 110-page document
  {
    const context = await browser.newContext();
    const { page, errors } = await preparePage(context, {
      seedState: makeBaseDemoState(),
      largeDocxBytes,
      installDemoWaitProbe: true,
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
    await waitForEditorReady(page);
    // Warm document context cache once
    await page.getByRole("button", { name: "AI", exact: true }).click();
    const composer = page.getByRole("dialog", { name: "Inline AI composer" });
    await composer.getByRole("textbox", { name: "AI instruction" }).fill("Warmup pass.");
    await composer.getByRole("button", { name: "Preview changes", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Review AI changes" })).toBeVisible({ timeout: 30_000 });

    // Warm Document (bounded) scope
    for (let i = 0; i < samplesCount; i++) {
      await page.getByRole("button", { name: "Change instruction", exact: true }).click();
      await expect(composer).toBeVisible();
      const measured = await runMeasuredPreview(page);
      aiPrepDocScopeWarmPre.push(measured.pre);
      aiPrepDocScopeWarmPost.push(measured.post);
    }

    // Warm Single-paragraph scope
    await page.getByRole("button", { name: "Change instruction", exact: true }).click();
    await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
    const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
    const para = body.locator(".superdoc-text-run", { hasText: "Check the value" }).first();
    for (let i = 0; i < samplesCount; i++) {
      await para.click();
      await page.keyboard.press("Control+k");
      await expect(composer).toBeVisible();
      await composer.getByRole("combobox", { name: "Action scope", exact: true }).selectOption("selection");
      await composer.getByRole("textbox", { name: "AI instruction" }).fill("Clarify sentence.");
      const measured = await runMeasuredPreview(page);
      aiPrepSingleParaWarmPre.push(measured.pre);
      aiPrepSingleParaWarmPost.push(measured.post);
      await page.getByRole("button", { name: "Change instruction", exact: true }).click();
      await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
    }

    expect(errors).toEqual([]);
    await context.close();
  }

  results.workflows = {
    coldStartLanding: summarize(coldStartSamples),
    warmStartLanding: summarize(warmStartSamples),
    docLoadLargeCold: summarize(docLoadLargeColdSamples),
    docLoadLargeWarm: summarize(docLoadLargeWarmSamples),
    totalColdStartToLargeDoc: summarize(totalColdStartToLargeDocSamples),
    docLoadSmallCold: summarize(docLoadSmallColdSamples),
    docLoadSmallWarm: summarize(docLoadSmallWarmSamples),
    totalColdStartToSmallDoc: summarize(totalColdStartToSmallDocSamples),
    chatResumeCold36Turns: summarize(chatResumeColdSamples),
    chatResumeWarm36Turns: summarize(chatResumeWarmSamples),
    chatResumeCold36TurnsAllRendered: summarize(chatResumeColdAllRenderedSamples),
    chatResumeWarm36TurnsAllRendered: summarize(chatResumeWarmAllRenderedSamples),
    docSelectionToCiteBtn: summarize(docSelectToCiteBtnSamples),
    docCiteClickToPreview: summarize(docCiteClickToPreviewSamples),
    answerSelectionToCiteBtn: summarize(answerSelectToCiteBtnSamples),
    answerCiteClickToPreview: summarize(answerCiteClickToPreviewSamples),
    chatTyping5Keys36Turns: summarize(chatTyping5KeysSamples),
    aiPrepDocScopeColdPre: summarize(aiPrepDocScopeColdPre),
    aiPrepDocScopeColdPost: summarize(aiPrepDocScopeColdPost),
    aiPrepDocScopeWarmPre: summarize(aiPrepDocScopeWarmPre),
    aiPrepDocScopeWarmPost: summarize(aiPrepDocScopeWarmPost),
    aiPrepSingleParaWarmPre: summarize(aiPrepSingleParaWarmPre),
    aiPrepSingleParaWarmPost: summarize(aiPrepSingleParaWarmPost),
  };

  const outFile = join(perfTmpDir, `browser-${runLabel}.json`);
  await writeFile(outFile, JSON.stringify(results, null, 2));

  console.log(`\n=== DocPilot Browser Perf (${runLabel}, n=${samplesCount}) ===`);
  const bundle = results.bundle as {
    totalDistBytes: number;
    initialJsDecodedBytes: number;
    initialCssDecodedBytes: number;
    cdpColdStart: Record<string, number>;
  };
  console.log(
    `Bundle: total=${(bundle.totalDistBytes / 1024 / 1024).toFixed(2)} MB | initialJS=${(bundle.initialJsDecodedBytes / 1024).toFixed(1)} KB | initialCSS=${(bundle.initialCssDecodedBytes / 1024).toFixed(1)} KB | CDP Script=${bundle.cdpColdStart.scriptDurationMs}ms Task=${bundle.cdpColdStart.taskDurationMs}ms Heap=${bundle.cdpColdStart.jsHeapUsedMB}MB`,
  );
  for (const [name, stats] of Object.entries(
    results.workflows as Record<string, Stats>,
  )) {
    console.log(
      `${name.padEnd(28)} median=${String(stats.median).padStart(8)} ms   p90=${String(stats.p90).padStart(8)} ms   min=${String(stats.min).padStart(8)} ms`,
    );
  }
  console.log(`Saved full JSON to ${outFile}`);
});
