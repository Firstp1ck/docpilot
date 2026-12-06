import { expect, it } from "vitest";
import type { SuperDoc } from "superdoc";
import { AutocompleteController } from "../../apps/desktop/src/editor/AutocompleteController";

function fixture(failRollback = false) {
  let text = "BASE";
  let release!: () => void;
  let startRollback!: () => void;
  const rollbackStarted = new Promise<void>((resolve) => {
    startRollback = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const target = {
    kind: "selection",
    start: { kind: "text", blockId: "b", offset: 4 },
    end: { kind: "text", blockId: "b", offset: 4 },
  };
  const instance = {
    activeEditor: {
      doc: {
        selection: {
          current: async () => ({ empty: true, selectionTarget: target }),
        },
        blocks: { list: async () => ({ blocks: [{ text }], revision: "0" }) },
        projectMarkdown: async () => ({ content: text, evaluatedRevision: "0", status: "success", diagnostics: [] }),
        headerFooters: { parts: { list: async () => ({ total: 0, items: [] }) } },
        footnotes: { list: async () => ({ total: 0, items: [] }) },
        comments: { list: async () => ({ total: 0, items: [] }) },
        mutations: {
          beginTemporary: async () => {
            text += "GHOST";
            return {
              success: true,
              temporary: { id: "p" },
              revision: { before: "0", after: "1" },
            };
          },
          rollbackTemporary: async () => {
            startRollback();
            await gate;
            if (failRollback) throw new Error("rollback failed");
            text = "BASE";
            return { success: true, revision: { before: "1", after: "2" } };
          },
        },
      },
    },
    ui: {
      selection: {
        getSnapshot: () => ({ activeCommentIds: [], activeChangeIds: [] }),
        applyAndWait: async () => ({ ok: true }),
        getAnchorRect: () => undefined,
      },
      decorations: { highlight: () => ({ replace() {}, dispose() {} }) },
    },
  } as unknown as SuperDoc;
  const create = () =>
    new AutocompleteController(
      instance,
      "doc",
      "skill",
      async () => "GHOST",
      () => {},
    );
  return {
    create,
    instance,
    release,
    text: () => text,
    rollbackStarted,
  };
}

it("a replacement controller waits for the retiring controller's asynchronous preview rollback", async () => {
  const f = fixture();
  const old = f.create();
  await old.trigger();
  expect(f.text()).toBe("BASEGHOST");
  old.dispose();
  const replacement = f.create();
  let ready = false;
  const waiting = replacement.settled().then(() => {
    ready = true;
  });
  await f.rollbackStarted;
  expect(ready).toBe(false);
  f.release();
  await waiting;
  expect(f.text()).toBe("BASE");
  replacement.dispose();
  await replacement.settled();
});

it("a replacement controller preserves a failed preview cleanup barrier", async () => {
  const f = fixture(true);
  const old = f.create();
  await old.trigger();
  old.dispose();
  const replacement = f.create();
  f.release();
  await expect(replacement.settled()).rejects.toThrow("rollback failed");
});

it("cleanup stays awaitable after inference is disabled and no replacement controller exists", async () => {
  const f = fixture();
  const old = f.create();
  await old.trigger();
  old.dispose();
  let ready = false;
  const waiting = AutocompleteController.settledFor(f.instance).then(() => {
    ready = true;
  });
  await f.rollbackStarted;
  expect(ready).toBe(false);
  f.release();
  await waiting;
  expect(f.text()).toBe("BASE");
});
