import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { appEvidence } from "./app.config";
const root = resolve(import.meta.dirname, "../..");
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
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
async function shot(page: Page, name: string) {
  const started = performance.now();
  await page.screenshot({ path: `${appEvidence}/${name}.png`, fullPage: true });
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
      .getByRole("article", { name: "Claude Code", exact: true })
      .getByRole("button", { name: "Test connection", exact: true })
      .click();
    await expect(
      page.getByRole("article", { name: "Claude Code", exact: true }),
    ).toContainText("Connection ready.");
  }
  await page.getByRole("button", { name: "Continue to references" }).click();
  await page.getByRole("button", { name: "Continue to preferences" }).click();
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
  await expect(
    page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true }),
  ).toBeVisible();
}
function oracle(path: string) {
  return JSON.parse(
    execFileSync("python3", [resolve(root, "tests/e2e/docx-oracle.py"), path], {
      encoding: "utf8",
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
    { encoding: "utf8" },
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
  await claude
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  await expect(claude).toContainText("Connection ready.");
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
  await shot(page, "02-wizard-references");
  await page.getByRole("button", { name: "Continue to preferences" }).click();
  await page.getByLabel("Audience", { exact: true }).fill("Quality reviewers");
  await page.getByRole("button", { name: "Generate Skill Draft" }).click();
  const editor = page.getByRole("textbox", { name: "Writing skill content" });
  await expect(editor).toContainText("### Example 12");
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
  await page.getByRole("link", { name: "Writing skill", exact: true }).click();
  await expect(page.getByLabel("Active skill hash")).toHaveText(
    createHash("sha256").update(content).digest("hex"),
  );
  await expect(
    page.getByRole("heading", { name: "Writing skill", exact: true }),
  ).toBeVisible();
  await shot(page, "04-skill-active");
});
test("providers: canonical Windows install plans, integrity refusal, copy commands, cancellation and all three probes", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("link", { name: "AI connections", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "AI connections", exact: true }),
  ).toBeVisible();
  for (const name of ["Claude Code", "OpenAI Codex", "Antigravity"]) {
    const card = page.getByRole("article", { name, exact: true });
    await card
      .getByRole("button", { name: "Test connection", exact: true })
      .click();
    await expect(card).toContainText("Connection ready.");
    await card.getByRole("button", { name: "Copy auth command" }).click();
    await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
  }
  const codex = page.getByRole("article", {
    name: "OpenAI Codex",
    exact: true,
  });
  await codex.getByText("Install or update CLI", { exact: true }).click();
  await codex.getByLabel("OpenAI Codex install route").selectOption("npm");
  await expect(codex.locator(".command-plan")).toContainText(
    "npm install -g @openai/codex",
  );
  await codex.getByLabel("OpenAI Codex install route").selectOption("script");
  await expect(codex.locator(".command-plan")).toContainText(
    "powershell.exe -NoLogo -NoProfile -File",
  );
  await codex.getByRole("button", { name: "Install CLI", exact: true }).click();
  await expect(codex.getByRole("alert")).toContainText("installer_integrity");
  await codex.getByRole("button", { name: "Install CLI", exact: true }).click();
  await codex.getByRole("button", { name: "Cancel installation" }).click();
  await expect(codex).toContainText("Cancellation requested");
  await shot(page, "05-providers");
});
test("skill manager: escaped preview, activate revision, rollback and restart persistence", async ({
  page,
}) => {
  await activate(page);
  await page.getByRole("link", { name: "Writing skill", exact: true }).click();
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
test("manual editor: no approved skill, original-byte publish, collision and recovery after restart", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Open a document without AI" })
    .click();
  await open(page);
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
  await page.getByRole("button", { name: "Save Working Checkpoint" }).click();
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working checkpoint saved.");
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Saved drafts" }),
  ).toBeVisible();
  await expect(page.getByRole("region", {name: "Draft recovery"})).toHaveCount(0);
  await page.getByRole("button", { name: "Resume Draft" }).click();
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working copy opened.");
  await shot(page, "06-recovered-manual-editor");
});
test("AI review: citations, reject without mutation, tracked accept preserves human review and undo", async ({
  page,
}) => {
  await activate(page, true);
  await page.getByRole("link", { name: "Writing skill", exact: true }).click();
  await page.getByText("Reference folder & sharing", { exact: true }).click();
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await open(page);
  const instruction = page.getByRole("textbox", { name: "AI instruction" });
  await instruction.fill(
    "Clarify the last ordinary paragraph using the reference release guidance.",
  );
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Proposed changes" }),
  ).toBeVisible();
  await expect(page.getByText("A.md · Release approval")).toBeVisible();
  await expect(page.getByText("B.txt · Text")).toBeVisible();
  await expect(page.getByText(/3 \/ 3 blocks covered/)).toBeVisible();
  await page
    .getByRole("button", { name: "Accept", exact: true })
    .scrollIntoViewIfNeeded();
  await shot(page, "07-review-proposal");
  await page.getByRole("button", { name: "Reject All", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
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
  expect(accepted.result.paragraphs.join("\n")).toContain(
    "Review the released value",
  );
  await page
    .getByRole("button", { name: "Undo DocPilot edit", exact: true })
    .click();
  await page.getByRole("button", { name: "Save Working Checkpoint" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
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
  await body.click();
  await page.keyboard.press("Control+End");
  await page
    .getByRole("button", { name: "Suggest continuation", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toBeVisible();
  await shot(page, "09-autocomplete");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Suggest continuation", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await expect(body).toContainText("Continue carefully.");
  await page
    .getByRole("button", { name: "Suggest continuation", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "Active AI provider" })
    .selectOption("codex");
  await expect(
    page.getByRole("status", { name: "Continuation suggestion" }),
  ).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Clarify the last paragraph.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Proposed changes" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Request cancelled. Late results will be ignored."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Accept", exact: true }),
  ).toHaveCount(0);
});
test("multiple cards: per-card acceptance retains safe remaining targets, Accept All, list/table/heading previews", async ({
  page,
}) => {
  await activate(page, true);
  await open(page);
  await page
    .getByRole("checkbox", { name: "Track AI Changes", exact: true })
    .uncheck();
  const instruction = page.getByRole("textbox", { name: "AI instruction" });
  await instruction.fill("Clarify all ordinary paragraphs.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".proposal")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Accept", exact: true })
    .first()
    .click();
  await expect(page.locator(".proposal")).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Accept All", exact: true }).click();
  await expect(page.locator(".proposal")).toHaveCount(0);
  await instruction.fill("Make the last paragraph a bullet list.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".proposal .after ul li")).toContainText(
    "Review the released value",
  );
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await instruction.fill("Make the last paragraph a simple table.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".proposal table")).toContainText("Quality lead");
  await shot(page, "13-table-preview");
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await page
    .getByLabel("Action mode", { exact: true })
    .selectOption("formatting");
  await instruction.fill("Format the final paragraph as a heading.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".proposal .after")).toContainText(
    "Paragraph style: Heading1",
  );
  await shot(page, "14-heading-preview");
  await page.getByRole("button", { name: "Reject All", exact: true }).click();
  const saved = await save(page, "multiple-accepted");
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
  await page.getByRole("button", { name: "Save Working Checkpoint" }).click();
  await expect(
    page.getByRole("status", { name: "Document status" }),
  ).toContainText("Working checkpoint saved.");
  await body.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" FINAL UNSAVED 7319");
  const saved = await save(page, "final-unsaved");
  expect(saved.result.paragraphs.join("\n")).toContain("FINAL UNSAVED 7319");
  await page.reload();
  await page.getByRole("button", { name: "Resume Draft" }).click();
  await expect(body).toContainText("CHECKPOINT MARKER 617");
  await expect(body).not.toContainText("FINAL UNSAVED 7319");
});
test("research and questions: A+B cited answers, response copy, provider consent and skill-switch invalidation", async ({
  page,
}) => {
  await activate(page, true);
  await page.getByRole("link", { name: "Writing skill", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Writing skill", exact: true }),
  ).toBeVisible();
  await page.getByText("Reference folder & sharing", { exact: true }).click();
  await page
    .getByRole("button", { name: "Select Reference Directory" })
    .click();
  await page.getByRole("checkbox", { name: /I allow Claude Code/ }).check();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await open(page);
  await page
    .getByRole("combobox", { name: "Action mode", exact: true })
    .selectOption("research");
  await page
    .getByRole("textbox", { name: "AI instruction" })
    .fill("Research release approval and urgent exceptions.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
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
  await page.getByRole("button", { name: "Change instruction" }).click();
  await page
    .getByRole("combobox", { name: "Action mode", exact: true })
    .selectOption("chat");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".answer")).toBeVisible();
  await page
    .getByRole("combobox", { name: "Active AI provider" })
    .selectOption("codex");
  await expect(page.locator(".answer")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Run", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText("Reference sharing is not approved for this provider."),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Active AI provider" })
    .selectOption("claude");
  await page
    .getByRole("combobox", { name: "Action mode", exact: true })
    .selectOption("edit");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".proposal")).toBeVisible();
  await page.getByRole("link", { name: "Writing skill", exact: true }).click();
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
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "AI Copilot & Review" }),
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
    await page.getByRole("button", { name: "Continue to preferences" }).click();
    await page.getByRole("button", { name: "Write Manually" }).click();
    await page
      .getByRole("button", { name: "Approve & Activate Skill" })
      .click();
    await open(page);
    await shot(page, `11-editor-${size.width}`);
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
      page.getByRole("heading", { name: "AI Copilot & Review" }),
    ).toBeInViewport();
    await page
      .getByRole("link", { name: "Writing skill", exact: true })
      .click();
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

