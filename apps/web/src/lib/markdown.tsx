import { reviewLinksIn } from "@talos/client";
import { splitChannelRefs } from "@talos/client/lib/channel-refs";
import { loneIdRef, splitIdRefs } from "@talos/client/lib/id-refs";
import { linkPill } from "@talos/client/lib/link-pills";
import {
  DETAILS_CLOSE,
  DETAILS_OPEN,
  headingId,
  INLINE,
  MENTION,
  parseMarkdown,
  parseWikiToken,
  SAFE_URL,
} from "@talos/client/lib/markdown";
import { parseFileLink, parseMessageLink } from "@talos/client/lib/message-links";
import type { AnswerDirective } from "@talos/ui/answer/cards";
import { Link, useRouter } from "@tanstack/react-router";
import { type CSSProperties, Fragment, lazy, memo, type ReactNode, Suspense, useMemo } from "react";
import { FileRef } from "@/chat/FileRef";
import { LinkPill } from "@/chat/LinkPill";
import { MessageRef } from "@/chat/MessageRef";
import { CodeBlock } from "@/components/CodeBlock";
import { TableCard } from "@/components/TableCard";
import { besideClick } from "@/lib/extension";
import { parseMarkdownCached } from "@/lib/markdown-cache";

const LazyMermaidOrCode = lazy(() =>
  import("@/components/artifacts/Mermaid").then((m) => ({ default: m.MermaidOrCode })),
);
const LazyChartOrCode = lazy(() => import("@/components/ChartBlock").then((m) => ({ default: m.ChartOrCode })));

/**
 * A small, safe Markdown renderer for chat messages and artifact documents
 * (the parser is shared: `@talos/client/lib/markdown`). It builds React
 * elements only: raw HTML in the source is shown as text, never interpreted.
 * Links allow http(s), mailto and a message's path in this app. In messages, line breaks are kept and
 * @mentions become our mention chips.
 */
export * from "@talos/client/lib/markdown";

export type MentionRenderer = (handle: string, key: string) => ReactNode;
/** `#name` (lower case): a channel link, or the text as written (`#Name`) when it means no channel. */
export type ChannelRenderer = (name: string, text: string, key: string) => ReactNode;
/** `[[Título]]` or `[[Título|texto]]`: how a wiki link shows (a chip, a dashed missing link…). */
export type WikiLinkRenderer = (title: string, label: string, key: string) => ReactNode;
/** `![[foto.png]]`: how an embed shows (`block` alone on its line, else inside a sentence). */
export type EmbedRenderer = (target: string, key: string, block: boolean) => ReactNode;
/**
 * An internal id in the words (`splitIdRefs`) or alone in a `code` span (`loneIdRef`): the pill of what it names, or
 * `text` as written (`shown`, the code span, when it was one).
 */
export type IdRenderer = (id: string, text: string, key: string, shown?: ReactNode) => ReactNode;

/** Internal ids first (`idRef`), then `#channel` references, then @mentions. */
function withRefs(
  text: string,
  key: string,
  mention?: MentionRenderer,
  channel?: ChannelRenderer,
  idRef?: IdRenderer,
): ReactNode[] {
  const parts = idRef ? splitIdRefs(text) : [];
  if (idRef && parts.some((p) => p.id !== undefined)) {
    return parts.flatMap((part, i) =>
      part.id === undefined
        ? withRefs(part.text, `${key}-x${i}`, mention, channel)
        : [idRef(part.id, part.text, `${key}-id${i}`)],
    );
  }
  if (!channel) return withMentions(text, key, mention);
  return splitChannelRefs(text).flatMap((part, i) =>
    part.name === undefined
      ? withMentions(part.text, `${key}-c${i}`, mention)
      : [channel(part.name, part.text, `${key}-ch${i}`)],
  );
}

function withMentions(text: string, key: string, mention?: MentionRenderer): ReactNode[] {
  if (!mention) return withRuns(text, key);
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(MENTION)) {
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    if (start > last) out.push(...withRuns(text.slice(last, start), `${key}-p${n}`));
    out.push(mention(m[2] ?? "", `${key}-m${n++}`));
    last = start + 1 + (m[2]?.length ?? 0);
  }
  if (last < text.length) out.push(...withRuns(text.slice(last), `${key}-p${n}`));
  return out;
}

/** 32 or more characters with no space and a digit among them: a key, a hash or an id, never a word of a language. */
const RUN = /\S{32,}/g;

