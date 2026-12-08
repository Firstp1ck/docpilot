import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { appEvidence } from "./app.config";
const root = resolve(import.meta.dirname, "../..");
// Vite serves files outside the app root through /@fs with their absolute path.
const fixtureImports = `/@fs/${root.replaceAll("\\", "/").replace(/^\//, "")}/tests/fixtures/docx`;
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  // Local UI checks must not depend on the SDK's external telemetry service.
  await page.route("https://ingest.superdoc.dev/v1/collect", route => route.fulfill({ status: 204 }));
  await page.addInitScript(() => {
    (window as unknown as { runtimeErrors: string[] }).runtimeErrors = [];
    window.addEventListener("error", (e) =>
      (window as unknown as { runtimeErrors: string[] }).runtimeErrors.push(
        e.message,
      ),
    );
    window.addEventListener("unhandledrejection", (e) =>
      (window as unknown as { runtimeErrors: string[] }).runtimeErrors.push(
        String(e.reason),
      ),
    );
  });
  await mkdir(appEvidence, { recursive: true });
  const list: string[] = [];
  errors.set(page, list);
  page.on("pageerror", (e) => list.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") list.push(m.text());
  });
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page), "No page or console errors").toEqual([]);
  expect(
    await page.evaluate(
      () => (window as unknown as { runtimeErrors: string[] }).runtimeErrors,
    ),
    "No browser error events, including ResizeObserver loops",
  ).toEqual([]);
});
async function shot(page: Page, name: string, fullPage = true) {
  const started = performance.now();
  await page.screenshot({
    path: `${appEvidence}/${name}.png`,
    fullPage,
    animations: "disabled",
  });
  console.log(
    `Screenshot ${name}: ${Math.round(performance.now() - started)} ms`,
  );
}
async function activate(page: Page, connect = false) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      name: "Create your writing and formatting skill",
    }),
  ).toBeVisible();
  if (connect) {
    await page
      .getByRole("button", { name: "Check connections", exact: true })
      .click();
    await expect(
      page.getByRole("article", { name: "Claude Code", exact: true }),
    ).toContainText("ready");
  }
  await page.getByRole("button", { name: "Continue to references" }).click();
  await page.getByRole("button", { name: "Write Manually" }).click();
  await page.getByRole("button", { name: "Approve & Activate Skill" }).click();
  await expect(
    page.getByRole("heading", { name: "A clear page for your next document" }),
  ).toBeVisible();
}
async function open(page: Page) {
  await page
    .getByRole("button", { name: "Open .docx", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working copy opened.", { timeout: 30000 });
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  // Cold editor chunks and initialization can outlast the default five-second assertion budget.
  await expect(body).toBeVisible({ timeout: 30000 });
  // Wait for SuperDoc's asynchronous accessible document mirror to populate so body.innerText() is stable.
  await expect(body.getByRole("document")).not.toBeEmpty();
  await expect(
    page.getByRole("button", { name: /^File.*Drafts \(1\)/ }),
  ).toBeVisible();
}
async function settings(
  page: Page,
  tab: "General" | "AI provider" | "Writing skill" | "Reference sharing" | "Templates",
) {
  if (
    await page
      .getByRole("button", { name: "Settings", exact: true })
      .isVisible()
  )
    await page.getByRole("button", { name: "Settings", exact: true }).click();
  else if (
    !(await page.getByRole("tab", { name: tab, exact: true }).isVisible())
  )
    await page.goto(
      `/#${tab === "General" ? "general" : tab === "Writing skill" ? "skill" : tab === "Reference sharing" ? "references" : tab === "Templates" ? "templates" : "providers"}`,
    );
  await page.getByRole("tab", { name: tab, exact: true }).click();
}
async function back(page: Page) {
  await page.getByRole("button", { name: "Back to document" }).click();
}
async function setTrackChanges(page: Page, enabled: boolean) {
  await settings(page, "General");
  const checkbox = page.getByRole("checkbox", {
    name: "Track AI Changes",
    exact: true,
  });
  if (enabled) await checkbox.check();
  else await checkbox.uncheck();
  await back(page);
}
async function compose(page: Page, documentScope = true) {
  const button = page.getByRole("button", { name: /^(AI|Review \(\d+\))$/ });
  if (
    !(await page
      .getByRole("dialog", {
        name: /Inline AI composer|Review AI changes|AI response/,
      })
      .isVisible())
  )
    await button.click();
  if (
    documentScope &&
    (await page
      .getByRole("combobox", { name: "Action scope", exact: true })
      .isVisible())
  )
    await page
      .getByRole("combobox", { name: "Action scope", exact: true })
      .selectOption("document");
}
async function checkpoint(page: Page) {
  if (
    await page
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .isVisible()
  )
    await page
      .getByRole("button", { name: "Save checkpoint", exact: true })
      .click();
  else {
    await page.getByRole("button", { name: /^File/ }).click();
    await page
      .getByRole("button", { name: "Save working checkpoint", exact: true })
      .click();
  }
}
async function continuation(page: Page) {
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Space");
}
async function provider(page: Page, value: string) {
  await settings(page, "AI provider");
  await page
    .getByRole("combobox", { name: "Default AI provider", exact: true })
    .selectOption({ label: value });
  await back(page);
}
function oracle(path: string) {
  return JSON.parse(
    execFileSync("python3", [resolve(root, "tests/e2e/docx-oracle.py"), path], {
      encoding: "utf8",
      timeout: 10000,
    }),
  );
}
async function save(page: Page, name: string) {
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Save Reviewed Copy", exact: true })
    .click();
  const path = `${appEvidence}/${name}.docx`;
  await (await download).saveAs(path);
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Reviewed copy saved.");
  const validation = execFileSync(
    resolve(root, "apps/desktop/src-tauri/target/debug/docx-validate"),
    [path, resolve(root, "tests/fixtures/docx/human-review.docx")],
    { encoding: "utf8", timeout: 10000 },
  );
  await writeFile(path + ".rust-validation.json", validation);
  const result = oracle(path);
  await writeFile(path + ".json", JSON.stringify(result, null, 2));
  return { path, result };
}
test("first-run: connect, copy auth, scan skips, consent, generate, edit warnings, scratch, approve and restart", async ({
  page,
}) => {
  const startup = performance.now();
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      name: "Create your writing and formatting skill",
    }),
  ).toBeVisible();
  console.log(
    `First-run setup ready: ${Math.round(performance.now() - startup)} ms`,
  );
  const claude = page.getByRole("article", {
    name: "Claude Code",
    exact: true,
  });
  await expect(claude).toContainText("unknown");
  const clipboardWrite = performance.now();
  await claude.getByRole("button", { name: "Copy auth command" }).click();
  await expect(claude.getByRole("button", { name: "Copied" })).toBeVisible();
  console.log(
    `First clipboard write: ${Math.round(performance.now() - clipboardWrite)} ms`,
  );
  const clipboardRead = performance.now();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "claude auth login",
  );
  console.log(
    `First clipboard read: ${Math.round(performance.now() - clipboardRead)} ms`,
  );
  await claude.getByRole("button", { name: "Open Terminal" }).click();
  await expect(claude).toContainText("no terminal was opened");
  await page
    .getByRole("button", { name: "Check connections", exact: true })
    .click();
  await expect(claude).toContainText("ready");
  await shot(page, "01-wizard-connection");
  await page.getByRole("button", { name: "Continue to references" }).click();
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await expect(
    page.getByText("3 files scanned · 3 chunks indexed"),
  ).toBeVisible();
  await expect(page.getByText("unextractable pdf")).toBeVisible();
  await expect(page.getByText("symlink or reparse point")).toBeVisible();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await page.getByLabel("Language", { exact: true }).selectOption("German");
  await shot(page, "02-wizard-references");
  await page.getByRole("button", { name: "Generate Skill Draft" }).click();
  const editor = page.getByRole("textbox", { name: "Writing skill content" });
  await expect(editor).toContainText("### Example 12", { timeout: 30000 });
  const draft = await editor.inputValue();
  await editor.fill(
    draft + "\ncontact@example.invalid AB-1234\n" + "x".repeat(13000),
  );
  await expect(page.getByText(/Review possible email/)).toBeVisible();
  await expect(page.getByText(/Skill exceeds the 12 KiB/)).toBeVisible();
  await shot(page, "03-wizard-review-warnings");
  await editor.fill(
    draft +
      "\n# Release approval\nRelease approval requires review by the quality lead before publication.\n",
  );
  await expect(page.getByText(/Extended verbatim overlap/)).toBeVisible();
  await editor.fill(draft + "\nUse precise, short instructions.\n");
  await page
    .getByRole("button", { name: "Test on a scratch paragraph", exact: true })
    .click();
  await expect(page.locator(".scratch blockquote:visible")).toContainText(
    "Review the result before release.",
  );
  const content = await editor.inputValue();
  await page.getByRole("button", { name: "Approve & Activate Skill" }).click();
  await expect(
    page.getByRole("heading", { name: "A clear page for your next document" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "A clear page for your next document" }),
  ).toBeVisible();
  await settings(page, "Writing skill");
  await expect(page.getByLabel("Active skill hash")).toHaveText(
    createHash("sha256").update(content).digest("hex"),
  );
  await expect(
    page.getByRole("heading", { name: "Writing skill", exact: true }),
  ).toBeVisible();
  await shot(page, "04-skill-active");
});
test("providers: setup guidance, copy authentication commands, updates and every provider probe", async ({
  page,
}) => {
  await page.goto("/");
  await settings(page, "AI provider");
  await expect(
    page.getByRole("heading", { name: "AI connections", exact: true }),
  ).toBeVisible();
  for (const name of ["Claude Code", "OpenAI Codex", "Antigravity", "Pi"]) {
    const card = page.getByRole("article", { name, exact: true });
    await card.getByRole("button", { name: "Copy auth command" }).click();
    await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
  }
  await page
    .getByRole("button", { name: "Check connections", exact: true })
    .click();
  for (const name of ["Claude Code", "OpenAI Codex", "Antigravity", "Pi"]) {
    const card = page.getByRole("article", { name, exact: true });
    await expect(card).toContainText("ready");
    await expect(
      card.getByRole("button", { name: "Copy auth command" }),
    ).toHaveCount(0);
    await expect(
      card.getByRole("button", { name: "Open Terminal" }),
    ).toHaveCount(0);
    await expect(card.locator("details.install")).toHaveCount(0);
  }
  await page.evaluate(() => {
    const raw = localStorage.getItem("docpilot-browser-demo-v1");
    if (!raw) return;
    const state = JSON.parse(raw);
    const codex = state.providers.find(
      (p: { provider: string }) => p.provider === "codex",
    );
    codex.installedVersion = null;
    codex.executable = null;
    codex.healthState = "untested";
    const agy = state.providers.find(
      (p: { provider: string }) => p.provider === "agy",
    );
    agy.updateAvailable = true;
    localStorage.setItem("docpilot-browser-demo-v1", JSON.stringify(state));
  });
  await page.reload();
  await settings(page, "AI provider");
  const agy = page.getByRole("article", { name: "Antigravity", exact: true });
  await agy.getByRole("button", { name: "Update CLI", exact: true }).click();
  await expect(agy).toContainText("Version demo-2.0");
  await expect(agy.locator("details.install")).toHaveCount(0);
  const codex = page.getByRole("article", {
    name: "OpenAI Codex",
    exact: true,
  });
  await expect(codex).toContainText("run DocPilot Setup again");
  // A missing CLI shows install and sign-in steps instead of sign-in and service states.
  await expect(codex).toContainText("Not installed");
  await expect(codex.locator(".status-grid")).toHaveCount(0);
  await codex.getByRole("button", { name: "Copy install command" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "irm https://chatgpt.com/codex/install.ps1 | iex",
  );
  await expect(codex.getByRole("button", { name: "Copy auth command" })).toBeVisible();
  await expect(codex.getByRole("button", { name: "Open Terminal" })).toBeDisabled();
  await expect(codex.getByRole("button", { name: "Install CLI", exact: true })).toHaveCount(0);
  await expect(codex.getByRole("textbox", { name: "IT-approved SHA-256 digest" })).toHaveCount(0);
  await shot(page, "05-providers");
});
test("skill manager: escaped preview, activate revision, rollback and restart persistence", async ({
  page,
}) => {
  await activate(page);
  await settings(page, "Writing skill");
  const hash = await page.getByLabel("Active skill hash").textContent();
  const editor = page.getByRole("textbox", { name: "Writing skill content" });
  await editor.fill(
    (await editor.inputValue()) +
      "\n<script>window.unsafe=true</script>\nUse shorter paragraphs.\n",
  );
  await expect(
    page.locator('[aria-label="Skill preview"]:visible'),
  ).toContainText("<script>window.unsafe=true</script>");
  expect(await page.evaluate(() => "unsafe" in window)).toBe(false);
  await page
    .getByRole("button", { name: "Save & Activate", exact: true })
    .click();
  await expect(page.getByLabel("Active skill hash")).not.toHaveText(hash!);
  await page
    .getByRole("button", { name: "Rollback to previous approved version" })
    .click();
  await expect(page.getByLabel("Active skill hash")).toHaveText(hash!);
  await page.reload();
  await expect(page.getByLabel("Active skill hash")).toHaveText(hash!);
});
test("settings fill at least two thirds of the screen at every desktop size", async ({
  page,
}) => {
  await activate(page);
  for (const size of [
    { width: 1280, height: 800 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ]) {
    await page.setViewportSize(size);
    await settings(page, "Writing skill");
    const box = (await page.locator(".settings-modal").boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual((size.width * 2) / 3 - 1);
    expect(box.height).toBeGreaterThanOrEqual((size.height * 2) / 3 - 1);
    expect(box.width).toBeLessThanOrEqual(size.width);
    expect(box.height).toBeLessThanOrEqual(size.height);
  }
});
test("system prompt: optional, saved beside the skill, discarded, removed and kept across restart", async ({
  page,
}) => {
  await activate(page);
  await settings(page, "Writing skill");
  const hash = await page.getByLabel("Active skill hash").textContent();
  const prompt = page.getByRole("textbox", { name: "System prompt", exact: true });
  const save = page.getByRole("button", { name: "Save system prompt", exact: true });
  const discard = page.getByRole("button", { name: "Discard changes", exact: true });
  await expect(prompt).toHaveValue("");
  await expect(save).toBeDisabled();
  await prompt.fill("  Explain each change in one sentence.\n");
  await expect(page.getByText("Unsaved changes. The test below already uses this text.")).toBeVisible();
  await save.click();
  await expect(page.getByText("System prompt saved.")).toBeVisible();
  await expect(prompt).toHaveValue("Explain each change in one sentence.");
  await expect(save).toBeDisabled();
  // Saving the prompt is not a skill approval.
  await expect(page.getByLabel("Active skill hash")).toHaveText(hash!);

  await prompt.fill("Something I do not keep");
  await discard.click();
  await expect(prompt).toHaveValue("Explain each change in one sentence.");

  await prompt.fill("x".repeat(32 * 1024 + 1));
  await expect(page.getByRole("alert").filter({ hasText: "32 KiB or less" })).toBeVisible();
  await expect(save).toBeDisabled();
  await discard.click();

  await page.reload();
  await settings(page, "Writing skill");
  await expect(prompt).toHaveValue("Explain each change in one sentence.");
  await prompt.fill("   ");
  await save.click();
  await expect(page.getByText("System prompt removed.")).toBeVisible();
  await page.reload();
  await settings(page, "Writing skill");
  await expect(prompt).toHaveValue("");
});
test("manual editor: no approved skill, original-byte publish, collision and recovery after restart", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Open a document without AI" })
    .click();
  await open(page);
  await compose(page);
  await expect(
    page.getByRole("button", { name: "Set up writing skill" }),
  ).toBeVisible();
  const { path } = await save(page, "manual-original");
  const original = await readFile(
    resolve(root, "tests/fixtures/docx/human-review.docx"),
  );
  expect(await readFile(path)).toEqual(original);
  await page
    .getByRole("button", { name: "Save Reviewed Copy", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("collision");
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Not saved");
  await checkpoint(page);
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working checkpoint saved.");
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Saved drafts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Draft recovery" }),
  ).toHaveCount(0);
  await page
    .getByRole("region", { name: "Saved drafts" })
    .getByRole("button")
    .first()
    .click();
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working copy opened.");
  await shot(page, "06-recovered-manual-editor");
});
test("AI review: citations, reject without mutation, tracked accept preserves human review and undo", async ({
  page,
}) => {
  await activate(page, true);
  await settings(page, "Writing skill");
  await settings(page, "Reference sharing");
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await back(page);
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  const originalText = await body.innerText();
  await compose(page);
  const instruction = page.getByRole("textbox", { name: "AI instruction" });
  await instruction.fill(
    "Clarify the last ordinary paragraph using the reference release guidance.",
  );
  await expect(
    page.getByRole("checkbox", { name: "Track AI Changes", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("region", { name: "Proposed changes" }),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Track AI Changes", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("A.md · Release approval")).toBeVisible();
  await expect(page.getByText("B.txt · Text")).toBeVisible();
  // Full coverage is implied; the count only appears when blocks were left out.
  await expect(
    page.getByText(/3 of 3 document blocks inspected/),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Accept", exact: true })
    .scrollIntoViewIfNeeded();
  const reviewBounds = await page
    .getByRole("dialog", { name: "Review AI changes", exact: true })
    .boundingBox();
  const comments = await page.locator(".comment-placeholder:visible").all();
  expect(comments.length).toBeGreaterThan(0);
  // The panel docks beside the comment column, never over a comment card.
  for (const comment of comments) {
    const bounds = await comment.boundingBox();
    expect(
      reviewBounds!.x + reviewBounds!.width <= bounds!.x - 8 ||
        reviewBounds!.x >= bounds!.x + bounds!.width + 8,
    ).toBe(true);
  }
  await shot(page, "07-review-proposal");
  await page.getByRole("button", { name: /^Reject all/ }).click();
  await expect(body).toHaveText(originalText, { useInnerText: true });
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Proposed changes" }),
  ).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await shot(page, "08-tracked-accepted");
  const accepted = await save(page, "tracked-accepted");
  const before = oracle(resolve(root, "tests/fixtures/docx/human-review.docx"));
  expect(accepted.result.comments).toEqual(before.comments);
  expect(accepted.result.insertions).toEqual(
    expect.arrayContaining(before.insertions),
  );
  expect(accepted.result.deletions).toEqual(
    expect.arrayContaining(before.deletions),
  );
  expect(accepted.result.insertions.length).toBeGreaterThan(
    before.insertions.length,
  );
  expect(accepted.result.deletions.length).toBeGreaterThan(
    before.deletions.length,
  );
  expect(accepted.result.paragraphs.join("\n")).toContain(
    "Review the released value",
  );
  await page
    .getByRole("button", { name: "Undo DocPilot edit", exact: true })
    .click();
  await checkpoint(page);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await page
    .getByRole("region", { name: "Saved drafts" })
    .getByRole("button")
    .first()
    .click();
  await expect(body).toHaveText(originalText, { useInnerText: true });
});
test("autocomplete: caret popup, Escape mutation-free, Enter accepts once, provider switch invalidates", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  const originalText = await body.innerText();
  await body.click();
  await page.keyboard.press("Control+End");
  await continuation(page);
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toBeVisible();
  await shot(page, "09-autocomplete");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await expect(body).toHaveText(originalText, { useInnerText: true });
  await continuation(page);
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await expect(body).toContainText("Continue carefully.");
  const accepted = await save(page, "autocomplete-accepted-once");
  expect(accepted.result.finalParagraphs.join("\n").match(/Continue carefully\./g)).toHaveLength(1);
  await continuation(page);
  await provider(page, "OpenAI Codex");
  await compose(page);
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify the last paragraph.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Proposed changes" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Request cancelled. Late results will be ignored."),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Accept", exact: true }),
  ).toHaveCount(0);
});
test("continuation icon beside text AI preserves the caret, reports progress and failures, and supports keyboard activation", async ({ page }) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await body.click();
  await page.keyboard.press("Control+End");
  const paragraph = page.locator(".ts-para").last();
  await paragraph.click();
  const actions = page.getByRole("group", { name: "AI actions for selected text", exact: true });
  const icon = actions.getByRole("button", { name: "Suggest continuation · Ctrl+Space", exact: true });
  await expect(actions.getByRole("button")).toHaveCount(2);
  await expect(icon).toBeEnabled();
  await shot(page, "continuation-text-actions");
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    const state = window as unknown as {
      completions: { request: { manual: boolean; context: { preceding: string; following: string } } }[];
      releaseCompletion?: () => void;
      failCompletion: boolean;
      completionReturns: number;
    };
    state.completions = [];
    state.failCompletion = false;
    state.completionReturns = 0;
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "request_completion") {
        state.completions.push(args[0] as typeof state.completions[number]);
        if (state.failCompletion) throw new Error("Fixture continuation service unavailable");
        await new Promise<void>((resolve) => { state.releaseCompletion = resolve; });
      }
      const result = await call(command, ...args);
      if (command === "request_completion") state.completionReturns++;
      return result;
    };
  });
  await icon.click();
  await expect(page.getByText("Generating a continuation…", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Inline AI composer" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { completions: unknown[] }).completions.length,
  )).toBe(1);
  const request = await page.evaluate(() => (window as unknown as {
    completions: { request: { manual: boolean; context: { preceding: string; following: string } } }[];
  }).completions[0].request);
  expect(request.manual).toBe(true);
  expect(request.context.preceding + request.context.following).toBe("Check the value");
  await expect(body).not.toContainText("Continue carefully.");
  await page.evaluate(() => (window as unknown as { releaseCompletion: () => void }).releaseCompletion());
  const suggestion = page.getByRole("status", { name: "Continuation suggestion" });
  await expect(suggestion).toContainText("Continue carefully.");
  await page.keyboard.press("Enter");
  await expect(suggestion).toHaveCount(0);
  await expect(body).toContainText("Continue carefully.");

  await paragraph.click();
  await icon.click();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { completions: unknown[] }).completions.length,
  )).toBe(2);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Generating a continuation…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { releaseCompletion: () => void }).releaseCompletion());
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { completionReturns: number }).completionReturns,
  )).toBe(2);
  await expect(suggestion).toHaveCount(0);

  await paragraph.click();
  await expect(icon).toBeVisible();
  await page.evaluate(() => { (window as unknown as { failCompletion: boolean }).failCompletion = true; });
  await icon.focus();
  await expect(icon).toBeFocused();
  await icon.press("Enter");
  await expect(page.getByText(/Fixture continuation service unavailable/)).toBeVisible();
  await expect(page.getByText("Generating a continuation…", { exact: true })).toHaveCount(0);
  await expect(body).toContainText("Continue carefully.");
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+Space");
  await expect(page.getByText("Place a caret in ordinary body text and try again.", { exact: true })).toBeVisible();
  const saved = await save(page, "continuation-icon");
  expect(saved.result.finalParagraphs.at(-1)).toBe(
    request.context.preceding + " Continue carefully." + request.context.following,
  );
});

