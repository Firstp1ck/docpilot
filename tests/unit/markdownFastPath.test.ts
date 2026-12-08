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
  "See WWW.EXAMPLE.COM for details",
  "Https://example.com is the link",
  "HTTPS://Example.com/path",
  ...["#", "\\", "!", "_", "*", "`", "~", "[", "]", "|", "<", "&", ":", "@"].map(
    (meta) => `Plain words ${meta} around one metacharacter`,
  ),
  " leading space",
  "trailing double space  ",
  "3) numbered with paren",
  "+ plus bullet",
];

// Seeded so a failure reproduces; the alphabet mixes plain words with every token the fast
// path or the GFM switch keys on.
function seededInputs(count: number) {
  const parts = [
    "word", "Word", " ", " ", "  ", "\n", "1.", "2)", "-", "+", ">", "#", "*", "_", "`", "~",
    "[", "]", "[x]", "|", "<b>", "&amp;", "!", ":", "@", "\\", "http://a.de", "HTTPS://B.DE",
    "www.c.de", "WWW.D.DE", "x@y.de", "[^1]", "ä", "(", ")", ".",
  ];
  let state = 0x2f6b9d3;
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state;
  };
  return Array.from({ length: count }, () => {
    const length = 1 + (next() % 8);
    return Array.from({ length }, () => parts[next() % parts.length]).join("");
  });
}

describe("Markdown rendering parity", () => {
  it("matches ReactMarkdown + remark-gfm + remark-breaks output across plain and formatted text", () => {
    for (const text of [...sampleInputs, ...seededInputs(1500)]) {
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