/**
 * A code-like run (`RUN`) in the words as its own span that breaks at any letter: it fills each line to the edge as one
 * block, where breaking only at its hyphens would leave ragged pieces and every line after cut mid-piece anyway.
 */
function withRuns(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(RUN)) {
    if (!/\d/.test(m[0])) continue;
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <span key={`${key}-r${at}`} className="md-run">
        {m[0]}
      </span>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A path of this app inside words: a link that opens in place, never a new tab (a modified click still does). */
function AppPathLink({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter({ warn: false });
  return (
    <a
      href={href}
      className="ac-link"
      onClick={(e) => {
        if (!router || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        router.history.push(href);
      }}
    >
      {children}
    </a>
  );
}

/**
 * A link opens in a new tab; one to a message or a file here (`parseMessageLink`, `parseFileLink`) is its pill, opening
 * in the app. `bare`: an
 * address written as it is, shown as its service's pill when its shape is known (`linkPill`).
 */
function link(href: string, key: string, children: ReactNode, bare = false) {
  const message = parseMessageLink(href, [window.location.origin]);
  if (message) return <MessageRef key={key} link={message} />;
  const file = parseFileLink(href, [window.location.origin]);
  if (file) return <FileRef key={key} link={file} />;
  // A video in review on this server opens the Revisor here, not in another tab (docs/adr/doug-0007-video-review.md).
  const review = href.startsWith(`${window.location.origin}/`) ? reviewLinksIn(href)[0] : undefined;
  if (review)
    return (
      <Link key={key} to="/org/$orgId/review/$reviewId" params={review} className="ac-link">
        {children}
      </Link>
    );
  const pill = bare ? linkPill(href) : null;
  if (pill) return <LinkPill key={key} href={href} pill={pill} />;
  // In the browser extension's side panel the page opens in a tab beside it, read for the conversation
  // (docs/adr/doug-0078-browser-extension.md); a modified click still opens it as a browser would.
  return (
    <a
      key={key}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="ac-link"
      onClick={(e) => besideClick(e, href)}
    >
      {children}
    </a>
  );
}

export function renderInline(
  text: string,
  key = "i",
  mention?: MentionRenderer,
  wiki?: WikiLinkRenderer,
  embed?: EmbedRenderer,
  channel?: ChannelRenderer,
  /** Bare addresses as pills. Off in a link's words. */
  pills = true,
  idRef?: IdRenderer,
): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  const inner = (t: string, k: string) => renderInline(t, k, mention, wiki, embed, channel, pills, idRef);
  while (rest) {
    const m = rest.match(INLINE);
    if (!m || m.index === undefined) {
      out.push(...withRefs(rest, `${key}-t${n}`, mention, channel, idRef));
      break;
    }
    const tok = m[0];
    // The text before this token keeps the key it had as the trailing text, so its words stay on screen as they are;
    // the text after takes the next one. Two pieces with one key leave the old words behind in the DOM.
    const textKey = `${key}-t${n}`;
    const k = `${key}-${n++}`;
    // `![[…]]` inside a sentence: the "!" belongs to the embed.
    const isEmbed = Boolean(m[6] && embed && m.index > 0 && rest[m.index - 1] === "!");
    const before = rest.slice(0, isEmbed ? m.index - 1 : m.index);
    if (before) out.push(...withRefs(before, textKey, mention, channel, idRef));
    if (isEmbed && embed) {
      out.push(embed(parseWikiToken(tok).title, k, false));
      rest = rest.slice(m.index + tok.length);
      continue;
    }
    if (m[1]) {
      const code = (
        <code key={k} className="ac-inlinecode">
          {tok.slice(1, -1)}
        </code>
      );
      const id = idRef ? loneIdRef(tok.slice(1, -1)) : null;
      out.push(id && idRef ? idRef(id, tok.slice(1, -1), k, code) : code);
    } else if (m[2]) out.push(<strong key={k}>{inner(tok.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inner(tok.slice(1, -1), k)}</em>);
    else if (m[7]) out.push(<del key={k}>{inner(tok.slice(2, -2), k)}</del>);
    else if (m[4]) {
      const parts = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const href = parts?.[2] ?? "";
      const label = parts?.[1] ?? "";
      const own = renderInline(label, k, mention, wiki, undefined, undefined, false);
      out.push(
        SAFE_URL.test(href) ? (
          link(href, k, own, pills && label === href)
        ) : // A message's link written as a path of this app (a notice's "Abrir a conversa"): its name, opening it here.
        parseMessageLink(href) ? (
          <AppPathLink key={k} href={href}>
            {own}
          </AppPathLink>
        ) : (
          tok
        ),
      );
    } else if (m[6]) {
      const { title, label } = parseWikiToken(tok);
      out.push(
        wiki ? (
          wiki(title, label, k)
        ) : (
          <span key={k} className="wiki-link">
            {label}
          </span>
        ),
      );
    } else out.push(link(tok, k, tok, pills));
    rest = rest.slice(m.index + tok.length);
  }
  return out;
}

/**
 * An agent's own words on a card (its reason, a question, a summary, a value it wrote) as formatted text: code between
 * backticks, bold, links, never address pills. A node passes through as it is.
 */
export function inlineWords(words: ReactNode, key = "w"): ReactNode {
  return typeof words === "string"
    ? renderInline(words, key, undefined, undefined, undefined, undefined, false)
    : words;
}

export interface MarkdownProps {
  source: string;
  /**
   * `document` (artifacts): real headings, wrapped in `.md`.
   * `message` (chat): line breaks kept, headings as bold lines, no wrapper.
   */
  variant?: "document" | "message";
  mention?: MentionRenderer;
  /** `#channel` references (chat); without it they stay text. */
  channel?: ChannelRenderer;
  wikiLink?: WikiLinkRenderer;
  /** Obsidian embeds (`![[file]]`); without it they show as a plain link. */
  embed?: EmbedRenderer;
  /**
   * An agent's reply's card lines (`::card[p1]`, `::map[…]`, `::images[…]`, docs/adr/doug-0054-rich-answers.md): drawn
   * by it. Without it they are text.
   */
  answer?: (directive: AnswerDirective, key: string) => ReactNode;
  /** Internal ids in the words (what agents write: chat, tasks, the wiki); without it they stay text. */
  idRef?: IdRenderer;
  /** Skip a leading `# Title` equal to this (the page shows the title itself). */
  title?: string;
  /** The first lines of a page (a link's hover card): its ```mermaid blocks stay code, the cut may have split one. */
  excerpt?: boolean;
  /** Added to the wrapper. */
  className?: string;
  /** The blocks without a wrapper of their own: a `<details>`'s body, inside its parent's. */
  bare?: boolean;
  /** Streaming draft text: parse directly without inserting ephemeral prefixes into the shared LRU cache. */
  streaming?: boolean;
}

const TASK = /^\[( |x|X)\]\s+(.*)$/;
const CALLOUT = /^\[!([\w-]+)\][+-]?\s*(.*)$/i;
const STREAM_FENCE_OPEN = /^\s*```\s*([\w+#.-]*)[^`]*$/;
const STREAM_FENCE_CLOSE = /^\s*```\s*$/;
const STREAM_TILDE_OPEN = /^\s*~~~/;
const STREAM_TILDE_CLOSE = /^\s*~~~\s*$/;

/**
 * Splits a streaming Markdown document at the last blank-line boundary outside any open code fence or
 * `<details>` block so completed prefix blocks stay memoized across incoming chunks.
 */
export function splitStreamingMarkdown(source: string): [stablePrefix: string, activeTail: string] {
  if (!source.includes("\n\n") && !source.includes("\r\n\r\n")) return ["", source];
  let inBacktickFence = false;
  let inTildeFence = false;
  let detailsDepth = 0;
  let splitEnd = -1;
  let tailStart = -1;
  let pos = 0;
  while (pos < source.length) {
    const nl = source.indexOf("\n", pos);
    const rawEnd = nl === -1 ? source.length : nl;
    const lineEnd = rawEnd > pos && source.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    const line = source.slice(pos, lineEnd);
    if (inBacktickFence) {
      if (STREAM_FENCE_CLOSE.test(line)) inBacktickFence = false;
    } else if (inTildeFence) {
      if (STREAM_TILDE_CLOSE.test(line)) inTildeFence = false;
    } else if (STREAM_FENCE_OPEN.test(line)) {
      inBacktickFence = true;
    } else if (STREAM_TILDE_OPEN.test(line)) {
      inTildeFence = true;
    } else if (detailsDepth > 0 || DETAILS_OPEN.test(line)) {
      const opens = DETAILS_OPEN.test(line);
      const closes = DETAILS_CLOSE.test(line);
      if (opens && !closes) detailsDepth++;
      else if (!opens && closes && detailsDepth > 0) detailsDepth--;
    } else if (!line.trim() && pos > 0 && nl !== -1) {
      let cut = pos;
      if (source.charCodeAt(cut - 1) === 10) cut--;
      if (cut > 0 && source.charCodeAt(cut - 1) === 13) cut--;
      splitEnd = cut;
      tailStart = nl + 1;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  if (splitEnd <= 0 || tailStart < 0 || tailStart >= source.length) return ["", source];
  return [source.slice(0, splitEnd), source.slice(tailStart)];
}

/** Obsidian's callout kinds, in our three looks. */
const calloutKind = (kind: string) =>
  /^(warning|caution|attention|danger|error|bug|failure|fail|missing|important)$/.test(kind)
    ? "warning"
    : /^(tip|hint|success|check|done)$/.test(kind)
      ? "tip"
      : "note";

interface MarkdownBlocksProps {
  source: string;
  message: boolean;
  variant: "document" | "message";
  mention?: MentionRenderer;
  channel?: ChannelRenderer;
  wikiLink?: WikiLinkRenderer;
  embed?: EmbedRenderer;
  idRef?: IdRenderer;
  title?: string;
  excerpt?: boolean;
  answer?: MarkdownProps["answer"];
  streaming?: boolean;
  noCache?: boolean;
}

const MarkdownBlocks = memo(function MarkdownBlocks({
  source,
  message,
  variant,
  mention,
  channel,
  wikiLink,
  embed,
  idRef,
  title,
  excerpt,
  answer,
  streaming,
  noCache,
}: MarkdownBlocksProps) {
  const inline = (text: string, k: string) =>
    renderInline(text, k, mention, wikiLink, embed, channel, undefined, idRef);
  // Parsed once per source and kept (`parseMarkdownCached`): a conversation opened again draws from the blocks already
  // read; never mutated. Streaming drafts skip the cache so partial prefixes do not evict real messages.
  const answers = Boolean(answer);
  const all = useMemo(
    () =>
      streaming || noCache
        ? parseMarkdown(source, { breaks: message, details: true, answers })
        : parseMarkdownCached(source, { breaks: message, details: true, answers }),
    [source, message, answers, streaming, noCache],
  );
  const [first] = all;
  const parsed =
    title && first?.type === "heading" && first.level === 1 && first.text.trim() === title.trim() ? all.slice(1) : all;
  return (
    <>
      {parsed.map((b, i) => {
        const k = `b${i}`;
        switch (b.type) {
          case "heading": {
            if (message) {
              // Opens a section (more air above), still a bold line rather than a document heading.
              return (
                <p key={k} className="md__h">
                  <strong>{inline(b.text, k)}</strong>
                </p>
              );
            }
            const H = `h${Math.min(6, b.level + 1)}` as "h2";
            return (
              <H key={k} id={`h-${headingId(b.text)}`}>
                {inline(b.text, k)}
              </H>
            );
          }
          case "paragraph":
            return <p key={k}>{inline(b.text, k)}</p>;
          case "code": {
            const lang = b.lang.toLowerCase();
            if (lang === "chart") {
              return (
                <Suspense key={k} fallback={<CodeBlock lang={b.lang} text={b.text} />}>
                  <LazyChartOrCode text={b.text} />
                </Suspense>
              );
            }
            if (lang === "mermaid" && !excerpt) {
              return (
                <Suspense key={k} fallback={<CodeBlock lang={b.lang} text={b.text} />}>
                  <LazyMermaidOrCode text={b.text} />
                </Suspense>
              );
            }
            return <CodeBlock key={k} lang={b.lang} text={b.text} />;
          }
          case "list": {
            const L = b.ordered ? "ol" : "ul";
            // A message draws its own numbers (layout.css `.md--message ol`): its counter starts where the list does, and
            // numbers of three digits and more take their room from the words, never from outside the bubble.
            const wide = String((b.start ?? 1) + b.items.length - 1).length - 2;
            const from =
              message && b.ordered && (b.start !== undefined || wide > 0)
                ? ({
                    ...(b.start !== undefined ? { counterReset: `md-ol ${b.start - 1}` } : {}),
                    ...(wide > 0 ? { "--ol-wide": `${wide}ch` } : {}),
                  } as CSSProperties)
                : undefined;
            return (
              <L key={k} start={b.ordered ? b.start : undefined} style={from}>
                {b.items.map((item, j) => {
                  // "- [ ] tarefa" / "- [x] feita": a task with our own (read-only) box.
                  const task = item.match(TASK);
                  if (task) {
                    const done = task[1] !== " ";
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: static list
                      <li key={j} className="md__task" data-done={done || undefined}>
                        <span className="md__task-box" role="img" aria-label={done ? "✓" : "○"} />
                        <span>{inline(task[2] ?? "", `${k}-${j}`)}</span>
                      </li>
                    );
                  }
                  // biome-ignore lint/suspicious/noArrayIndexKey: static list
                  return <li key={j}>{inline(item, `${k}-${j}`)}</li>;
                })}
              </L>
            );
          }
          case "quote": {
            // "> [!note] Título" + lines → a callout (neutral card with an icon), as in Obsidian.
            const callout = (b.lines[0] ?? "").match(CALLOUT);
            if (callout && !message) {
              const kind = calloutKind((callout[1] ?? "note").toLowerCase());
              const rest = b.lines.slice(1).join(" ").trim();
              return (
                <aside key={k} className="md__callout" data-kind={kind}>
                  {callout[2] ? <b className="md__callout-title">{inline(callout[2], `${k}t`)}</b> : null}
                  {rest ? <span className="md__callout-body">{inline(rest, `${k}b`)}</span> : null}
                </aside>
              );
            }
            return <blockquote key={k}>{inline(b.text, k)}</blockquote>;
          }
          case "embed":
            return embed ? embed(b.target, k, true) : <p key={k}>{inline(`[[${b.target}]]`, k)}</p>;
          case "answer":
            return answer ? <Fragment key={k}>{answer({ kind: b.kind, refs: b.refs }, k)}</Fragment> : null;
          case "rule":
            return <hr key={k} />;
          case "details":
            // Closed until the reader opens it (ADR 0147): what only some want to read.
            return (
              <details key={k} className="md__details">
                <summary>{b.summary ? inline(b.summary, `${k}s`) : "…"}</summary>
                <Markdown
                  source={b.body}
                  variant={variant}
                  mention={mention}
                  channel={channel}
                  wikiLink={wikiLink}
                  embed={embed}
                  idRef={idRef}
                  excerpt={excerpt}
                  answer={answer}
                  bare
                  streaming={streaming}
                />
              </details>
            );
          case "table":
            return (
              <TableCard key={k} header={b.header} rows={b.rows} align={b.align} inline={inline} preview={message} />
            );
        }
        return null;
      })}
    </>
  );
});

export const Markdown = memo(function Markdown({
  source,
  variant = "document",
  mention,
  channel,
  wikiLink,
  embed,
  idRef,
  title,
  excerpt,
  className,
  bare,
  answer,
  streaming,
}: MarkdownProps) {
  const message = variant === "message";
  const [prefix, tail] = useMemo(
    () => (streaming && !bare ? splitStreamingMarkdown(source) : (["", source] as [string, string])),
    [source, streaming, bare],
  );
  const content = prefix ? (
    <>
      <MarkdownBlocks
        key="prefix"
        source={prefix}
        message={message}
        variant={variant}
        mention={mention}
        channel={channel}
        wikiLink={wikiLink}
        embed={embed}
        idRef={idRef}
        title={title}
        excerpt={excerpt}
        answer={answer}
        noCache
      />
      <MarkdownBlocks
        key="tail"
        source={tail}
        message={message}
        variant={variant}
        mention={mention}
        channel={channel}
        wikiLink={wikiLink}
        embed={embed}
        idRef={idRef}
        excerpt={excerpt}
        answer={answer}
        streaming
        noCache
      />
    </>
  ) : (
    <MarkdownBlocks
      source={source}
      message={message}
      variant={variant}
      mention={mention}
      channel={channel}
      wikiLink={wikiLink}
      embed={embed}
      idRef={idRef}
      title={title}
      excerpt={excerpt}
      answer={answer}
      streaming={streaming}
    />
  );
  if (bare) return content;
  const extra = className ? ` ${className}` : "";
  return message ? (
    <div className={`md md--message${extra}`}>{content}</div>
  ) : (
    <div className={`md${extra}`}>{content}</div>
  );
});