test("human typing elsewhere clears displayed cards and cancels pending previews", async ({page}) => {
  await activate(page, true);
  await open(page);
  const body = page.getByRole("textbox", {name: "SuperDoc body (v2)", exact: true});
  const instruction = page.getByRole("textbox", {name: "AI instruction"});
  await instruction.fill("Clarify the last paragraph.");
  await page.getByRole("button", {name: "Run", exact: true}).click();
  await expect(page.locator(".proposal")).toHaveCount(1);
  await body.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("UNRELATED HUMAN EDIT ");
  await expect(page.locator(".proposal")).toHaveCount(0);
  const frozen = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({time: frozen});
  await page.clock.pauseAt(frozen);
  await page.getByRole("button", {name: "Run", exact: true}).click({force: true});
  await expect(page.getByRole("button", {name: "Cancel", exact: true})).toBeVisible();
  await body.click({force: true});
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("SECOND HUMAN EDIT ");
  await page.clock.runFor(1000);
  await expect(page.locator(".proposal")).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Run", exact: true})).toBeEnabled();
  await page.clock.resume();
  await page.getByLabel("Action mode", {exact: true}).selectOption("chat");
  await page.getByRole("button", {name: "Run", exact: true}).click();
  await page.clock.runFor(1000);
  await expect(page.locator(".answer")).toBeVisible();
  await body.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("ANSWER CONTEXT EDIT ");
  await expect(page.locator(".answer")).toHaveCount(0);
  await shot(page, "human-update-cleared-proposals");
});

