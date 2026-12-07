import { describe, expect, it } from "vitest";
import { formatCitedMessage } from "../../apps/desktop/src/components/AnswerCitations";
import type { AssistantCitation } from "../../apps/desktop/src/lib/assistantTextSelection";

function citation(text: string, comment?: string): AssistantCitation {
  return { id: text, sourceId: "turn", text, start: 0, end: text.length, prefix: "", suffix: "", comment };
}

describe("formatCitedMessage", () => {
  it("quotes each citation line by line, keeps its comment, then appends the question", () => {
    expect(
      formatCitedMessage(
        [citation("First line\nSecond line", "  Why both?  "), citation("Plain quote")],
        "  What changes?  ",
      ),
    ).toBe("> First line\n> Second line\n\nWhy both?\n\n> Plain quote\n\nWhat changes?");
  });

  it("sends citations alone when no question was typed", () => {
    expect(formatCitedMessage([citation("Only this", "   ")], "   ")).toBe("> Only this");
  });

  it("returns an empty message when nothing was cited or typed", () => {
    expect(formatCitedMessage([], " \n ")).toBe("");
  });
});
