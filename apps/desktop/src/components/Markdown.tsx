import { useId, useState, type Ref, type TextareaHTMLAttributes } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { usePreferences } from "../preferences";

const remarkPlugins = [remarkGfm, remarkBreaks];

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
export function Markdown({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  return (
    <div className={`markdown-body ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        components={components}
        skipHtml
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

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
