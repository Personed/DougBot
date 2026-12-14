import { Popover as RPopover } from "radix-ui";
import {
  type ComponentProps,
  type DragEvent,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { channelQuery, insertChannelRef } from "../channel-refs";
import { cx } from "../cx";
import { composes, onScreenKeyboard } from "../device";
import { EDGE_ROOM, placeOverSelection } from "../floating";
import {
  applyFormat,
  FORMAT_KINDS,
  type FormatKind,
  formatShortcut,
  formatShortcutHint,
  insertText,
  type TextEdit,
} from "../format";
import { useScrollSides } from "../hooks/useScrollSides";
import { Icon, type IconName } from "../icons/Icon";
import { selectionRect } from "../selection-rect";
import { typedArrow } from "../typed-arrow";
import { Button } from "./Button";
import type { EmojiPickerLabels, EmojiPickerPopover as EmojiPickerPopoverType, PickerTab } from "./EmojiPicker";

const LazyEmojiPickerPopover = lazy(() => import("./EmojiPicker").then((m) => ({ default: m.EmojiPickerPopover })));

function LazyComposerEmoji({
  emoji,
  ...rest
}: {
  emoji: (EmojiPickerLabels & { button: string }) | { button: string; loadLabels: () => Promise<EmojiPickerLabels> };
} & Omit<ComponentProps<typeof EmojiPickerPopoverType>, "labels" | "align">) {
  const [resolved, setResolved] = useState<EmojiPickerLabels | null>("loadLabels" in emoji ? null : emoji);
  useEffect(() => {
    if (!("loadLabels" in emoji)) {
      setResolved(emoji);
      return;
    }
    let alive = true;
    void emoji.loadLabels().then((labels) => {
      if (alive) setResolved(labels);
    });
    return () => {
      alive = false;
    };
  }, [emoji]);
  if (!resolved) return <>{rest.trigger}</>;
  return <LazyEmojiPickerPopover {...rest} align="start" labels={resolved} />;
}

import { useAutoGrow, useLocked, useStillDefaultText } from "./Field";
import { modKey } from "./Kbd";
import { Menu, MenuItem, MenuSeparator } from "./Menu";
import { PixelStop } from "./PixelMarks";
import { Spinner } from "./Spinner";
import { useVoiceRecorder, type VoiceNotice, type VoiceTake, voiceRecordingSupported } from "./voice-recorder";

/** Names of the formatting buttons (also their tooltips, with the shortcut). */
export type ComposerFormatLabels = Record<FormatKind, string> & {
  /** Accessible name of the toolbar ("Formatação"). */
  toolbar: string;
  /** Put in `[…](https://)` when making a link with nothing selected ("texto"). */
  linkText?: string;
};

const FORMAT_ICON: Record<FormatKind, IconName> = {
  bold: "bold",
  italic: "italic",
  strike: "strike",
  code: "code",
  codeBlock: "codeBlock",
  link: "link",
  bulletList: "bulletList",
  numberedList: "numberedList",
  quote: "quote",
};
/** A hairline after these (inline styles | code | link | blocks). */
const FORMAT_GROUP_ENDS: FormatKind[] = ["strike", "codeBlock", "link"];

/** One "@" suggestion. `insert` is what goes after the "@" (the handle). */
export interface ComposerSuggestion {
  key: string;
  insert: string;
  label: string;
  /** "@ada · Agente · Dev". */
  description?: ReactNode;
  /** A small avatar. */
  leading?: ReactNode;
  /** "não está no canal". */
  note?: string;
  /** Consecutive items with the same group get a heading ("Neste canal", "No workspace"). */
  group?: string;
}

export interface ComposerMentions {
  /** Suggestions for what follows "@", already filtered and ordered. */
  search: (query: string) => ComposerSuggestion[];
  /** After an item was inserted (e.g. offer "Adicionar ao canal"). */
  onPick?: (item: ComposerSuggestion) => void;
  /** Accessible name of the list ("Pessoas e agentes"). */
  listLabel: string;
}

/** A "/" command: picking it runs `onPick` (or puts `insert` in the box). */
export interface ComposerCommand {
  key: string;
  /** "/relatório". */
  label: string;
  /** "Theo monta um documento". */
  description?: ReactNode;
  leading?: ReactNode;
  /** Text that replaces the box (e.g. "/relatório "). Defaults to `${label} `. */
  insert?: string;
  onPick?: () => void;
  /** Older or alternative names ("/rotina" for "/repetir"), never shown as items of their own. */
  aliases?: string[];
  /** Optional muted argument hint shown on the right (`"[instructions]"`). */
  hint?: string;
  /** Extra search terms matched when filtering `/…`. */
  keywords?: string[];
  /** Optional section heading when items share consecutive groups. */
  group?: string;
  /** Keep autocomplete open after picking (e.g. `/skill` inserts `/skill:` and transitions straight into skills). */
  keepOpen?: boolean;
}

export interface ComposerCommands {
  list: ComposerCommand[];
  /** Accessible name of the menu ("Comandos"). */
  listLabel: string;
}

/** An agent is working here: with an empty box, send turns into stop (click or Esc stops right away). */
export interface ComposerWorking {
  /** "Parar o Theo". */
  stopLabel: string;
  /** The stop button's tooltip ("Parar o Theo · Esc"). */
  stopText?: ReactNode;
  onStop: () => void;
  /**
   * The conversation's pane has the stop (the redesign's "Parar", docs/adr/doug-0055-redesign-vidro.md): the send
   * button never turns into stop, so the box keeps its voice button while the agent works; Esc still stops.
   */
  stopInPane?: boolean;
}

/**
 * Voice messages in the box: what it says, and what the app does with a recording (ADR 0100). A take is a row above
 * the text, which stays usable: sending it sends what was typed and attached too, in one message (`onTake` reads them
 * from the app's own draft and files).
 */
export interface ComposerVoice {
  /** Where this recording would go: when it changes, one under way is dropped. */
  scope: string;
  /** Asked before the microphone opens: false stops there (the app says why). */
  allowed?: () => Promise<boolean>;
  onTake: (take: VoiceTake) => void;
  onNotice: (notice: VoiceNotice) => void;
  /** Each second it records, never while starting or paused: the others see "gravando áudio…". */
  onRecording?: () => void;
  labels: {
    record: string;
    recording: string;
    pause: string;
    resume: string;
    discard: string;
    send: string;
    listen: string;
    stopListening: string;
    /** "Enter envia · Esc apaga". */
    keys: string;
    /** While holding the microphone. */
    keysHold: string;
    keysPaused: string;
    /** The last seconds, counting down: "faltam 13 s". */
    left: (seconds: number) => string;
    /** Esc with text in the box asks first, in the take's row: "Apagar o áudio? O texto fica." */
    askDiscard: string;
    askDelete: string;
    askKeep: string;
  };
}

/** The clock counts down over the last seconds of the five minutes. */
const VOICE_LIMIT_S = 300;
const VOICE_COUNTDOWN_S = 15;

/** The take's own buttons, which take its keys as they did when the take stood alone in the box. */
const TAKE_CONTROLS = ".ac-composer__voice-trash, .ac-composer__mic, .ac-composer__send, .ac-composer__listen";
/** Where a key is someone else's while there is a take: another field, a menu, a picker. */
const OTHER_KEYS = "input, textarea, select, [contenteditable], [role='dialog'], [role='menu'], [role='listbox']";

/** What takes its own click in the card; a click anywhere else in it belongs to the text box. */
const COMPOSER_CONTROLS = "button, a, input, select, textarea, label, canvas, [role='button'], [role='menuitem']";

/**
 * Dictation (docs/adr/doug-0055-redesign-vidro.md): the microphone puts what is said in the box, to read and send as
 * text. The app does the listening (its speech engine or the browser's); the box draws the button and its state.
 */
export interface ComposerDictation {
  /** Listening, or turning what was said into words. */
  state: "idle" | "listening" | "working";
  onToggle: () => void;
  labels: { start: string; stop: string; working: string };
}

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  /**
   * Called with the trimmed text on Enter (Shift+Enter adds a line) or the send button. While `working`
   * or with `agentBusy`, `opts.interrupt` says whether the person sent it with ⌘/Ctrl+Enter (stop and send).
   */
  onSend: (text: string, opts?: { interrupt?: boolean }) => void;
  /** Accessible name of the text box, e.g. "Mensagem para #eng". */
  label: string;
  placeholder?: string;
  sendLabel: string;
  attachLabel?: string;
  /** The "+" button's name when it opens a menu (attach, emoji, a voice message); `attachLabel` otherwise. */
  plusLabel?: string;
  /**
   * More things this box sends, as `MenuItem`s in the "+" menu after its own (a line between them): a row of buttons
   * over the box becomes this. With them the "+" is a menu.
   */
  plusItems?: ReactNode;
  onAttach?: () => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Lets the parent focus the box or insert text (e.g. "Chamar um agente"). */
  textareaRef?: React.Ref<HTMLTextAreaElement>;
  /** Esc in the box means something here (stopping an agent): a panel beside it doesn't close on it. */
  keepsEsc?: boolean;
  /** "@" autocomplete (combobox pattern on the text box). */
  mentions?: ComposerMentions;
  /** "/" at the start of the box opens these commands (same combobox). */
  commands?: ComposerCommands;
  /** `[[` autocompletes (e.g. wiki pages): `insert` is the title put inside `[[…]]`. */
  links?: ComposerMentions;
  /** "#" autocompletes channels: `insert` is the name put after the "#". */
  channels?: ComposerMentions;
  /** "$" or "/skill:" autocompletes skills: `insert` is the slug put after `$` or `/skill:`. */
  skills?: ComposerMentions;
  /** Context pills on a line above the text (the target agent, the active skill, a select of who answers). */
  pills?: ReactNode;
  /** The send button's tooltip, with the key hint ("Enviar ↵"). */
  sendText?: string;
  /** Formatting (bold, italic, lists…) in a bar that floats over selected text, and its ⌘/Ctrl shortcuts, writing Markdown. */
  format?: ComposerFormatLabels;
  /** The emoji button: the picker inserts at the caret. `button` names it ("Emoji"). */
  emoji?: (EmojiPickerLabels & { button: string }) | { button: string; loadLabels: () => Promise<EmojiPickerLabels> };
  /**
   * More tabs in the emoji button's picker, after Emojis (GIFs and stickers, ADR 0091): one picker with tabs, named
   * by `pickerLabels`. What a tab picks it sends itself.
   */
  pickerTabs?: PickerTab[];
  pickerLabels?: { dialog: string; tabs: string };
  /** Files picked with the attach button (when there is no `onAttach`), dropped on the box or pasted. */
  onFiles?: (files: File[]) => void;
  /** Inside the card, above the text (e.g. "Respondendo a Ana" with the quoted line). */
  header?: ReactNode;
  /** Inside the card, above the text's row (e.g. files being uploaded, as `ComposerFile`). */
  attachments?: ReactNode;
  /** Something is attached: the message may go without text. */
  canSendEmpty?: boolean;
  /** Not yet (e.g. uploads still running): Enter and the send button wait. */
  sendBlocked?: boolean;
  /**
   * Inside the card, above the text's row: why this text can't go and the way out (a draft past the length limit,
   * with "Enviar como arquivo"). Given together with `sendBlocked`.
   */
  notice?: ReactNode;
  /** An agent is working in this conversation (send ↔ stop). */
  working?: ComposerWorking | null;
  /**
   * An agent works here: Enter adds the message to what it is doing, ⌘/Ctrl+Enter stops it to read the message now.
   * Given on its own (without `working`) to whoever may write but not stop it: there is just no stop button.
   */
  agentBusy?: boolean;
  /**
   * Voice messages (ADR 0100). Without `dictation` the microphone records them; with it, "Gravar áudio" in the "+" menu
   * does, and the microphone dictates.
   */
  voice?: ComposerVoice;
  /** The microphone dictates (absent where neither the server nor the browser can listen: no microphone for it). */
  dictation?: ComposerDictation;
  /**
   * At the bar's right end, in the send button's place while there is nothing to send (live voice's waveform,
   * docs/adr/doug-0055-redesign-vidro.md): once there is text, Send takes its place, as in a chat app.
   */
  trailing?: ReactNode;
  /**
   * One more tool at the right, before the microphone and Send, that stays while there are words in the box (what an
   * AI can write here, as a menu): an icon `Button`, sized as the bar's others. It steps aside while a voice message
   * records.
   */
  tool?: ReactNode;
}

