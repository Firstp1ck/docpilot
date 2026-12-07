import { describe, expect, it } from "vitest";
import { formatCitedMessage } from "../../apps/desktop/src/components/AnswerCitations";
import type { AssistantCitation, DocumentCitation } from "../../apps/desktop/src/lib/assistantTextSelection";

function citation(text: string, comment?: string): AssistantCitation {
  return { id: text, sourceId: "turn", text, start: 0, end: text.length, prefix: "", suffix: "", comment };
}

describe("formatCitedMessage", () => {
  it("quotes each citation line by line, keeps its comment, then appends the question", () => {
    expect(
      formatCitedMessage(
        [citation("First line\nSecond line", "  Why both?  "), citation("Plain quote")],
        "  What changes?  ",
        "From the document:",
      ),
    ).toBe("> First line\n> Second line\n\nWhy both?\n\n> Plain quote\n\nWhat changes?");
  });

  it("sends citations alone when no question was typed", () => {
    expect(formatCitedMessage([citation("Only this", "   ")], "   ", "From the document:")).toBe("> Only this");
  });

  it("labels document quotes so the model can tell them from its own answers", () => {
    const fromDocument: DocumentCitation = {
      id: "doc",
      text: "Titrate to the endpoint.",
      comment: "Is this precise enough?",
      documentTarget: {
        kind: "selection",
        start: { kind: "text", blockId: "b1", offset: 0 },
        end: { kind: "text", blockId: "b1", offset: 24 },
      },
      scrollTarget: { kind: "text", segments: [{ blockId: "b1", range: { start: 0, end: 24 } }] },
      prefix: "",
      suffix: "",
    };
    expect(
      formatCitedMessage([fromDocument, citation("Earlier answer")], "", "Aus dem Dokument:"),
    ).toBe(
      "Aus dem Dokument:\n> Titrate to the endpoint.\n\nIs this precise enough?\n\n> Earlier answer",
    );
  });

  it("returns an empty message when nothing was cited or typed", () => {
    expect(formatCitedMessage([], " \n ", "From the document:")).toBe("");
  });
});
