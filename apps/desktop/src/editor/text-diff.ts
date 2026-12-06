export interface TextSegment { text: string; changed: boolean }

/** Word-level changes with bounded memory, preserving both original strings exactly. */
export function textDiff(before: string, after: string): { before: TextSegment[]; after: TextSegment[] } {
  const tokenize = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
  const a = tokenize(before), b = tokenize(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const result = { before: [] as TextSegment[], after: [] as TextSegment[] };
  const append = (segments: TextSegment[], text: string, changed: boolean) => {
    if (!text) return;
    const last = segments.at(-1);
    if (last?.changed === changed) last.text += text;
    else segments.push({ text, changed });
  };
  const common = (text: string) => { append(result.before, text, false); append(result.after, text, false); };
  common(a.slice(0, start).join(""));
  const height = endA - start + 1, width = endB - start + 1;
  // Large replacements keep shared edges without allocating a quadratic diff table.
  if (height * width > 250_000) {
    append(result.before, a.slice(start, endA).join(""), true);
    append(result.after, b.slice(start, endB).join(""), true);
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
        common(a[start + i]); i++; j++;
      } else if (i < height - 1 && (j === width - 1 || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
        append(result.before, a[start + i++], true);
      } else append(result.after, b[start + j++], true);
    }
  }
  common(a.slice(endA).join(""));
  return result;
}