/**
 * A thumbnail's address: only a local object URL (`blob:`), the only kind the apps make for a picked file, through
 * `encodeURI` (which leaves such a URL as it is), so nothing from the file can reach the page as markup or as a
 * script address. Any other address shows the file's icon instead.
 */
const thumbnailSrc = (url: string | undefined) => (url?.startsWith("blob:") ? encodeURI(url) : undefined);

/**
 * A file in the composer, as a tile beside the others: an image shows its
 * thumbnail (`preview`, a local object URL); the rest show the type, name and
 * `detail` (the size). A spinner while it uploads, remove.
 */
export function ComposerFile({
  name,
  icon = "file",
  preview,
  detail,
  status,
  statusLabel,
  removeLabel,
  retryLabel,
  onRemove,
  onRetry,
}: {
  name: string;
  icon?: IconName;
  /** An image's thumbnail: a local object URL (`blob:`). */
  preview?: string;
  /** Under the name ("1,2 MB"). */
  detail?: string;
  status: "uploading" | "done" | "failed";
  /** Read with the name ("enviando…", "não enviado"). */
  statusLabel?: string;
  /** "Remover relatorio.pdf". */
  removeLabel: string;
  /** "Tentar de novo". */
  retryLabel?: string;
  onRemove: () => void;
  onRetry?: () => void;
}) {
  const remove = (
    <button type="button" className="ac-composer__file-remove" aria-label={removeLabel} onClick={onRemove}>
      <Icon name="close" size={14} />
    </button>
  );
  const retry =
    status === "failed" && onRetry ? (
      <button
        type="button"
        className="ac-composer__file-retry"
        aria-label={retryLabel ?? name}
        title={retryLabel}
        onClick={onRetry}
      >
        <Icon name="refresh" size={14} />
      </button>
    ) : null;
  const src = thumbnailSrc(preview);
  if (src) {
    return (
      <span
        className="ac-composer__file ac-composer__file--image"
        data-status={status}
        aria-busy={status === "uploading" || undefined}
        title={name}
      >
        <img src={src} alt="" />
        <span className="ac-visually-hidden">{name}</span>
        {status !== "done" &&
          (status === "failed" && onRetry ? (
            <button
              type="button"
              className="ac-composer__file-state ac-composer__file-retry"
              aria-label={retryLabel ?? name}
              title={retryLabel}
              onClick={onRetry}
            >
              <Icon name="refresh" size={16} />
            </button>
          ) : (
            <span className="ac-composer__file-state" aria-hidden="true">
              {status === "uploading" ? <Spinner size={16} /> : <Icon name="alert" size={16} />}
            </span>
          ))}
        {statusLabel && <span className="ac-visually-hidden">{statusLabel}</span>}
        {remove}
      </span>
    );
  }
  return (
    <span className="ac-composer__file" data-status={status} aria-busy={status === "uploading" || undefined}>
      <span className="ac-composer__file-icon">
        {status === "uploading" ? (
          <Spinner size={16} />
        ) : (
          <Icon name={status === "failed" ? "alert" : icon} size={18} />
        )}
      </span>
      <span className="ac-composer__file-text">
        <span className="ac-composer__file-name" title={name}>
          {name}
        </span>
        {(statusLabel || detail) && <span className="ac-composer__file-detail">{statusLabel ?? detail}</span>}
      </span>
      {retry}
      {remove}
    </span>
  );
}