test("native serialized ready checkpoint is visibly resumable after process restart and WebView reload", async ({page}) => {
  const path = `${appEvidence}/native-ready-checkpoint.json`;
  const opened = JSON.parse(await readFile(path, "utf8"));
  expect(opened.session.recoveryState.state).toBe("ready");
  expect(opened.session.publishState.state).toBe("draft");
  await page.addInitScript((nativeDocument) => {
    Object.assign(window, {isTauri: true, __TAURI_INTERNALS__: {invoke: async (command: string) => {
      switch (command) {
        case "get_skill_state": return {active: null, canRollback: false};
        case "inspect_providers": return [];
        case "get_diagnostics": return {referenceRoot: null};
        case "list_sessions": return [nativeDocument.session];
        case "resume_document": return nativeDocument;
        default: throw new Error(`Unexpected native test command ${command}`);
      }
    }}});
  }, opened);
  await page.goto("/?mode=qualification");
  await page.getByRole("button", {name: "Open a document without AI"}).click();
  const saved = page.getByRole("region", {name: "Saved drafts"});
  await expect(saved.getByRole("button", {name: "Resume Draft"})).toBeVisible();
  await expect(page.getByRole("region", {name: "Draft recovery"})).toHaveCount(0);
  await shot(page, "native-ready-checkpoint-resume");
  await saved.getByRole("button", {name: "Resume Draft"}).click();
  await expect(page.getByRole("textbox", {name: "SuperDoc body (v2)", exact: true})).toBeVisible();
  await page.reload();
  await expect(saved.getByRole("button", {name: "Resume Draft"})).toBeVisible();
  await saved.getByRole("button", {name: "Resume Draft"}).click();
  await expect(page.getByRole("textbox", {name: "SuperDoc body (v2)", exact: true})).toBeVisible();
});


