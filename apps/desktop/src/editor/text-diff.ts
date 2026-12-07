export interface TextSegment { text: string; changed: boolean }

type DiffOp = { kind: "same" | "removed" | "added"; text: string };

/** Word-level edit script between two strings, with bounded memory. */
function diffOps(before: string, after: string): DiffOp[] {
  const tokenize = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
  const a = tokenize(before), b = tokenize(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ops: DiffOp[] = [];
  const push = (kind: DiffOp["kind"], text: string) => {
    if (!text) return;
    const last = ops.at(-1);
    if (last?.kind === kind) last.text += text;
    else ops.push({ kind, text });
  };
  push("same", a.slice(0, start).join(""));
  const height = endA - start + 1, width = endB - start + 1;
  // Large replacements keep shared edges without allocating a quadratic diff table.
  if (height * width > 250_000) {
    push("removed", a.slice(start, endA).join(""));
    push("added", b.slice(start, endB).join(""));
  } else {
    const lengths = new Uint32Array(height * width);
    for (let i = height - 2; i >= 0; i--) {
      for (let j = width - 2; j >= 0; j--) {
        lengths[i * width + j] = a[start + i] === b[start + j]
          ? 1 + lengths[(i + 1) * width + j + 1]
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < height - 1 || j < width - 1) {
      if (i < height - 1 && j < width - 1 && a[start + i] === b[start + j]) {
        push("same", a[start + i]); i++; j++;
      } else if (i < height - 1 && (j === width - 1 || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
        push("removed", a[start + i++]);
      } else push("added", b[start + j++]);
    }
  }
  push("same", a.slice(endA).join(""));
  return ops;
}

/** Word-level changes with bounded memory, preserving both original strings exactly. */
export function textDiff(before: string, after: string): { before: TextSegment[]; after: TextSegment[] } {
  const result = { before: [] as TextSegment[], after: [] as TextSegment[] };
  const append = (segments: TextSegment[], text: string, changed: boolean) => {
    const last = segments.at(-1);
    if (last?.changed === changed) last.text += text;
    else segments.push({ text, changed });
  };
  for (const op of diffOps(before, after)) {
    if (op.kind !== "added") append(result.before, op.text, op.kind === "removed");
    if (op.kind !== "removed") append(result.after, op.text, op.kind === "added");
  }
  return result;
}

/**
 * Where `after` differs from `before`, in UTF-16 offsets of `after`: the ranges
 * of added text, and the points where removed text used to be.
 */
export function changedRanges(before: string, after: string): {
  added: { start: number; end: number }[];
  removed: { offset: number; text: string }[];
} {
  const added: { start: number; end: number }[] = [];
  const removed: { offset: number; text: string }[] = [];
  let offset = 0;
  for (const op of diffOps(before, after)) {
    if (op.kind === "removed") removed.push({ offset, text: op.text });
    else {
      if (op.kind === "added") added.push({ start: offset, end: offset + op.text.length });
      offset += op.text.length;
    }
  }
  return { added, removed };
}
