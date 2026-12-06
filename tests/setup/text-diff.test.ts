import { expect, it } from "vitest";
import { textDiff } from "../../apps/desktop/src/editor/text-diff";

const changed = (segments: ReturnType<typeof textDiff>["before"]) => segments.filter(s => s.changed).map(s => s.text).join("");
it("highlights only added German text in a continuation", () => {
  const diff = textDiff("Die Prüfung ist abgeschlossen.", "Die Prüfung ist abgeschlossen. Die Werte stimmen überein.");
  expect(changed(diff.before)).toBe("");
  expect(changed(diff.after)).toBe(" Die Werte stimmen überein.");
});
it("marks separate removals and additions while leaving shared words untouched", () => {
  const diff = textDiff("Die alte Probe ist kalt.", "Die neue Probe ist warm.");
  expect(diff.before.filter(s => s.changed).map(s => s.text)).toEqual(["alte", "kalt"]);
  expect(diff.after.filter(s => s.changed).map(s => s.text)).toEqual(["neue", "warm"]);
});
it.each([
  ["Unverändert", "Unverändert"], ["Entfernen", ""], ["", "Hinzufügen"],
  ["ä\n\t🙂 e\u0301", "ö\n\t🙂 e\u0301!"],
  ["Start " + "vorher ".repeat(1000) + "Ende", "Start " + "nachher ".repeat(1000) + "Ende"],
])("preserves both strings exactly, including empty and large replacements", (before, after) => {
  const diff = textDiff(before, after);
  expect(diff.before.map(s => s.text).join("")).toBe(before);
  expect(diff.after.map(s => s.text).join("")).toBe(after);
  if (before === after) expect(changed(diff.before) + changed(diff.after)).toBe("");
  if (!after) expect(changed(diff.before)).toBe(before);
  if (!before) expect(changed(diff.after)).toBe(after);
});