test("German AI actions and document scope stay readable in a short viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await body.click();
  await page.keyboard.press("Control+End");
  for (let i = 1; i <= 82; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(`Ordinary paragraph ${i}`);
  }
  await page.getByRole("button", { name: "Switch language to Deutsch", exact: true }).click();
  await page.locator(".ts-para").last().click();
  const actions = page.getByRole("group", { name: "KI-Aktionen für ausgewählten Text" });
  await expect(actions.getByRole("button", { name: "Fortsetzung vorschlagen · Strg+Leertaste" })).toBeVisible();
  const bounds = (await actions.boundingBox())!;
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1024);
  await shot(page, "continuation-text-actions-de");
  await actions.getByRole("button", { name: "KI für markierten Text" }).click();
  await expect(page.locator(".coverage")).toHaveCount(0);
  await expect(page.locator(".completion-options")).toHaveCount(0);
  await page.getByRole("combobox", { name: "Aktionsbereich", exact: true }).selectOption("document");
  const coverage = page.locator(".coverage");
  await expect(coverage).not.toContainText("Dokumentblöcken geprüft.");
  await expect(coverage).toContainText("Menschliche Überarbeitungen");
  await expect(coverage).not.toContainText("Dieser Absatz");
  await coverage.scrollIntoViewIfNeeded();
  expect(await coverage.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const popup = (await page.locator(".inline-popover").boundingBox())!;
  expect(popup.y).toBeGreaterThanOrEqual(0);
  expect(popup.y + popup.height).toBeLessThanOrEqual(768);
  await shot(page, "ai-document-scope-de");
});

test("multiple cards: per-card acceptance retains safe remaining targets, Accept All, list/table/heading previews", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await setTrackChanges(page, false);
  await compose(page);
  const instruction = page.getByRole("textbox", { name: "AI instruction" });
  await instruction.fill("Clarify all ordinary paragraphs.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(
    page.getByRole("button", { name: "Review (2)", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Change 1 of 2", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Accept", exact: true })
    .first()
    .click();
  await expect(page.locator(".proposal")).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: /^Accept all/ }).click();
  await expect(page.locator(".proposal")).toHaveCount(0);
  await instruction.fill("Make the last paragraph a bullet list.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".proposal .after ul li")).toContainText(
    "Review the released value",
  );
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await instruction.fill("Make the last paragraph a simple table.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".proposal table")).toContainText("Quality lead");
  await shot(page, "13-table-preview");
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await compose(page);
  await page
    .getByRole("combobox", { name: "Prompt templates", exact: true })
    .selectOption("builtin-format-headings-lists");
  await instruction.fill("Format the final paragraph as a heading.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".proposal .after")).toContainText(
    "Paragraph style: Heading1",
  );
  await shot(page, "14-heading-preview");
  await page.getByRole("button", { name: /^Reject all/ }).click();
  const saved = await save(page, "multiple-accepted");
  const before = oracle(resolve(root, "tests/fixtures/docx/human-review.docx"));
  expect(saved.result.insertions).toEqual(before.insertions);
  expect(saved.result.deletions).toEqual(before.deletions);
  expect(saved.result.paragraphs).toEqual([
    "obsolete valuereviewed value",
    "Review the released value",
    "Review the released value",
  ]);
});
test("live final-keystroke export and checkpoint recovery use current editor bytes", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Open a document without AI" })
    .click();
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" CHECKPOINT MARKER 617");
  await checkpoint(page);
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working checkpoint saved.");
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" FINAL UNSAVED 7319");
  const saved = await save(page, "final-unsaved");
  expect(saved.result.paragraphs.join("\n")).toContain("FINAL UNSAVED 7319");
  await page.reload();
  await page
    .getByRole("region", { name: "Saved drafts" })
    .getByRole("button")
    .first()
    .click();
  await expect(body).toContainText("CHECKPOINT MARKER 617");
  await expect(body).not.toContainText("FINAL UNSAVED 7319");
});
test("research and questions: A+B cited answers, response copy, provider consent and skill-switch invalidation", async ({
  page,
}) => {
  await activate(page, true);
  await settings(page, "Writing skill");
  await expect(
    page.getByRole("heading", { name: "Writing skill", exact: true }),
  ).toBeVisible();
  await settings(page, "Reference sharing");
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await back(page);
  await open(page);
  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Research release approval and urgent exceptions.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".answer")).toContainText(
    "two independent reviewers",
  );
  await expect(page.locator(".answer")).toContainText("A.md");
  await expect(page.locator(".answer")).toContainText("B.txt");
  await expect(page.locator(".answer")).not.toContainText("C.md");
  await shot(page, "15-research-answer");
  await page.getByRole("button", { name: "Copy response" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    "two independent reviewers",
  );
  await page.evaluate(() =>
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async () => {
        throw new Error("Simulated clipboard denial");
      },
    }),
  );
  await page
    .locator(".answer")
    .getByRole("button", { name: "Copied", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("Copy is unavailable");
  await expect(
    page.getByRole("button", { name: "Copy response", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".answer")).toContainText(
    "two independent reviewers",
  );
  await page.getByRole("button", { name: "Change instruction" }).click();
  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".answer")).toBeVisible();
  await provider(page, "OpenAI Codex");
  await compose(page);
  // The saved chat opens without sharing consent; the warning above the follow-up box says why
  // nothing can be sent.
  const resumed = page.getByRole("dialog", { name: "AI response" });
  await expect(resumed.locator(".answer-turn")).toHaveCount(2);
  const sharingWarning = page.getByText(
    "Allow reference sharing with OpenAI Codex to use AI with this folder",
  );
  await expect(sharingWarning).toBeVisible();
  const followUp = page.getByRole("textbox", { name: "Follow-up question" });
  await followUp.fill("And the tolerance?");
  await expect(page.getByRole("button", { name: "Send follow-up", exact: true })).toBeDisabled();
  await followUp.fill("");
  await resumed.getByRole("button", { name: "Change instruction", exact: true }).click();
  await expect(
    page
      .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
      .last(),
  ).toBeDisabled();
  await expect(sharingWarning).toBeVisible();
  await provider(page, "Claude Code");
  await compose(page);
  // With sharing allowed again, the AI button resumes the saved chat; go back to pick Edit.
  await expect(resumed.locator(".answer-turn")).toHaveCount(2);
  await expect(sharingWarning).toHaveCount(0);
  await resumed.getByRole("button", { name: "Change instruction", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".proposal")).toBeVisible();
  await settings(page, "Writing skill");
  await expect(
    page.getByRole("heading", { name: "Writing skill", exact: true }),
  ).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Writing skill content" });
  await editor.fill(
    (await editor.inputValue()) + "\nKeep the required context.\n",
  );
  await page
    .getByRole("button", { name: "Save & Activate", exact: true })
    .click();
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Writing skill activated" })
      .first(),
  ).toBeVisible();
  await back(page);
  await expect(
    page.getByRole("button", { name: "AI", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".proposal")).toHaveCount(0);
});
for (const size of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
])
  test(`responsive ${size.width}×${size.height}: setup, document and skill views remain usable without page overflow`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/");
    await expect(
      page.getByRole("heading", {
        name: "Create your writing and formatting skill",
      }),
    ).toBeVisible();
    await shot(page, `10-wizard-${size.width}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "Continue to references" }).click();
    await page.getByRole("button", { name: "Write Manually" }).click();
    await page
      .getByRole("button", { name: "Approve & Activate Skill" })
      .click();
    await open(page);
    const bar = await page.locator(".document-bar").boundingBox();
    expect(bar?.height).toBe(48);
    expect(bar?.y).toBe(0);
    const toolbar = await page
      .getByRole("toolbar", { name: "Toolbar", exact: true })
      .boundingBox();
    expect(toolbar?.y).toBeLessThanOrEqual(48);
    expect(
      await page
        .locator(".production-editor")
        .evaluate((el) => el.getBoundingClientRect().width),
    ).toBe(size.width);
    await expect(page.locator(".copilot")).toHaveCount(0);
    await shot(page, `11-editor-${size.width}`);
    await page
      .getByRole("textbox", { name: "SuperDoc body (v2)", exact: true })
      .click();
    await page.keyboard.press("Control+Home");
    await expect(
      page.getByText("Keep this human comment", { exact: true }),
    ).toBeVisible();
    await shot(page, `11-comments-${size.width}`);
    await page.getByRole("button", { name: "AI", exact: true }).click();
    const composer = page.getByRole("dialog", {
      name: "Inline AI composer",
      exact: true,
    });
    await expect(composer).toBeVisible();
    const popover = await composer.boundingBox();
    const comment = page.getByRole("dialog", {
      name: "Comment by Human Reviewer",
      exact: true,
    });
    if (await comment.isVisible()) {
      const bounds = await comment.boundingBox();
      expect(
        popover!.x + popover!.width <= bounds!.x - 8 ||
          popover!.x >= bounds!.x + bounds!.width + 8 ||
          popover!.y + popover!.height <= bounds!.y - 8 ||
          popover!.y >= bounds!.y + bounds!.height + 8,
      ).toBe(true);
    }
    await shot(page, `11-composer-comments-${size.width}`);
    await page
      .getByRole("button", { name: "Collapse AI", exact: true })
      .click();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const saveButton = page.getByRole("button", {
      name: "Save Reviewed Copy",
      exact: true,
    });
    await expect(saveButton).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "AI", exact: true }),
    ).toBeInViewport();
    await settings(page, "Writing skill");
    await expect(
      page.getByRole("heading", { name: "Writing skill", exact: true }),
    ).toBeVisible();
    await shot(page, `12-skill-${size.width}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });

test("human typing elsewhere clears displayed cards and cancels pending previews", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await compose(page);
  const instruction = page.getByRole("textbox", { name: "AI instruction" });
  await instruction.fill("Clarify the last paragraph.");
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await expect(page.locator(".proposal")).toHaveCount(1);
  await body.getByText("obsolete value", { exact: true }).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("UNRELATED HUMAN EDIT ");
  await expect(page.locator(".proposal")).toHaveCount(0);
  const frozen = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: frozen });
  await page.clock.pauseAt(new Date(frozen.getTime() + 1000));
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click({ force: true });
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();
  await body
    .getByText("obsolete value", { exact: true })
    .click({ force: true });
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("SECOND HUMAN EDIT ");
  await page.clock.runFor(1000);
  await expect(page.locator(".proposal")).toHaveCount(0);
  await expect(
    page
      .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
      .last(),
  ).toBeEnabled();
  await page.clock.resume();
  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last()
    .click();
  await page.clock.runFor(1000);
  await expect(page.locator(".answer")).toBeVisible();
  await body.getByText("obsolete value", { exact: true }).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("ANSWER CONTEXT EDIT ");
  await expect(page.locator(".answer")).toHaveCount(0);
  await shot(page, "human-update-cleared-proposals");
});

test("reopening the same saved document shows one resumable draft after reload", async ({ page }) => {
  await activate(page);
  await open(page);
  const firstId = await page.evaluate(() => JSON.parse(localStorage.getItem("docpilot-browser-demo-v1")!).documents[0].session.id);
  await page.getByRole("button", { name: /^File/ }).click();
  await page.getByRole("button", { name: "Open .docx", exact: true }).click();
  await expect(page.getByRole("button", { name: /^File.*Drafts \(1\)/ })).toBeVisible();
  await page.getByRole("button", { name: /^File/ }).click();
  const saved = page.getByRole("region", { name: "Saved drafts" });
  await expect(saved.getByRole("button")).toHaveCount(1);
  const sessions = await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    return api.call("list_sessions");
  });
  expect(sessions).toHaveLength(1);
  expect(sessions[0].id).toBe(firstId);
  await page.reload();
  await expect(saved.getByRole("button")).toHaveCount(1);
  await shot(page, "saved-drafts-deduplicated");
  await saved.getByRole("button").first().click();
  await expect(page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^File.*Drafts \(1\)/ })).toBeVisible();
});

test("native serialized ready checkpoint is visibly resumable after process restart and WebView reload", async ({
  page,
}) => {
  const path = `${appEvidence}/native-ready-checkpoint.json`;
  const opened = JSON.parse(await readFile(path, "utf8"));
  expect(opened.session.recoveryState.state).toBe("ready");
  expect(opened.session.publishState.state).toBe("draft");
  await page.addInitScript((nativeDocument) => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        // The real runtime registers IPC callbacks (used by Channel); a stub id is enough here.
        transformCallback: () => 0,
        invoke: async (command: string) => {
          switch (command) {
            case "get_default_provider":
              return "claude";
            case "get_skill_state":
              return { active: null, canRollback: false };
            case "inspect_providers":
              return [];
            case "get_diagnostics":
              return { referenceRoot: null };
            case "list_sessions":
              return [nativeDocument.session];
            case "resume_document":
              return nativeDocument;
            default:
              throw new Error(`Unexpected native test command ${command}`);
          }
        },
      },
    });
  }, opened);
  await page.goto("/?mode=qualification");
  await page
    .getByRole("button", { name: "Open a document without AI" })
    .click();
  const saved = page.getByRole("region", { name: "Saved drafts" });
  await expect(saved.getByRole("button").first()).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Draft recovery" }),
  ).toHaveCount(0);
  await shot(page, "native-ready-checkpoint-resume");
  await saved.getByRole("button").first().click();
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(saved.getByRole("button").first()).toBeVisible();
  await saved.getByRole("button").first().click();
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).toBeVisible();
});

test("reference consent CTA reveals sharing and Clear folder releases the provider gate", async ({
  page,
}) => {
  await activate(page, true);
  await settings(page, "Writing skill");
  await settings(page, "Reference sharing");
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await expect(
    page.getByRole("checkbox", { name: /I allow Claude Code/ }),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await back(page);
  await open(page);
  await provider(page, "OpenAI Codex");
  await compose(page);
  const run = page
    .getByRole("button", { name: /^(Preview changes|Ask)$/, exact: true })
    .last();
  await expect(run).toBeDisabled();
  await page.getByRole("button", { name: "Review sharing" }).click();
  await expect(
    page.getByRole("tab", { name: "Reference sharing", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("checkbox", { name: /I allow OpenAI Codex/ }),
  ).toBeVisible();
  await shot(page, "reference-sharing-auto-open");
  await page.getByRole("button", { name: "Clear folder", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /I allow/ })).toHaveCount(0);
  await back(page);
  await expect(
    page.getByText(
      "Allow reference sharing with OpenAI Codex to use AI with this folder",
    ),
  ).toHaveCount(0);
});

test("switching resumed drafts retains prior sessions and damaged drafts direct users to Open .docx", async ({
  page,
}) => {
  const opened = JSON.parse(
    await readFile(`${appEvidence}/native-ready-checkpoint.json`, "utf8"),
  );
  await page.addInitScript((nativeDocument) => {
    const sessions = [
      {
        ...nativeDocument.session,
        id: "draft-a",
        originalPath: "/original/A.docx",
      },
      {
        ...nativeDocument.session,
        id: "draft-b",
        originalPath: "/original/B.docx",
      },
      {
        ...nativeDocument.session,
        id: "damaged",
        originalPath: "/original/Damaged.docx",
        recoveryState: {
          state: "needs_recovery",
          reason: "Working copy is missing",
        },
      },
      {
        ...nativeDocument.session,
        id: "conflict",
        originalPath: "/original/Conflict.docx",
        publishState: { state: "conflict", destination: "/existing.docx" },
      },
      {
        ...nativeDocument.session,
        id: "pending",
        originalPath: "/original/Pending.docx",
        publishState: {
          state: "pending",
          destination: "/pending.docx",
          hash: "hash",
        },
      },
    ];
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        // The real runtime registers IPC callbacks (used by Channel); a stub id is enough here.
        transformCallback: () => 0,
        invoke: async (command: string, args?: { sessionId: string }) => {
          switch (command) {
            case "get_default_provider":
              return "claude";
            case "get_skill_state":
              return { active: null, canRollback: false };
            case "inspect_providers":
              return [];
            case "get_diagnostics":
              return { referenceRoot: null };
            case "list_sessions":
              return sessions;
            case "resume_document":
              return {
                ...nativeDocument,
                session: sessions.find((s) => s.id === args?.sessionId),
              };
            default:
              throw new Error(`Unexpected native test command ${command}`);
          }
        },
      },
    });
  }, opened);
  await page.goto("/");
  await page
    .getByRole("button", { name: "Open a document without AI" })
    .click();
  const saved = page.getByRole("region", { name: "Saved drafts" });
  const warnings = page.getByRole("region", { name: "Draft recovery" });
  const damaged = warnings
    .locator(".recovery-row")
    .filter({ hasText: "Damaged.docx" });
  await expect(
    damaged.getByRole("button", { name: "Resume Draft" }),
  ).toHaveCount(0);
  await expect(damaged).toContainText(
    "Use Open .docx to reopen the untouched original.",
  );
  for (const name of ["Conflict.docx", "Pending.docx"]) {
    await expect(
      warnings
        .locator(".recovery-row")
        .filter({ hasText: name })
        .getByRole("button", { name: "Resume Draft" }),
    ).toBeEnabled();
  }
  await expect(
    warnings.locator(".recovery-row").filter({ hasText: "Pending.docx" }),
  ).toContainText("publication pending");
  await shot(page, "draft-recovery-guidance");
  await saved.getByRole("button", { name: "A.docx", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^File/ }).click();
  await saved.getByRole("button", { name: "B.docx", exact: true }).click();
  await page.getByRole("button", { name: /^File/ }).click();
  await expect(
    saved.getByRole("button", { name: "A.docx", exact: true }),
  ).toBeVisible();
  await shot(page, "resumed-drafts-retained");
});

test("inline AI: caret and range edit scope, Ctrl+K, formatting subset and one popup", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    (window as unknown as { sent: unknown[] }).sent = [];
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "request_proposal" || command === "request_completion")
        (window as unknown as { sent: unknown[] }).sent.push(args[0]);
      return call(command, ...args);
    };
  });
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await body.click();
  await expect(
    page.getByRole("button", { name: "AI for selected text", exact: true }),
  ).toBeVisible();
  expect(await body.evaluate((el) => el.contains(document.activeElement))).toBe(
    true,
  );
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Inline AI composer" }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Action scope", exact: true }),
  ).toHaveValue("selection");
  await expect(
    page
      .getByRole("combobox", { name: "Action scope", exact: true })
      .locator("option:checked"),
  ).toHaveText("Selected paragraphs (1)");
  await expect(page.locator(".selection-excerpt")).toContainText("value");
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify this paragraph.");
  await page.getByRole("textbox", { name: "AI instruction" }).press("Enter");
  await expect(
    page.getByRole("textbox", { name: "AI instruction" }),
  ).toHaveValue("Clarify this paragraph.\n");
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .press("Control+Enter");
  await expect(page.getByText("Change 1 of 1", { exact: true })).toBeVisible();
  const request = await page.evaluate(
    () =>
      (
        window as unknown as {
          sent: {
            request: { context: { targets: unknown[]; selectedText: string; fullDocument: { stories: { content: string }[]; comments: { text: string }[] } } };
          }[];
        }
      ).sent.at(-1)!.request,
  );
  expect(request.context.targets).toHaveLength(1);
  expect(request.context.selectedText.trim()).toBe("value");
  expect(request.context.fullDocument.stories[0].content).toContain("reviewed value");
  expect(request.context.fullDocument.comments.map((c) => c.text).join("\n")).toContain("Keep this human comment");
  await page.getByRole("button", { name: "Collapse AI" }).click();
  await expect(
    page.getByRole("button", { name: "Review (1)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await back(page);
  await page.getByRole("button", { name: "Review (1)", exact: true }).click();
  await expect(page.getByText("Change 1 of 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Change instruction" }).click();
  await page
    .getByRole("combobox", { name: "Prompt templates", exact: true })
    .selectOption("builtin-format-headings-lists");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(page.locator(".proposal .after")).toContainText(
    "Paragraph style:",
  );
  const formatting = await page.evaluate(
    () =>
      (
        window as unknown as {
          sent: {
            request: {
              action: string;
              context: { targets: { allowed: string[] }[] };
            };
          }[];
        }
      ).sent.at(-1)!.request,
  );
  expect(formatting.action).toBe("formatting");
  expect(formatting.context.targets).toHaveLength(1);
  expect(formatting.context.targets[0].allowed.sort()).toEqual([
    "setList",
    "setParagraphStyle",
  ]);
  await page.getByRole("button", { name: /^Reject all/ }).click();
  await page.getByRole("button", { name: "Collapse AI" }).click();
  await continuation(page);
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("dialog", { name: "Inline AI composer" }),
  ).toBeVisible();
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await expect(page.locator(".completion-options")).toHaveCount(0);
  await page.getByRole("button", { name: "Collapse AI" }).click();
  await page.locator(".ts-para").last().click();
  await page.getByRole("button", {
    name: "Suggest continuation · Ctrl+Space", exact: true,
  }).click();
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByRole("textbox", { name: "AI instruction" }).press("Escape");
  expect(await body.evaluate((el) => el.contains(document.activeElement))).toBe(
    true,
  );
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await shot(page, "inline-selection-scope");
});

