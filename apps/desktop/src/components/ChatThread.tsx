// Conversation pieces for the AI answer view. The layout follows T3 Code's
// chat timeline: right-aligned user bubbles, plain assistant text with a quiet
// meta row, a live working row, and a composer card whose send button turns
// into Stop while a run is in flight.
import {
  memo,
  useEffect,
  useLayoutEffect,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { useAgentActivity } from "../lib/agentActivity";
import { usePreferences } from "../preferences";
import { IconArrowDown, IconEnter, IconSend, IconShift, IconStop } from "./icons";

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
function formatTime(locale: string, timestamp: number): string {
  let formatter = timeFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    timeFormatters.set(locale, formatter);
  }
  return formatter.format(timestamp);
}

/** Formats a run's duration the way the thread shows it: 9s, 1m 05s, 1h 02m. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export const UserBubble = memo(function UserBubble({
  label,
  children,
  actions,
  pending = false,
}: {
  /** Screen-reader name for the message, such as "Your follow-up". */
  label: string;
  children: ReactNode;
  /** Controls shown beside the bubble while the pointer or focus is on it, such as Edit
   *  instruction. */
  actions?: ReactNode;
  pending?: boolean;
}) {
  return (
    <div className={`chat-user${pending ? " pending" : ""}`}>
      <div className="chat-user-bubble" role="group" aria-label={label}>
        {children}
      </div>
      {actions && <div className="chat-user-actions">{actions}</div>}
    </div>
  );
});

/** Copy control and timing under an answer. */
export const AnswerMeta = memo(function AnswerMeta({
  askedAt,
  answeredAt,
  children,
}: {
  askedAt?: number;
  answeredAt?: number;
  children?: ReactNode;
}) {
  const { t, locale } = usePreferences();
  const timing =
    askedAt && answeredAt
      ? {
          time: formatTime(locale, answeredAt),
          duration: formatDuration(answeredAt - askedAt),
        }
      : undefined;
  return (
    <div className="chat-answer-meta">
      {children}
      {timing && (
        <span
          className="chat-answer-timing"
          title={t("editor.answerTiming", timing)}
        >
          {timing.time} · {timing.duration}
        </span>
      )}
    </div>
  );
});

/**
 * Live status of the run that will answer the newest message: what the agent
 * is doing and for how long. Stop lives on the composer's send button.
 */
export function ChatWorkingRow({ startedAt }: {
  /** When the run started; defaults to when this row appeared. */
  startedAt?: number;
}) {
  const { t } = usePreferences();
  const runs = useAgentActivity();
  const [now, setNow] = useState(() => Date.now());
  const [shownAt] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const run = [...runs]
    .reverse()
    .find((item) => item.action === "chat" || item.action === "research");
  const stage =
    run?.stage === "compacting"
      ? t("activity.compacting")
      : run?.stage === "references"
        ? t("activity.references")
        : t("activity.thinking");
  return (
    <div className="chat-working" role="status" aria-live="polite">
      <span className="chat-working-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="chat-working-stage">{stage}</span>
      <span className="chat-working-elapsed">
        {formatDuration(now - (startedAt ?? shownAt))}
      </span>
    </div>
  );
}

/**
 * Follow-up composer card. The textarea grows with its content up to a cap,
 * Enter sends, Shift+Enter breaks the line, and while a run is in flight the
 * send button becomes Stop.
 */
export function ChatComposer({
  value,
  onChange,
  textareaRef,
  chips,
  attachments,
  editor,
  placeholder,
  disabled,
  canSend,
  running,
  onSend,
  onStop,
}: {
  value: string;
  onChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Citation chips that will be sent with the message. */
  chips?: ReactNode;
  /** Context files that go with every request for this document. */
  attachments?: ReactNode;
  /** Inline citation comment editor, shown above the input. */
  editor?: ReactNode;
  placeholder: string;
  disabled: boolean;
  canSend: boolean;
  running: boolean;
  onSend: () => void;
  onStop: () => void;
}) {
  const { t } = usePreferences();
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [value, textareaRef]);
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (canSend) onSend();
  };
  return (
    <div className="chat-composer">
      {editor}
      <div className={`chat-composer-card${disabled ? " disabled" : ""}`}>
        {attachments}
        {chips}
        <textarea
          ref={textareaRef as Ref<HTMLTextAreaElement>}
          className="chat-composer-input"
          aria-label={t("editor.followUpAria")}
          placeholder={placeholder}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={keyDown}
        />
        <div className="chat-composer-bar">
          <small
            className="chat-composer-hint"
            title={t("editor.composerHint")}
          >
            <span className="sr-only">{t("editor.composerHint")}</span>
            <span className="chat-key-hint" aria-hidden="true">
              <kbd>
                <IconEnter />
              </kbd>
              {t("editor.hintSend")}
            </span>
            <span className="chat-key-hint" aria-hidden="true">
              <kbd>
                <IconShift />
              </kbd>
              <kbd>
                <IconEnter />
              </kbd>
              {t("editor.hintNewLine")}
            </span>
          </small>
          {running ? (
            <button
              type="button"
              className="chat-composer-send stop"
              aria-label={t("editor.stopAnswer")}
              title={t("editor.stopAnswer")}
              onClick={onStop}
            >
              <IconStop />
            </button>
          ) : (
            <button
              type="button"
              className="chat-composer-send"
              aria-label={t("editor.sendFollowUp")}
              title={t("editor.sendFollowUp")}
              disabled={!canSend}
              onClick={onSend}
            >
              <IconSend />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Tracks whether the reader has scrolled away from the newest turn in
 * `viewport`, and offers a button back to it.
 */
export function useAwayFromLatest(viewport: HTMLElement | null, threshold = 160) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!viewport) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const next =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight >
        threshold;
      setAway((prev) => (prev === next ? prev : next));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    viewport.addEventListener("scroll", schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(viewport);
    // New turns change the scroll height without resizing the viewport.
    const content = new MutationObserver(schedule);
    content.observe(viewport, { childList: true, subtree: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      viewport.removeEventListener("scroll", schedule);
      resize.disconnect();
      content.disconnect();
    };
  }, [viewport, threshold]);
  return away;
}

export const JumpToLatest = memo(function JumpToLatest({ viewport }: { viewport: HTMLElement | null }) {
  const { t } = usePreferences();
  const away = useAwayFromLatest(viewport);
  if (!away || !viewport) return null;
  return (
    <div className="chat-jump">
      <button
        type="button"
        aria-label={t("editor.jumpToLatest")}
        title={t("editor.jumpToLatest")}
        onClick={() =>
          viewport.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" })
        }
      >
        <IconArrowDown />
      </button>
    </div>
  );
});