/**
 * The formatting buttons, floating over the text selected in the box (`range`, null while nothing is): inside the
 * composer's card and placed from it, so it goes where the card goes, right after the text box for the Tab key. One tab stop, arrows move between them (toolbar pattern). Not in the page until the first selection, kept
 * after it to fade out.
 */
function FormatBar({
  labels,
  onFormat,
  range,
  value,
  field,
  card,
  barRef,
  onLeave,
}: {
  labels: ComposerFormatLabels;
  onFormat: (kind: FormatKind) => void;
  range: [number, number] | null;
  /** The box's text: the bar moves as the words do. */
  value: string;
  field: RefObject<HTMLTextAreaElement | null>;
  card: RefObject<HTMLDivElement | null>;
  barRef: RefObject<HTMLDivElement | null>;
  /** The focus left the bar, or Escape was pressed in it (`back`: to the text box). */
  onLeave: (to: EventTarget | null, back?: boolean) => void;
}) {
  const [focus, setFocus] = useState(0);
  const used = useRef(false);
  const open = range !== null;
  if (open) used.current = true;
  const start = range?.[0] ?? 0;
  const end = range?.[1] ?? 0;
  const mod = modKey();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` is why it runs again, the words under it moved
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = barRef.current;
      const text = field.current;
      const column = card.current?.getBoundingClientRect();
      const origin = el?.offsetParent?.getBoundingClientRect();
      if (!el || !text || !column || !origin) return;
      el.style.maxWidth = `min(${column.width}px, 100vw - ${2 * EDGE_ROOM}px)`;
      // Its layout size: the entrance's transform would measure it smaller.
      const size = { width: el.offsetWidth, height: el.offsetHeight };
      const to = placeOverSelection(selectionRect(text, start, end), size, column, window.innerWidth);
      el.style.left = `${to.left - origin.left}px`;
      el.style.top = `${to.top - origin.top}px`;
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, start, end, value, field, card, barRef]);
  if (!used.current) return null;
  const move = (i: number) => {
    const next = (i + FORMAT_KINDS.length) % FORMAT_KINDS.length;
    setFocus(next);
    barRef.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return (
    <div
      ref={barRef}
      className="ac-formatbar"
      role="toolbar"
      aria-label={labels.toolbar}
      data-open={open || undefined}
      aria-hidden={!open || undefined}
      inert={!open}
      // Keep the text box's focus and selection, also on the room between the buttons.
      onMouseDown={(e) => e.preventDefault()}
      onBlur={(e) => onLeave(e.relatedTarget)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") move(focus + 1);
        else if (e.key === "ArrowLeft") move(focus - 1);
        else if (e.key === "Home") move(0);
        else if (e.key === "End") move(FORMAT_KINDS.length - 1);
        else if (e.key === "Escape") {
          e.stopPropagation();
          onLeave(null, true);
        } else return;
        e.preventDefault();
      }}
    >
      <FormatRow>
        {FORMAT_KINDS.map((kind, i) => {
          const hint = formatShortcutHint(kind, mod);
          return (
            <span
              key={kind}
              className="ac-formatbar__item"
              data-group-end={FORMAT_GROUP_ENDS.includes(kind) || undefined}
            >
              <button
                type="button"
                className="ac-formatbar__btn"
                aria-label={labels[kind]}
                title={hint ? `${labels[kind]} (${hint})` : labels[kind]}
                tabIndex={i === focus ? 0 : -1}
                onFocus={() => setFocus(i)}
                onClick={() => onFormat(kind)}
              >
                <Icon name={FORMAT_ICON[kind]} size={16} />
              </button>
            </span>
          );
        })}
      </FormatRow>
    </div>
  );
}

/**
 * The bar's one row of buttons, scrolling sideways with faded ends when the composer is narrower than it (a phone):
 * wrapped, its last row ended short of the bar's edge. Its own component so its scroller exists when the hook first
 * measures it: the bar renders nothing until the first selection.
 */
function FormatRow({ children }: { children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const more = useScrollSides(row);
  return (
    <div ref={row} className="ac-formatbar__row" data-more={more}>
      {children}
    </div>
  );
}

/** "[[que" right before the caret (no "]]" or line break yet). */
export function linkQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("[[");
  if (at < 0) return null;
  const query = before.slice(at + 2);
  if (/[\]\n[]/.test(query) || query.length > 80) return null;
  return { start: at, query };
}

const CURRENCY_SKILL_QUERY_RE = /^\d+(?:[.,_]\d+)*(?:[kmb])?(?:[-–]\d+(?:[.,_]\d+)*(?:[kmb])?)?(?:\/[a-zA-Z]{1,16})?$/i;

/**
 * "$que" right before the caret (ignoring currency/quantity amounts like $50, $10k, R$100, $5-10, $20/month),
 * or "/skill:que" at the start of the composer.
 */
export function skillQuery(text: string, caret: number): { start: number; query: string } | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const dollar = /(?:^|[\s([{"'“‘])\$([^\s]*)$/.exec(before);
  if (!dollar) return null;
  const query = dollar[1] ?? "";
  if (query && (/^\d/.test(query) || CURRENCY_SKILL_QUERY_RE.test(query))) return null;
  const start = before.lastIndexOf("$");
  return start < 0 ? null : { start, query };
}

const stripLeadingSlash = (s: string) => (s.startsWith("/") ? s.slice(1) : s).toLowerCase();

function rankSlashCommandItems(list: readonly ComposerCommand[], rawQuery: string): ComposerCommand[] {
  const q = stripLeadingSlash(rawQuery.trim());
  if (!q) return [...list];
  const scored: { item: ComposerCommand; score: number; index: number }[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c) continue;
    const primary = stripLeadingSlash(c.label);
    const aliases = (c.aliases ?? []).map(stripLeadingSlash);
    const keywords = (c.keywords ?? []).map((k) => k.toLowerCase());
    const desc = typeof c.description === "string" ? c.description.toLowerCase() : "";
    let score = 0;
    if (primary === q) score = 1000;
    else if (aliases.includes(q)) score = 950;
    else if (primary.startsWith(q)) score = 850;
    else if (aliases.some((a) => a.startsWith(q))) score = 800;
    else if (primary.includes(q)) score = 650;
    else if (aliases.some((a) => a.includes(q))) score = 600;
    else if (keywords.some((k) => k.startsWith(q))) score = 450;
    else if (keywords.some((k) => k.includes(q))) score = 350;
    else if (desc.includes(q)) score = 200;
    if (score > 0) scored.push({ item: c, score, index: i });
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.item);
}

/** "@que" right before the caret (start of text or after a space or bracket). */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = text.slice(0, caret).match(/(^|[\s(])@([\p{L}\p{N}_-]{0,32})$/u);
  if (!m) return null;
  const query = m[2] ?? "";
  return { start: caret - query.length - 1, query };
}

/**
 * The placeholder on one line, whatever the box's width (a phone, a task's side panel): the tip after its " · " goes
 * when all of it doesn't fit, and what's left ends in "…" (CSS) if even that doesn't. Measured, not guessed from the
 * window, because a focused field never ends it in "…" (the browser drops the ellipsis while editing).
 */
function useOneLinePlaceholder(ref: RefObject<HTMLTextAreaElement | null>, placeholder: string | undefined) {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !placeholder?.includes(" · ")) return;
    const pen = document.createElement("canvas").getContext("2d");
    if (!pen) return;
    let live = true;
    const measure = () => {
      // Hidden (a closed panel): it keeps the last answer.
      if (!live || !el.clientWidth) return;
      const s = getComputedStyle(el);
      pen.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
      // A style not computed yet gives "" (NaN), which would read as no room at all.
      const room = el.clientWidth - (Number.parseFloat(s.paddingLeft) || 0) - (Number.parseFloat(s.paddingRight) || 0);
      setFits(pen.measureText(placeholder).width + 2 <= room);
    };
    measure();
    // The web font may land after the first measure, a little wider than the fallback.
    void document.fonts?.ready.then(measure);
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    watch?.observe(el);
    return () => {
      live = false;
      watch?.disconnect();
    };
  }, [ref, placeholder]);
  return fits ? placeholder : placeholder?.split(" · ")[0];
}

/**
 * The chat message box, one row: attach and emoji, the text, the microphone and send (primary, icon only). The row
 * grows with the text, its buttons staying at the bottom. Formatting floats over selected text. Focus on the whole box.
 */
export function Composer({
  value,
  onChange,
  onSend,
  label,
  placeholder,
  sendLabel,
  attachLabel,
  plusLabel,
  plusItems,
  onAttach,
  disabled: off,
  id,
  className,
  textareaRef,
  keepsEsc,
  mentions,
  commands,
  links,
  channels,
  skills,
  pills,
  sendText,
  format,
  emoji,
  pickerTabs,
  pickerLabels,
  onFiles,
  header,
  attachments,
  notice,
  canSendEmpty,
  sendBlocked,
  working,
  agentBusy,
  voice,
  dictation,
  trailing,
  tool,
}: ComposerProps) {
  const locked = useLocked();
  const disabled = off || locked;
  const ref = useRef<HTMLTextAreaElement>(null);
  const shownPlaceholder = useOneLinePlaceholder(ref, placeholder);
  const wave = useRef<HTMLCanvasElement>(null);
  // The take's keys (Space, Enter, Esc) are the box's while the focus is in it with text there.
  const [inField, setInField] = useState(false);
  // Esc with text in the box: the take's row asks before deleting the audio.
  const [asking, setAsking] = useState(false);
  const keyOwner = useRef<(e: globalThis.KeyboardEvent) => boolean>(() => false);
  const rec = useVoiceRecorder(voice && { ...voice, onKey: (e) => keyOwner.current(e) }, wave);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiLoaded, setEmojiLoaded] = useState(false);
  if (emojiOpen && !emojiLoaded) setEmojiLoaded(true);
  const recording = rec.active;
  if (asking && !recording) setAsking(false);
  const { discard } = rec;
  const scope = voice?.scope;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `scope` is why it runs
  useEffect(() => () => discard(false), [scope, discard]);
  const box = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // The text selected in the box, while the box (or the formatting bar over it) has the focus.
  const [selected, setSelected] = useState<[number, number] | null>(null);
  const notePicked = (start: number, end: number) =>
    setSelected((was) => (start === end ? null : was?.[0] === start && was[1] === end ? was : [start, end]));
  const listId = useId();
  useImperativeHandle(textareaRef, () => ref.current as HTMLTextAreaElement, []);
  useStillDefaultText(ref);
  // The "@…" being typed, and the one the person closed with Esc.
  const [token, setToken] = useState<{ start: number; query: string } | null>(null);
  // `[[que` being typed (wiki links).
  const [linkToken, setLinkToken] = useState<{ start: number; query: string } | null>(null);
  // "#que" being typed (channels).
  const [channelToken, setChannelToken] = useState<{ start: number; query: string } | null>(null);
  // "$que" being typed (skills).
  const [skillToken, setSkillToken] = useState<{ start: number; query: string } | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const pickedSlash = useRef<string | null>(null);
  const [active, setActive] = useState(0);
  const [dragging, setDragging] = useState(false);
  const caretAfter = useRef<number | null>(null);
  // A selection to restore after the text changes (formatting, an emoji).
  const selectAfter = useRef<[number, number] | null>(null);

  useAutoGrow(ref, value);
  // Once the text is in: the caret after an inserted mention, or a selection put back.
  useLayoutEffect(() => {
    // The box emptied without a keystroke (the message went out, a draft was cleared): no list stays open over it.
    if (!value) {
      setToken(null);
      setLinkToken(null);
      setChannelToken(null);
      setSkillToken(null);
      if (pickedSlash.current !== null) {
        pickedSlash.current = null;
        setDismissed((d) => (d === -1 ? null : d));
      }
      setDismissed((d) => (d === -2 ? null : d));
    }
    const el = ref.current;
    if (!el) return;
    if (caretAfter.current !== null) {
      el.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
    if (selectAfter.current) {
      el.focus();
      el.setSelectionRange(...selectAfter.current);
      selectAfter.current = null;
    }
  }, [value]);

  /** Replaces the text and selection (formatting, emoji), keeping the focus in the box. */
  const edit = (next: TextEdit) => {
    const el = ref.current;
    notePicked(next.start, next.end);
    if (next.value === value) {
      el?.focus();
      el?.setSelectionRange(next.start, next.end);
      return;
    }
    selectAfter.current = [next.start, next.end];
    onChange(next.value);
  };
  const selection = () => {
    const el = ref.current;
    return { start: el?.selectionStart ?? value.length, end: el?.selectionEnd ?? value.length };
  };
  const applyKind = (kind: FormatKind) => {
    const { start, end } = selection();
    edit(applyFormat(value, start, end, kind, { link: format?.linkText }));
  };
  const insertEmoji = (e: string) => {
    const { start, end } = selection();
    edit(insertText(value, start, end, e));
  };
  const files = (list: FileList | null | undefined) => Array.from(list ?? []);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

  // "/" commands: only while the box is "/command" (letters, digits, accents or hyphens; no space or colon yet).
  const slash = commands ? /^\/([\p{L}\p{N}_-]*)$/u.exec(value) : null;
  const slashItems: ComposerSuggestion[] =
    slash && dismissed !== -1
      ? rankSlashCommandItems(commands?.list ?? [], slash[1] ?? "").map((c) => ({
          key: c.key,
          insert: c.insert ?? `${c.label} `,
          label: c.label,
          description: c.description,
          leading: c.leading,
          ...(c.hint ? { note: c.hint } : {}),
          ...(c.group ? { group: c.group } : {}),
        }))
      : [];
  const slashSkill = skills && dismissed !== -2 ? /^\/skill:([a-zA-Z0-9_-]*)$/.exec(value) : null;
  const skillItems = skills
    ? slashSkill
      ? skills.search(slashSkill[1] ?? "")
      : skillToken && skillToken.start !== dismissed
        ? skills.search(skillToken.query)
        : []
    : [];
  const mentionItems = mentions && token && token.start !== dismissed ? mentions.search(token.query) : [];
  const linkItems = links && linkToken && linkToken.start !== dismissed ? links.search(linkToken.query) : [];
  const channelItems =
    channels && channelToken && channelToken.start !== dismissed ? channels.search(channelToken.query) : [];
  const items =
    slashItems.length > 0
      ? slashItems
      : skillItems.length > 0
        ? skillItems
        : linkItems.length > 0
          ? linkItems
          : channelItems.length > 0
            ? channelItems
            : mentionItems;
  const isSlash = slashItems.length > 0;
  const isSkill = !isSlash && skillItems.length > 0;
  const isLink = !isSlash && !isSkill && linkItems.length > 0;
  const isChannel = !isSlash && !isSkill && !isLink && channelItems.length > 0;
  const open = items.length > 0;
  const current = Math.min(active, Math.max(0, items.length - 1));
  const suggestionLabel = isSlash
    ? commands?.listLabel
    : isLink
      ? links?.listLabel
      : isChannel
        ? channels?.listLabel
        : mentions?.listLabel;

  const track = (text: string, caret: number) => {
    if (links) {
      const nextLink = linkQuery(text, caret);
      if (nextLink?.start !== linkToken?.start || nextLink?.query !== linkToken?.query) {
        setLinkToken(nextLink);
        setActive(0);
      }
    }
    const nextChannel = channels ? channelQuery(text, caret) : null;
    if (channels && (nextChannel?.start !== channelToken?.start || nextChannel?.query !== channelToken?.query)) {
      setChannelToken(nextChannel);
      setActive(0);
    }
    const nextSkill = skills ? skillQuery(text, caret) : null;
    if (skills && (nextSkill?.start !== skillToken?.start || nextSkill?.query !== skillToken?.query)) {
      setSkillToken(nextSkill);
      setActive(0);
    }
    if (!mentions) {
      if (
        dismissed !== null &&
        dismissed !== -1 &&
        dismissed !== -2 &&
        nextChannel?.start !== dismissed &&
        nextSkill?.start !== dismissed
      ) {
        setDismissed(null);
      }
      return;
    }
    const next = mentionQuery(text, caret);
    if (next?.start !== token?.start || next?.query !== token?.query) {
      setToken(next);
      setActive(0);
    }
    // A closed "@", "#" or "$" list stays closed while its token is still being typed.
    if (
      dismissed !== null &&
      dismissed !== -1 &&
      dismissed !== -2 &&
      next?.start !== dismissed &&
      nextChannel?.start !== dismissed &&
      nextSkill?.start !== dismissed
    ) {
      setDismissed(null);
    }
  };

  const pick = (item: ComposerSuggestion) => {
    if (isSlash) {
      const command = commands?.list.find((c) => c.key === item.key);
      caretAfter.current = item.insert.length;
      if (command?.keepOpen) {
        pickedSlash.current = null;
        setDismissed(null);
        setActive(0);
      } else if (!command?.onPick) {
        pickedSlash.current = item.insert;
        setDismissed(-1);
      }
      onChange(item.insert);
      command?.onPick?.();
      return;
    }
    if (isSkill) {
      if (slashSkill) {
        const inserted = `/skill:${item.insert} `;
        const next = inserted + value.slice(slashSkill[0].length).replace(/^ /, "");
        caretAfter.current = inserted.length;
        setSkillToken(null);
        onChange(next);
        skills?.onPick?.(item);
        return;
      }
      if (skillToken) {
        const caret = skillToken.start + 1 + skillToken.query.length;
        const inserted = `$${item.insert} `;
        const next = value.slice(0, skillToken.start) + inserted + value.slice(caret).replace(/^ /, "");
        caretAfter.current = skillToken.start + inserted.length;
        setSkillToken(null);
        onChange(next);
        skills?.onPick?.(item);
        return;
      }
    }
    if (isLink && linkToken) {
      const end = linkToken.start + 2 + linkToken.query.length;
      const inserted = `[[${item.insert}]] `;
      const next = value.slice(0, linkToken.start) + inserted + value.slice(end).replace(/^\]\]\s?/, "");
      caretAfter.current = linkToken.start + inserted.length;
      setLinkToken(null);
      onChange(next);
      links?.onPick?.(item);
      return;
    }
    if (isChannel && channelToken) {
      const next = insertChannelRef(value, channelToken, item.insert);
      caretAfter.current = next.caret;
      setChannelToken(null);
      onChange(next.text);
      channels?.onPick?.(item);
      return;
    }
    if (!token) return;
    const caret = token.start + 1 + token.query.length;
    const inserted = `@${item.insert} `;
    const next = value.slice(0, token.start) + inserted + value.slice(caret).replace(/^ /, "");
    caretAfter.current = token.start + inserted.length;
    setToken(null);
    onChange(next);
    mentions?.onPick?.(item);
  };

  const ready = Boolean(value.trim() || canSendEmpty) && !disabled && !sendBlocked;
  const takeReady = recording && !sendBlocked;
  // An agent at work and nothing to send: the send button is the stop button.
  const stopMode =
    Boolean(working) && !working?.stopInPane && !disabled && !value.trim() && !canSendEmpty && !recording;
  // Esc in an empty box stops it whichever button the box shows.
  const escStops = Boolean(working) && !disabled && !value.trim() && !canSendEmpty && !recording;
  const [pressed, setPressed] = useState(false);
  // Each send pops the button where it is with a soft lime glow (docs/adr/doug-0060-animations.md): the count's parity
  // names the animation, so a send right after another plays it again.
  const [sent, setSent] = useState(0);
  // The press flash; cleared if the composer goes away first (a stop that ends the run unmounts it).
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(pressTimer.current ?? undefined), []);
  const press = () => {
    setPressed(true);
    clearTimeout(pressTimer.current ?? undefined);
    pressTimer.current = setTimeout(() => setPressed(false), 160);
  };
  const stop = () => {
    if (!working) return;
    press();
    working.onStop();
  };
  const send = (alt = false) => {
    if (recording) {
      if (!sendBlocked) void rec.send();
      return;
    }
    if (!ready) return;
    if (working || agentBusy) onSend(value.trim(), { interrupt: Boolean(agentBusy) && alt });
    else onSend(value.trim());
    setSent((n) => n + 1);
    // Keep typing: focus stays in the box (also after clicking the send button).
    ref.current?.focus();
  };

  const dismiss = () =>
    setDismissed(
      isSlash
        ? -1
        : isSkill
          ? slashSkill
            ? -2
            : (skillToken?.start ?? null)
          : isLink
            ? (linkToken?.start ?? null)
            : isChannel
              ? (channelToken?.start ?? null)
              : (token?.start ?? null),
    );

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Choosing and confirming a word in an input method takes Enter, Tab, Esc and the arrows: none is the box's.
    if (composes(e.nativeEvent)) return;
    // A layer above already closed on this Esc: the suggestions, or a card that opened under the pointer and left the
    // focus here. It is spent: it stops no agent, and the page's own Esc (an inbox reply closes on it) never sees it.
    if (e.key === "Escape" && e.defaultPrevented) {
      e.stopPropagation();
      return;
    }
    const kind = format ? formatShortcut(e) : null;
    // ⌘K links the selected words; with none selected it opens the command palette, as everywhere else.
    if (kind && !(kind === "link" && e.currentTarget.selectionStart === e.currentTarget.selectionEnd)) {
      e.preventDefault();
      e.stopPropagation();
      applyKind(kind);
      return;
    }
    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((current + step + items.length) % items.length);
        return;
      }
      const item = items[current];
      // The first Enter picks, even on a name typed in full ("oi @ada"): people press it to choose, and a message
      // holding only the name went out by mistake. With the list closed by the pick, the next Enter sends.
      if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        if (item) pick(item);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        return;
      }
    }
    // Esc with a take and text here: the take's row asks first (an empty box's Esc is the recorder's: it deletes).
    if (e.key === "Escape" && recording) {
      e.preventDefault();
      e.stopPropagation();
      setAsking(true);
      return;
    }
    // Esc in an empty box while an agent works: stop it right away.
    if (e.key === "Escape" && escStops) {
      e.preventDefault();
      e.stopPropagation();
      stop();
      return;
    }
    // On-screen keyboards: Enter is a new line; the send button sends.
    if (e.key === "Enter" && !e.shiftKey && !onScreenKeyboard()) {
      e.preventDefault();
      send(e.metaKey || e.ctrlKey);
    }
  };

  const typed = Boolean(value.trim());
  const keepTake = () => {
    setAsking(false);
    ref.current?.focus();
  };
  keyOwner.current = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (asking) {
      if (e.key === "Escape" || (e.key === "Enter" && !target?.closest(".ac-composer__voice-ask button"))) {
        e.preventDefault();
        e.stopPropagation();
        keepTake();
      }
      return true;
    }
    // Voice take controls handle their own Enter/Space; otherwise Enter would send the unfinished take.
    if (target?.closest(".ac-composer__voice-trash, .ac-composer__mic, .ac-composer__listen") && e.key !== "Escape")
      return true;
    if (target === ref.current) {
      // The box's own Esc asks first; its Enter sends everything; its Space types.
      if (typed) return true;
    } else if (target && box.current?.contains(target) && target.closest("button, a") && !target.closest(TAKE_CONTROLS))
      return true;
    else {
      const layer = target?.closest(OTHER_KEYS);
      if (layer && !layer.contains(box.current)) return true;
    }
    if (e.key === "Escape" && typed) {
      e.preventDefault();
      e.stopPropagation();
      setAsking(true);
      return true;
    }
    if (e.key === "Enter" && sendBlocked) {
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    return false;
  };
  const hasMic = Boolean(voice) && !disabled && voiceRecordingSupported();
  // With dictation on the microphone, a voice message starts from the "+" menu.
  const recordInMenu = hasMic && Boolean(dictation);
  const emojiOn = Boolean(emoji) && !disabled;
  const morePlus = Boolean(plusItems) && !disabled;
  const plusMenu = Boolean(attachLabel) && (emojiOn || recordInMenu || morePlus);
  const attachClick = onAttach ?? (onFiles ? () => fileInput.current?.click() : undefined);
  const dictationLabel = dictation
    ? dictation.state === "listening"
      ? dictation.labels.stop
      : dictation.state === "working"
        ? dictation.labels.working
        : dictation.labels.start
    : "";
  const countdown = VOICE_LIMIT_S - rec.seconds;
  const counting = recording && countdown <= VOICE_COUNTDOWN_S;
  const voiceHint = !voice
    ? ""
    : counting
      ? voice.labels.left(countdown)
      : rec.phase === "paused"
        ? voice.labels.keysPaused
        : rec.hold
          ? voice.labels.keysHold
          : voice.labels.keys;
  const micLabel = !voice
    ? ""
    : rec.phase === "paused"
      ? voice.labels.resume
      : rec.phase === "rec" && !rec.hold
        ? voice.labels.pause
        : voice.labels.record;

  /** The take, as a row above the text: play or the red dot, the time, the wave, the keys, delete. */
  const take = (voice: ComposerVoice) =>
    asking ? (
      // biome-ignore lint/a11y/useSemanticElements: a question and its two answers, named as one
      <div className="ac-composer__voice-ask ac-actline" role="group" aria-label={voice.labels.recording}>
        <span aria-live="polite">{voice.labels.askDiscard}</span>
        <span className="ac-acts">
          <Button
            variant="ghost"
            size="sm"
            className="ac-composer__voice-trash"
            onClick={() => {
              rec.discard(true);
              ref.current?.focus();
            }}
          >
            {voice.labels.askDelete}
          </Button>
          <Button size="sm" onClick={keepTake}>
            {voice.labels.askKeep}
          </Button>
        </span>
      </div>
    ) : (
      // biome-ignore lint/a11y/useSemanticElements: a recording's controls, named as one
      <div className="ac-composer__voice" role="group" aria-label={voice.labels.recording}>
        {rec.phase === "paused" ? (
          <button
            type="button"
            className="ac-voice__play ac-composer__listen"
            aria-label={rec.listening ? voice.labels.stopListening : voice.labels.listen}
            onClick={() => void rec.toggleListening()}
          >
            <Icon name={rec.listening ? "pause" : "play"} size={14} />
          </button>
        ) : (
          <span className="ac-composer__voice-dot" aria-hidden="true" />
        )}
        <span ref={rec.timer} className="ac-composer__voice-time">
          0:00
        </span>
        <canvas ref={wave} className="ac-composer__wave" onPointerDown={rec.onWavePointerDown} />
        {(counting || !(inField && typed)) && (
          <span className="ac-composer__voice-hint" data-left={counting || undefined} aria-live="off">
            {voiceHint}
          </span>
        )}
        <Button
          variant="ghost"
          iconOnly
          size="sm"
          icon="trash"
          className="ac-composer__voice-trash"
          aria-label={voice.labels.discard}
          onClick={() => rec.discard(true)}
        />
      </div>
    );

  const optionId = (i: number) => `${listId}-${i}`;
  // Arrow keys move the highlight through a list that scrolls: keep it in view.
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${current}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, current, listId]);
  const textarea = (
    <textarea
      ref={ref}
      id={id}
      rows={1}
      aria-label={label}
      data-esc-own={keepsEsc ? "" : undefined}
      placeholder={shownPlaceholder}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        if (
          dismissed === -1 &&
          (!e.target.value.startsWith("/") || (pickedSlash.current !== null && e.target.value !== pickedSlash.current))
        ) {
          pickedSlash.current = null;
          setDismissed(null);
        }
        if (dismissed === -2 && !e.target.value.startsWith("/skill:")) {
          setDismissed(null);
        }
        // Doug: "->" typed becomes "→" (outside code), the caret right after it.
        const arrow = typedArrow(value, e.target.value, e.target.selectionStart ?? 0);
        if (arrow) {
          caretAfter.current = arrow.start;
          onChange(arrow.value);
          return;
        }
        onChange(e.target.value);
        track(e.target.value, e.target.selectionStart ?? e.target.value.length);
        notePicked(e.target.selectionStart ?? 0, e.target.selectionEnd ?? 0);
      }}
      onSelect={(e) => {
        track(e.currentTarget.value, e.currentTarget.selectionStart ?? 0);
        notePicked(e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd ?? 0);
      }}
      onFocus={(e) => {
        setInField(true);
        notePicked(e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd ?? 0);
      }}
      // To the formatting bar (the Tab key): the selection is still what it formats.
      onBlur={(e) => {
        setInField(false);
        if (!(e.relatedTarget instanceof Node && bar.current?.contains(e.relatedTarget))) setSelected(null);
      }}
      onKeyDown={onKeyDown}
      onPaste={(e) => {
        const pasted = files(e.clipboardData?.files);
        if (!onFiles || pasted.length === 0) return;
        e.preventDefault();
        onFiles(pasted);
      }}
      {...(mentions || commands || links || channels || skills
        ? {
            "aria-autocomplete": "list" as const,
            "aria-controls": open ? listId : undefined,
            "aria-activedescendant": open ? optionId(current) : undefined,
          }
        : {})}
    />
  );

  const sendTitle = stopMode
    ? typeof working?.stopText === "string"
      ? working.stopText
      : working?.stopLabel
    : sendText
      ? `${sendText} ↵`
      : undefined;

  // What its buttons show, said on the box itself: the sheets read these attributes instead of a `:has()` over the
  // buttons, which the engine checks again on every change inside the box.
  const sendable = working !== undefined ? ready || stopMode || takeReady : ready || takeReady;
  const micShown = Boolean((dictation && !disabled && !recording) || (hasMic && (!dictation || recording)));
  return (
    <RPopover.Root
      open={open}
      onOpenChange={(o) => {
        if (!o && open) dismiss();
      }}
    >
      <RPopover.Anchor asChild>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: files dropped anywhere on the card (the attach button is the accessible way), and its empty room is part of the text box, as a mouse sees it */}
        <div
          ref={box}
          className={cx("ac-composer", className)}
          data-trailing={trailing ? "" : undefined}
          data-typed={typed || undefined}
          data-sendable={sendable || undefined}
          data-mic={micShown || undefined}
          data-disabled={disabled || undefined}
          data-dragging={dragging || undefined}
          data-voice={recording ? rec.phase : undefined}
          data-esc-layer={recording || attachments ? "" : undefined}
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).closest(COMPOSER_CONTROLS)) return;
            // Keeps the caret where it was.
            e.preventDefault();
            ref.current?.focus();
          }}
          onDragOver={
            onFiles
              ? (e) => {
                  if (!hasFiles(e) || disabled) return;
                  e.preventDefault();
                  setDragging(true);
                }
              : undefined
          }
          onDragLeave={
            onFiles
              ? (e) => {
                  if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
                    setDragging(false);
                }
              : undefined
          }
          onDrop={
            onFiles
              ? (e) => {
                  setDragging(false);
                  const dropped = files(e.dataTransfer?.files);
                  if (dropped.length === 0 || disabled) return;
                  e.preventDefault();
                  onFiles(dropped);
                }
              : undefined
          }
        >
          {header && <div className="ac-composer__header">{header}</div>}
          {pills && <div className="ac-composer__pills">{pills}</div>}
          {(attachments || (voice && recording)) && (
            <div className="ac-composer__attachments">
              {voice && recording && take(voice)}
              {attachments}
            </div>
          )}
          {notice && (
            <div className="ac-composer__notice" role="alert">
              {notice}
            </div>
          )}
          <div className="ac-composer__row">
            <div className="ac-composer__tools">
              {attachLabel && !plusMenu && (
                <Button
                  variant="ghost"
                  iconOnly
                  size="sm"
                  // A round glass + where the clip was; it still attaches.
                  icon="plus"
                  className="ac-composer__plus"
                  aria-label={attachLabel}
                  onClick={attachClick}
                  disabled={!attachClick || disabled}
                />
              )}
              {plusMenu && (
                // The mock's "+" (docs/adr/doug-0055-redesign-vidro.md): attach, emoji (and GIFs and stickers), a
                // voice message where the microphone dictates; the bar keeps only "+", the text and the microphone.
                <Menu
                  side="top"
                  align="start"
                  label={plusLabel ?? attachLabel}
                  trigger={
                    <Button
                      variant="ghost"
                      iconOnly
                      size="sm"
                      icon="plus"
                      className="ac-composer__plus"
                      aria-label={plusLabel ?? attachLabel ?? ""}
                      disabled={disabled}
                    />
                  }
                >
                  {attachLabel && attachClick && (
                    <MenuItem icon="attach" onSelect={attachClick}>
                      {attachLabel}
                    </MenuItem>
                  )}
                  {emoji && emojiOn && (
                    // After the menu has closed: the picker opens over the box, not under the closing menu.
                    <MenuItem icon="smile" onSelect={() => setTimeout(() => setEmojiOpen(true), 0)}>
                      {emoji.button}
                    </MenuItem>
                  )}
                  {recordInMenu && voice && (
                    <MenuItem icon="mic" onSelect={() => rec.begin()}>
                      {voice.labels.record}
                    </MenuItem>
                  )}
                  {morePlus && (
                    <>
                      {((attachLabel && attachClick) || emojiOn || recordInMenu) && <MenuSeparator />}
                      {plusItems}
                    </>
                  )}
                </Menu>
              )}
              {onFiles && !onAttach && (
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  tabIndex={-1}
                  aria-label={attachLabel}
                  onChange={(e) => {
                    const picked = files(e.target.files);
                    e.target.value = "";
                    if (picked.length > 0) onFiles(picked);
                  }}
                />
              )}
              {emoji &&
                emojiOn &&
                (() => {
                  const trigger = plusMenu ? (
                    <span className="ac-composer__emoji-anchor" aria-hidden="true" />
                  ) : (
                    // No "+" to hold it (a box that attaches nothing): its own button, as before.
                    <Button
                      variant="ghost"
                      iconOnly
                      size="sm"
                      icon="smile"
                      aria-label={emoji.button}
                      onClick={() => {
                        if (!emojiLoaded) setEmojiOpen(true);
                      }}
                    />
                  );
                  if (!emojiLoaded) return trigger;
                  return (
                    <Suspense fallback={trigger}>
                      <LazyComposerEmoji
                        emoji={emoji}
                        onPick={insertEmoji}
                        tabs={pickerTabs}
                        tabLabels={pickerLabels}
                        open={emojiOpen}
                        onOpenChange={setEmojiOpen}
                        onCloseAutoFocus={(e) => {
                          e.preventDefault();
                          ref.current?.focus();
                        }}
                        trigger={trigger}
                      />
                    </Suspense>
                  );
                })()}
            </div>
            <div className="ac-composer__text">
              {textarea}
              {format && !disabled && (
                <FormatBar
                  labels={format}
                  onFormat={applyKind}
                  range={open ? null : selected}
                  value={value}
                  field={ref}
                  card={box}
                  barRef={bar}
                  onLeave={(to, back) => {
                    if (back) ref.current?.focus();
                    else if (to !== ref.current && !(to instanceof Node && bar.current?.contains(to)))
                      setSelected(null);
                  }}
                />
              )}
            </div>
            <div className="ac-composer__tools">
              {tool && !disabled && !recording && <span className="ac-composer__tool">{tool}</span>}
              {dictation && !disabled && !recording && (
                <Button
                  variant="ghost"
                  iconOnly
                  size="sm"
                  icon="mic"
                  className="ac-composer__mic ac-composer__dictate"
                  data-state={dictation.state}
                  aria-pressed={dictation.state !== "idle"}
                  aria-label={dictationLabel}
                  title={dictationLabel}
                  disabled={dictation.state === "working"}
                  onClick={dictation.onToggle}
                />
              )}
              {hasMic && (!dictation || recording) && (
                <Button
                  variant="ghost"
                  iconOnly
                  size="sm"
                  icon={rec.phase === "rec" && !rec.hold ? "pause" : "mic"}
                  className="ac-composer__mic"
                  data-on={rec.phase === "rec" || rec.phase === "paused" || undefined}
                  aria-label={micLabel}
                  title={micLabel}
                  {...rec.micProps}
                />
              )}
              {/* The compact primary square (32px): dim until there is something to send. */}
              {working !== undefined ? (
                // An agent may work here: one button whose glyph morphs between send and stop.
                <Button
                  variant="primary"
                  size="sm"
                  className="ac-composer__send ac-btn--icon"
                  data-ready={ready || stopMode || takeReady ? "" : undefined}
                  data-mode={stopMode ? "stop" : "send"}
                  data-press={pressed || undefined}
                  data-sent={sent ? (sent % 2 ? "a" : "b") : undefined}
                  aria-label={recording && voice ? voice.labels.send : stopMode ? working?.stopLabel : sendLabel}
                  title={sendTitle}
                  onClick={() => {
                    if (stopMode) stop();
                    else {
                      press();
                      send();
                    }
                  }}
                  disabled={!ready && !stopMode && !takeReady}
                >
                  <span className="ac-composer__glyph ac-composer__glyph--send" aria-hidden="true">
                    <Icon name="send" />
                  </span>
                  <span className="ac-composer__glyph ac-composer__glyph--stop" aria-hidden="true">
                    <PixelStop size={13} animated={stopMode} />
                  </span>
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  iconOnly
                  icon="send"
                  className="ac-composer__send"
                  data-ready={ready || takeReady ? "" : undefined}
                  data-sent={sent ? (sent % 2 ? "a" : "b") : undefined}
                  aria-label={recording && voice ? voice.labels.send : sendLabel}
                  title={sendTitle}
                  onClick={() => send()}
                  disabled={!ready && !takeReady}
                />
              )}
              {trailing && <span className="ac-composer__trailing">{trailing}</span>}
            </div>
          </div>
        </div>
      </RPopover.Anchor>
      {(mentions || commands || links || channels) && (
        <RPopover.Portal>
          <RPopover.Content
            className={cx("ac-menu ac-suggest", isSlash && "ac-suggest--commands")}
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={EDGE_ROOM}
            // The multiline text box keeps focus while it controls the listbox.
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onInteractOutside={(e) => {
              if (e.target instanceof Node && box.current?.contains(e.target)) e.preventDefault();
            }}
          >
            <span className="ac-visually-hidden" role="status">
              {suggestionLabel} ({items.length})
            </span>
            <div role="listbox" id={listId} aria-label={suggestionLabel}>
              {items.map((item, i) => {
                const heading = item.group && item.group !== items[i - 1]?.group;
                return (
                  <div key={item.key} role="presentation">
                    {heading && (
                      <div className="ac-menu__heading" role="presentation">
                        {item.group}
                      </div>
                    )}
                    <div
                      id={optionId(i)}
                      role="option"
                      tabIndex={-1}
                      aria-selected={i === current}
                      data-active={i === current || undefined}
                      className="ac-menu__item ac-suggest__item"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(item)}
                      onKeyDown={() => {}}
                    >
                      {item.leading && (
                        <span className="ac-menu__leading" aria-hidden="true">
                          {item.leading}
                        </span>
                      )}
                      <span className="ac-menu__label">
                        <span>
                          {item.label}
                          {isSlash && item.note && (
                            <span className="ac-suggest__note ac-suggest__note--inline">{item.note}</span>
                          )}
                        </span>
                        {item.description && <span className="ac-menu__desc">{item.description}</span>}
                      </span>
                      {!isSlash && item.note && <span className="ac-suggest__note">{item.note}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </RPopover.Content>
        </RPopover.Portal>
      )}
    </RPopover.Root>
  );
}