test("Settings preserves dirty editor, checkpoint freshness, provider preference and approved consent", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" LIVE SETTING ROUNDTRIP");
  await expect(
    page.getByText("Changes since checkpoint", { exact: true }),
  ).toBeVisible();
  await body.evaluate((el) => {
    (window as unknown as { liveEditor: Element }).liveEditor = el;
  });
  await page.keyboard.press("Control+Shift+ArrowLeft");
  const scroll = await page.locator(".production-editor").evaluate((el) => {
    el.scrollTop = 120;
    return el.scrollTop;
  });
  await settings(page, "AI provider");
  await page
    .getByRole("tab", { name: "AI provider", exact: true })
    .press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "Writing skill", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("tab", { name: "Writing skill", exact: true })
    .press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "Reference sharing", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await settings(page, "AI provider");
  await page
    .getByRole("combobox", { name: "Default AI provider", exact: true })
    .selectOption({ label: "OpenAI Codex" });
  await back(page);
  await expect(body).toContainText("LIVE SETTING ROUNDTRIP");
  await expect
    .poll(() =>
      page.locator(".production-editor").evaluate((el) => el.scrollTop),
    )
    .toBe(scroll);
  await page.keyboard.press("Control+k");
  await expect(page.locator(".selection-excerpt")).toContainText("ROUNDTRIP");
  await page.getByRole("button", { name: "Collapse AI" }).click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+z");
  await expect(body).not.toContainText("LIVE SETTING ROUNDTRIP");
  await page.keyboard.press("Control+Shift+z");
  await expect(body).toContainText("LIVE SETTING ROUNDTRIP");
  expect(
    await body.evaluate(
      (el) => el === (window as unknown as { liveEditor: Element }).liveEditor,
    ),
  ).toBe(true);
  await expect(
    page.getByText("Changes since checkpoint", { exact: true }),
  ).toBeVisible();
  await compose(page);
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Clarify.");
  await expect(
    page.getByRole("button", { name: "Preview changes", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Review sharing", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Reference sharing", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("checkbox", { name: /I allow OpenAI Codex/ }),
  ).not.toBeChecked();
  await page.getByRole("checkbox", { name: /I allow OpenAI Codex/ }).check();
  await expect(page.getByRole("checkbox", { name: /I allow OpenAI Codex/ })).toBeChecked();
  await back(page);
  await checkpoint(page);
  await body.getByText("obsolete value", { exact: true }).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" UNSAVED AFTER CHECKPOINT");
  await save(page, "settings-dirty-export");
  await expect(
    page.getByText("Changes since checkpoint", { exact: true }),
  ).toBeVisible();
  page.on("dialog", (d) => void d.accept());
  await page.reload();
  await settings(page, "AI provider");
  await expect(
    page.getByRole("combobox", { name: "Default AI provider", exact: true }),
  ).toHaveValue("codex");
  await settings(page, "Reference sharing");
  await expect(
    page.getByRole("checkbox", { name: /I allow OpenAI Codex/ }),
  ).toBeChecked();
  await back(page);
  await page
    .getByRole("region", { name: "Saved drafts" })
    .getByRole("button")
    .first()
    .click();
  await expect(body).toContainText("LIVE SETTING ROUNDTRIP");
  await expect(body).not.toContainText("UNSAVED AFTER CHECKPOINT");
});

test("four document-level cards across pages remain reachable when collapsed and invalidate on unrelated typing", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  const duplicate = "Check the value. ".repeat(210);
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(duplicate);
  }
  await setTrackChanges(page, false);
  await compose(page);
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify all ordinary paragraphs.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(page.getByText("Change 1 of 4", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Change 2 of 4", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  await expect(page.getByText("Change 1 of 4", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "All changes (4)", exact: true })
    .click();
  await expect(page.locator(".all-changes button")).toHaveCount(4);
  await page.locator(".all-changes button").last().click();
  await expect(page.getByText("Change 4 of 4", { exact: true })).toBeVisible();
  await shot(page, "four-card-last-paragraph");
  await expect(
    page.getByRole("button", { name: "Accept", exact: true }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Review (3)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI" }).click();
  await expect(
    page.getByRole("button", { name: "Review (3)", exact: true }),
  ).toBeVisible();
  await body.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("UNRELATED EDIT ");
  await expect(page.getByRole("button", { name: /^Review \(/ })).toHaveCount(0);
  await expect(
    page.getByText("Document changed. Preview again.", { exact: true }),
  ).toBeVisible();
  await compose(page);
  await expect(
    page.getByRole("textbox", { name: "AI instruction" }),
  ).toHaveValue("Clarify all ordinary paragraphs.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(page.getByRole("button", { name: /^Reject all/ })).toBeVisible();
  await page.getByRole("button", { name: /^Reject all/ }).click();
  await expect(page.locator(".proposal")).toHaveCount(0);
});

test("unapproved reference folder dispatches no document AI through actions, shortcuts or typing", async ({
  page,
}) => {
  await activate(page, true);
  await settings(page, "Reference sharing");
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await back(page);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    (window as unknown as { dispatches: number }).dispatches = 0;
    api.call = async (command: string, ...args: unknown[]) => {
      if (["request_proposal", "request_completion"].includes(command))
        (window as unknown as { dispatches: number }).dispatches++;
      return call(command, ...args);
    };
  });
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" CONSENT GATE");
  await page.locator(".ts-para").last().click();
  await expect(page.getByRole("button", {
    name: "Suggest continuation · Ctrl+Space", exact: true,
  })).toBeDisabled();
  await page.waitForTimeout(600);
  await page.keyboard.press("Control+Space");
  await page.keyboard.press("Control+k");
  const prompt = page.getByRole("textbox", { name: "AI instruction" });
  await prompt.fill("Clarify.");
  await page
    .getByRole("combobox", { name: "Action scope", exact: true })
    .selectOption("document");
  await expect(
    page.getByRole("button", { name: "Preview changes", exact: true }),
  ).toBeDisabled();
  await prompt.press("Control+Enter");
  await page
    .getByRole("combobox", { name: "Prompt templates", exact: true })
    .selectOption("builtin-format-headings-lists");
  await prompt.press("Control+Enter");
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await prompt.press("Control+Enter");
  expect(
    await page.evaluate(
      () => (window as unknown as { dispatches: number }).dispatches,
    ),
  ).toBe(0);
  await page
    .getByRole("button", { name: "Review sharing", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Reference sharing", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await back(page);
  await compose(page);
  await page
    .locator(".popover-footer")
    .getByRole("button", { name: "Ask", exact: true })
    .click();
  await expect(page.locator(".answer")).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { dispatches: number }).dispatches,
    ),
  ).toBe(1);
});

test("AI answers render Markdown and continue as a cited follow-up chat", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    const log = window as unknown as {
      intents: string[];
      gate?: Promise<void>;
    };
    log.intents = [];
    api.call = async (
      command: string,
      ...args: { request: { action: string; intent: string } }[]
    ) => {
      const response = await call(command, ...args);
      if (
        command !== "request_proposal" ||
        !["chat", "research"].includes(args[0].request.action)
      )
        return response;
      log.intents.push(args[0].request.intent);
      const text =
        log.intents.length === 1
          ? "## Release rules\n\n- **Quality lead** approves every release\n- Urgent fixes need `two` reviewers\n\n| Role | Duty |\n| --- | --- |\n| Lead | Approve |\n\n" +
            // Long enough that the thread scrolls inside the bubble.
            Array.from({ length: 24 }, (_, i) => `Detail ${i + 1}.`).join("\n\n")
          : "Follow-up answer with *emphasis*.";
      // A test can hold follow-up answers back to observe the in-flight thread.
      if (log.intents.length > 1 && log.gate) await log.gate;
      return { ...response, output: { ...response.output, text } };
    };
  });
  // The toolbar AI button opens straight into the bounded document scope.
  await page.getByRole("button", { name: "AI", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "Action scope", exact: true }),
  ).toHaveValue("document");
  const dialog = page.getByRole("dialog", { name: "Inline AI composer" });
  await dialog.getByRole("button", { name: "Ask", exact: true }).first().click();
  const prompt = dialog.getByRole("textbox", { name: "AI instruction" });
  await prompt.fill("Summarize **release** rules");
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(prompt).toBeHidden();
  await expect(dialog.locator(".markdown-input-preview strong")).toHaveText(
    "release",
  );
  await dialog.getByRole("button", { name: "Write", exact: true }).click();
  await expect(prompt).toBeVisible();
  await dialog
    .locator(".popover-footer")
    .getByRole("button", { name: "Ask", exact: true })
    .click();

  const answer = page.getByRole("dialog", { name: "AI response" });
  const turn = answer.locator(".answer-turn").first();
  await expect(turn.getByRole("heading", { name: "Release rules" })).toBeVisible();
  await expect(turn.locator("li strong")).toHaveText("Quality lead");
  await expect(turn.locator("code")).toHaveText("two");
  await expect(turn.getByRole("cell", { name: "Approve" })).toBeVisible();
  await expect(answer.locator(".instruction-quote-text strong")).toHaveText(
    "release",
  );

  await turn.locator("li strong").selectText();
  const cite = page.getByRole("button", { name: "Cite selection in follow-up", exact: true });
  await expect(cite).toBeVisible();
  // The action is portaled to <body>; it must float beside the selection, not
  // fall to the end of the page where only a scrolling test would reach it.
  const citeBox = (await cite.boundingBox())!;
  const quoted = (await turn.locator("li strong").boundingBox())!;
  expect(citeBox.y + citeBox.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  expect(Math.abs(citeBox.y - quoted.y)).toBeLessThan(80);
  expect(citeBox.x).toBeGreaterThan(quoted.x - 200);
  await cite.click();
  const comment = answer.getByRole("textbox", { name: "Comment on selected text" });
  await expect(comment).toBeFocused();
  await expect(
    answer.getByRole("blockquote", { name: "Cited text in context" }).locator("mark"),
  ).toHaveText("Quality lead");
  await comment.fill("Who backs up the lead?");
  await comment.press("Enter");
  await expect(
    answer.getByRole("button", { name: /^Show cited text: Who backs up the lead\?/ }),
  ).toBeVisible();
  const followUp = answer.getByRole("textbox", { name: "Follow-up question" });
  await expect(followUp).toBeFocused();
  await followUp.fill("And for urgent fixes?");
  const hold = () =>
    page.evaluate(() => {
      const w = window as unknown as { gate?: Promise<void>; release?: () => void };
      w.gate = new Promise((resolve) => (w.release = resolve));
    });
  const release = () =>
    page.evaluate(() => (window as unknown as { release: () => void }).release());
  await hold();
  await followUp.press("Enter");

  // The question joins the thread at once, with live status, before its answer.
  const pending = answer.locator(".answer-turn.pending");
  await expect(pending.getByRole("group", { name: "Your follow-up" })).toContainText(
    "And for urgent fixes?",
  );
  await expect(answer.locator(".chat-working")).toContainText("Thinking");
  await expect(followUp).toHaveValue("");
  await expect(answer.locator(".citation-chip")).toHaveCount(0);
  await shot(page, "chat-pending", false);
  await release();

  await expect(answer.locator(".answer-turn")).toHaveCount(2);
  await expect(answer.locator(".chat-working")).toHaveCount(0);
  const second = answer.locator(".answer-turn").nth(1);
  await expect(second.locator(".answer-question blockquote")).toHaveText(
    "Quality lead",
  );
  await expect(second.locator(".markdown-body em")).toHaveText("emphasis");
  await expect(
    second.getByRole("button", { name: "Copy response", exact: true }),
  ).toBeVisible();
  await expect(second.locator(".chat-answer-timing")).toHaveText(/^\d{1,2}:\d{2}( [AP]M)? · \d+s$/);
  await expect(followUp).toHaveValue("");
  await expect(answer.locator(".citation-chip")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { intents: string[] }).intents[1],
    ),
  ).toBe("> Quality lead\n\nWho backs up the lead?\n\nAnd for urgent fixes?");
  await shot(page, "chat-thread", false);
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await shot(page, "chat-thread-dark", false);
  await page.getByRole("button", { name: "Switch to light mode", exact: true }).click();

  // Reading back up offers a way to the newest turn.
  const jump = answer.getByRole("button", { name: "Jump to latest", exact: true });
  await expect(jump).toHaveCount(0);
  await answer.locator(".popover-body").evaluate((body) => body.scrollTo({ top: 0 }));
  await expect(jump).toBeVisible();
  await shot(page, "chat-jump", false);
  await jump.click();
  await expect(jump).toHaveCount(0);

  // Stopping an unanswered follow-up returns the draft to the composer.
  await hold();
  await followUp.fill("Third question");
  await followUp.press("Enter");
  await expect(pending).toHaveCount(1);
  await answer.locator(".chat-composer").getByRole("button", { name: "Stop", exact: true }).click();
  await expect(pending).toHaveCount(0);
  await expect(followUp).toHaveValue("Third question");
  await expect(followUp).toBeFocused();
  await release();
  await expect(answer.locator(".answer-turn")).toHaveCount(2);
  await followUp.fill("");

  // Dragging the corner resizes the bubble, but never over the page or its comments.
  // At 1440 px the bubble already fills the space beside the comments, so resize wider.
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(async () => (await answer.boundingBox())!.width).toBeGreaterThan(400);
  const grip = answer.getByRole("button", {
    name: "Resize AI assistant (double-click to reset)",
  });
  const drag = async (dx: number, dy: number) => {
    const handle = (await grip.boundingBox())!;
    const box = (await answer.boundingBox())!;
    // Horizontal growth points away from the anchored edge.
    const outward = handle.x > box.x + box.width / 2 ? 1 : -1;
    await page.mouse.move(handle.x + 8, handle.y + 8);
    await page.mouse.down();
    await page.mouse.move(handle.x + 8 + dx * outward, handle.y + 8 + dy, { steps: 4 });
    await page.mouse.up();
    return { box: (await answer.boundingBox())!, outward };
  };
  const initial = (await answer.boundingBox())!;
  const shrunk = await drag(-120, -260);
  expect(shrunk.box.width).toBeLessThan(initial.width - 100);
  expect(shrunk.box.height).toBeLessThan(initial.height - 200);
  const grown = await drag(3000, 3000);
  expect(grown.box.width).toBeGreaterThan(shrunk.box.width);
  expect(grown.box.height).toBeGreaterThan(shrunk.box.height);
  const sheet = (await page.locator(".production-editor .superdoc-page").first().boundingBox())!;
  const commentsRight = Math.max(
    ...(await page.locator(".production-editor .comment-placeholder:visible").evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().right),
    )),
  );
  expect(sheet.x).toBeGreaterThanOrEqual(11);
  if (grown.outward > 0) {
    expect(grown.box.x).toBeGreaterThanOrEqual(Math.max(sheet.x + sheet.width, commentsRight) + 8);
    expect(grown.box.x + grown.box.width).toBeLessThanOrEqual(page.viewportSize()!.width - 11);
  } else expect(grown.box.x).toBeGreaterThanOrEqual(11);
  expect(grown.box.y + grown.box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await shot(page, "ai-answer-thread-resized", false);
  const stored = () =>
    page.evaluate(() => localStorage.getItem("docpilot.aiBubbleSize"));
  expect(JSON.parse((await stored())!)).toEqual({
    width: Math.round(grown.box.width),
    height: Math.round(grown.box.height),
  });
  await answer.getByRole("button", { name: "Collapse AI", exact: false }).first().click();
  await page.getByRole("button", { name: "AI", exact: true }).click();
  const restored = page.getByRole("dialog", { name: /Inline AI composer|AI response/ });
  await expect.poll(async () => Math.round((await restored.boundingBox())!.height)).toBe(Math.round(grown.box.height));
  await expect(restored).toHaveClass(/bubble-sized/);
  await restored.getByRole("button", { name: "Resize AI assistant (double-click to reset)" }).dblclick();
  expect(await stored()).toBeNull();
  await expect(restored).not.toHaveClass(/bubble-sized/);
});

test("scoped proposals reject an out-of-scope target and formatting text writes", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    api.call = async (
      command: string,
      ...args: {
        request: { action: string; context: { targets: { handle: string }[] } };
      }[]
    ) => {
      const response = await call(command, ...args);
      if (
        command === "request_proposal" &&
        ["edit", "formatting"].includes(args[0].request.action)
      ) {
        const target =
          args[0].request.action === "edit"
            ? "not-in-scope"
            : args[0].request.context.targets[0].handle;
        return {
          ...response,
          output: {
            ...response.output,
            ops: [{ op: "replaceText", target, text: "OUT OF SCOPE WRITE" }],
          },
        };
      }
      return response;
    };
  });
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+k");
  await expect(
    page.getByRole("combobox", { name: "Action scope", exact: true }),
  ).toHaveValue("selection");
  await expect(
    page
      .getByRole("combobox", { name: "Action scope", exact: true })
      .locator("option:checked"),
  ).toHaveText("This paragraph");
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Clarify.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(/target|scope|allow/i);
  await expect(page.locator(".proposal")).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Prompt templates", exact: true })
    .selectOption("builtin-format-headings-lists");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText(
    /allowed|operation|qualified/i,
  );
  await expect(body).not.toContainText("OUT OF SCOPE WRITE");
});

test("200 percent UI scale keeps File, review and save reachable with docked AI and reduced motion", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 720, height: 450 });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 720,
    height: 450,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await activate(page, true);
  await open(page);
  await expect(
    page.getByRole("button", { name: "Save Reviewed Copy", exact: true }),
  ).toBeInViewport();
  await page.getByRole("button", { name: /^File/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("button", { name: "Open .docx", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^File/ })).toBeFocused();
  await compose(page);
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify all ordinary paragraphs.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Review (2)", exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Accept", exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Reject all (2)", exact: true }),
  ).toBeInViewport();
  expect(
    await page
      .locator(".inline-popover")
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("none");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await shot(page, "200-percent-ui-review");
});

test("bounded document scope discloses partial coverage before dispatch", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "request_proposal") Object.assign(window, { documentRequest: args[0] });
      return call(command, ...args);
    };
  });
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  for (let i = 0; i < 130; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(`Bounded paragraph ${i + 1}`);
  }
  await compose(page);
  await expect(
    page.getByText(/128 of 133 document blocks inspected\. Partial review\./),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify the final inspected paragraph.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(page.getByText("Change 1 of 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Paragraph 128", { exact: true })).toBeVisible();
  const request = await page.evaluate(() => (window as unknown as {
    documentRequest: { request: { context: { fullDocument: { stories: { content: string }[] }; targets: { text: string }[] } } }
  }).documentRequest.request);
  expect(request.context.fullDocument.stories[0].content).toContain("Bounded paragraph 130");
  expect(request.context.targets.some((t) => t.text.includes("Bounded paragraph 130"))).toBe(false);
  await expect(
    page.getByText(/128 of 133 document blocks inspected\. Partial review\./),
  ).toBeVisible();
  await shot(page, "bounded-partial-review");
});

test("unsafe remap keeps the accepted change and requires a new preview for the remainder", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/editor/EditorCore.ts";
    const { EditorCore } = await import(path);
    const apply = EditorCore.prototype.apply,
      snapshot = EditorCore.prototype.snapshot;
    let applied = false;
    EditorCore.prototype.apply = async function (...args: unknown[]) {
      const edits = await apply.apply(this, args);
      applied = true;
      return edits;
    };
    EditorCore.prototype.snapshot = async function () {
      const result = await snapshot.call(this);
      if (applied)
        for (const target of result.targets)
          target.fingerprint = "unverifiable-remap";
      return result;
    };
  });
  await setTrackChanges(page, false);
  await compose(page);
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify all ordinary paragraphs.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Review (2)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("remaining target");
  await expect(page.getByText(/DocPilot edit accepted/)).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).toContainText("Review the released value");
  await expect(page.getByRole("button", { name: /^Review \(/ })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Undo DocPilot edit", exact: true }),
  ).toBeVisible();
});

