import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../apps/desktop/src/components/Markdown";

const sampleInputs = [
  "Check the calibration value for batch release.",
  "Prüfe die ISO-17025 Toleranz (20,0 °C) für Probe 42.",
  "Two  spaces  and (parens) with 'quotes' and \"double quotes\".",
  "1. Ordered item",
  "- Bullet item",
  "> Blockquote",
  "Bold **text** and `inline code`",
  "Line one\nLine two",
  "Entity &amp; raw <b>html</b>",
  "Autolink https://example.com and www.example.com and test@example.com",
  "Strikethrough ~~old~~ and task\n- [x] done",
  "| Col A | Col B |\n| :--- | :--- |\n| 1 | 2 |",
];

describe("Markdown rendering parity", () => {
  it("matches ReactMarkdown + remark-gfm + remark-breaks output across plain and formatted text", () => {
    for (const text of sampleInputs) {
      const actual = renderToStaticMarkup(createElement(Markdown, { text }));
      const expected = renderToStaticMarkup(
        createElement(
          "div",
          { className: "markdown-body" },
          createElement(ReactMarkdown, {
            remarkPlugins: [remarkGfm, remarkBreaks],
            skipHtml: true,
            components: {
              a: ({ href, children }) =>
                createElement(
                  "a",
                  { href, title: href, rel: "noreferrer noopener" },
                  children,
                ),
              table: ({ children }) =>
                createElement(
                  "div",
                  { className: "markdown-table-scroll" },
                  createElement("table", null, children),
                ),
            },
            children: text,
          }),
        ),
      );
      expect(actual, `input: ${JSON.stringify(text)}`).toBe(expected);
    }
  });
});
