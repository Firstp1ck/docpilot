import type { BrowserDocumentApi } from "superdoc/ui";

type Projection = Awaited<ReturnType<BrowserDocumentApi["projectMarkdown"]>>;
export interface DocumentContext {
  revision: string;
  stories: {
    kind: "body" | "header" | "footer" | "footnote" | "endnote";
    id?: string;
    content: string;
  }[];
  comments: { id: string; text: string }[];
}

const contexts = new WeakMap<BrowserDocumentApi, DocumentContext>();
const inFlight = new WeakMap<
  BrowserDocumentApi,
  { revision: string; promise: Promise<DocumentContext> }
>();

async function allItems<T>(
  read: (offset: number) =>
    | PromiseLike<{ total: number; items: T[] }>
    | { total: number; items: T[] },
): Promise<T[]> {
  const items: T[] = [];
  let total: number | undefined;
  do {
    const page = await read(items.length);
    total ??= page.total;
    if (page.total !== total || (!page.items.length && items.length < total))
      throw new Error("Could not read the complete document context. Try again.");
    items.push(...page.items);
  } while (items.length < total);
  return items;
}

function story(
  kind: DocumentContext["stories"][number]["kind"],
  projection: Projection,
  id?: string,
): DocumentContext["stories"][number] {
  if (
    projection.status === "failed" ||
    projection.diagnostics.some((d) =>
      [
        "projection-source-coverage-incomplete",
        "projection-limit-exceeded",
        "projection-revision-changed",
        "projection-malformed-source",
      ].includes(d.code),
    )
  )
    throw new Error("Could not read the complete document context. Try again.");
  // Diagnostics only gate completeness above. Lossy-formatting warnings carry offsets and block
  // IDs the model cannot use, and on a real 4-page SOP they made up 58% of the prompt.
  return { kind, id, content: projection.content };
}

/** Read all live text, independently of which paragraphs an AI action may edit. */
export async function captureDocumentContext(
  doc: BrowserDocumentApi,
): Promise<DocumentContext> {
  const before = await doc.blocks.list({ limit: 1 });
  const cached = contexts.get(doc);
  if (cached?.revision === before.revision) return cached;

  const active = inFlight.get(doc);
  if (active?.revision === before.revision) return active.promise;

  const promise = (async () => {
    const [body, parts, notes, comments] = await Promise.all([
      doc.projectMarkdown({ reviewMode: "redline", includeTextboxes: true }),
      allItems((offset) => doc.headerFooters.parts.list({ offset, limit: 100 })),
      allItems((offset) => doc.footnotes.list({ offset, limit: 100 })),
      allItems((offset) =>
        doc.comments.list({ offset, limit: 100, includeResolved: true }),
      ),
    ]);
    const [partStories, noteStories] = await Promise.all([
      Promise.all(
        parts.map(async (part) =>
          story(
            part.kind,
            await doc.projectMarkdown({
              in: { kind: "story", storyType: "headerFooterPart", refId: part.refId },
              reviewMode: "redline",
            }),
            part.refId,
          ),
        ),
      ),
      Promise.all(
        notes.map(async (note) =>
          story(
            note.type,
            await doc.projectMarkdown({
              in: { kind: "story", storyType: note.type, noteId: note.noteId },
              reviewMode: "redline",
            }),
            note.noteId,
          ),
        ),
      ),
    ]);
    const stories = [story("body", body), ...partStories, ...noteStories];
    const after = await doc.blocks.list({ limit: 1 });
    if (
      before.revision !== after.revision ||
      body.evaluatedRevision !== before.revision
    )
      throw new Error("The document changed while capturing AI context. Try again.");

    const context: DocumentContext = {
      revision: before.revision,
      stories,
      comments: comments.map(({ id, text }) => ({ id, text: text ?? "" })),
    };
    contexts.set(doc, context);
    return context;
  })();

  inFlight.set(doc, { revision: before.revision, promise });
  try {
    return await promise;
  } finally {
    if (inFlight.get(doc)?.promise === promise) {
      inFlight.delete(doc);
    }
  }
}
