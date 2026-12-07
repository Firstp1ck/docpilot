import type { ContextFile, Provider } from "../api";
import { providerNames } from "../api";
import { usePreferences } from "../preferences";
import { IconClose, IconFile, IconPlus } from "./icons";

/**
 * DOCX and PDF files attached as read-only AI context for the open document.
 * Shows one chip per file and a + button that opens the file picker; files can
 * also be dropped anywhere on the window.
 */
export function ContextFiles({
  files,
  provider,
  adding,
  disabled,
  compact = false,
  onAdd,
  onRemove,
}: {
  files: ContextFile[];
  provider: Provider;
  adding: boolean;
  disabled: boolean;
  /** Follow-up composer variant: no heading or sharing note. */
  compact?: boolean;
  onAdd: () => void;
  onRemove: (file: ContextFile) => void;
}) {
  const { t } = usePreferences();
  const meta = (file: ContextFile) =>
    file.kind === "pdf"
      ? t("contextFiles.pdfMeta", { pages: file.pages ?? 0 })
      : t("contextFiles.docxMeta");
  return (
    <div
      className={`context-files${compact ? " compact" : ""}`}
      role="group"
      aria-label={t("contextFiles.label")}
    >
      {!compact && (
        <div className="context-files-head">
          <span className="context-files-label">{t("contextFiles.label")}</span>
          <small>
            {files.length
              ? t("contextFiles.shared", { provider: providerNames[provider] })
              : t("contextFiles.hint")}
          </small>
        </div>
      )}
      <ul className="context-file-list">
        {files.map((file) => (
          <li
            key={file.id}
            className="context-file-chip"
            title={t("contextFiles.chipTitle", {
              name: file.name,
              chars: file.chars.toLocaleString(),
            })}
          >
            <IconFile size={13} />
            <span className="context-file-name">{file.name}</span>
            <span className="context-file-meta">{meta(file)}</span>
            <button
              type="button"
              className="context-file-remove"
              aria-label={t("contextFiles.remove", { name: file.name })}
              title={t("contextFiles.remove", { name: file.name })}
              disabled={disabled}
              onClick={() => onRemove(file)}
            >
              <IconClose size={11} />
            </button>
          </li>
        ))}
        <li>
          <button
            type="button"
            className="context-file-add"
            aria-label={t("contextFiles.add")}
            title={t("contextFiles.add")}
            aria-busy={adding || undefined}
            disabled={disabled || adding}
            onClick={onAdd}
          >
            <IconPlus size={13} />
            {files.length === 0 && !compact && <span>{t("contextFiles.addLabel")}</span>}
          </button>
        </li>
      </ul>
    </div>
  );
}

/** Full-window hint shown while files are dragged over an open document. */
export function FileDropOverlay({ supported, files }: { supported: number; files: number }) {
  const { t } = usePreferences();
  return (
    <div className="file-drop-overlay" aria-hidden="true">
      <div className="file-drop-card">
        <IconFile size={28} />
        <strong>{t("contextFiles.dropTitle")}</strong>
        <span>
          {supported === 0 && files > 0
            ? t("contextFiles.dropUnsupported")
            : t("contextFiles.dropHint")}
        </span>
      </div>
    </div>
  );
}