test("failed guarded rollback blocks both saves and resumes the verified checkpoint", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/editor/EditorCore.ts";
    const { EditorCore } = await import(path);
    const apply = EditorCore.prototype.apply;
    EditorCore.prototype.apply = async function (
      proposal: unknown,
      tracked: boolean,
      sources: Set<string>,
    ) {
      const undo = this.doc.history.undo,
        replace = this.doc.replace;
      let commits = 0;
      this.doc.history.undo = async () => {
        throw new Error("Simulated unavailable rollback");
      };
      this.doc.replace = async (
        ...args: [{ target: unknown }, { dryRun: boolean }]
      ) => {
        if (!args[1].dryRun && ++commits === 2)
          return { success: false, failure: { code: "simulated-failure" } };
        return replace(...args);
      };
      try {
        return await apply.call(this, proposal, tracked, sources);
      } finally {
        this.doc.history.undo = undo;
        this.doc.replace = replace;
      }
    };
  });
  await setTrackChanges(page, false);
  await compose(page);
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify all ordinary paragraphs.");
  await page
    .getByRole("button", { name: "Preview changes", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Review (2)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Accept all (2)", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Save checkpoint", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Save Reviewed Copy", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", {
      name: "Resume verified checkpoint",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI" }).click();
  await expect(
    page.getByRole("button", {
      name: "Resume verified checkpoint",
      exact: true,
    }),
  ).toBeVisible();
  await shot(page, "blocked-save-recovery");
  page.once("dialog", (dialog) => void dialog.accept());
  await page
    .getByRole("button", { name: "Resume verified checkpoint", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Save Reviewed Copy", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).not.toContainText("Review the released value");
});

test("appearance and language settings switch to dark mode and German and persist across reload", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("docpilot-ui-prefs-v1")) {
      localStorage.setItem(
        "docpilot-ui-prefs-v1",
        JSON.stringify({ theme: "light", locale: "en" }),
      );
    }
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Switch to dark mode", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Switch language to Deutsch", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(
    page.getByRole("heading", {
      name: "Schreib- und Formatierungs-Skill erstellen",
    }),
  ).toBeVisible();
  await shot(page, "dark-de-wizard");
  await page.getByRole("button", { name: "Weiter zu Referenzen" }).click();
  await page.getByRole("button", { name: "Manuell schreiben" }).click();
  await page
    .getByRole("button", { name: "Freigeben & Skill aktivieren" })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Eine freie Seite für Ihr nächstes Dokument",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: ".docx öffnen" }).first().click();
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "KI", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Inline-KI-Eingabe" }),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "KI-Änderungen nachverfolgen" }),
  ).toHaveCount(0);
  await shot(page, "dark-de-editor");
  await page.getByRole("button", { name: "Einstellungen", exact: true }).click();
  const settingsDialogDe = page.getByRole("dialog", { name: "Einstellungen", exact: true });
  await expect(settingsDialogDe).toBeVisible();
  await expect(
    settingsDialogDe.getByRole("heading", { name: /^Einstellungen/ }),
  ).toBeVisible();
  const trackToggleDe = page.getByRole("checkbox", {
    name: "KI-Änderungen nachverfolgen",
    exact: true,
  });
  await expect(trackToggleDe).toBeChecked();
  await shot(page, "dark-de-settings");
  await trackToggleDe.uncheck();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(
    page.getByRole("dialog", { name: "Einstellungen", exact: true }),
  ).toBeVisible();
  await expect(trackToggleDe).not.toBeChecked();
  await trackToggleDe.focus();
  await trackToggleDe.press("Space");
  await expect(trackToggleDe).toBeChecked();
  await page.reload();
  await expect(trackToggleDe).toBeChecked();
  await page.getByLabel("Darstellung", { exact: true }).selectOption("light");
  await page.getByLabel("App-Sprache", { exact: true }).selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("dialog", { name: "Settings", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Track AI Changes", exact: true }),
  ).toBeChecked();
  await shot(page, "light-en-settings");
  // Escape closes the Settings overlay modal back to the live document.
  await page.getByRole("tab", { name: "General", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings", exact: true })).toHaveCount(0);
});

test("Show paragraph highlights and scrolls targeted paragraphs clear of the AI popover", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  const box = (await body.boundingBox())!;
  await page.mouse.click(box.x + 150, box.y + 220);
  await page.keyboard.press("Control+k");
  const showButton = page.getByRole("button", {
    name: "Show paragraph",
    exact: true,
  });
  await expect(showButton).toBeVisible();
  const highlight = page.locator(".docpilot-paragraph-highlight");
  await expect(highlight).toHaveCount(1);
  await expect(page.getByText("Changes since checkpoint")).toHaveCount(0);

  await showButton.click();
  await expect(
    page.locator(
      ".docpilot-paragraph-pulse-0, .docpilot-paragraph-pulse-1",
    ),
  ).toHaveCount(1);
  const singleOverlap = await page.evaluate(() => {
    const target = document
      .querySelector(".docpilot-paragraph-highlight")
      ?.getBoundingClientRect();
    const pop = document
      .querySelector(".inline-popover")
      ?.getBoundingClientRect();
    if (!target || !pop) return true;
    return (
      target.left < pop.right &&
      target.right > pop.left &&
      target.top < pop.bottom &&
      target.bottom > pop.top
    );
  });
  expect(singleOverlap).toBe(false);

  // Close popover, verify highlight clears, then grow document and test scrolled-away reveal
  await page.keyboard.press("Escape");
  await expect(highlight).toHaveCount(0);
  await page.keyboard.press("Control+End");
  for (let i = 1; i <= 55; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(`Reveal paragraph ${i}`);
  }
  await page.keyboard.press("Control+k");
  await expect(showButton).toBeVisible();
  await page.evaluate(() => {
    document.querySelector(".production-editor")!.scrollTop = 0;
  });
  await showButton.click();
  await expect(
    page.locator(
      ".docpilot-paragraph-pulse-0, .docpilot-paragraph-pulse-1",
    ),
  ).toHaveCount(1);
  const scrolledState = await page.evaluate(() => {
    const sec = document.querySelector(".production-editor")!;
    const vp = sec.getBoundingClientRect();
    const target = document
      .querySelector(".docpilot-paragraph-highlight")
      ?.getBoundingClientRect();
    const pop = document
      .querySelector(".inline-popover")
      ?.getBoundingClientRect();
    if (!target || !pop) return { visible: false, overlaps: true, scrollTop: 0 };
    return {
      visible: target.top >= vp.top && target.bottom <= vp.bottom,
      overlaps:
        target.left < pop.right &&
        target.right > pop.left &&
        target.top < pop.bottom &&
        target.bottom > pop.top,
      scrollTop: sec.scrollTop,
    };
  });
  expect(scrolledState.scrollTop).toBeGreaterThan(0);
  expect(scrolledState.visible).toBe(true);
  expect(scrolledState.overlaps).toBe(false);
});

test("AI composer popup follows cursor changes whenever the composer is open", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  const box = (await body.boundingBox())!;
  await page.mouse.click(box.x + 150, box.y + 220);
  await page.keyboard.press("Control+End");
  for (let i = 1; i <= 30; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(`Cursor target ${i}`);
  }
  await page.evaluate(() => {
    document.querySelector(".production-editor")!.scrollTop = 0;
  });

  const line2 = (await page
    .locator(".ts-para", { hasText: "Cursor target 2" })
    .first()
    .boundingBox())!;
  await page.mouse.click(line2.x + 40, line2.y + 7);
  await page.keyboard.press("Control+k");
  const highlight = page.locator(".docpilot-paragraph-highlight");
  await expect(highlight).toContainText("Cursor target 2");
  const panelBounds = (await page.locator(".inline-popover").boundingBox())!;
  const docPageBounds = (await page.locator(".production-editor .superdoc-page").first().boundingBox())!;
  expect(panelBounds.x).toBeGreaterThanOrEqual(docPageBounds.x + docPageBounds.width - 1);

  // Click another paragraph -> highlight and bubble track the cursor on the document frame
  const line25 = (await page
    .locator(".ts-para", { hasText: "Cursor target 25" })
    .first()
    .boundingBox())!;
  await page.mouse.click(line25.x + 12, line25.y + 7);
  await expect(highlight).toContainText("Cursor target 25");
  const afterMovePanelBounds = (await page.locator(".inline-popover").boundingBox())!;
  const afterDocPageBounds = (await page.locator(".production-editor .superdoc-page").first().boundingBox())!;
  expect(afterMovePanelBounds.y).toBeGreaterThan(panelBounds.y);
  expect(afterMovePanelBounds.x).toBeGreaterThanOrEqual(afterDocPageBounds.x + afterDocPageBounds.width - 1);

  // Keyboard navigation in editor also updates the highlighted target
  await page.keyboard.press("ArrowUp");
  await expect(highlight).toContainText("Cursor target 24");

  // Even after typing an instruction, moving cursor focus retargets to the new position and submits against it
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Keep this paragraph concise.");
  const line2Again = (await page
    .locator(".ts-para", { hasText: "Cursor target 2" })
    .first()
    .boundingBox())!;
  await page.mouse.click(line2Again.x + 40, line2Again.y + 7);
  await expect(highlight).toContainText("Cursor target 2");
  await expect(page.getByRole("textbox", { name: "AI instruction" })).toHaveValue(
    "Keep this paragraph concise.",
  );
  await page.getByRole("button", { name: "Preview changes", exact: true }).click();
  await expect(page.locator(".proposal .before")).toContainText("Cursor target 2");

  // After accepting an edit (with undo active), moving cursor focus while open continues to retarget
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.locator(".proposal")).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Document status" })).toContainText(
    "Working checkpoint saved.",
  );
  const line5 = (await page
    .locator(".ts-para", { hasText: "Cursor target 5" })
    .first()
    .boundingBox())!;
  await page.mouse.click(line5.x + 20, line5.y + 7);
  await expect(highlight).toContainText("Cursor target 5");
});

test("instruction citation can be edited and updated inline without leaving the popup", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Explain this paragraph.");
  await page
    .getByRole("button", { name: "Ask", exact: true })
    .last()
    .click();
  await expect(page.locator(".answer")).toBeVisible();
  const quote = page.getByRole("group", { name: "Your instruction", exact: true });
  await expect(quote).toContainText("Explain this paragraph.");
  await shot(page, "instruction-citation-view");

  // Click edit icon -> edits inline in the same popup without dismissing the answer
  await page
    .getByRole("button", { name: "Edit instruction", exact: true })
    .click();
  const inlineInput = page.getByRole("textbox", {
    name: "Edit AI instruction",
    exact: true,
  });
  await expect(inlineInput).toBeFocused();
  await expect(page.locator(".answer")).toBeVisible();
  await shot(page, "instruction-citation-edit");

  // Escape exits inline edit without closing the AI popup
  await page.keyboard.press("Escape");
  await expect(inlineInput).toHaveCount(0);
  await expect(page.locator(".answer")).toBeVisible();

  // Edit again and update in place
  await page
    .getByRole("button", { name: "Edit instruction", exact: true })
    .click();
  await inlineInput.fill("Explain in one sentence.");
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(quote).toContainText("Explain in one sentence.");
  await expect(page.locator(".answer")).toBeVisible();
});

test("configured reference directory and provider sharing consent persist across reload and reset on clear or provider switch", async ({ page }) => {
  await activate(page, true);
  await settings(page, "Reference sharing");
  await expect(page.locator(".reference-directory")).toContainText("No reference directory selected");
  await page.getByRole("button", { name: "Select Reference Directory", exact: true }).click();
  await expect(page.locator(".reference-directory")).toContainText("Demo reference folder");
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await page.reload();
  await expect(page.locator(".reference-directory")).toContainText("Demo reference folder");
  await expect(page.getByRole("checkbox", { name: /I allow Claude Code/ })).toBeChecked();
  await shot(page, "configured-reference-directory");
  // Switching provider still requires explicit consent for the newly selected provider.
  await settings(page, "AI provider");
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("codex");
  await settings(page, "Reference sharing");
  await expect(page.getByRole("checkbox", { name: /I allow OpenAI Codex/ })).not.toBeChecked();
  await page.getByRole("button", { name: "Clear folder", exact: true }).click();
  await page.reload();
  await expect(page.locator(".reference-directory")).toContainText("No reference directory selected");
});

test("unavailable native reference directory displays its full path and disables sharing until cleared", async ({ page }) => {
  const directory = "Z:\\Company Documents\\Laboratory\\Writing samples\\Procedures";
  await page.addInitScript((directory) => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        // The real runtime registers IPC callbacks (used by Channel); a stub id is enough here.
        transformCallback: () => 0,
        invoke: async (command: string) => {
          switch (command) {
            case "get_default_provider": return "claude";
            case "get_skill_state": return { active: null, canRollback: false };
            case "inspect_providers":
            case "list_sessions": return [];
            case "get_diagnostics": return { referenceRoot: directory, referenceAvailable: false };
            case "clear_reference_root": return;
            default: throw new Error(`Unexpected native test command ${command}`);
          }
        },
      },
    });
  }, directory);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#references");
  await expect(page.locator(".reference-directory")).toContainText(directory);
  await expect(page.getByRole("checkbox", { name: /I allow Claude Code/ })).toBeDisabled();
  await expect(page.getByText("This directory could not be opened. Select it again or choose another directory.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, "unavailable-reference-directory-mobile");
  await page.getByRole("button", { name: "Clear folder", exact: true }).click();
  await expect(page.locator(".reference-directory")).toContainText("No reference directory selected");
  await expect(page.getByRole("checkbox", { name: /I allow Claude Code/ })).toHaveCount(0);
});

test("document page, comments and formatting toolbar follow theme without changing exported DOCX", async ({ page }) => {
  await activate(page);
  await page.getByRole("button", { name: "Dismiss notification", exact: true }).click();
  await open(page);
  const toolbar = page.locator(".superdoc-toolbar");
  await expect(toolbar).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(page.locator(".document-bar")).toHaveCSS("background-color", "rgb(23, 32, 38)");
  await expect(toolbar).toHaveCSS("background-color", "rgb(23, 32, 38)");
  await expect(toolbar.locator(".sd-toolbar-button").first()).toHaveCSS("color", "rgb(230, 238, 242)");
  const paper = page.locator(".superdoc-page").first();
  const renderedColors = async () => {
    const png = await paper.screenshot({ animations: "disabled", caret: "hide" });
    return page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let lightPixels = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index] > 170 && pixels[index + 1] > 170 && pixels[index + 2] > 170) lightPixels++;
      }
      return {
        background: Array.from(context.getImageData(8, 8, 1, 1).data).slice(0, 3),
        lightPixels,
      };
    }, png.toString("base64"));
  };
  const darkPage = await renderedColors();
  expect(darkPage.background.every((channel) => channel < 80), "Rendered document paper is dark").toBe(true);
  expect(darkPage.lightPixels, "Document text stays readable on the dark page").toBeGreaterThan(25);
  // SuperDoc's caret sits outside the inverted page, so dark mode must recolor it to stay visible.
  const caret = page.locator(".production-editor .ts-caret").first();
  await page.locator(".superdoc-page .superdoc-line").nth(1).click({ position: { x: 25, y: 6 } });
  await expect(caret).toBeVisible();
  await expect(caret).toHaveCSS("background-color", "rgb(230, 238, 242)");
  await expect(page.locator(".comments-dialog").first()).toHaveCSS("background-color", "rgb(31, 42, 49)");
  await expect(page.locator(".comments-dialog .comment").first()).toHaveCSS("color", "rgb(230, 238, 242)");
  await toolbar.locator(".toolbar-dropdown-trigger").first().click();
  const menu = page.locator(".toolbar-dropdown-menu").filter({ visible: true }).first();
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("background-color", "rgb(26, 35, 41)");
  const option = menu.locator(".toolbar-dropdown-option").first();
  await option.hover();
  await expect(option).toHaveCSS("color", "rgb(230, 238, 242)");
  await shot(page, "dark-editor-formatting-menu");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Switch to light mode", exact: true }).click();
  await expect(toolbar).toHaveCSS("background-color", "rgb(255, 255, 255)");
  expect((await renderedColors()).background.every((channel) => channel > 220), "Rendered document paper is light").toBe(true);
  await expect(caret).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await shot(page, "dark-editor-headers");
  const { path } = await save(page, "dark-reading-original");
  expect(await readFile(path)).toEqual(await readFile(resolve(root, "tests/fixtures/docx/human-review.docx")));
});

test("restored native reference scan warnings stay visible before sharing is approved", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        // The real runtime registers IPC callbacks (used by Channel); a stub id is enough here.
        transformCallback: () => 0,
        invoke: async (command: string) => {
          switch (command) {
            case "get_default_provider": return "claude";
            case "get_skill_state": return { active: null, canRollback: false };
            case "inspect_providers":
            case "list_sessions": return [];
            case "get_diagnostics": return {
              referenceRoot: "/company/procedures",
              referenceAvailable: true,
              referenceReport: {
                revision: "restored-scan",
                indexedFiles: 500,
                chunks: 500,
                indexedPaths: ["procedure-001.md"],
                skipped: [{ file: "scan.pdf", reason: "unextractable_pdf" }],
                truncated: true,
                notice: "Reference scan reached a limit. Narrow the folder.",
              },
            };
            default: throw new Error(`Unexpected native test command ${command}`);
          }
        },
      },
    });
  });
  await page.goto("/#references");
  await expect(page.locator(".reference-directory")).toContainText("/company/procedures");
  await expect(page.locator(".scan-report")).toContainText("500 files scanned");
  await expect(page.locator(".scan-report")).toContainText("scan.pdf");
  await expect(page.locator(".scan-report")).toContainText("Reference scan reached a limit. Narrow the folder.");
  await expect(page.getByRole("checkbox", { name: /I allow Claude Code/ })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /I allow Claude Code/ })).toBeEnabled();
  await shot(page, "restored-reference-scan-warnings");
});

test("inference settings persist separately by purpose and provider and reach writing requests", async ({ page }) => {
  await activate(page, true);
  await page.getByRole("button", { name: "Dismiss notification", exact: true }).click();
  await settings(page, "AI provider");
  const ai = page.getByRole("group", { name: "AI edits & questions", exact: true });
  const cont = page.getByRole("group", { name: "Continuation", exact: true });
  await ai.getByRole("combobox", { name: "Model", exact: true }).selectOption("sonnet");
  const model = ai.getByRole("combobox", { name: "Model", exact: true });
  await model.focus();
  await model.press("ArrowUp");
  await expect(model).toHaveValue("opus");
  await model.press("ArrowDown");
  await expect(model).toHaveValue("sonnet");
  await ai.getByRole("combobox", { name: "Thinking effort", exact: true }).selectOption("high");
  await cont.getByRole("combobox", { name: "Model", exact: true }).selectOption("haiku");
  await cont.getByRole("combobox", { name: "Thinking effort", exact: true }).selectOption("low");
  await shot(page, "inference-settings");
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("codex");
  await expect(ai.getByRole("combobox", { name: "Model", exact: true })).toHaveValue("");
  await ai.getByRole("combobox", { name: "Model", exact: true }).selectOption("custom");
  await ai.getByRole("textbox", { name: "Custom model ID", exact: true }).fill("codex-writing");
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("claude");
  await page.reload();
  await expect(ai.getByRole("combobox", { name: "Model", exact: true })).toHaveValue("sonnet");
  await expect(ai.getByRole("combobox", { name: "Thinking effort", exact: true })).toHaveValue("high");
  await expect(cont.getByRole("combobox", { name: "Model", exact: true })).toHaveValue("haiku");
  await expect(cont.getByRole("combobox", { name: "Thinking effort", exact: true })).toHaveValue("low");
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("codex");
  await expect(ai.getByRole("combobox", { name: "Model", exact: true })).toHaveValue("custom");
  await expect(ai.getByRole("textbox", { name: "Custom model ID", exact: true })).toHaveValue("codex-writing");
  await ai.getByRole("combobox", { name: "Model", exact: true }).selectOption("gpt-6.2-sol");
  await expect(ai.getByRole("textbox", { name: "Custom model ID", exact: true })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("agy");
  await expect(ai.getByRole("combobox", { name: "Model", exact: true }).getByRole("option", { name: "Gemini 4 Neon", exact: true })).toHaveCount(1);
  await expect(ai.getByRole("combobox", { name: "Model", exact: true }).getByRole("option", { name: "Claude Sonnet", exact: true })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("claude");
  await back(page);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    const requests: unknown[] = [];
    Object.assign(window, { inferenceRequests: requests });
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "request_completion" || command === "request_proposal") requests.push(args[0]);
      return call(command, ...args);
    };
  });
  await continuation(page);
  await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { inferenceRequests: { request: unknown }[] }).inferenceRequests[0]?.request)).toMatchObject({ model: "haiku", thinkingEffort: "low" });
  await page.keyboard.press("Escape");
  await compose(page);
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Clarify this paragraph.");
  await page.getByRole("button", { name: "Preview changes", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Review AI changes" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { inferenceRequests: { request: unknown }[] }).inferenceRequests.at(-1)?.request)).toMatchObject({ model: "sonnet", thinkingEffort: "high" });
  await expect(page.locator(".docpilot-continuation-ghost")).toHaveCount(0);

});

