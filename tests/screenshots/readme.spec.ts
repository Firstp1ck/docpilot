// Captures the README screenshots from the browser demo. The document is
// digital.gov's public-domain plain language guide, and the AI answers below
// replace the demo's placeholder responses so the pictures show realistic use.
// No provider is called.
import { test, expect, type Page } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const out = resolve(root, "images");
const version = JSON.parse(await readFile(resolve(root, "package.json"), "utf8")).version as string;
const documentName = "organize-the-information.docx";

const edits = [
  {
    paragraph: "People read government websites",
    instruction: "Make this shorter and lead with what the reader should do.",
    rewrite:
      "Organize your writing so readers find answers fast. Most people come to learn how to do something or what happens if they don’t.",
  },
  {
    paragraph: "For lengthy and complex documents",
    instruction: "Tighten this paragraph.",
    rewrite:
      "For long documents, add a table of contents or links to each subhead so readers can jump straight to what they need.",
  },
];

const question = "Which parts of this guide are hard to scan for a first-time reader?";
const answers = [
  [
    "## Hard to scan",
    "",
    "- **Make it easy to follow** mixes rules and explanation in two long paragraphs. Lead with the two rules and move the explanation below them.",
    "- **Process order** introduces the grant table without saying what to look for. Add one sentence that points readers to the order of the subparts.",
    "- **General first. Exceptions, conditions, and specialized information later.** is too long for a heading. Readers skim headings, so a short one is easier to find.",
    "",
    "The question list under **Guide them through the information** already works well. I would keep it as it is.",
  ].join("\n"),
  "Try **Put general information first**. It names the action, fits on one line and matches the verb-first style of *Make it easy to follow*.",
];

async function shot(page: Page, name: string) {
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: resolve(out, `${name}_v${version}.png`), animations: "disabled" });
}

async function dismissNotices(page: Page) {
  for (const close of await page.getByRole("button", { name: "Dismiss notification" }).all())
    if (await close.isVisible()) await close.click();
  // Workspace notices have no close button and stay until the next task starts.
  await page.locator(".workspace-notice").evaluateAll((notices) =>
    notices.forEach((notice) => ((notice as HTMLElement).style.display = "none")),
  );
}

test.beforeEach(async ({ page }) => {
  await page.route("https://ingest.superdoc.dev/v1/collect", (route) => route.fulfill({ status: 204 }));
  const bytes = await readFile(resolve(import.meta.dirname, documentName));
  // The demo opens its built-in sample; serve the showcase document instead.
  // Only the file fetch: Vite's `?url` module import must still load.
  await page.route((url) => url.pathname.endsWith("/human-review.docx") && !url.search, (route) =>
    route.fulfill({ body: bytes, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
  );
});

test("README screenshots", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your writing and formatting skill" })).toBeVisible();
  await page.getByRole("button", { name: "Check connections", exact: true }).click();
  await expect(page.getByRole("article", { name: "Claude Code", exact: true })).toContainText("ready");
  await shot(page, "Setup");

  await page.getByRole("button", { name: "Continue to references" }).click();
  await page.getByRole("button", { name: "Write Manually" }).click();
  await page.getByRole("button", { name: "Approve & Activate Skill" }).click();
  await expect(page.getByRole("heading", { name: "A clear page for your next document" })).toBeVisible();

  await page.evaluate(
    ({ documentName, answers }) => {
      const path = "/src/api/index.ts";
      return import(path).then(({ api }) => {
        const call = api.call.bind(api);
        const state = window as unknown as { rewrite?: string; chats: number };
        state.chats = 0;
        api.call = async (command: string, ...args: { request: { action: string } }[]) => {
          let result = await call(command, ...args);
          // Every command that returns a session must show the showcase name, or
          // the title bar falls back to the demo fixture after the first save.
          const rename = (session: { originalPath?: string }) =>
            session?.originalPath ? { ...session, originalPath: `/demo/${documentName}` } : session;
          if (result?.session) result = { ...result, session: rename(result.session) };
          else if (result?.originalPath) result = rename(result);
          if (command !== "request_proposal") return result;
          const action = args[0].request.action;
          if (["edit", "formatting"].includes(action) && state.rewrite)
            return {
              ...result,
              output: {
                ...result.output,
                sources: [],
                ops: result.output.ops.map((op: { op: string }) =>
                  op.op === "replaceText" ? { ...op, text: state.rewrite } : op,
                ),
              },
            };
          if (["chat", "research"].includes(action))
            return { ...result, output: { ...result.output, sources: [], text: answers[Math.min(state.chats++, answers.length - 1)] } };
          return result;
        };
      });
    },
    { documentName, answers },
  );

  await page.getByRole("button", { name: "Open .docx", exact: true }).first().click();
  const body = page.getByRole("textbox", { name: "SuperDoc body (v2)", exact: true });
  await expect(body.getByRole("document")).not.toBeEmpty({ timeout: 30000 });
  await expect(page.getByText("Organize the information").first()).toBeVisible();
  await dismissNotices(page);
  await shot(page, "Editor");

  for (const [index, edit] of edits.entries()) {
    await page.evaluate((rewrite) => Object.assign(window, { rewrite }), edit.rewrite);
    await page.locator(".ts-para", { hasText: edit.paragraph }).first().click();
    await page.keyboard.press("Control+k");
    const composer = page.getByRole("dialog", { name: "Inline AI composer" });
    await expect(composer).toBeVisible();
    await composer.getByRole("textbox", { name: "AI instruction" }).fill(edit.instruction);
    await page.getByRole("button", { name: "Preview changes", exact: true }).last().click();
    await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible();
    await dismissNotices(page);
    if (index === 0) await shot(page, "AI_Edit_Review");
    await page.getByRole("button", { name: /^Accept all/ }).click();
    await expect(page.getByRole("region", { name: "Proposed changes" })).toHaveCount(0);
  }

  const footer = page.getByRole("contentinfo", { name: "Document session" });
  await footer.getByRole("button", { name: /^Document session/ }).click();
  const history = page.getByRole("region", { name: "Document changes", exact: true });
  await expect(history.getByRole("article")).toHaveCount(2);
  await history.getByRole("article", { name: "Edit 1", exact: true }).locator(".session-history-row").click();
  await expect(history.locator(".session-history-bubble")).toBeVisible();
  await dismissNotices(page);
  await shot(page, "Change_History");
  await footer.getByRole("button", { name: /^Document session/ }).click();

  await page.getByRole("button", { name: "AI", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "Inline AI composer" });
  await composer.getByRole("button", { name: "Ask", exact: true }).first().click();
  await composer.getByRole("textbox", { name: "AI instruction" }).fill(question);
  await composer.locator(".popover-footer").getByRole("button", { name: "Ask", exact: true }).click();
  const chat = page.getByRole("dialog", { name: "AI response" });
  await expect(chat.locator(".answer-turn")).toHaveCount(1);
  const followUp = chat.getByRole("textbox", { name: "Follow-up question" });
  await followUp.fill("Suggest a shorter heading for the last section.");
  await followUp.press("Enter");
  await expect(chat.locator(".answer-turn")).toHaveCount(2);
  await expect(chat.locator(".chat-working")).toHaveCount(0);
  await dismissNotices(page);
  await shot(page, "AI_Chat");

  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await shot(page, "AI_Chat_Dark");
  await page.getByRole("button", { name: "Switch to light mode", exact: true }).click();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "AI provider", exact: true }).click();
  await dismissNotices(page);
  await shot(page, "Settings");
});
