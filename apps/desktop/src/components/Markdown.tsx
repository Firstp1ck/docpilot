import { memo, useId, useState, type ReactNode, type Ref, type TextareaHTMLAttributes } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { usePreferences } from "../preferences";

const gfmRemarkPlugins = [remarkGfm, remarkBreaks];
const basicRemarkPlugins = [remarkBreaks];
// GFM adds tables, strikethrough, autolink literals, task lists and footnotes; skip its
// extra parser passes when the text contains none of those tokens.
// Case-insensitive because GFM autolink literals such as `Https://` and `WWW.` are.
const gfmSyntaxPattern = /[|~]|https?:\/\/|www\.|@|\[[ xX]\]|\[\^/i;
// Single-line plain text without Markdown/GFM/HTML metacharacters always parses to <p>{text}</p>;
// bypassing unified/remark avoids constructing a fresh processor for plain user prompts.
const markdownMetaPattern =
  /^\s|\s$|^(?:[-+>]|\d+[.)])|[*_`~[\]#\\|<&!:@\r\n\t]|www\./i;
const MAX_MARKDOWN_CACHE_ENTRIES = 256;
// ReactMarkdown is a pure synchronous function returning an immutable ReactElement tree;
// caching parsed trees avoids re-running unified/remark/rehype on chat resume or re-mount.
const renderedMarkdownCache = new Map<string, ReactNode>();

function renderCachedMarkdown(text: string): ReactNode {
  if (text.length > 0 && !markdownMetaPattern.test(text)) {
    return <p>{text}</p>;
  }
  const cached = renderedMarkdownCache.get(text);
  if (cached !== undefined) {
    renderedMarkdownCache.delete(text);
    renderedMarkdownCache.set(text, cached);
    return cached;
  }
  const tree = ReactMarkdown({
    remarkPlugins: gfmSyntaxPattern.test(text)
      ? gfmRemarkPlugins
      : basicRemarkPlugins,
    components,
    skipHtml: true,
    children: text,
  });
  renderedMarkdownCache.set(text, tree);
  if (renderedMarkdownCache.size > MAX_MARKDOWN_CACHE_ENTRIES) {
    renderedMarkdownCache.delete(renderedMarkdownCache.keys().next().value!);
  }
  return tree;
}

// The app runs in a single webview without an external-link opener, so a
// followed link would replace DocPilot itself. Links show their target on
// hover instead of navigating.
const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href}
      rel="noreferrer noopener"
      onClick={(event) => event.preventDefault()}
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="markdown-table-scroll">
      <table>{children}</table>
    </div>
  ),
};

/**
 * Renders model or user Markdown (GitHub-flavored, single newlines kept as
 * line breaks). Raw HTML is ignored, so untrusted model output cannot inject
 * markup into the app.
 */
export const Markdown = memo(function Markdown({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={`markdown-body ${className}`.trim()}>
      {renderCachedMarkdown(text)}
    </div>
  );
});

type TextareaProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "value" | "onChange"
>;

/**
 * A Markdown textarea with a Write/Preview toggle. The textarea stays mounted
 * while previewing so its ref, focus handling and keyboard shortcuts keep
 * working when the user switches back.
 */
export function MarkdownInput({
  value,
  onChange,
  textareaRef,
  className = "",
  ...textarea
}: TextareaProps & {
  value: string;
  onChange: (value: string) => void;
  textareaRef?: Ref<HTMLTextAreaElement>;
}) {
  const { t } = usePreferences();
  const [preview, setPreview] = useState(false);
  const previewId = useId();
  return (
    <div className={`markdown-input ${className}`.trim()}>
      <div
        className="markdown-input-tabs"
        role="group"
        aria-label={t("editor.markdownMode")}
      >
        <button
          type="button"
          className={preview ? "" : "selected"}
          aria-pressed={!preview}
          onClick={() => setPreview(false)}
        >
          {t("editor.markdownWrite")}
        </button>
        <button
          type="button"
          className={preview ? "selected" : ""}
          aria-pressed={preview}
          aria-controls={previewId}
          onClick={() => setPreview(true)}
        >
          {t("editor.markdownPreview")}
        </button>
      </div>
      <textarea
        {...textarea}
        ref={textareaRef}
        value={value}
        hidden={preview}
        onChange={(event) => onChange(event.target.value)}
      />
      {preview && (
        <div
          id={previewId}
          className="markdown-input-preview"
          aria-label={t("editor.markdownPreview")}
          tabIndex={0}
          onDoubleClick={() => setPreview(false)}
        >
          {value.trim() ? (
            <Markdown text={value} />
          ) : (
            <p className="markdown-input-empty">
              {t("editor.markdownNothing")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