test("Pi model choices come from Pi's own enabledModels and name its default", async ({ page }) => {
  await activate(page, true);
  await page.getByRole("button", { name: "Dismiss notification", exact: true }).click();
  await settings(page, "AI provider");
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("pi");
  const ai = page.getByRole("group", { name: "AI edits & questions", exact: true });
  const model = ai.getByRole("combobox", { name: "Model", exact: true });
  await expect(model.locator("option")).toHaveText([
    "Provider default (anthropic/claude-opus-5-5)",
    "anthropic/claude-opus-5-5",
    "openai-codex/gpt-6.2-sol",
    "lmstudio/qwen4-35b-a3b",
    "openai/gpt-6-astra — sign-in invalid",
    "Custom model…",
  ]);
  await expect(model.locator('option[value="openai/gpt-6-astra"]')).toBeDisabled();
  await expect(model.locator('option[value="anthropic/claude-opus-5-5"]')).toBeEnabled();
  const card = page.getByRole("article", { name: "Pi", exact: true });
  const logins = card.getByRole("region", { name: "Pi logins", exact: true });
  await expect(logins.getByRole("listitem")).toHaveText([
    /^anthropic\s*active$/,
    /^lmstudio\s*active$/,
    /^openai-codex\s*active$/,
    /^openai\s*sign-in invalid$/,
  ]);
  await expect(card.locator("code", { hasText: "pi auth login openai" })).toBeVisible();
  await card.getByRole("button", { name: "Copy sign-in command for openai" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("pi auth login openai");
  await model.selectOption("lmstudio/qwen4-35b-a3b");
  await expect(model).toHaveValue("lmstudio/qwen4-35b-a3b");
  await expect(ai.getByRole("textbox", { name: "Custom model ID" })).toHaveCount(0);
  await shot(page, "pi-config-models");
});
test("inference settings remain usable in German dark mode on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await activate(page, true);
  await page.getByRole("button", { name: "Dismiss notification", exact: true }).click();
  await settings(page, "AI provider");
  const cont = page.getByRole("group", { name: "Continuation", exact: true });
  await cont.getByRole("combobox", { name: "Model", exact: true }).selectOption("haiku");
  await cont.getByRole("combobox", { name: "Thinking effort", exact: true }).selectOption("low");
  await settings(page, "General");
  await page.getByRole("combobox", { name: "Appearance", exact: true }).selectOption("dark");
  await page.getByRole("combobox", { name: "App language", exact: true }).selectOption("de");
  await page.getByRole("tab", { name: "KI-Anbieter", exact: true }).click();
  const germanContinuation = page.getByRole("group", { name: "Fortsetzung", exact: true });
  await expect(germanContinuation.getByRole("combobox", { name: "Modell", exact: true })).toHaveValue("haiku");
  await expect(germanContinuation.getByRole("combobox", { name: "Denkaufwand", exact: true })).toHaveValue("low");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, "inference-settings-dark-de-mobile");
});

test("grey continuation is inline, dismisses on typing, stays out of saves and accepts once", async ({ page }) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+Space");
  const suggestion = page.getByRole("status", { name: "Continuation suggestion" });
  await expect(suggestion).toBeVisible();
  const ghost = page.locator(".production-editor .docpilot-continuation-ghost").filter({ hasText: "Continue carefully." }).first();
  await expect(ghost).toBeVisible();
  await expect(ghost).toHaveCSS("color", "rgb(138, 146, 153)");
  await expect(page.getByLabel("Changes since checkpoint", { exact: true })).toHaveCount(0);
  await shot(page, "inline-continuation-middle");
  await page.keyboard.press("Escape");
  await expect(suggestion).toHaveCount(0);
  await expect(body).not.toContainText("Continue carefully.");
  await page.keyboard.press("Control+Space");
  await expect(suggestion).toBeVisible();
  await page.keyboard.insertText("Z");
  await expect(suggestion).toHaveCount(0);
  await expect(body).not.toContainText("Continue carefully.");
  await page.keyboard.press("Control+Space");
  await expect(suggestion).toBeVisible();
  const unaccepted = await save(page, "inline-unaccepted");
  expect(unaccepted.result.finalParagraphs.at(-1)).toBe("CZheck the value");
  expect(unaccepted.result.finalParagraphs.join("\n")).not.toContain("Continue carefully.");
  await continuation(page);
  await expect(suggestion).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(suggestion).toHaveCount(0);
  await expect(page.locator(".production-editor .docpilot-continuation-ghost")).toHaveCount(0);
  const storedCheckpoint = async (name: string) => {
    await checkpoint(page);
    await expect(page.getByRole("status", { name: "Document status" })).toContainText("Working checkpoint saved");
    const bytes = await page.evaluate(async () => {
      const path = "/src/api/index.ts";
      const { api } = await import(path);
      const sessions = await api.call("list_sessions");
      return (await api.call("resume_document", { sessionId: sessions[0].id })).bytes;
    });
    const path = `${appEvidence}/${name}.docx`;
    await writeFile(path, Buffer.from(bytes));
    execFileSync(resolve(root, "apps/desktop/src-tauri/target/debug/docx-validate"), [path, resolve(root, "tests/fixtures/docx/human-review.docx")], { timeout: 10000 });
    return { result: oracle(path) };
  };
  const accepted = await storedCheckpoint("inline-accepted");
  expect(accepted.result.finalParagraphs.at(-1)).toBe("CZheck the value Continue carefully.");
  await body.focus();
  await page.keyboard.press("Control+z");
  const undone = await storedCheckpoint("inline-undo");
  expect(undone.result.finalParagraphs.at(-1)).toBe("CZheck the value");
});

test("caret navigation dismisses grey continuation and preserves the new typing position", async ({ page }) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+Space");
  const suggestion = page.getByRole("status", { name: "Continuation suggestion" });
  await expect(suggestion).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(suggestion).toHaveCount(0);
  await page.keyboard.insertText("Z");
  const output = await save(page, "inline-caret-navigation");
  expect(output.result.finalParagraphs.at(-1)).toBe("ZCheck the value");
});

test("dismissed continuation preserves pending AI review and DocPilot undo", async ({ page }) => {
  await activate(page, true);
  await setTrackChanges(page, false);
  await open(page);
  await capturePreviewRuntime(page);
  await compose(page);
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Clarify the last ordinary paragraph.");
  await page.getByRole("button", { name: "Preview changes", exact: true }).click();
  await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
  await continuation(page);
  const suggestion = page.getByRole("status", { name: "Continuation suggestion" });
  await expect(suggestion).toBeVisible();
  await page.keyboard.press("Escape");
  await compose(page);
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
  await continuation(page);
  await expect(suggestion).toBeVisible();
  await holdPreviewRollback(page);
  await page.getByRole("button", { name: "Undo DocPilot edit", exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { releasePreviewRollback?: () => void }).releasePreviewRollback)).toBe("function");
  await page.evaluate(() => (window as unknown as { releasePreviewRollback: () => void }).releasePreviewRollback());
  await expect(page.getByRole("button", { name: "Save Reviewed Copy", exact: true })).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  const output = await save(page, "inline-preserves-ai-review-undo");
  expect(output.result.finalParagraphs).toEqual(["reviewed value", "Check the value", "Check the value"]);
});

async function capturePreviewRuntime(page: Page) {
  await page.evaluate(async () => {
    const path = "/src/editor/EditorCore.ts";
    const { EditorCore } = await import(path);
    const snapshot = EditorCore.prototype.snapshot;
    EditorCore.prototype.snapshot = async function () {
      Object.assign(window, { previewRuntime: { doc: this.doc, instance: this.instance } });
      return snapshot.call(this);
    };
  });
}
async function holdPreviewRollback(page: Page) {
  await page.evaluate(() => {
    const state = window as unknown as { previewRuntime: { doc: { mutations: { rollbackTemporary: (input: unknown) => Promise<unknown> } } }; releasePreviewRollback?: () => void };
    const mutations = state.previewRuntime.doc.mutations;
    const rollback = mutations.rollbackTemporary.bind(mutations);
    mutations.rollbackTemporary = async (input: unknown) => {
      await new Promise<void>((resolve) => { state.releasePreviewRollback = resolve; });
      return rollback(input);
    };
  });
}

test("saving waits for grey preview cleanup even after AI becomes unavailable", async ({ page }) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" KEEP");
  await capturePreviewRuntime(page);
  await compose(page);
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Clarify the last ordinary paragraph.");
  await page.getByRole("button", { name: "Preview changes", exact: true }).click();
  await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
  await continuation(page);
  await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
  await holdPreviewRollback(page);
  await settings(page, "Reference sharing");
  await page.getByRole("button", { name: "Select Reference Directory", exact: true }).click();
  await back(page);
  await page.evaluate(() => {
    const state = window as unknown as { previewRuntime: { instance: { export: (...args: unknown[]) => Promise<unknown> } }; previewExportAttempted: boolean };
    const instance = state.previewRuntime.instance;
    const original = instance.export.bind(instance);
    state.previewExportAttempted = false;
    instance.export = async (...args) => { state.previewExportAttempted = true; return original(...args); };
  });
  await checkpoint(page);
  await expect(page.getByRole("status", { name: "Document status" })).toContainText("Saving checkpoint");
  expect(await page.evaluate(() => (window as unknown as { previewExportAttempted: boolean }).previewExportAttempted)).toBe(false);
  await page.evaluate(() => (window as unknown as { releasePreviewRollback: () => void }).releasePreviewRollback());
  await expect(page.getByRole("status", { name: "Document status" })).toContainText("Working checkpoint saved");
  await expect(page.getByRole("alert")).toHaveCount(0);
  const bytes = await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const sessions = await api.call("list_sessions");
    return (await api.call("resume_document", { sessionId: sessions[0].id })).bytes;
  });
  const path = `${appEvidence}/inline-disabled-ai-checkpoint.docx`;
  await writeFile(path, Buffer.from(bytes));
  expect(oracle(path).finalParagraphs.at(-1)).toBe("Check the value KEEP");
});

for (const fixture of ["merged-table", "header-footer", "ai-notes"]) {
  test(`complete AI context includes live ${fixture} content in questions and continuations`, async ({ page }) => {
    if (fixture === "ai-notes") await page.setViewportSize({ width: 1024, height: 768 });
    await activate(page, true);
    const bytes = [...await readFile(resolve(root, `tests/fixtures/docx/${fixture}.docx`))];
    await page.evaluate(async (bytes) => {
      const path = "/src/api/index.ts";
      const { api } = await import(path);
      const call = api.call.bind(api);
      Object.assign(window, { documentRequests: [] });
      api.call = async (command: string, ...args: unknown[]) => {
        if (command === "request_proposal" || command === "request_completion")
          (window as unknown as { documentRequests: unknown[] }).documentRequests.push(args[0]);
        const result = await call(command, ...args);
        return command === "open_document" ? { ...result, bytes } : result;
      };
    }, bytes);
    await open(page);
    const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
    await compose(page);
    await expect(
      page.getByText(
        "The complete current document text is always sent as context, including unsaved changes. Scope controls which paragraphs the AI may edit.",
      ),
    ).toHaveCount(0);
    await shot(page, `complete-context-disclosure-${fixture}`);
    await page.getByRole("button", { name: "Ask", exact: true }).first().click();
    await page.getByRole("textbox", { name: "AI instruction" }).fill("Explain this document.");
    await page.getByRole("button", { name: "Ask", exact: true }).last().click();
    await expect(page.getByRole("button", { name: "Copy response" })).toBeVisible();
    const readContext = () => page.evaluate(() => (window as unknown as {
      documentRequests: { request: { context: { fullDocument: { stories: { kind: string; content: string }[] } } } }[]
    }).documentRequests.at(-1)!.request.context.fullDocument);
    const context = await readContext();
    if (fixture === "merged-table") {
      expect(context.stories[0].content).toContain("Merged heading");
      expect(context.stories[0].content).toContain("A");
      expect(context.stories[0].content).toContain("B");
    } else if (fixture === "ai-notes") {
      expect(context.stories).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "footnote", content: expect.stringContaining("Footnote context: 42 microlitres") }),
        expect.objectContaining({ kind: "endnote", content: expect.stringContaining("Endnote context: retain the units") }),
      ]));
    } else {
      expect(context.stories).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "header", content: expect.stringContaining("Protected header") }),
        expect.objectContaining({ kind: "footer", content: expect.stringContaining("Protected footer") }),
      ]));
      await page.getByRole("button", { name: "Collapse AI" }).click();
      await body.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(" UNSAVED CONTEXT MARKER 7319");
      await page.keyboard.press("Control+Space");
      await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
      const continuationContext = await readContext();
      expect(continuationContext.stories[0].content).toContain("UNSAVED CONTEXT MARKER 7319");
      expect(continuationContext.stories).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "header", content: expect.stringContaining("Protected header") }),
        expect.objectContaining({ kind: "footer", content: expect.stringContaining("Protected footer") }),
      ]));
      await page.keyboard.press("Escape");
    }
    await shot(page, `complete-context-${fixture}`);
  });
}