test("reference consent CTA reveals sharing and Clear folder releases the provider gate", async ({page}) => {
  await activate(page, true);
  await page.getByRole("link", {name:"Writing skill", exact:true}).click();
  await page.getByText("Reference folder & sharing", {exact:true}).click();
  await page.getByRole("button", {name:"Select Reference Directory"}).click();
  await expect(page.getByRole("checkbox", {name:/I allow Claude Code/})).toBeVisible();
  await page.getByRole("checkbox", {name:/I allow Claude Code/}).check();
  await page.getByRole("link", {name:"Documents", exact:true}).click();
  await open(page);
  await page.getByRole("combobox", {name:"Active AI provider"}).selectOption("codex");
  const run = page.getByRole("button", {name:"Run", exact:true});
  await expect(run).toBeDisabled();
  await page.getByRole("button", {name:"Review sharing in Writing skill"}).click();
  await expect(page.locator("details.reference-settings")).toHaveAttribute("open", "");
  await expect(page.getByRole("checkbox", {name:/I allow OpenAI Codex/})).toBeVisible();
  await shot(page, "reference-sharing-auto-open");
  await page.getByRole("button", {name:"Clear folder", exact:true}).click();
  await expect(page.getByRole("checkbox", {name:/I allow/})).toHaveCount(0);
  await page.getByRole("link", {name:"Documents", exact:true}).click();
  await expect(page.getByText("Reference sharing is not approved for this provider.")).toHaveCount(0);
});

test("switching resumed drafts retains prior sessions and damaged drafts direct users to Open .docx", async ({page}) => {
  const opened = JSON.parse(await readFile(`${appEvidence}/native-ready-checkpoint.json`, "utf8"));
  await page.addInitScript((nativeDocument) => {
    const sessions = [
      {...nativeDocument.session, id:"draft-a", originalPath:"/original/A.docx"},
      {...nativeDocument.session, id:"draft-b", originalPath:"/original/B.docx"},
      {...nativeDocument.session, id:"damaged", originalPath:"/original/Damaged.docx", recoveryState:{state:"needs_recovery", reason:"Working copy is missing"}},
      {...nativeDocument.session, id:"conflict", originalPath:"/original/Conflict.docx", publishState:{state:"conflict", destination:"/existing.docx"}},
      {...nativeDocument.session, id:"pending", originalPath:"/original/Pending.docx", publishState:{state:"pending", destination:"/pending.docx", hash:"hash"}},
    ];
    Object.assign(window, {isTauri:true, __TAURI_INTERNALS__:{invoke:async (command:string, args?:{sessionId:string}) => {
      switch(command) {
        case "get_skill_state": return {active:null, canRollback:false};
        case "inspect_providers": return [];
        case "get_diagnostics": return {referenceRoot:null};
        case "list_sessions": return sessions;
        case "resume_document": return {...nativeDocument, session:sessions.find(s => s.id === args?.sessionId)};
        default: throw new Error(`Unexpected native test command ${command}`);
      }
    }}});
  }, opened);
  await page.goto("/");
  await page.getByRole("button", {name:"Open a document without AI"}).click();
  const saved = page.getByRole("region", {name:"Saved drafts"});
  const warnings = page.getByRole("region", {name:"Draft recovery"});
  const damaged = warnings.locator(".recovery-row").filter({hasText:"Damaged.docx"});
  await expect(damaged.getByRole("button", {name:"Resume Draft"})).toHaveCount(0);
  await expect(damaged).toContainText("Use Open .docx to reopen the untouched original.");
  for (const name of ["Conflict.docx", "Pending.docx"]) {
    await expect(warnings.locator(".recovery-row").filter({hasText:name}).getByRole("button", {name:"Resume Draft"})).toBeEnabled();
  }
  await shot(page, "draft-recovery-guidance");
  await saved.locator(".recovery-row").filter({hasText:"A.docx"}).getByRole("button", {name:"Resume Draft"}).click();
  await expect(page.getByRole("textbox", {name:"SuperDoc body (v2)", exact:true})).toBeVisible();
  await saved.locator(".recovery-row").filter({hasText:"B.docx"}).getByRole("button", {name:"Resume Draft"}).click();
  await expect(saved.locator(".recovery-row").filter({hasText:"A.docx"}).getByRole("button", {name:"Resume Draft"})).toBeVisible();
  await shot(page, "resumed-drafts-retained");
});