for (const size of [{ width: 1440, height: 900 }, { width: 650, height: 800 }]) {
  test(`document toolbar and settings header stay visible while scrolling at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await activate(page);
    if (size.width === 650) {
      await settings(page, "AI provider");
      await page.getByRole("button", { name: "Switch to dark mode" }).click();
      await back(page);
    }
    await open(page);
    const editor = page.locator(".production-editor");
    const toolbar = page.getByRole("toolbar", { name: "Toolbar", exact: true });
    const bar = page.locator(".document-bar");
    await editor.hover({ position: { x: size.width / 2, y: 300 } });
    await page.mouse.wheel(0, 1200);
    await expect.poll(() => editor.evaluate((el) => el.scrollTop)).toBeGreaterThan(200);
    await expect.poll(async () => (await toolbar.boundingBox())?.y).toBe(48);
    expect((await bar.boundingBox())?.y).toBe(0);
    const zoom = toolbar.locator(".toolbar-dropdown-trigger").first();
    await zoom.click();
    await expect(page.locator(".toolbar-dropdown-menu").filter({ visible: true }).first()).toBeVisible();
    await zoom.click();
    await shot(page, `sticky-document-toolbar-${size.width}`, false);
    const documentScroll = await editor.evaluate((el) => el.scrollTop);

    await settings(page, "AI provider");
    const modalBody = page.locator(".settings-modal-body");
    await modalBody.hover();
    await page.mouse.wheel(0, 1600);
    await expect.poll(() => modalBody.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
    const header = page.locator(".settings-modal-header");
    await expect(header.getByRole("button", { name: "Back to document" })).toBeInViewport();
    await shot(page, `sticky-settings-header-${size.width}`, false);
    await back(page);
    await expect.poll(() => editor.evaluate((el) => el.scrollTop)).toBe(documentScroll);
    await expect.poll(async () => (await toolbar.boundingBox())?.y).toBe(48);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("document session footer persists decisions and shows compaction at bottom right", async ({ page }) => {
  await activate(page, true);
  await open(page);
  const footer = page.getByRole("contentinfo", { name: "Document session" });
  const formattedWindow = await page.evaluate(() => (1_000_000).toLocaleString());
  await expect(footer).toContainText(/Context ~[\d,.'\u2019\s]+ \//);
  await expect(footer).toContainText(`/ ${formattedWindow} tokens`);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    let held = false, failDecision = true;
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "request_proposal" && !held) {
        held = true;
        const progress = (args[0] as { onProgress?: (e: unknown) => void }).onProgress;
        progress?.({ stage: "compacting", detail: "Compacting…" });
        await new Promise<void>((resolve) => Object.assign(window, { releaseSessionCompaction: resolve }));
        progress?.({ stage: "compacted", detail: "Compacted." });
      }
      if (command === "record_session_decision" && failDecision) { failDecision = false; throw new Error("Fixture: disk temporarily unavailable"); }
      return call(command, ...args);
    };
  });
  await compose(page);
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Use British spelling and keep the units.");
  await page.getByRole("button", { name: "Preview changes", exact: true }).last().click();
  await expect(footer).toContainText("Compacting conversation…");
  const bounds = await footer.boundingBox();
  expect(bounds!.y + bounds!.height).toBe(900);
  await shot(page, "document-session-compacting");
  await page.evaluate(() => (window as unknown as { releaseSessionCompaction: () => void }).releaseSessionCompaction());
  await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
  await expect(footer).not.toContainText("Compacting conversation…");
  await page.getByRole("button", { name: /^Reject all/ }).click();
  await expect(footer.getByRole("button", { name: "Retry saving decisions" })).toBeVisible();
  await footer.getByRole("button", { name: "Retry saving decisions" }).click();
  await expect(footer).toContainText("0 changes");
  await expect(footer.getByRole("button", { name: "Retry saving decisions" })).toHaveCount(0);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem("docpilot-browser-demo-v1")!));
  const docId = before.documents[0].session.id;
  expect(before.conversations[docId].entries[1].decision.outcome).toBe("rejected");
  await page.reload();
  await open(page);
  await expect(footer).toContainText("0 changes");
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem("docpilot-browser-demo-v1")!));
  expect(after.documents).toHaveLength(1);
  expect(after.documents[0].session.id).toBe(docId);
  await expect(page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true })).toContainText("Check the value");
  await shot(page, "document-session-footer-light");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.setViewportSize({ width: 650, height: 800 });
  await expect(footer).toContainText("0 changes");
  const horizontalOverflow = await footer.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(horizontalOverflow).toBe(false);
  await shot(page, "document-session-footer-dark-narrow");
});

test("selective history restores qualified real-editor operations and preserves later blocks", async ({ page }) => {
  test.setTimeout(90000);
  await page.goto("/");
  const result = await page.evaluate(async (fixtures) => {
    const runtimePath = "/src/editor/SuperDocRuntime.ts", corePath = "/src/editor/EditorCore.ts", historyPath = "/src/editor/change-history.ts";
    const { mountSuperDocDirect } = await import(runtimePath);
    const { EditorCore } = await import(corePath);
    const { undoAppliedEdit, semanticNode, inspectUndo } = await import(historyPath);
    const filePath = `${fixtures}/memo.docx?url`;
    const url = (await import(filePath)).default;
    const bytes = await (await fetch(url)).blob();
    const listPath = `${fixtures}/nested-numbering.docx?url`;
    const listBytes = await (await fetch((await import(listPath)).default)).blob();
    const results: string[] = [];
    for (const tracked of [false, true]) {
      for (const operation of ["replaceText", "setParagraphStyle", "setList", "insertParagraphAfter", "replaceWithTable", "replaceListText"]) {
        const host = document.createElement("div"); document.body.append(host);
        let mounted: ReturnType<typeof mountSuperDocDirect>;
        await new Promise<void>((resolve, reject) => {
          mounted = mountSuperDocDirect({ targetContainer: host, file: new File([operation === "replaceListText" ? listBytes : bytes], "memo.docx"), config: { documentMode: "editing", user: { name: "History test", email: "history@example.invalid" } }, callbacks: { onReady: () => resolve(), onException: reject, onContentError: reject } });
        });
        const instance = mounted!.getInstance()!, core = new EditorCore(instance, "test", "skill"), doc = core.doc;
        const projected = async () => {
          const blocks = await doc.blocks.list({ includeText: true, limit: 128 });
          return Promise.all(blocks.blocks.map(async (b: { nodeId: string; nodeType: string }) => semanticNode((await doc.getNode({kind: "block", nodeId: b.nodeId, nodeType: b.nodeType})).node)));
        };
        try {
          const before = await projected(), snapshot = await core.snapshot();
          const target = snapshot.targets.find((t: {text: string; nodeType: string; allowed: string[]}) => operation === "replaceListText" ? t.nodeType === "listItem" && t.allowed.includes("replaceText") : t.text === "Check the value" && t.allowed.includes(operation))!;
          if (!target) throw new Error(`No target for ${operation}`);
          const op = operation === "replaceText" || operation === "replaceListText" ? { op: "replaceText", target: target.handle, text: "Earlier AI edit" }
            : operation === "setParagraphStyle" ? { op: operation, target: target.handle, style: "Heading1" }
            : operation === "setList" ? { op: operation, target: target.handle, kind: "bullet" }
            : operation === "insertParagraphAfter" ? { op: operation, target: target.handle, text: "Inserted AI paragraph", style: "Normal" }
            : { op: operation, target: target.handle, rows: [["A", "B"], ["C", "D"]] };
          const edits = await core.apply({ v: 1, snapshot: snapshot.id, sources: [], ops: [op] }, tracked);
          const availability = await inspectUndo(doc, edits[0], []);
          if (availability) throw new Error(`Unexpected unavailable: ${availability}`);
          await undoAppliedEdit(doc, edits[0], []);
          if (JSON.stringify(await projected()) !== JSON.stringify(before)) throw new Error("Restored document differs from original");
          if ((await doc.trackChanges.list({ limit: 500 })).total !== 0) throw new Error("Undo left AI revisions behind");
          results.push(`${tracked ? "tracked" : "direct"} ${operation}`);
          if (!tracked && operation === "replaceText") {
            const applyText = async (text: string, targetText: string, last = false) => {
              const snap = await core.snapshot();
              const candidates = snap.targets.filter((t: { text: string }) => t.text === targetText);
              const chosen = last ? candidates.at(-1) : candidates[0];
              return (await core.apply({ v: 1, snapshot: snap.id, sources: [], ops: [{ op: "replaceText", target: chosen.handle, text }] }, false))[0];
            };
            const first = await applyText("First accepted", "Check the value");
            const second = await applyText("Later accepted", "Check the value");
            const tail = (await doc.blocks.list({ includeText: true, limit: 128 })).blocks.at(-1)!;
            const human = await doc.replace({ target: { kind: "selection", start: { kind: "text", blockId: tail.nodeId, offset: 0 }, end: { kind: "text", blockId: tail.nodeId, offset: tail.text.length } }, text: "Later human work" }, { changeMode: "direct" });
            if (!human.success) throw new Error("Failed human edit setup");
            const mappings = await undoAppliedEdit(doc, first, []);
            let texts = (await doc.blocks.list({ includeText: true, limit: 128 })).blocks.map((b: {text: string}) => b.text);
            if (!texts.includes("Later accepted") || !texts.includes("Later human work") || texts.includes("First accepted")) throw new Error("Older undo lost later work");
            await undoAppliedEdit(doc, second, mappings);
            const older = await applyText("Older same-block edit", "Check the value");
            const newer = await applyText("Newer same-block edit", "Older same-block edit");
            if (await inspectUndo(doc, older, []) !== "history.conflict") throw new Error("Conflicting undo remained enabled");
            const unchanged = await projected();
            try { await undoAppliedEdit(doc, older, []); throw new Error("Conflict was accepted"); }
            catch (e) { if (String(e).includes("Conflict was accepted")) throw e; }
            if (JSON.stringify(await projected()) !== JSON.stringify(unchanged)) throw new Error("Conflict changed content");
            const newIds = await undoAppliedEdit(doc, newer, []);
            await undoAppliedEdit(doc, older, newIds);
            const race = await applyText("AI edit kept during race", "Check the value");
            const begin = doc.history.beginGroup;
            doc.history.beginGroup = async () => {
              await doc.replace({ target: { kind: "selection", start: { kind: "text", blockId: tail.nodeId, offset: 0 }, end: { kind: "text", blockId: tail.nodeId, offset: "Later human work".length } }, text: "Concurrent human work" }, { changeMode: "direct" });
              return begin();
            };
            try { await undoAppliedEdit(doc, race, []); throw new Error("Race was accepted"); }
            catch (e) { if (!String(e).includes("history.conflict")) throw e; }
            finally { doc.history.beginGroup = begin; }
            texts = (await doc.blocks.list({ includeText: true, limit: 128 })).blocks.map((b: {text: string}) => b.text);
            if (!texts.includes("Concurrent human work") || !texts.includes("AI edit kept during race")) throw new Error("Concurrent human edit was rolled back");
            await undoAppliedEdit(doc, race, []);
            const commented = await applyText("Commented AI edit", "Check the value");
            await doc.comments.create({ target: { kind: "text", blockId: commented.after[0].nodeId, range: { start: 0, end: 4 } }, text: "Later human comment" });
            if (await inspectUndo(doc, commented, []) !== "history.commented") throw new Error("New comment was not protected");
            results.push("independent later edits, human work, same-block conflict, ID remapping and new comments");
          }
          if (!tracked && operation === "replaceWithTable") {
            const snap = await core.snapshot();
            const target = snap.targets.find((t: {text: string}) => t.text === "Check the value");
            const [table] = await core.apply({ v: 1, snapshot: snap.id, sources: [], ops: [{ op: "replaceWithTable", target: target.handle, rows: [["A", "B"]] }] }, false);
            const baseline = await projected(), remove = doc.blocks.delete;
            doc.blocks.delete = () => { throw new Error("Injected deletion failure"); };
            try { await undoAppliedEdit(doc, table, []); throw new Error("Deletion failure was ignored"); }
            catch (e) { if (!String(e).includes("Injected deletion failure")) throw e; }
            finally { doc.blocks.delete = remove; }
            if (JSON.stringify(await projected()) !== JSON.stringify(baseline)) throw new Error("Failed undo did not roll back");
            await undoAppliedEdit(doc, table, []);
            results.push("partial structural undo rolls back and retries");
          }
        } catch (e) { throw new Error(`${tracked ? "tracked" : "direct"} ${operation}: ${String(e)}`); }
        finally { mounted!.destroy(); host.remove(); }
      }
    }
    return results;
  }, fixtureImports);
  expect(result).toHaveLength(14);
});

test("selective history redoes undone real-editor operations in place and can undo them again", async ({ page }) => {
  test.setTimeout(90000);
  await page.goto("/");
  const result = await page.evaluate(async (fixtures) => {
    const runtimePath = "/src/editor/SuperDocRuntime.ts", corePath = "/src/editor/EditorCore.ts", historyPath = "/src/editor/change-history.ts";
    const { mountSuperDocDirect } = await import(runtimePath);
    const { EditorCore } = await import(corePath);
    const { undoAppliedEdit, reapplyUndoneEdit, inspectRedo, inspectUndo, insertionAnchor, semanticNode } = await import(historyPath);
    const memo = await (await fetch((await import(`${fixtures}/memo.docx?url`)).default)).blob();
    const lists = await (await fetch((await import(`${fixtures}/nested-numbering.docx?url`)).default)).blob();
    const results: string[] = [];
    for (const operation of ["replaceText", "setParagraphStyle", "setList", "insertParagraphAfter", "replaceWithTable", "replaceListText", "rollback", "tracked"]) {
      const host = document.createElement("div"); document.body.append(host);
      let mounted: ReturnType<typeof mountSuperDocDirect>;
      await new Promise<void>((resolve, reject) => {
        mounted = mountSuperDocDirect({ targetContainer: host, file: new File([operation === "replaceListText" ? lists : memo], "memo.docx"), config: { documentMode: "editing", user: { name: "History test", email: "history@example.invalid" } }, callbacks: { onReady: () => resolve(), onException: reject, onContentError: reject } });
      });
      const instance = mounted!.getInstance()!, core = new EditorCore(instance, "test", "skill"), doc = core.doc;
      const projected = async () => {
        const blocks = await doc.blocks.list({ includeText: true, limit: 128 });
        return JSON.stringify(await Promise.all(blocks.blocks.map(async (b: { nodeId: string; nodeType: string }) => semanticNode((await doc.getNode({ kind: "block", nodeId: b.nodeId, nodeType: b.nodeType })).node))));
      };
      try {
        const original = await projected(), snapshot = await core.snapshot();
        const kind = operation === "rollback" || operation === "tracked" ? "replaceText" : operation;
        const target = snapshot.targets.find((t: { text: string; nodeType: string; allowed: string[] }) => operation === "replaceListText" ? t.nodeType === "listItem" && t.allowed.includes("replaceText") : t.text === "Check the value" && t.allowed.includes(kind))!;
        if (!target) throw new Error("No target");
        const ops = kind === "replaceText" || kind === "replaceListText" ? [{ op: "replaceText", target: target.handle, text: "Earlier AI edit" }]
          : kind === "setParagraphStyle" ? [{ op: kind, target: target.handle, style: "Heading1" }]
          : kind === "setList" ? [{ op: kind, target: target.handle, kind: "bullet" }]
          : kind === "insertParagraphAfter" ? [{ op: kind, target: target.handle, text: "Inserted AI paragraph", style: "Normal" }]
          : [{ op: kind, target: target.handle, rows: [["A", "B"], ["C", "D"]] }];
        let [edit] = await core.apply({ v: 1, snapshot: snapshot.id, sources: [], ops }, operation === "tracked");
        const applied = await projected();
        let remaps: { from: string; to: string }[] = [];
        let anchor = await insertionAnchor(doc, edit, remaps);
        if ((operation === "insertParagraphAfter") !== !!anchor) throw new Error(`Unexpected anchor ${JSON.stringify(anchor)}`);
        remaps = [...remaps, ...await undoAppliedEdit(doc, edit, remaps)];
        if (await projected() !== original) throw new Error("Undo did not restore the original");
        if (operation === "tracked") {
          if (await inspectRedo(doc, edit, undefined, remaps) !== "history.redoTracked") throw new Error("Tracked redo was offered");
          results.push(operation);
          continue;
        }
        const reason = await inspectRedo(doc, edit, anchor?.blockId, remaps);
        if (reason) throw new Error(`Redo unavailable: ${reason}`);
        if (operation === "rollback") {
          const replace = doc.replace;
          doc.replace = async (...args: Parameters<typeof replace>) => {
            const written = await replace(...args);
            if (!(args[1] as { dryRun?: boolean } | undefined)?.dryRun) throw new Error("Injected failure after the write");
            return written;
          };
          try { await reapplyUndoneEdit(doc, edit, undefined, remaps); throw new Error("Failure was ignored"); }
          catch (e) { if (!String(e).includes("Injected failure after the write")) throw e; }
          finally { doc.replace = replace; }
          if (await projected() !== original) throw new Error("Failed redo did not roll back");
        }
        const redone = await reapplyUndoneEdit(doc, edit, anchor?.blockId, remaps);
        remaps = [...remaps, ...redone.remaps];
        if (await projected() !== applied) throw new Error("Redo did not reproduce the applied edit");
        if (redone.edit.id === edit.id || semanticNode(redone.edit.after[0].node) !== semanticNode(edit.after[0].node)) throw new Error("Redo did not record the rewritten edit");
        edit = redone.edit;
        const again = await inspectUndo(doc, edit, remaps);
        if (again) throw new Error(`Undo after redo unavailable: ${again}`);
        anchor = await insertionAnchor(doc, edit, remaps);
        remaps = [...remaps, ...await undoAppliedEdit(doc, edit, remaps)];
        if (await projected() !== original) throw new Error("Second undo did not restore the original");
        if (operation === "replaceText") {
          const restored = (await doc.blocks.list({ includeText: true, limit: 128 })).blocks.find((b: { text: string }) => b.text === "Check the value")!;
          const comment = await doc.comments.create({ target: { kind: "text", blockId: restored.nodeId, range: { start: 0, end: 5 } }, text: "Human note" });
          if (await inspectRedo(doc, edit, undefined, remaps) !== "history.redoCommented") throw new Error("Commented paragraph was not protected");
          await doc.comments.delete({ commentId: comment.id });
          const human = await doc.replace({ target: { kind: "selection", start: { kind: "text", blockId: restored.nodeId, offset: 0 }, end: { kind: "text", blockId: restored.nodeId, offset: 5 } }, text: "Verify" }, { changeMode: "direct" });
          if (!human.success) throw new Error("Failed human edit setup");
          const changed = await projected();
          if (await inspectRedo(doc, edit, undefined, remaps) !== "history.redoConflict") throw new Error("Later human work did not block redo");
          try { await reapplyUndoneEdit(doc, edit, undefined, remaps); throw new Error("Conflict was accepted"); }
          catch (e) { if (!String(e).includes("history.redoConflict")) throw e; }
          if (await projected() !== changed) throw new Error("Refused redo changed content");
        }
        results.push(operation);
      } catch (e) { throw new Error(`${operation}: ${String(e)}`); }
      finally { mounted!.destroy(); host.remove(); }
    }
    return results;
  }, fixtureImports);
  expect(result).toEqual(["replaceText", "setParagraphStyle", "setList", "insertParagraphAfter", "replaceWithTable", "replaceListText", "rollback", "tracked"]);
});

for (const tracked of [false, true]) {
 test(`history button undoes an older edit while preserving later work and survives ${tracked ? "tracked" : "direct"} checkpoints`, async ({ page }) => {
  await activate(page, true);
  const bytes = [...await readFile(resolve(root, "tests/fixtures/docx/memo.docx"))];
  await page.evaluate(async (bytes) => {
    const path = "/src/api/index.ts", corePath = "/src/editor/EditorCore.ts";
    const { api } = await import(path), { EditorCore } = await import(corePath);
    const call = api.call.bind(api), snapshot = EditorCore.prototype.snapshot;
    EditorCore.prototype.snapshot = async function (...args: unknown[]) {
      Object.assign(window, { historyCore: this }); return snapshot.apply(this, args);
    };
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "request_proposal") {
        const payload = args[0] as { request: { intent: string; context: { targets: {text: string}[] } } };
        const input = payload.request;
        const candidates = input.context.targets.filter((t) => t.text === "Check the value");
        const target = input.intent.includes("first") ? candidates[0] : candidates.at(-1);
        if (target) args[0] = { ...payload, request: { ...input, context: { ...input.context, targets: [target] } } };
      }
      const result = await call(command, ...args);
      return command === "open_document" ? { ...result, bytes } : result;
    };
  }, bytes);
  await open(page);
  await setTrackChanges(page, tracked);
  for (const instruction of ["Clarify the first ordinary paragraph", "Clarify the second ordinary paragraph"]) {
    await compose(page);
    await page.getByRole("textbox", { name: "AI instruction" }).fill(instruction);
    await page.getByRole("button", { name: "Preview changes", exact: true }).last().click();
    await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
    await page.getByRole("button", { name: /^Accept all/ }).click();
  }
  const footer = page.getByRole("contentinfo", { name: "Document session" });
  const button = footer.getByRole("button", { name: /^Document session/ });
  await button.click();
  const panel = page.getByRole("region", { name: "Document changes", exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("article")).toHaveCount(2);
  await expect(button).toContainText("2 changes");
  await expect(panel.locator(".session-history-browser").getByRole("button", { name: "Undo this edit", exact: true })).toHaveCount(0);
  const older = panel.getByRole("article", { name: "Edit 1", exact: true }).locator(".session-history-row");
  const newer = panel.getByRole("article", { name: "Edit 2", exact: true }).locator(".session-history-row");
  await older.click();
  const bubble = panel.locator(".session-history-bubble");
  await expect(bubble.getByRole("button", { name: "Undo this edit", exact: true })).toBeEnabled();
  await expect(bubble.locator("del")).toHaveText("Check");
  await expect(bubble.locator("del")).toHaveCSS("background-color", "rgb(254, 226, 226)");
  await expect(bubble.locator("ins").first()).toHaveText("Review");
  await newer.focus();
  await page.keyboard.press("Space");
  await expect(bubble).toHaveCount(1);
  await expect(bubble.locator("h3")).toHaveText("Clarify the second ordinary paragraph");
  await expect(newer).toHaveAttribute("aria-expanded", "true");
  await expect(older).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowDown");
  await expect(older).toBeFocused();
  await expect(older).toHaveAttribute("aria-expanded", "true");
  await expect(bubble.locator("h3")).toHaveText("Clarify the first ordinary paragraph");
  await shot(page, "document-change-history-light", false);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path), call = api.call.bind(api);
    let failUndo = true;
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "record_session_decision" && (args[0] as { decision: {outcome: string} }).decision.outcome === "undone" && failUndo) {
        failUndo = false; throw new Error("Fixture: temporary history write failure");
      }
      return call(command, ...args);
    };
  });
  await bubble.getByRole("button", { name: "Undo this edit", exact: true }).click();
  await expect(footer.getByRole("button", { name: "Retry saving decisions" })).toBeVisible();
  await footer.getByRole("button", { name: "Retry saving decisions" }).click();
  await expect(footer.getByRole("button", { name: "Retry saving decisions" })).toHaveCount(0);
  await expect(panel.getByRole("article", { name: "Edit 1", exact: true })).toContainText("Undone");
  await expect(bubble).toContainText("Undone");
  await expect(bubble.getByRole("button", { name: "Undo this edit", exact: true })).toHaveCount(0);
  const redo = bubble.getByRole("button", { name: "Redo this edit", exact: true });
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await expect(body).toContainText("Check the value");
  await expect(body).toContainText("Review the released value");
  if (tracked) {
    await expect(redo).toBeDisabled();
    await expect(bubble).toContainText("Tracked suggestions cannot be restored");
  } else {
    await expect(redo).toBeEnabled();
    await shot(page, "document-change-history-redo", false);
    await redo.click();
    await expect(panel.getByRole("article", { name: "Edit 1", exact: true })).not.toContainText("Undone");
    await expect(bubble.getByRole("button", { name: "Undo this edit", exact: true })).toBeEnabled();
    await expect(body).not.toContainText("Check the value");
    await bubble.getByRole("button", { name: "Undo this edit", exact: true }).click();
    await expect(panel.getByRole("article", { name: "Edit 1", exact: true })).toContainText("Undone");
    await expect(body).toContainText("Check the value");
  }
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(button).toBeFocused();
  await checkpoint(page);
  await expect(page.getByRole("status", { name: "Document status" })).toContainText("Working checkpoint saved");
  await page.reload();
  await open(page);
  await button.click();
  await expect(panel.getByRole("article")).toHaveCount(2);
  await expect(button).toContainText("2 changes");
  await expect(panel.getByRole("article", { name: "Edit 1", exact: true })).toContainText("Undone");
  await panel.getByRole("article", { name: "Edit 2", exact: true }).locator(".session-history-row").click();
  await expect(bubble.getByRole("button", { name: "Undo this edit", exact: true })).toBeEnabled();
  await bubble.getByRole("button", { name: "Undo this edit", exact: true }).click();
  await expect(body).not.toContainText("Review the released value");
  await expect(panel.getByRole("article", { name: "Edit 2", exact: true })).toContainText("Undone");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.setViewportSize({ width: 650, height: 800 });
  await expect(panel).toHaveCount(0);
  await button.click();
  await expect(panel).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, "document-change-history-dark-narrow", false);
  await button.click();
  await expect(panel).toHaveCount(0);
  await settings(page, "General");
  await page.getByRole("combobox", { name: "App language", exact: true }).selectOption("de");
  await page.getByRole("button", { name: "Zurück zum Dokument", exact: true }).click();
  await page.getByRole("contentinfo", { name: "Dokumentsitzung" }).getByRole("button", { name: /^Dokumentsitzung/ }).click();
  const german = page.getByRole("region", { name: "Dokumentänderungen", exact: true });
  await expect(german).toBeInViewport();
  await expect(german).toContainText("Rückgängig gemacht");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, "document-change-history-dark-de-narrow", false);
  await page.locator(".production-editor").click({ position: { x: 200, y: 150 } });
  await expect(german).toHaveCount(0);
});
}

for (const tracked of [false, true]) {
  test(`history reverses a committed ${tracked ? "tracked" : "direct"} continuation and preserves human review`, async ({ page }) => {
    await activate(page, true);
    await open(page);
    if (!tracked) await setTrackChanges(page, false);
    await continuation(page);
    await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
    await page.keyboard.press("Enter");
    const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
    await expect(body).toContainText("Continue carefully.");
    const button = page.getByRole("contentinfo", { name: "Document session" }).getByRole("button", { name: /^Document session/ });
    await button.click();
    const panel = page.getByRole("region", { name: "Document changes", exact: true });
    await expect(panel.getByRole("article")).toHaveCount(1);
    await expect(panel.locator(".session-history-browser").getByRole("button", { name: "Undo this edit", exact: true })).toHaveCount(0);
    await panel.locator(".session-history-row").click();
    const bubble = panel.locator(".session-history-bubble");
    await expect(panel.locator(".session-history-summary")).toContainText("Continue carefully.");
    await expect(panel).not.toContainText("Continue at the caret");
    await expect(bubble.locator("ins")).toContainText("Continue carefully.");
    await expect(bubble.getByRole("button", { name: "Undo this edit", exact: true })).toBeEnabled();
    await bubble.getByRole("button", { name: "Undo this edit", exact: true }).click();
    await expect(body).not.toContainText("Continue carefully.");
    await expect(panel).toContainText("Undone");
    const redo = bubble.getByRole("button", { name: "Redo this edit", exact: true });
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect(body).toContainText("Continue carefully.");
    await expect(panel).not.toContainText("Undone");
    // Accepting a continuation types it in plainly in either mode, and redo restores it the same way.
    await expect(page.locator(".production-editor :is(.track-insert-dec, .track-insert)").filter({ hasText: "Continue carefully." })).toHaveCount(0);
    await expect(bubble.getByRole("button", { name: "Undo this edit", exact: true })).toBeEnabled();
    await bubble.getByRole("button", { name: "Undo this edit", exact: true }).click();
    await expect(body).not.toContainText("Continue carefully.");
    await expect(panel).toContainText("Undone");
    await page.keyboard.press("Escape");
    const copy = await save(page, `history-continuation-${tracked ? "tracked" : "direct"}`);
    const original = oracle(resolve(root, "tests/fixtures/docx/human-review.docx"));
    expect(copy.result.finalParagraphs).toEqual(original.finalParagraphs);
    expect(copy.result.insertions).toEqual(original.insertions);
    expect(copy.result.deletions).toEqual(original.deletions);
    expect(copy.result.comments).toEqual(original.comments);
  });
}

test("German change history highlights edits, uses icon undo and retains historical inference settings", async ({ page }) => {
  await activate(page, true);
  await settings(page, "AI provider");
  await page.getByRole("combobox", { name: "Default AI provider", exact: true }).selectOption("codex");
  const cont = page.getByRole("group", { name: "Continuation", exact: true });
  await cont.getByRole("combobox", { name: "Model", exact: true }).selectOption("gpt-6.2-sol");
  await cont.getByRole("combobox", { name: "Thinking effort", exact: true }).selectOption("high");
  await back(page);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path), call = api.call.bind(api);
    api.call = async (command: string, ...args: unknown[]) => {
      const result = await call(command, ...args);
      return command === "request_completion" ? { ...result, output: { ...result.output, suffix: " Die Prüftemperatur muss übereinstimmen." } } : result;
    };
  });
  await continuation(page);
  await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
  await page.keyboard.press("Enter");
  await settings(page, "AI provider");
  await cont.getByRole("combobox", { name: "Thinking effort", exact: true }).selectOption("low");
  await settings(page, "General");
  await page.getByRole("combobox", { name: "App language", exact: true }).selectOption("de");
  await page.getByRole("button", { name: "Zurück zum Dokument", exact: true }).click();
  await page.getByRole("contentinfo", { name: "Dokumentsitzung" }).getByRole("button", { name: /^Dokumentsitzung/ }).click();
  const panel = page.getByRole("region", { name: "Dokumentänderungen", exact: true });
  await expect(panel).toContainText("OpenAI Codex · gpt-6.2-sol · Denkaufwand: Hoch");
  await expect(panel).not.toContainText("Übernommen");
  await expect(panel).not.toContainText("Checkpoint");
  await expect(panel).not.toContainText("Fortsetzung");
  await expect(panel).not.toContainText("Continue at the caret");
  await expect(panel.locator(".session-history-summary")).toHaveText("Die Prüftemperatur muss übereinstimmen.");
  await expect(panel.locator(".session-history-browser").getByRole("button", { name: "Diese Änderung rückgängig machen", exact: true })).toHaveCount(0);
  expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(320);
  const rowButton = panel.locator(".session-history-row");
  await rowButton.focus();
  await page.keyboard.press("Enter");
  const bubble = panel.locator(".session-history-bubble");
  const listBounds = (await panel.locator(".session-history-browser").boundingBox())!;
  const bubbleBounds = (await bubble.boundingBox())!;
  expect(listBounds.width).toBeLessThanOrEqual(320);
  expect(bubbleBounds.x).toBeGreaterThanOrEqual(listBounds.x + listBounds.width);
  await panel.getByRole("button", { name: "Änderungsdetails schließen", exact: true }).click();
  await expect(rowButton).toBeFocused();
  await expect(bubble).toHaveCount(0);
  await rowButton.click();
  await expect(bubble.locator("ins")).toHaveText(" Die Prüftemperatur muss übereinstimmen.");
  await expect(bubble.locator("ins")).toHaveCSS("background-color", "rgb(220, 252, 231)");
  await expect(bubble.locator("del")).toHaveCount(0);
  const undo = bubble.getByRole("button", { name: "Diese Änderung rückgängig machen", exact: true });
  await expect(undo).toBeEnabled();
  await expect(undo).toHaveText("");
  await expect(undo.locator("svg")).toBeVisible();
  await shot(page, "document-change-history-refined-de-light", false);
  await panel.screenshot({ path: `${appEvidence}/document-change-history-panel-de.png` });
  await page.getByRole("button", { name: "Zum Dunkelmodus wechseln" }).click();
  await page.setViewportSize({ width: 650, height: 800 });
  const historyTrigger = page.getByRole("contentinfo", { name: "Dokumentsitzung" }).getByRole("button", { name: /^Dokumentsitzung/ });
  await historyTrigger.click();
  await expect(historyTrigger).toHaveCSS("background-color", "rgb(27, 54, 50)");
  await rowButton.click();
  await expect(bubble.locator("ins")).toHaveCSS("background-color", "rgb(23, 61, 43)");
  await expect(rowButton).toHaveCSS("color", "rgb(230, 238, 242)");
  await expect(rowButton).toHaveCSS("background-color", "rgb(26, 48, 47)");
  const narrowList = (await panel.locator(".session-history-browser").boundingBox())!;
  const narrowBubble = (await bubble.boundingBox())!;
  expect(narrowBubble.y).toBeGreaterThanOrEqual(narrowList.y + narrowList.height);
  await expect(undo).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, "document-change-history-refined-de-dark-narrow", false);
  await undo.click();
  await expect(panel).toContainText("Rückgängig gemacht");
  await expect(bubble).toContainText("Rückgängig gemacht");
  await expect(undo).toHaveCount(0);
  await expect(bubble.getByRole("button", { name: "Diese Änderung wiederherstellen", exact: true })).toBeVisible();
  await shot(page, "document-change-history-redo-de-dark-narrow", false);
  await expect(page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true })).not.toContainText("Die Prüftemperatur muss übereinstimmen.");
});

test("change history excludes explanations, unapplied previews and accepted operations that change nothing", async ({ page }) => {
  await activate(page, true);
  await open(page);
  await setTrackChanges(page, false);
  const footer = page.getByRole("contentinfo", { name: "Document session" });
  const button = footer.getByRole("button", { name: /^Document session/ });
  await expect(button).toContainText("0 changes");
  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Explain this document without changing it.");
  await page.getByRole("button", { name: "Ask", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Copy response", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Copy response", exact: true }).click();
  await button.click();
  const panel = page.getByRole("region", { name: "Document changes", exact: true });
  await expect(panel).toContainText("No AI edits have been applied");
  await expect(panel.getByRole("article")).toHaveCount(0);
  await expect(button).toContainText("0 changes");
  await button.click();
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path), call = api.call.bind(api);
    api.call = async (command: string, ...args: unknown[]) => {
      const result = await call(command, ...args);
      if (command !== "request_proposal") return result;
      const { request } = args[0] as { request: { context: { targets: {handle: string; text: string}[] } } };
      return { ...result, output: { ...result.output, ops: result.output.ops.map((op: {target: string}) => ({ ...op, text: request.context.targets.find((target) => target.handle === op.target)!.text })) } };
    };
  });
  await compose(page);
  await page.getByRole("button", { name: "Change instruction", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Keep this exact wording.");
  await page.getByRole("button", { name: "Preview changes", exact: true }).last().click();
  await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
  await expect(button).toContainText("0 changes");
  await page.getByRole("button", { name: /^Accept all/ }).click();
  await expect(page.getByText("No document changes were made.", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Document status" })).toContainText("Working copy opened");
  await expect(page.getByRole("button", { name: "Undo DocPilot edit", exact: true })).toHaveCount(0);
  await button.click();
  await expect(panel).toContainText("No AI edits have been applied");
  await expect(panel.getByRole("article")).toHaveCount(0);
  await expect(button).toContainText("0 changes");
  await shot(page, "document-change-history-only-applied", false);
});

test("history jump-to reveals the changed paragraph, auto-save is on by default, and unsaved close prompts to save or revert", async ({ page }) => {
  await activate(page, true);
  await open(page);
  await setTrackChanges(page, false);

  const autoSaveSwitch = page.getByRole("switch", { name: "Auto-save AI changes", exact: true });
  await expect(autoSaveSwitch).toBeVisible();
  await expect(autoSaveSwitch).toHaveAttribute("aria-checked", "true");
  const switchBox = (await autoSaveSwitch.boundingBox())!;
  const saveCheckpointBox = (await page.getByRole("button", { name: "Save checkpoint", exact: true }).boundingBox())!;
  const docNameBox = (await page.locator(".document-name strong").boundingBox())!;
  expect(switchBox.x).toBeLessThan(saveCheckpointBox.x);
  expect(saveCheckpointBox.x + saveCheckpointBox.width).toBeLessThanOrEqual(docNameBox.x);

  // With auto-save ON by default, accepting an AI edit checkpoints automatically without clicking Save checkpoint.
  await compose(page);
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Clarify the paragraph automatically");
  await page.getByRole("button", { name: "Preview changes", exact: true }).last().click();
  await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
  await page.getByRole("button", { name: /^Accept all/ }).click();
  await expect(page.getByRole("status", { name: "Document status" })).toContainText("Working checkpoint saved.");
  await expect(page.getByText("Changes since checkpoint", { exact: true })).toHaveCount(0);

  // Clicking the before/after card inside the change bubble highlights the affected paragraph in the document.
  const footer = page.getByRole("contentinfo", { name: "Document session" });
  const historyBtn = footer.getByRole("button", { name: /^Document session/ });
  await historyBtn.click();
  const panel = page.getByRole("region", { name: "Document changes", exact: true });
  await panel.locator(".session-history-row").click();
  const bubble = panel.locator(".session-history-bubble");
  const jumpBtn = bubble.getByRole("button", { name: "Show in document", exact: true });
  await expect(jumpBtn).toHaveCount(1);
  await expect(jumpBtn).toHaveClass(/session-history-diff/);
  await expect(jumpBtn).toContainText("Before");
  await expect(jumpBtn).toContainText("After");
  await expect(jumpBtn).toBeEnabled();
  await jumpBtn.click();
  await expect(page.locator(".production-editor .docpilot-paragraph-highlight").first()).toBeVisible();
  // Added words are painted green; the spot where words were removed gets a red edge.
  const added = page.locator(".production-editor .docpilot-change-added");
  await expect(added.first()).toBeVisible();
  // The demo rewrites "Check the value" to "Review the released value".
  expect((await added.allTextContents()).join("")).toBe("Review released");
  const removedMark = page.locator(".production-editor :is(.docpilot-change-removed-before, .docpilot-change-removed-after)");
  await expect(removedMark).toHaveCount(1);
  await expect(removedMark).toHaveClass(/docpilot-change-removed-before/);
  await expect(removedMark).toHaveText("R");
  await shot(page, "document-change-history-jump-to", false);
  await bubble.getByRole("button", { name: "Close change details", exact: true }).click();
  await expect(added).toHaveCount(0);
  await expect(removedMark).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Reloading preserves the auto-saved edit and keeps it undoable.
  await page.reload();
  await open(page);
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await expect(body).toContainText("Review the released value");

  // Turn auto-save OFF in the header and confirm preference persists across reload.
  await expect(autoSaveSwitch).toHaveAttribute("aria-checked", "true");
  await autoSaveSwitch.click();
  await expect(autoSaveSwitch).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await open(page);
  await expect(autoSaveSwitch).toHaveAttribute("aria-checked", "false");

  // With auto-save OFF, an accepted AI continuation remains unsaved.
  await continuation(page);
  await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(body).toContainText("Continue carefully.");
  await expect(page.getByText("Changes since checkpoint", { exact: true })).toBeVisible();

  // Closing with unsaved changes prompts to save or discard; Escape cancels safely.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("docpilot:close-requested")));
  const dialog = page.getByRole("dialog", { name: "Save changes before closing?", exact: true });
  await expect(dialog).toBeVisible();
  await shot(page, "unsaved-close-confirm-dialog", false);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(body).toContainText("Continue carefully.");

  // Choosing "Discard and close" reverts both the unsaved document edit and its unsaved history entry.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("docpilot:close-requested")));
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Discard and close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(body).not.toContainText("Continue carefully.");
  await expect(page.getByText("Changes since checkpoint", { exact: true })).toHaveCount(0);
  await expect(historyBtn).toContainText("1 change");
  await historyBtn.click();
  await expect(panel.getByRole("article")).toHaveCount(1);
  await expect(panel).not.toContainText("Continue carefully.");
  await page.keyboard.press("Escape");

  // Choosing "Save and close" saves the unsaved change so it survives reload.
  await continuation(page);
  await expect(page.getByRole("status", { name: "Continuation suggestion" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(body).toContainText("Continue carefully.");
  await expect(page.getByText("Changes since checkpoint", { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("docpilot:close-requested")));
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Save and close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Changes since checkpoint", { exact: true })).toHaveCount(0);
  await page.reload();
  await open(page);
  await expect(body).toContainText("Continue carefully.");
  await expect(historyBtn).toContainText("2 changes");
});

test("Ctrl+mousewheel zooms the document in and out and updates the toolbar zoom control", async ({ page }) => {
  await activate(page, true);
  await open(page);
  const zoomButton = page.locator(".production-editor").getByRole("button", { name: "Zoom", exact: true });
  await expect(zoomButton).toBeVisible();
  const initialLabel = (await zoomButton.innerText()).trim();
  const initialZoom = Number.parseInt(initialLabel, 10);
  expect(initialZoom).toBeGreaterThanOrEqual(40);

  const editorBody = page.locator(".production-editor .superdoc-page").first();
  const initialWidth = (await editorBody.boundingBox())!.width;

  // Regular scroll without Ctrl must not change zoom.
  await editorBody.dispatchEvent("wheel", { deltaY: -120, ctrlKey: false, bubbles: true, cancelable: true });
  await expect(zoomButton).toHaveText(initialLabel);

  // Ctrl+wheel up zooms in, scales the page, and prevents browser page zoom.
  const zoomedInPrevented = await editorBody.evaluate((el) => {
    const event = new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(zoomedInPrevented).toBe(true);
  const expectedIn = Math.floor(initialZoom / 10) * 10 + 10;
  await expect(zoomButton).toHaveText(`${expectedIn}%`);
  await expect.poll(async () => (await editorBody.boundingBox())!.width).toBeGreaterThan(initialWidth + 10);

  // Ctrl+wheel down zooms back out.
  await editorBody.dispatchEvent("wheel", { deltaY: 120, ctrlKey: true, bubbles: true, cancelable: true });
  await expect(zoomButton).toHaveText(`${expectedIn - 10}%`);
  await editorBody.dispatchEvent("wheel", { deltaY: 120, ctrlKey: true, bubbles: true, cancelable: true });
  await expect(zoomButton).toHaveText(`${expectedIn - 20}%`);
  await expect.poll(async () => (await editorBody.boundingBox())!.width).toBeLessThan(initialWidth - 10);
});

test("AI assistant docks on the side without overlapping document text and supports left/right preference in Settings", async ({ page }) => {
  // Wide enough for page, comment column and bubble side by side, so nothing moves.
  await page.setViewportSize({ width: 1920, height: 900 });
  await activate(page, true);
  await open(page);
  const docPage = page.locator(".production-editor .superdoc-page").first();
  await expect(docPage).toBeVisible();
  // Wait for SuperDoc's initial comments layout to settle before measuring the baseline page position.
  await expect(page.locator(".production-editor .comment-placeholder").first()).toBeVisible();
  const pageBeforeOpen = (await docPage.boundingBox())!;

  await compose(page);
  const panel = page.locator(".inline-popover");
  await expect(panel).toBeVisible();

  // Pure overlay: opening the chatbubble must NOT shift or resize the document page.
  const rightDocPage = (await docPage.boundingBox())!;
  expect(Math.round(rightDocPage.x)).toBe(Math.round(pageBeforeOpen.x));
  expect(Math.round(rightDocPage.width)).toBe(Math.round(pageBeforeOpen.width));

  // Default: right side, beside the comment column without covering page or comments.
  const commentColumnRight = async () =>
    Math.max(
      ...(await page.locator(".production-editor .comment-placeholder:visible").evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().right),
      )),
    );
  const rightPanel = (await panel.boundingBox())!;
  const commentsEdge = await commentColumnRight();
  expect(commentsEdge).toBeGreaterThan(rightDocPage.x + rightDocPage.width);
  expect(rightPanel.x).toBeGreaterThanOrEqual(commentsEdge + 8);
  expect(rightPanel.x - commentsEdge).toBeLessThanOrEqual(32);
  await shot(page, "ai-side-panel-right-light", false);

  // Too narrow for all three: the page and its comments slide left just enough.
  const editorOverflows = () =>
    page.locator(".production-editor").evaluate((el) => el.scrollWidth > el.clientWidth);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => (await panel.boundingBox())!.x - (await commentColumnRight())).toBeGreaterThanOrEqual(8);
  const narrowPanel = (await panel.boundingBox())!;
  expect(narrowPanel.x + narrowPanel.width).toBeLessThanOrEqual(1440 - 12);
  expect(narrowPanel.width).toBeGreaterThanOrEqual(280);
  expect((await docPage.boundingBox())!.x).toBeGreaterThanOrEqual(12);
  expect(await editorOverflows()).toBe(false);
  await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
  await expect(panel).toHaveCount(0);
  // Closing the bubble puts the page back where SuperDoc centered it.
  await expect
    .poll(() => page.locator(".production-editor").evaluate((el) => el.style.getPropertyValue("--ai-page-shift")))
    .toBe("0px");
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(async () => Math.round((await docPage.boundingBox())!.x)).toBe(Math.round(pageBeforeOpen.x));

  // Switch to dark mode + German + Left side in Settings and confirm persistence across reload.
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await settings(page, "General");
  const sideSelect = page.getByRole("combobox", { name: "AI assistant position", exact: true });
  await expect(sideSelect).toHaveValue("right");
  await sideSelect.selectOption("left");
  await page.getByRole("combobox", { name: "App language", exact: true }).selectOption("de");
  await expect(page.getByRole("combobox", { name: "Position des KI-Assistenten", exact: true })).toHaveValue("left");
  await page.getByRole("button", { name: "Zurück zum Dokument", exact: true }).click();
  const pageBeforeLeft = (await docPage.boundingBox())!;
  await page.getByRole("button", { name: "KI", exact: true }).click();

  await expect(panel).toBeVisible();
  const leftDocPage = (await docPage.boundingBox())!;
  expect(Math.round(leftDocPage.x)).toBe(Math.round(pageBeforeLeft.x));
  expect(Math.round(leftDocPage.width)).toBe(Math.round(pageBeforeLeft.width));
  await expect.poll(async () => {
    const lp = (await panel.boundingBox())!;
    return lp.x + lp.width;
  }).toBeLessThanOrEqual(leftDocPage.x - 8);
  await shot(page, "ai-side-panel-left-dark-de", false);

  // On the left the page and comments slide right instead, staying inside the editor.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => {
    const lp = (await panel.boundingBox())!;
    return (await docPage.boundingBox())!.x - (lp.x + lp.width);
  }).toBeGreaterThanOrEqual(8);
  expect((await panel.boundingBox())!.x).toBeGreaterThanOrEqual(12);
  expect(await commentColumnRight()).toBeLessThanOrEqual(1440 - 12);
  expect(await editorOverflows()).toBe(false);
  await page.setViewportSize({ width: 1920, height: 900 });

  await page.reload();
  await page.getByRole("button", { name: ".docx öffnen", exact: true }).first().click();
  await expect(page.getByRole("status", { name: "Dokumentstatus" })).toContainText("Working copy opened.", { timeout: 30000 });
  await page.getByRole("button", { name: "KI", exact: true }).click();
  await expect(panel).toBeVisible();
  const reloadedLeft = (await panel.boundingBox())!;
  const reloadedDocPage = (await docPage.boundingBox())!;
  expect(reloadedLeft.x).toBeLessThan(reloadedDocPage.x);
});

test("AI assistant hides clutter, shows citation-only excerpt, and applies custom prompt templates from Settings", async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 900 });
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {
    name: "SuperDoc body (v2)",
    exact: true,
  });
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+k");

  const dialog = page.getByRole("dialog", { name: "Inline AI composer" });
  await expect(dialog).toBeVisible();
  // Full-document context notice and reference shortcut buttons are gone from the bubble.
  await expect(dialog.getByText(/complete current document text/i)).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Format headings & lists" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Research with references" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Choose a reference folder" })).toHaveCount(0);

  // Selected excerpt appears only as a plain citation without label or hint.
  const excerpt = dialog.locator("blockquote.selection-excerpt");
  await expect(excerpt).toHaveText("“value”");

  // Switch to Ask mode and confirm reference shortcuts are also absent there.
  await dialog.getByRole("button", { name: "Ask", exact: true }).first().click();
  await expect(dialog.getByRole("button", { name: "Research with references" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Choose a reference folder" })).toHaveCount(0);

  // Apply the built-in template from the dropdown directly into the instruction field.
  const picker = dialog.getByRole("combobox", { name: "Prompt templates", exact: true });
  await picker.selectOption("builtin-format-headings-lists");
  const instruction = dialog.getByRole("textbox", { name: "AI instruction" });
  await expect(instruction).toHaveValue(
    "Format headings and lists consistently using the approved skill.",
  );
  await expect(dialog.getByRole("button", { name: "Edit", exact: true })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "ai-bubble-clean-light", false);

  // Open Settings -> Templates to create, edit, and persist custom prompt templates.
  await settings(page, "Templates");
  await expect(page.getByRole("heading", { name: "Prompt templates", exact: true })).toBeVisible();
  await expect(page.getByText("Format headings & lists", { exact: true })).toBeVisible();

  const templatesForm = page.locator(".templates-form");
  await templatesForm.getByLabel("Template name", { exact: true }).fill("Plain-language rewrite");
  await templatesForm.getByLabel("Mode", { exact: true }).selectOption("edit");
  await templatesForm.getByLabel("Instruction", { exact: true }).fill("Rewrite this passage in plain, concise language.");
  await templatesForm.getByRole("button", { name: "Add template", exact: true }).click();
  const customCard = page.locator(".template-card", { hasText: "Plain-language rewrite" });
  await expect(customCard).toBeVisible();
  await customCard.scrollIntoViewIfNeeded();
  await shot(page, "settings-templates-light", false);

  // Edit the custom template and confirm updates save.
  await customCard.getByRole("button", { name: "Edit template: Plain-language rewrite", exact: true }).click();
  const editCard = page.locator(".template-card-edit");
  await editCard.getByLabel("Instruction", { exact: true }).fill("Simplify wording and keep technical terms accurate.");
  await editCard.getByRole("button", { name: "Save template", exact: true }).click();
  await expect(customCard).toContainText("Simplify wording and keep technical terms accurate.");

  // Return to document and apply the custom template from the AI bubble dropdown.
  await back(page);
  await compose(page);
  const customOption = dialog
    .getByRole("combobox", { name: "Prompt templates", exact: true })
    .locator("option", { hasText: "Plain-language rewrite" });
  const customValue = await customOption.getAttribute("value");
  expect(customValue).toBeTruthy();
  await dialog
    .getByRole("combobox", { name: "Prompt templates", exact: true })
    .selectOption(customValue!);
  await expect(dialog.getByRole("textbox", { name: "AI instruction" })).toHaveValue(
    "Simplify wording and keep technical terms accurate.",
  );

  // Switch to dark mode + German and verify German citation quotes, dropdown, and Settings -> Vorlagen.
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await settings(page, "General");
  await page.getByRole("combobox", { name: "App language", exact: true }).selectOption("de");
  await page.getByRole("tab", { name: "Vorlagen", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Prompt-Vorlagen", exact: true })).toBeVisible();
  await expect(page.getByText("Überschriften & Listen formatieren", { exact: true })).toBeVisible();
  await expect(page.getByText("Plain-language rewrite", { exact: true })).toBeVisible();
  await shot(page, "settings-templates-dark-de", false);

  await page.getByRole("button", { name: "Zurück zum Dokument", exact: true }).click();
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+k");
  const deDialog = page.getByRole("dialog", { name: "Inline-KI-Eingabe" });
  await expect(deDialog).toBeVisible();
  await expect(deDialog.getByText(/vollständige aktuelle Dokumenttext/i)).toHaveCount(0);
  await expect(deDialog.getByText(/Markierter Auszug/i)).toHaveCount(0);
  await expect(deDialog.getByText(/Änderungsvorschauen/i)).toHaveCount(0);
  await expect(deDialog.locator("blockquote.selection-excerpt")).toHaveText("„value“");
  await expect(deDialog.getByRole("combobox", { name: "Prompt-Vorlagen", exact: true })).toBeVisible();
  const showParagraphBtn = deDialog.getByRole("button", { name: "Absatz anzeigen", exact: true });
  await expect(showParagraphBtn).toBeVisible();
  await expect(showParagraphBtn).toHaveText("");
  await expect(showParagraphBtn.locator("svg")).toHaveCount(1);
  await shot(page, "ai-bubble-clean-dark-de", false);

  // Reload and verify custom template persisted in localStorage.
  await page.reload();
  await page.getByRole("button", { name: ".docx öffnen", exact: true }).first().click();
  await expect(page.getByRole("status", { name: "Dokumentstatus" })).toContainText("Working copy opened.", { timeout: 30000 });
  await page.getByRole("button", { name: "KI", exact: true }).click();
  await expect(
    deDialog
      .getByRole("combobox", { name: "Prompt-Vorlagen", exact: true })
      .locator("option", { hasText: "Plain-language rewrite" }),
  ).toHaveCount(1);
});

test("reference scan shows green checkmarks for fully indexed documents and percentages for partial indexing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await activate(page, true);
  await settings(page, "Reference sharing");

  // 1. Default demo folder: 3 complete files + 2 unindexed skipped files -> 60% overall + green checkmarks per indexed doc.
  await page.getByRole("button", { name: "Select Reference Directory", exact: true }).click();
  const report = page.locator(".scan-report");
  await expect(report).toBeVisible();
  await expect(report.locator(".scan-badge-partial")).toHaveText("60%");
  await expect(report.locator(".scan-file-complete")).toHaveCount(3);
  await shot(page, "ref-scan-partial-demo-light", false);

  // 2. Simulated partial per-file truncation (1 complete + 1 truncated at 64%) in German dark mode.
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("button", { name: "Switch language to Deutsch" }).click();
  await page.evaluate(async () => {
    const path = "/src/api/index.ts";
    const { api } = await import(path);
    const call = api.call.bind(api);
    let mode = "partial";
    (window as unknown as { setScanMode: (m: string) => void }).setScanMode = (m: string) => {
      mode = m;
    };
    api.call = async (command: string, ...args: unknown[]) => {
      if (command === "scan_references") {
        if (mode === "full") {
          return {
            revision: "full-rev",
            indexedFiles: 2,
            indexedPaths: ["WI_0001_Titration.docx", "SOP_Kalibrierung.docx"],
            files: [
              {
                file: "WI_0001_Titration.docx",
                chunks: 3,
                indexedChars: 5400,
                totalChars: 5400,
                indexedPercent: 100,
                complete: true,
              },
              {
                file: "SOP_Kalibrierung.docx",
                chunks: 4,
                indexedChars: 7200,
                totalChars: 7200,
                indexedPercent: 100,
                complete: true,
              },
            ],
            chunks: 7,
            overallPercent: 100,
            fullyIndexed: true,
            skipped: [],
            truncated: false,
            notice: null,
          };
        }
        return {
          revision: "partial-rev",
          indexedFiles: 2,
          indexedPaths: ["WI_0001_Titration.docx", "Handbuch_Gross.docx"],
          files: [
            {
              file: "WI_0001_Titration.docx",
              chunks: 3,
              indexedChars: 5400,
              totalChars: 5400,
              indexedPercent: 100,
              complete: true,
            },
            {
              file: "Handbuch_Gross.docx",
              chunks: 256,
              indexedChars: 512000,
              totalChars: 800000,
              indexedPercent: 64,
              complete: false,
            },
          ],
          chunks: 259,
          overallPercent: 82,
          fullyIndexed: false,
          skipped: [
            {
              file: "Handbuch_Gross.docx",
              reason: "Text extraction truncated at the visible index character budget",
            },
          ],
          truncated: true,
          notice: null,
        };
      }
      return call(command, ...args);
    };
  });
  await page.getByRole("button", { name: "Referenzordner auswählen", exact: true }).click();
  await expect(report.locator(".scan-badge-partial")).toHaveText("82%");
  await expect(report.locator(".scan-file-complete")).toHaveCount(1);
  await expect(report.locator(".scan-file-partial")).toHaveText("64%");
  await shot(page, "ref-scan-partial-dark-de", false);

  // 3. Fully indexed folder -> green overall checkmark + green checkmarks on every document.
  await page.evaluate(() => {
    (window as unknown as { setScanMode: (m: string) => void }).setScanMode("full");
  });
  await page.getByRole("button", { name: "Referenzordner auswählen", exact: true }).click();
  await expect(report.locator(".scan-overall-complete")).toBeVisible();
  await expect(report.locator(".scan-overall-complete")).toHaveText("");
  await expect(report.locator(".scan-overall-complete")).toHaveAttribute("aria-label", "Vollständig indexiert");
  await expect(report.locator("li .scan-file-complete")).toHaveCount(2);
  await expect(report.locator(".scan-file-partial")).toHaveCount(0);
  await shot(page, "ref-scan-full-dark-de", false);
});

test("saved drafts show single-line middle-truncated filename buttons without redundant checkpoint text", async ({
  page,
}) => {
  const longName =
    "WI_0001_LAB_01.01_Bestimmung_der_Prüfkennzahl_(Beispiel)_mittels_Handtitration.docx";
  await page.setViewportSize({ width: 1280, height: 800 });
  await activate(page, true);
  await open(page);
  await page.evaluate((fileName) => {
    const raw = JSON.parse(localStorage.getItem("docpilot-browser-demo-v1")!);
    raw.documents[0].session.originalPath = `/tmp/${fileName}`;
    localStorage.setItem("docpilot-browser-demo-v1", JSON.stringify(raw));
  }, longName);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("button", { name: "Switch language to Deutsch" }).click();
  await page.reload();

  // Updated concise German landing subtitle
  await expect(page.getByText("Öffne eine .docx-Datei.")).toBeVisible();
  await expect(page.getByText("Originaldateien bleiben unverändert.")).toBeVisible();

  const saved = page.getByRole("region", { name: "Gespeicherte Entwürfe" });
  await expect(saved).toBeVisible();
  await expect(saved.getByText(/geprüften Zwischenstand/i)).toHaveCount(0);
  await expect(saved.getByText(/gespeicherter Zwischenstand/i)).toHaveCount(0);
  await expect(saved.getByRole("button", { name: "Entwurf fortsetzen" })).toHaveCount(0);

  const fileButton = saved.getByRole("button", { name: longName, exact: true });
  await expect(fileButton).toBeVisible();
  const metrics = await fileButton.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const head = el.querySelector<HTMLElement>(".draft-file-head")!;
    const tail = el.querySelector<HTMLElement>(".draft-file-tail")!;
    return {
      height: rect.height,
      overflowsButton: el.scrollWidth > el.clientWidth + 1,
      headTruncated: head.scrollWidth > head.clientWidth,
      tailText: tail.textContent,
    };
  });
  expect(metrics.height).toBeLessThanOrEqual(42);
  expect(metrics.overflowsButton).toBe(false);
  expect(metrics.headTruncated).toBe(true);
  expect(metrics.tailText).toContain(".docx");
  await shot(page, "landing-saved-draft-long-dark-de", false);

  await fileButton.click();
  await expect(page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true })).toBeVisible();
});
test("agent activity pill shows what runs, its stage and elapsed time, and clears when runs settle", async ({ page }) => {
  await activate(page, true);
  await open(page);
  await page.evaluate(async () => {
    const path = "/src/lib/agentActivity.ts";
    const { trackAgentRun } = await import(path);
    const hold = window as unknown as { releaseRuns: () => void; stage: (s: string) => void };
    let release!: () => void;
    const settled = new Promise<void>((done) => { release = done; });
    hold.releaseRuns = release;
    const request = (action: string, intent: string) => ({ requestId: `r-${action}`, provider: "codex", model: "gpt-6.1-terra", action, snapshot: "s", context: {}, intent, manual: true });
    void trackAgentRun(request("research", "Find every release rule"), () => settled);
    void trackAgentRun(request("edit", "Tighten the introduction so it reads\nas one short paragraph"), (progress: (e: { stage: string; detail: string }) => void) => {
      hold.stage = (stage) => progress({ stage, detail: "" });
      return settled;
    });
  });
  const pill = page.getByRole("status", { name: "AI activity" });
  await expect(pill).toBeVisible();
  await expect(pill).toContainText("Thinking");
  await expect(pill).toContainText("Preparing edits: Tighten the introduction so it reads as one short paragraph");
  await expect(pill).toContainText("+1 more");
  await expect(pill).toContainText(/Codex · gpt-6\.1-terra · \d+s/);
  await page.evaluate(() => (window as unknown as { stage: (s: string) => void }).stage("references"));
  await expect(pill).toContainText("Reading references");
  expect(await pill.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  await shot(page, "agent-activity", false);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await pill.screenshot({ path: `${appEvidence}/agent-activity-pill-dark.png`, animations: "disabled" });
  await page.evaluate(() => (window as unknown as { releaseRuns: () => void }).releaseRuns());
  await expect(pill).toBeHidden();
});

test("context files: browse several DOCX and PDF files, drop more, remove one and send them with questions", async ({ page }) => {
  await activate(page, true);
  await open(page);
  await compose(page);
  const dialog = page.getByRole("dialog", { name: "Inline AI composer" });
  const files = dialog.getByRole("group", { name: "Context files" });
  await expect(files).toContainText("Add DOCX or PDF files as reference.");
  const chooser = page.waitForEvent("filechooser");
  await files.getByRole("button", { name: "Add DOCX or PDF files to the AI context" }).click();
  await (await chooser).setFiles([
    { name: "brief.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 brief") },
    {
      name: "policy.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from("PK policy"),
    },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") },
  ]);
  await expect(files.getByRole("listitem").filter({ hasText: "brief.pdf" })).toContainText("PDF · 1 p.");
  await expect(files).toContainText("policy.docx");
  await expect(files).not.toContainText("notes.txt");
  await expect(
    page.getByRole("status").filter({ hasText: "Not added: notes.txt (Only DOCX and PDF files can be attached)" }),
  ).toBeVisible();
  await expect(files).toContainText("Their text is sent to Claude Code with each chat or edit.");

  // Dropping a file anywhere on the window shows what will happen, then attaches it.
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["appendix"], "appendix.pdf", { type: "application/pdf" }));
    return data;
  });
  await page.dispatchEvent("body", "dragenter", { dataTransfer: transfer });
  await expect(page.locator(".file-drop-overlay")).toContainText("Add to the AI context");
  await shot(page, "context-files-drop", false);
  await page.dispatchEvent("body", "drop", { dataTransfer: transfer });
  await expect(page.locator(".file-drop-overlay")).toBeHidden();
  await expect(files).toContainText("appendix.pdf");

  await files.getByRole("button", { name: "Remove policy.docx from the AI context" }).click();
  await expect(files).not.toContainText("policy.docx");
  await shot(page, "context-files-composer", false);

  await dialog.getByRole("button", { name: "Ask", exact: true }).first().click();
  await dialog.getByRole("textbox", { name: "AI instruction" }).fill("What do the attached files say?");
  await dialog.locator(".popover-footer").getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByRole("dialog", { name: "AI response" });
  await expect(answer).toContainText("Context files used: brief.pdf, appendix.pdf.");
  // The follow-up composer keeps the files and can add more.
  const followUp = answer.getByRole("group", { name: "Context files" });
  await expect(followUp).toContainText("brief.pdf");
  await expect(followUp.getByRole("button", { name: "Add DOCX or PDF files to the AI context" })).toBeVisible();
  await shot(page, "context-files-follow-up", false);
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(followUp).toContainText("appendix.pdf");
  await shot(page, "context-files-follow-up-dark", false);
});

test("the AI button resumes the saved chat, and clearing it keeps applied edits undoable", async ({ page }) => {
  await activate(page, true);
  await open(page);
  await setTrackChanges(page, false);
  const footer = page.getByRole("contentinfo", { name: "Document session" });
  const history = footer.getByRole("button", { name: /^Document session/ });
  await compose(page);
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Tighten the wording.");
  await page.getByRole("button", { name: "Preview changes", exact: true }).last().click();
  await page.getByRole("button", { name: /^Accept all/ }).click();
  await expect(history).toContainText("1 change");

  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Which unit applies here?");
  await page.getByRole("button", { name: "Ask", exact: true }).last().click();
  const chat = page.getByRole("dialog", { name: "AI response" });
  await expect(chat.locator(".answer-turn")).toHaveCount(1);
  for (const question of ["And the tolerance?", "Which standard defines it? (detailed)"]) {
    await page.getByRole("textbox", { name: "Follow-up question" }).fill(question);
    await page.keyboard.press("Enter");
    await expect(chat.locator(".answer-turn:not(.pending)")).toHaveCount(
      question === "And the tolerance?" ? 2 : 3,
    );
  }
  // Leaving the thread drops it from the screen; the AI button must bring it back from the
  // session, here into the composer that is still open. An emptied composer stands in for a
  // restarted app, which has no instruction text.
  await chat.getByRole("button", { name: "Change instruction", exact: true }).click();
  await page.getByRole("textbox", { name: "AI instruction" }).fill("");
  await expect(chat).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.getByRole("button", { name: "AI", exact: true }).click();
  await expect(chat).toBeVisible();
  const turns = chat.locator(".answer-turn");
  await expect(turns).toHaveCount(3);
  await expect(turns.nth(0).getByRole("group", { name: "Your instruction" })).toHaveText(
    "Which unit applies here?",
  );
  await expect(turns.nth(2).getByRole("group", { name: "Your follow-up" })).toHaveText(
    "Which standard defines it? (detailed)",
  );
  await expect(page.getByRole("textbox", { name: "Follow-up question" })).toBeFocused();
  // The thread opens at its end, even when the newest answer alone is taller than the bubble.
  const body = chat.locator(".popover-body");
  const lastAnswer = turns.nth(2).locator(".chat-answer");
  expect(
    await lastAnswer.evaluate(
      (el) => el.getBoundingClientRect().height > el.closest(".popover-body")!.clientHeight,
    ),
  ).toBe(true);
  await expect
    .poll(() =>
      body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2),
    )
    .toBe(true);
  // A smooth scroll toward the turn's start would land after the first check, so check again.
  await page.waitForTimeout(800);
  expect(
    await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2),
  ).toBe(true);
  // Copy and Edit instruction take no line of their own and show only under the pointer.
  const meta = turns.nth(2).locator(".chat-answer-meta");
  await page.mouse.move(0, 0);
  await expect(meta).toHaveCSS("opacity", "0");
  await expect(meta).toHaveCSS("position", "absolute");
  await turns.nth(2).locator(".chat-answer").hover();
  await expect(meta).toHaveCSS("opacity", "1");
  await expect(chat.getByRole("button", { name: "Edit instruction" })).toHaveCount(0);
  await shot(page, "chat-resumed-from-session");

  let confirmText = "";
  page.once("dialog", (dialog) => {
    confirmText = dialog.message();
    void dialog.accept();
  });
  await chat.getByRole("button", { name: "Clear chat", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Inline AI composer" })).toBeVisible();
  expect(confirmText).toContain("can still be undone");
  await page.getByRole("button", { name: "Collapse AI", exact: true }).click();
  await page.getByRole("button", { name: "AI", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Inline AI composer" })).toBeVisible();
  await expect(chat).toHaveCount(0);

  await expect(history).toContainText("1 change");
  await history.click();
  const panel = page.getByRole("region", { name: "Document changes", exact: true });
  await panel.locator(".session-history-row").first().click();
  await panel.getByRole("button", { name: "Undo this edit", exact: true }).click();
  await expect(panel).toContainText("Undone");
});

test("with the chat open, selected document text can be cited into the follow-up", async ({ page }) => {
  await activate(page, true);
  await open(page);
  await compose(page);
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page.getByRole("textbox", { name: "AI instruction" }).fill("Which unit applies here?");
  await page.getByRole("button", { name: "Ask", exact: true }).last().click();
  const chat = page.getByRole("dialog", { name: "AI response" });
  await expect(chat.locator(".answer-turn")).toHaveCount(1);

  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  const line = body.locator(".superdoc-text-run", { hasText: "Check the value" }).first();
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await expect(chat).toBeVisible();
  const cite = page.getByRole("button", { name: "Cite document selection in follow-up", exact: true });
  await expect(cite).toBeVisible();
  // The action floats at the selection, not somewhere a reader would have to look for it.
  const citeBox = (await cite.boundingBox())!;
  const lineBox = (await line.boundingBox())!;
  expect(Math.abs(citeBox.y - (lineBox.y + lineBox.height))).toBeLessThan(60);
  await cite.click();
  const comment = chat.getByRole("textbox", { name: "Comment on selected text" });
  await expect(comment).toBeFocused();
  // The comment box shows the quote marked within its paragraph.
  const preview = chat.getByRole("blockquote", { name: "Cited text in context" });
  await expect(preview.locator("mark")).toHaveText("the value");
  await expect(preview).toHaveText("…Check the value");
  await shot(page, "chat-document-citation-preview", false);
  await comment.fill("Which value is meant?");
  await comment.press("Enter");
  const chip = chat.getByRole("button", { name: /^Show cited text: Which value is meant\?/ });
  await expect(chip).toBeVisible();
  // A passage already in the follow-up is not offered again.
  await expect(cite).toHaveCount(0);
  await shot(page, "chat-document-citation", false);

  // The chip selects its passage again; once the chip is gone, that passage can be cited anew.
  await body.locator(".superdoc-text-run", { hasText: "Check the value" }).nth(1).click();
  await chip.click();
  await expect(cite).toHaveCount(0);
  await expect(page.getByText("This passage can no longer be shown in the document.")).toHaveCount(0);
  await chat.getByRole("button", { name: "Remove citation", exact: true }).click();
  await expect(cite).toBeVisible();
  await cite.click();
  await chat.getByRole("textbox", { name: "Comment on selected text" }).fill("Which value is meant?");
  await chat.getByRole("textbox", { name: "Comment on selected text" }).press("Enter");
  await expect(chip).toBeVisible();

  await page.getByRole("textbox", { name: "Follow-up question" }).fill("Please be specific.");
  await page.keyboard.press("Enter");
  const followUp = chat.locator(".answer-turn").nth(1).getByRole("group", { name: "Your follow-up" });
  await expect(followUp).toContainText("From the document:");
  await expect(followUp.locator("blockquote")).toHaveText("the value");
  await expect(followUp).toContainText("Which value is meant?");
  await expect(followUp).toContainText("Please be specific.");
  await expect(chat.locator(".citation-chip")).toHaveCount(0);
});

test("startup: a centered card shows each step's progress, then opens the app", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const hold = globalThis as unknown as {
      docpilotDemoStartupHold?: Promise<void>;
      releaseStartup?: () => void;
    };
    hold.docpilotDemoStartupHold = new Promise((release) => {
      hold.releaseStartup = release;
    });
  });
  await page.goto("/");
  const progress = page.getByRole("progressbar", { name: "Starting DocPilot" });
  await expect(progress).toHaveAttribute("aria-valuenow", "3");
  await expect(progress).toHaveAttribute("aria-valuemax", "4");
  await expect(progress).toHaveAttribute(
    "aria-valuetext",
    "3 of 4 steps done: Checking installed AI providers",
  );
  const steps = page.locator(".startup-steps li");
  await expect(steps).toHaveText([
    /Loading the interface/,
    /Loading settings and the reference folder/,
    /Reading your writing skill/,
    /Checking installed AI providers/,
  ]);
  expect(
    await steps.evaluateAll((items) => items.map((item) => item.getAttribute("data-state"))),
  ).toEqual(["done", "done", "done", "pending"]);
  await expect(page.getByRole("status")).toHaveText(/Checking installed AI providers…/);
  await page.clock.fastForward(3000);
  await expect(page.getByText(/This can take a few seconds/)).toBeVisible({ timeout: 5000 });

  const card = await page.locator(".startup-card").boundingBox();
  const viewport = page.viewportSize()!;
  expect(card).not.toBeNull();
  expect(Math.abs(card!.x + card!.width / 2 - viewport.width / 2)).toBeLessThan(2);
  expect(Math.abs(card!.y + card!.height / 2 - viewport.height / 2)).toBeLessThan(2);
  await shot(page, "startup-progress", false);

  await page.evaluate(() =>
    (globalThis as unknown as { releaseStartup: () => void }).releaseStartup(),
  );
  await expect(progress).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Create your writing and formatting skill" }),
  ).toBeVisible();
});

test("startup: a failed step stops the progress and offers a retry", async ({ page }) => {
  await page.addInitScript(() => {
    // A thenable rejects only when awaited, so the test does not leave an unhandled rejection.
    (globalThis as unknown as { docpilotDemoStartupHold: PromiseLike<void> })
      .docpilotDemoStartupHold = {
      then: (_resolve, reject) => {
        reject?.(new Error("Claude CLI did not answer within 20 s"));
        return Promise.resolve() as never;
      },
    };
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toHaveText(
    /Could not load DocPilot\. Claude CLI did not answer within 20 s/,
  );
  await expect(page.getByRole("status")).toHaveText(/Startup stopped/);
  await expect(page.locator(".startup-steps li").last()).toHaveAttribute(
    "data-state",
    "failed",
  );
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await shot(page, "startup-failed", false);
});
