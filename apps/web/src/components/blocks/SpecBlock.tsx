import {
  type BlockChange,
  newClientId,
  type PinBlockWidgetInput,
  useBlockAct,
  useBlockReply,
  useBlockValues,
  useMe,
} from "@talos/client";
import { blockOpenWeb } from "@talos/client/lib/block-open";
import type { ChartSpec } from "@talos/client/lib/chart";
import { formatTime } from "@talos/client/lib/format";
import { Button, Field, Icon, Input, Segmented, Switch, Textarea, useMotionCue, widgetTones } from "@talos/ui";
import {
  type BlockOpen,
  type BlockViewPart,
  type BlockWords,
  blockWidgetAt,
  compileBlock,
  copyStudioWords,
  inputValue,
  instagramCaptionFold,
  isApprovalAction,
  type MarkedText,
  parseBlockSpec,
  type SlideEdit,
  viewBlock,
} from "@talos/ui/blocks/spec";
import { useNavigate } from "@tanstack/react-router";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { BarChanges, ChartAccent, ChartTable, ChartView, useBarChange } from "@/components/ChartBlock";
import { useOrg } from "@/components/org-context";
import { chartColorOf } from "@/components/Sky";
import { PinToDashboard } from "@/components/widgets/PinToDashboard";
import { useDirectory } from "@/hooks/useDirectory";
import { useReveal } from "@/hooks/useReveal";
import { copyText } from "@/lib/context-menu";
import { useDarkTheme } from "@/lib/grow";
import { useToast } from "@/lib/toast";
import { BlockPipeline, useBlockPipeline } from "./BlockPipeline";
import { DiagramPart } from "./DiagramPart";
import { LocalRange, ScienceNote } from "./ScienceNote";
import { SolidNote } from "./SolidNote";
import { SourceMark } from "./SourceMark";
import { StoryboardPreview } from "./StoryboardPreview";
import {
  AdPreviewPart,
  ArtReviewPart,
  ChangeNote,
  ChannelDraftPart,
  ChecklistPart,
  ComparePart,
  MeetingActionsPart,
  ReferencesPart,
  ScheduleGridPart,
  ScopeBuilderPart,
  VoterStack,
} from "./StudioParts";
import "./spec-block.css";

/**
 * A button's message to the agent (`say`), sent at once, and which of the block's buttons already sent theirs. A
 * button that approves the work (its `label` and words read as an approval, or `approves`) also moves the block on to
 * its next step (docs/adr/doug-0152-jev-content-pipeline.md).
 */
type SayFn = (key: string, text: string, label?: string, approves?: boolean) => void;
const Say = createContext<{ say: SayFn; said: ReadonlySet<string>; busy: boolean }>({
  say: () => {},
  said: new Set(),
  busy: false,
});

/**
 * A button's server action (`act`) and a place it opens (`open`), for the parts below (docs/adr/doug-0020).
 */
const Acts = createContext<{ act: (name: string) => void; busy: string | null; open: (to: BlockOpen) => void }>({
  act: () => {},
  busy: null,
  open: () => {},
});

/** Live caption text from the block's first `copy` part so feed previews track hook changes and inline edits. */
const CopyCaption = createContext<string>("");
const BlockPin = createContext<{
  preview: (path: string) => ReturnType<typeof blockWidgetAt>;
  open: (path: string) => void;
} | null>(null);

function PinPart({ path }: { path: string }) {
  const pin = useContext(BlockPin);
  const { t } = useTranslation();
  const preview = pin?.preview(path);
  if (!pin || !preview) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      icon="pin"
      aria-label={`${t("widgets.pin.label")} — ${preview.title}`}
      onClick={(e) => {
        e.stopPropagation();
        pin.open(path);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {t("widgets.pin.action")}
    </Button>
  );
}

/** Current viewer identity for collaborative block voting and presence attributions. */
const CurrentUser = createContext<{ id: string; name: string } | null>(null);
const BlockSource = createContext<{ orgId: string; id: string; version: number } | null>(null);

/** In the conversation a block is at most this tall; a taller one is cut with a fade until "Show all". */
const INLINE_HEIGHT = 420;

type Sent = { text: string; at: string };
/** What this person sent from a block and whether they opened it whole, kept while the conversation is open. */
const kept = new Map<string, { sent?: Sent; open?: boolean; said?: Set<string> }>();
const keptOf = (key: string) => {
  let k = kept.get(key);
  if (!k) {
    k = {};
    kept.set(key, k);
  }
  return k;
};

/**
 * A live block drawn by the app itself (ADR 0113): the parts the agent described, with the app's own controls, over
 * the state everyone in the conversation shares. Nothing the agent wrote runs here: its words reach the screen only
 * as text, and its formulas are read by our interpreter (`@talos/ui/blocks/spec`).
 */
export function SpecBlock({
  id,
  version,
  currentVersion,
  spec: raw,
  agentId,
  title,
  big = false,
}: {
  id: string;
  version: number;
  currentVersion: number;
  spec: Record<string, unknown>;
  agentId: string;
  /** The block's title, which tells a reel's script from a carousel's copy as the server reads it. */
  title?: string;
  big?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const org = useOrg().org;
  const me = useMe().data;
  const dir = useDirectory(org.id);
  const agent = dir.anyAgent(agentId);
  const toast = useToast();
  const blockKey = `${id}@${version}`;
  const compiled = useMemo(() => {
    try {
      return compileBlock(parseBlockSpec(raw));
    } catch {
      return null;
    }
  }, [raw]);
  const values = { ...useBlockValues(org.id, id, version), oldVersion: version !== currentVersion };
  const reply = useBlockReply(org.id, id);
  const acting = useBlockAct(org.id, id);
  const navigate = useNavigate();
  const thousand = t("blocks.thousand");
  const words = useMemo<BlockWords>(() => ({ locale: i18n.language, thousand }), [i18n.language, thousand]);
  const view = useMemo(
    () => (compiled ? viewBlock(compiled, values.state, words) : null),
    [compiled, values.state, words],
  );
  const [pinDraft, setPinDraft] = useState<{
    source: PinBlockWidgetInput;
    preview: NonNullable<ReturnType<typeof blockWidgetAt>>;
  } | null>(null);
  const previewPin = (path: string) => {
    if (version !== currentVersion || !view || view.errors.length || !values.loaded || values.saving || !agent)
      return null;
    const preview = blockWidgetAt(view.parts, path);
    return preview && { ...preview, title: preview.title || title || t("widgets.pin.label") };
  };
  const openPin = (partPath: string) => {
    const preview = previewPin(partPath);
    if (!preview) return;
    setPinDraft({
      source: {
        artifactId: id,
        version,
        partPath,
        rev: values.rev,
        mode: "snapshot",
        locale: i18n.language.startsWith("pt") ? "pt-BR" : "en",
        clientRequestId: newClientId(),
      },
      preview,
    });
  };
  const firstCopy = useMemo(() => (view ? (findCopyPart(view.parts)?.text ?? "") : ""), [view]);
  const pipe = useBlockPipeline(org.id, id, version, compiled?.spec ?? null, values.state, {
    title,
    rev: values.rev,
  });
  // A press on its way (the approval first, then the message): a second press in between does nothing.
  const saying = useRef(false);
  const [sent, setSent] = useState<Sent | null>(keptOf(blockKey).sent ?? null);
  const [open, setOpen] = useState(keptOf(blockKey).open ?? false);
  const [said, setSaid] = useState<ReadonlySet<string>>(() => new Set(keptOf(blockKey).said));
  const dark = useDarkTheme();
  const tones = widgetTones(chartColorOf(agent), dark);
  const shown = useRef<HTMLDivElement>(null);
  const reveal = useReveal(shown, open);
  const body = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setHeight(el.scrollHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (!compiled || !view) {
    return (
      <div className="live-block__broken">
        <span>
          <b>{t("blocks.brokenTitle")}</b>
          <small>{t("blocks.brokenBody")}</small>
        </span>
      </div>
    );
  }

  const tall = !big && height > INLINE_HEIGHT;
  const openWhole = () => {
    reveal();
    keptOf(blockKey).open = true;
    setOpen(true);
  };
  const send = () => {
    const draft = view.send;
    if (!draft?.ready || reply.isPending) return;
    const text = draft.text;
    reply.mutate(
      { text, clientId: newClientId() },
      {
        onSuccess: () => {
          const done = { text, at: new Date().toISOString() };
          keptOf(blockKey).sent = done;
          setSent(done);
        },
        onError: () => toast.show(t("blocks.sendFailed"), "error"),
      },
    );
  };
  const same = sent !== null && sent.text === view.send?.text;
  const say: SayFn = async (key, text, label, approves) => {
    if (reply.isPending || saying.current) return;
    saying.current = true;
    try {
      // An approval is kept first (the next step opens at once for whoever pressed), so the agent's run that the
      // message starts already reads that the panel has the next step. The message goes either way.
      if (pipe.applicable && (approves ?? isApprovalAction(label ?? "", text)))
        await pipe.approve(label ?? "", text, key);
    } finally {
      saying.current = false;
    }
    reply.mutate(
      { text, clientId: crypto.randomUUID() },
      {
        onSuccess: () => {
          const next = new Set(said).add(key);
          keptOf(blockKey).said = next;
          setSaid(next);
        },
        onError: () => toast.show(t("blocks.sendFailed"), "error"),
      },
    );
  };

  const act = (name: string) => {
    if (acting.isPending) return;
    acting.mutate(name, { onError: () => toast.show(t("blocks.actFailed"), "error") });
  };
  const openPlace = (to: BlockOpen) => {
    const target = blockOpenWeb(org.id, to);
    if (target?.kind === "outside") window.open(target.href, "_blank", "noopener,noreferrer");
    else if (target?.kind === "app")
      void navigate({ to: target.path, ...(target.search ? { search: target.search } : {}) });
  };
  const busyAct = acting.isPending ? (acting.variables ?? null) : null;

  return (
    <ChartAccent.Provider value={chartColorOf(agent)}>
      <div
        ref={shown}
        className="live-block__view"
        data-cut={(tall && !open) || undefined}
        style={big || !tall ? undefined : { height: open ? height : INLINE_HEIGHT }}
      >
        <div
          ref={body}
          className="spec-block"
          data-fresh="true"
          style={{ "--block-accent": tones.fill, "--block-accent-ink": tones.stroke } as CSSProperties}
        >
          <CurrentUser.Provider value={me?.user ? { id: me.user.id, name: me.user.name } : null}>
            <Say.Provider value={{ say, said, busy: reply.isPending }}>
              <Acts.Provider value={{ act, busy: busyAct, open: openPlace }}>
                <CopyCaption.Provider value={firstCopy}>
                  <BlockPin.Provider value={{ preview: previewPin, open: openPin }}>
                    <BlockSource.Provider value={{ orgId: org.id, id, version }}>
                      <Parts parts={view.parts} values={values} />
                    </BlockSource.Provider>
                  </BlockPin.Provider>
                </CopyCaption.Provider>
              </Acts.Provider>
            </Say.Provider>
          </CurrentUser.Provider>
        </div>
      </div>
      {tall && !open && (
        <div className="live-block__more">
          <Button variant="ghost" size="sm" icon="chevronDown" onClick={openWhole}>
            {t("channel.long.more")}
          </Button>
        </div>
      )}
      <BlockPipeline pipe={pipe} open={openPlace} />
      {pinDraft && <PinToDashboard orgId={org.id} agentId={agentId} {...pinDraft} onClose={() => setPinDraft(null)} />}
      {view.send &&
        (same ? (
          <div className="live-block__foot">
            <span className="live-block__sent">
              <span className="live-block__mark" aria-hidden="true" />
              {t("blocks.sentAt", { time: formatTime(i18n.language, sent.at) })}
            </span>
          </div>
        ) : (
          <div className="live-block__foot">
            <span className="live-block__draft">
              {view.send.ready ? (
                <>
                  {t("blocks.goesTo", { name: agent?.name ?? t("channel.unknownAgent") })} <b>{view.send.text}</b>
                </>
              ) : (
                view.send.hint
              )}
            </span>
            <Button variant="primary" size="sm" disabled={!view.send.ready || reply.isPending} onClick={send}>
              {view.send.label}
            </Button>
          </div>
        ))}
    </ChartAccent.Provider>
  );
}

type Values = ReturnType<typeof useBlockValues> & { oldVersion: boolean };

/** A studio part's own approval button (`key`): its message goes as any, and it moves the block on to its next step. */
function approving(speak: { say: SayFn; said: ReadonlySet<string>; busy: boolean }, key: string, label: string) {
  return {
    ...speak,
    say: (k: string, text: string) => speak.say(k, text, k === key ? label : undefined, k === key ? true : undefined),
  };
}

function ScienceStoryboard({ part }: { part: string }) {
  const source = useContext(StoryboardSource);
  return source ? <StoryboardPreview {...source} part={part} subject="science" /> : null;
}

function Parts({ parts, values }: { parts: BlockViewPart[]; values: Values }) {
  return (
    <>
      {parts.map((p) => (
        <Part key={p.key} part={p} values={values} />
      ))}
    </>
  );
}

function Part({ part: p, values }: { part: BlockViewPart; values: Values }) {
  const id = useId();
  const speak = useContext(Say);
  const acts = useContext(Acts);
  const set = (raw: unknown) => {
    const name = "name" in p ? p.name : undefined;
    if (typeof name !== "string") return;
    const v = inputValue(p, raw);
    if (v !== undefined) values.set({ [name]: v });
  };
  switch (p.kind) {
    case "diagram":
      return <DiagramPart part={p} values={values} oldVersion={values.oldVersion} />;
    case "heading":
      return <h3 className="spec-block__heading">{p.text}</h3>;
    case "text":
      return <p className="spec-block__text">{p.text}</p>;
    case "note":
      if (p.solid) return <SolidNote key={JSON.stringify(p.solid)} solid={p.solid} />;
      return p.science ? (
        <>
          <ScienceNote key={JSON.stringify(p.science)} science={p.science} />
          <ScienceStoryboard part={p.key} />
        </>
      ) : (
        <p className="spec-block__note">{p.text}</p>
      );
    case "list":
      return (
        <ul className="spec-block__list">
          {p.items.map((item, i) => (
            // Lines of one list have no id but their place.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <li key={i}>{item}</li>
          ))}
        </ul>
      );
    case "slider":
      return <LocalRange parameter={p} value={p.value} shown={p.shown} change={set} />;
    case "choice":
      return (
        <div className="spec-block__choice">
          {p.label && <div className="spec-block__title">{p.label}</div>}
          <Segmented
            size="sm"
            label={p.label || p.options.join(", ")}
            value={p.value ?? ""}
            onValueChange={(v) => set(v)}
            options={p.options.map((o) => ({ value: o, label: o }))}
          />
        </div>
      );
    case "field":
      return (
        <Field label={p.label}>
          {p.input === "textarea" ? (
            <Textarea value={p.value} placeholder={p.placeholder} onChange={(e) => set(e.target.value)} />
          ) : (
            <Input
              type={p.input}
              inputMode={p.input === "number" ? "decimal" : undefined}
              value={p.value}
              placeholder={p.placeholder}
              onChange={(e) => set(e.target.value)}
            />
          )}
        </Field>
      );
    case "switch":
      return (
        <div className="spec-block__switch">
          <label htmlFor={id}>{p.label}</label>
          <Switch id={id} checked={p.value} onCheckedChange={(v) => set(v)} />
        </div>
      );
    case "stats":
      return (
        <div className="spec-block__stats">
          {p.items.map((s) => (
            <div key={s.key} className="spec-block__stat" data-tone={s.tone ?? undefined}>
              <span>{s.label}</span>
              <b>{s.text}</b>
              {s.sub && <small>{s.sub}</small>}
              <PinPart path={s.key} />
            </div>
          ))}
        </div>
      );
    case "result":
      return (
        <>
          <Result label={p.label} text={p.text} change={p.name ? values.changes[p.name] : undefined} />
          <PinPart path={p.key} />
        </>
      );
    case "progress":
      return (
        <div className="spec-block__progress">
          <span className="spec-block__label">
            <span>{p.label}</span>
            <b>{p.text}</b>
          </span>
          <span className="spec-block__track">
            <span style={{ width: `${p.share * 100}%` }} />
          </span>
        </div>
      );
    case "chart":
      return <BlockChart part={p} />;
    case "table":
      return (
        <div className="md__table spec-block__table">
          <table>
            <thead>
              <tr>
                {p.columns.map((c, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns have no id but their place
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {p.rows.map((row, r) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id but their place
                <tr key={r}>
                  {row.map((cell, c) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    <td key={c}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "more":
      return (
        <details className="spec-block__more">
          <summary>{p.label || <MoreLabel />}</summary>
          <div className="spec-block__more-body">
            <Parts parts={p.parts} values={values} />
          </div>
        </details>
      );
    case "row":
      return (
        <div className="spec-block__row">
          <Parts parts={p.parts} values={values} />
        </div>
      );
    case "card": {
      const head = (p.label || p.sub) && (
        <div className="spec-block__card-head">
          {p.label && <b>{p.label}</b>}
          {p.sub && <small>{p.sub}</small>}
        </div>
      );
      if (!p.pick) {
        return (
          <div className="spec-block__card" data-on={p.selected || undefined}>
            {head}
            <Parts parts={p.parts} values={values} />
          </div>
        );
      }
      const pick = p.pick;
      return (
        // A card that is a choice holds parts (a stat, a note) a button can't: a pressable group instead.
        // biome-ignore lint/a11y/useSemanticElements: see above
        <div
          className="spec-block__card"
          role="button"
          tabIndex={0}
          aria-pressed={p.selected}
          data-pick=""
          data-on={p.selected || undefined}
          onClick={() => values.set({ [pick.name]: pick.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            values.set({ [pick.name]: pick.value });
          }}
        >
          {head}
          <Parts parts={p.parts} values={values} />
        </div>
      );
    }
    case "actions":
      return (
        <div className="spec-block__actions" data-align={p.align}>
          {p.buttons.map((b, i) => {
            const said = speak.said.has(b.key) || b.done;
            // A row of buttons that speak for the person: the last one is the main answer ("Aprovar"), unless the
            // row names its own (`primary`).
            const lead = p.chosen ? b.lead : b.lead || (b.say !== null && i === p.buttons.length - 1);
            let label: ReactNode = b.label;
            if (b.done) label = <DoneLabel />;
            else if (said) label = <SaidLabel />;
            return (
              <Button
                key={b.key}
                variant={lead && !said ? "primary" : "default"}
                icon={said ? "check" : undefined}
                disabled={said || (b.say !== null && speak.busy) || (b.act !== null && acts.busy !== null)}
                onClick={() => {
                  if (b.set) values.set(b.set);
                  if (b.draw) void values.draw(b.draw.name, b.draw.options);
                  if (b.say) speak.say(b.key, b.say, b.label);
                  if (b.act) acts.act(b.act);
                  if (b.open) acts.open(b.open);
                }}
              >
                {label}
              </Button>
            );
          })}
        </div>
      );
    case "source":
      return (
        <div className="spec-block__source">
          <SourceMark service={p.service} />
          <b>{p.title}</b>
          {p.count && <small>{p.count}</small>}
        </div>
      );
    case "agenda":
      return (
        <div className="spec-block__agenda">
          <ol>
            {p.items.map((e, i) => (
              // Events of one day have no id but their place.
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <li key={i}>
                <time>{e.time}</time>
                <div className="spec-block__event" data-tone={e.tone}>
                  <b>{e.title}</b>
                  {e.sub && <small>{e.sub}</small>}
                </div>
              </li>
            ))}
          </ol>
          {(p.note || p.link) && (
            <p className="spec-block__agenda-foot">
              {p.note}
              {p.link && (
                <>
                  {p.note ? " " : null}
                  <button type="button" className="ac-link" onClick={() => p.link && acts.open(p.link.open)}>
                    {p.link.label}
                  </button>
                </>
              )}
            </p>
          )}
        </div>
      );
    case "tags":
      return (
        <div className="spec-block__tags">
          {p.items.map((tag, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: tags have no id but their place
            <span key={i} data-lead={i === 0 || undefined}>
              {tag}
            </span>
          ))}
        </div>
      );
    case "hook":
      return (
        <div className="spec-block__hook">
          {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
          <p>
            <Marked text={p.text} />
          </p>
        </div>
      );
    case "hooks":
      return <HookPicker part={p} values={values} />;
    case "ideas":
      return <IdeasDeck part={p} values={values} />;
    case "slides":
      return <Slides part={p} values={values} />;
    case "poster": {
      const card = (
        <div className="spec-block__poster">
          {p.eyebrow && <span className="spec-block__poster-eyebrow">{p.eyebrow}</span>}
          <b className="spec-block__poster-title">
            <Marked text={p.title} />
          </b>
          {p.sub && <span className="spec-block__poster-sub">{p.sub}</span>}
          {p.button && <span className="spec-block__poster-button">{p.button}</span>}
        </div>
      );
      if (!p.art) return card;
      return (
        <div className="spec-block__poster-wrap">
          {card}
          <small className="spec-block__poster-art">
            {p.artPrefix}: {p.art}
          </small>
        </div>
      );
    }
    case "fields":
      return (
        <dl className="spec-block__fields">
          {p.items.map((f, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one list, in order
            <div key={i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "copy":
      return <CopyText part={p} values={values} />;
    case "timeline":
      return <Timeline part={p} values={values} />;
    case "schedule_grid":
      return <ScheduleGridPart part={p} values={values} speak={approving(speak, `${p.key}.commit`, p.commitLabel)} />;
    case "art_review":
      return <ArtReviewPart part={p} values={values} speak={approving(speak, `${p.key}.approve`, p.approveLabel)} />;
    case "ad_preview":
      return <AdPreviewPart part={p} />;
    case "channel_draft":
      return <ChannelDraftPart part={p} values={values} speak={approving(speak, `${p.key}.send`, p.approveLabel)} />;
    case "meeting_actions":
      return <MeetingActionsPart part={p} values={values} speak={speak} />;
    case "scope_builder":
      return <ScopeBuilderPart part={p} values={values} />;
    case "compare":
      return <ComparePart part={p} values={values} speak={speak} />;
    case "checklist":
      return <ChecklistPart part={p} values={values} speak={speak} />;
    case "references":
      return <ReferencesPart part={p} values={values} speak={speak} />;
    case "video_templates":
      return <VideoTemplates part={p} />;
  }
}

function findCopyPart(list: BlockViewPart[]): Extract<BlockViewPart, { kind: "copy" }> | null {
  for (const p of list) {
    if (p.kind === "copy") return p;
    if ("parts" in p) {
      const found = findCopyPart(p.parts);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Editing styles side by side, each with its moving preview: "Usar estilo" answers the agent with the style's name and
 * id, and the row under them offers a reference video instead.
 */
function VideoTemplates({ part: p }: { part: Extract<BlockViewPart, { kind: "video_templates" }> }) {
  const speak = useContext(Say);
  const referenceKey = `${p.key}.reference`;
  const referenceSaid = speak.said.has(referenceKey);
  return (
    <div className="sb-vt">
      {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
      {p.prompt && <p className="sb-vt__prompt">{p.prompt}</p>}
      <ul className="sb-vt__grid">
        {p.items.map((item) => {
          const key = `${p.key}.${item.id}`;
          const said = speak.said.has(key);
          return (
            <li key={item.id} className="sb-vt__card" data-recommended={item.recommended || undefined}>
              <div className="sb-vt__media" data-aspect={item.aspect}>
                <img className="sb-vt__backdrop" src={item.previewUrl} alt="" aria-hidden="true" loading="lazy" />
                <img className="sb-vt__gif" src={item.previewUrl} alt={item.name} loading="lazy" decoding="async" />
                <span className="sb-vt__aspect">{item.aspect}</span>
                {item.recommended && <span className="sb-vt__pill">{p.words.recommended}</span>}
              </div>
              <div className="sb-vt__body">
                <b className="sb-vt__name">{item.name}</b>
                {item.summary && <p className="sb-vt__summary">{item.summary}</p>}
                {item.tags.length > 0 && (
                  <div className="sb-vt__tags">
                    {item.tags.map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                  </div>
                )}
                <div className="sb-vt__foot">
                  <Button
                    className="sb-vt__use"
                    variant={item.recommended && !said ? "primary" : "default"}
                    size="sm"
                    icon={said ? "check" : undefined}
                    disabled={said || speak.busy}
                    onClick={() => speak.say(key, item.say)}
                  >
                    {said ? <SaidLabel /> : p.words.use}
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {p.allowReference && (
        <div className="sb-vt__reference">
          <Button
            variant="ghost"
            size="sm"
            icon={referenceSaid ? "check" : "upload"}
            disabled={referenceSaid || speak.busy}
            onClick={() => speak.say(referenceKey, p.words.referenceSay)}
          >
            {referenceSaid ? <SaidLabel /> : p.words.reference}
          </Button>
        </div>
      )}
    </div>
  );
}

/** A text with its marked words highlighted in the agent's color. */
function Marked({ text }: { text: MarkedText }) {
  return (
    <>
      {text.before}
      {text.mark && <mark>{text.mark}</mark>}
      {text.after}
    </>
  );
}

/** Filterable, multi-selectable post ideation deck ("Mesa de Pautas") with batch handoffs. */
function IdeasDeck({ part: p, values }: { part: Extract<BlockViewPart, { kind: "ideas" }>; values: Values }) {
  const speak = useContext(Say);
  const viewer = useContext(CurrentUser);
  const [filter, setFilter] = useState("all");
  const activeFilter = filter !== "all" && p.filters.includes(filter) ? filter : "all";
  const shown = activeFilter === "all" ? p.items : p.items.filter((x) => x.group === activeFilter);
  const toggle = (id: string) => {
    const next = p.selectedIds.includes(id) ? p.selectedIds.filter((x) => x !== id) : [...p.selectedIds, id];
    const patch: Record<string, unknown> = { [p.stateKey]: next };
    if (p.collaborative && viewer) {
      patch[p.voteKey] = { ...p.voteMap, [viewer.id]: { name: viewer.name, pick: next } };
    }
    values.set(patch);
  };
  const devKey = `${p.key}.develop`;
  const schedKey = `${p.key}.schedule`;
  const devSaid = speak.said.has(devKey);
  const schedSaid = speak.said.has(schedKey);
  return (
    <div className="spec-block__ideas-wrap">
      {(p.label || p.note || p.filters.length > 0) && (
        <div className="spec-block__ideas-head">
          {(p.label || p.note) && (
            <div className="spec-block__ideas-titles">
              {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
              {p.note && <p className="spec-block__note">{p.note}</p>}
            </div>
          )}
          {p.filters.length > 0 && (
            <div className="spec-block__filters">
              <button
                type="button"
                className="spec-block__filter"
                aria-pressed={activeFilter === "all"}
                onClick={() => setFilter("all")}
              >
                {p.words.all} ({p.items.length})
              </button>
              {p.filters.map((group) => (
                <button
                  key={group}
                  type="button"
                  className="spec-block__filter"
                  aria-pressed={activeFilter === group}
                  onClick={() => setFilter(group)}
                >
                  {group}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="spec-block__ideas">
        {shown.map((item) => (
          // Card holds structured thesis/metadata alongside the toggle checkbox.
          // biome-ignore lint/a11y/useSemanticElements: structured selectable card
          <div
            key={item.id}
            className="spec-block__idea"
            role="checkbox"
            tabIndex={0}
            aria-checked={item.selected}
            data-on={item.selected || undefined}
            onClick={() => toggle(item.id)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              toggle(item.id);
            }}
          >
            <div className="spec-block__idea-top">
              <div className="spec-block__idea-badges">
                <span className="spec-block__idea-fmt">{item.format}</span>
                {item.funnel && <span className="spec-block__idea-funnel">{item.funnel}</span>}
              </div>
              <div className="spec-block__idea-right">
                {p.collaborative && <VoterStack voters={item.voters} />}
                <span className="spec-block__idea-check" aria-hidden="true">
                  {item.selected && <Icon name="check" size={14} />}
                </span>
              </div>
            </div>
            <b className="spec-block__idea-title">{item.title}</b>
            {item.thesis && (
              <p className="spec-block__idea-thesis">
                <span>{p.words.thesisLabel}:</span> {item.thesis}
              </p>
            )}
            {(item.signal || item.owner) && (
              <div className="spec-block__idea-foot">
                <span className="spec-block__idea-signal">{item.signal}</span>
                {item.owner && <span className="spec-block__idea-owner">→ {item.owner}</span>}
              </div>
            )}
          </div>
        ))}
      </div>
      {p.showActions && (
        <div className="spec-block__ideas-foot">
          <div className="spec-block__ideas-btns">
            <Button
              variant={devSaid ? "default" : "primary"}
              size="sm"
              icon={devSaid ? "check" : undefined}
              disabled={devSaid || speak.busy || p.selectedCount === 0}
              onClick={() => speak.say(devKey, p.developSay, p.developLabel, true)}
            >
              {devSaid ? <SaidLabel /> : p.developLabel}
            </Button>
            {p.scheduleLabel && (
              <Button
                variant="default"
                size="sm"
                icon={schedSaid ? "check" : undefined}
                disabled={schedSaid || speak.busy || p.selectedCount === 0}
                onClick={() => speak.say(schedKey, p.scheduleSay, p.scheduleLabel ?? undefined, true)}
              >
                {schedSaid ? <SaidLabel /> : p.scheduleLabel}
              </Button>
            )}
          </div>
          <span className="spec-block__ideas-count">{p.words.selectedCount}</span>
        </div>
      )}
    </div>
  );
}

/** Reactive A/B/C hook switcher bound to `name` in shared block state, with optional team vote stack. */
function HookPicker({ part: p, values }: { part: Extract<BlockViewPart, { kind: "hooks" }>; values: Values }) {
  const viewer = useContext(CurrentUser);
  const pickHook = (text: string) => {
    const patch: Record<string, unknown> = { [p.name]: text };
    if (p.collaborative && viewer) {
      patch[p.voteKey] = { ...p.voteMap, [viewer.id]: { name: viewer.name, pick: text } };
    }
    values.set(patch);
  };
  return (
    <div className="spec-block__hooks-wrap">
      <div className="spec-block__hooks-head">
        {p.label ? <div className="spec-block__eyebrow">{p.label}</div> : <span />}
        <div className="sb-hook-meta">
          {p.collaborative && p.majorityLabel && <span className="sb-pill">{p.majorityLabel}</span>}
          <ChangeNote change={values.changes[p.name]} />
          <span className="spec-block__hooks-count">{p.words.anglesCount}</span>
        </div>
      </div>
      <div className="spec-block__hooks" role="radiogroup" aria-label={p.label || p.words.anglesCount}>
        {p.items.map((item) => (
          // biome-ignore lint/a11y/useSemanticElements: radio button inside custom studio selector grid
          <button
            key={item.letter}
            type="button"
            role="radio"
            aria-checked={item.selected}
            className="spec-block__hook-opt"
            data-on={item.selected || undefined}
            onClick={() => pickHook(item.text)}
          >
            <div className="sb-hook-top">
              <span className="spec-block__hook-angle">
                {item.letter} · {item.angle}
                {item.recommended ? ` · ${p.words.recommended}` : ""}
              </span>
              {p.collaborative && item.voters.length > 0 && (
                <div className="sb-hook-voters">
                  <VoterStack voters={item.voters} />
                  <span className="sb-vote-num">{p.words.voteCount(item.voters.length)}</span>
                </div>
              )}
            </div>
            <b>{item.text}</b>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Carousel slides in studio rail (with optional inline slide editing) or Instagram feed preview with caption fold. */
function Slides({ part, values }: { part: Extract<BlockViewPart, { kind: "slides" }>; values: Values }) {
  const { i18n } = useTranslation();
  const caption = useContext(CopyCaption);
  const [mode, setMode] = useState<"studio" | "feed">("studio");
  const [editing, setEditing] = useState<number | null>(null);
  const [feedAt, setFeedAt] = useState(0);
  const [expanded, setExpanded] = useState(false);

  const safeFeedAt = Math.min(feedAt, Math.max(0, part.items.length - 1));
  const feedSlide = part.items[safeFeedAt];
  const editSlide = editing !== null ? part.items[editing] : undefined;

  const updateSlide = (index: number, patch: Partial<SlideEdit>) => {
    const base = part.items[index];
    if (!base) return;
    const rawCurrent = values.state[part.stateKey];
    const nextMap: Record<string, SlideEdit> =
      typeof rawCurrent === "object" && rawCurrent !== null && !Array.isArray(rawCurrent)
        ? { ...(rawCurrent as Record<string, SlideEdit>) }
        : {};
    const prev = nextMap[String(index)] ?? {};
    const nextTitle = patch.title !== undefined ? patch.title : (prev.title ?? base.title);
    const nextText = patch.text !== undefined ? patch.text : (prev.text ?? base.text);
    const nextArt = patch.art !== undefined ? patch.art : (prev.art ?? base.art);
    const entry: SlideEdit = {};
    if (nextTitle !== base.baseTitle) entry.title = nextTitle;
    if (nextText !== base.baseText) entry.text = nextText;
    if (nextArt !== base.baseArt) entry.art = nextArt;
    if (Object.keys(entry).length === 0) delete nextMap[String(index)];
    else nextMap[String(index)] = entry;
    values.set({ [part.stateKey]: nextMap });
  };

  const resetSlide = (index: number) => {
    const rawCurrent = values.state[part.stateKey];
    const nextMap: Record<string, SlideEdit> =
      typeof rawCurrent === "object" && rawCurrent !== null && !Array.isArray(rawCurrent)
        ? { ...(rawCurrent as Record<string, SlideEdit>) }
        : {};
    delete nextMap[String(index)];
    values.set({ [part.stateKey]: nextMap });
  };

  const studio = useMemo(() => copyStudioWords(i18n.language), [i18n.language]);
  const captionFold = useMemo(() => (caption ? instagramCaptionFold(caption) : null), [caption]);

  return (
    <div className="spec-block__slides-wrap">
      {(part.label || part.preview === "instagram") && (
        <div className="spec-block__slides-head">
          <div className="spec-block__slides-meta">
            {part.label && <div className="spec-block__eyebrow">{part.label}</div>}
            {part.editable && mode === "studio" && editing === null && (
              <small className="spec-block__slides-hint">{part.words.editSlideHint}</small>
            )}
          </div>
          {part.preview === "instagram" && (
            <Segmented
              size="sm"
              label={part.label || part.words.feedMode}
              value={mode}
              onValueChange={(v) => setMode(v as "studio" | "feed")}
              options={[
                { value: "studio", label: part.words.studioMode },
                { value: "feed", label: part.words.feedMode },
              ]}
            />
          )}
        </div>
      )}
      {mode === "studio" ? (
        <>
          <ol className="spec-block__slides">
            {part.items.map((x, i) => {
              const inner = (
                <>
                  <span className="spec-block__slide-n">
                    <span>
                      {String(i + 1).padStart(2, "0")}
                      {x.tag && ` · ${x.tag}`}
                    </span>
                    {x.edited && <span className="spec-block__slide-edited">{part.words.edited}</span>}
                  </span>
                  <b>{x.title}</b>
                  {x.text && <small>{x.text}</small>}
                  {x.art && (
                    <span className="spec-block__slide-art">
                      {part.words.artPrefix}: {x.art}
                    </span>
                  )}
                </>
              );
              return (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: the slides of one carousel, in order
                  key={i}
                  data-tagged={x.tag ? "" : undefined}
                  data-first={i === 0 || undefined}
                  data-editing={(part.editable && editing === i) || undefined}
                  data-edited={x.edited || undefined}
                >
                  {part.editable ? (
                    <button
                      type="button"
                      className="spec-block__slide-hit"
                      aria-expanded={editing === i}
                      onClick={() => setEditing(editing === i ? null : i)}
                    >
                      {inner}
                    </button>
                  ) : (
                    inner
                  )}
                </li>
              );
            })}
          </ol>
          {part.editable && editing !== null && editSlide && (
            <div className="spec-block__slide-editor">
              <div className="spec-block__slide-editor-head">
                <b>
                  {String(editing + 1).padStart(2, "0")}
                  {editSlide.tag ? ` · ${editSlide.tag}` : ""}
                </b>
                <div className="spec-block__slide-editor-acts">
                  {editSlide.edited && (
                    <Button variant="ghost" size="sm" icon="undo" onClick={() => resetSlide(editing)}>
                      {part.words.reset}
                    </Button>
                  )}
                  <Button variant="default" size="sm" icon="check" onClick={() => setEditing(null)}>
                    {part.words.doneEditing}
                  </Button>
                </div>
              </div>
              <div className="spec-block__slide-editor-fields">
                <Field label={part.words.slideTitleLabel}>
                  <Input
                    value={editSlide.title}
                    maxLength={200}
                    onChange={(e) => updateSlide(editing, { title: e.target.value })}
                  />
                </Field>
                <Field label={part.words.slideTextLabel}>
                  <Textarea
                    value={editSlide.text}
                    maxLength={400}
                    onChange={(e) => updateSlide(editing, { text: e.target.value })}
                  />
                </Field>
                <Field label={part.words.slideArtLabel}>
                  <Input
                    value={editSlide.art}
                    maxLength={240}
                    onChange={(e) => updateSlide(editing, { art: e.target.value })}
                  />
                </Field>
              </div>
            </div>
          )}
        </>
      ) : (
        feedSlide && (
          <div className="spec-block__ig">
            <div className="spec-block__ig-head">
              <span className="spec-block__ig-ava" aria-hidden="true" />
              <b>{part.account || "@marca"}</b>
              <span className="spec-block__ig-pos">
                {safeFeedAt + 1}/{part.items.length}
              </span>
            </div>
            <div className="spec-block__ig-stage">
              {feedSlide.tag && <span className="spec-block__ig-tag">{feedSlide.tag}</span>}
              <b>{feedSlide.title}</b>
              {feedSlide.text && <p>{feedSlide.text}</p>}
            </div>
            {part.items.length > 1 && (
              <div className="spec-block__ig-nav">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="chevronLeft"
                  aria-label="←"
                  disabled={safeFeedAt === 0}
                  onClick={() => setFeedAt((n) => Math.max(0, n - 1))}
                />
                <div className="spec-block__ig-dots" aria-hidden="true">
                  {part.items.map((_, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: dots track slide position in order
                    <span key={i} data-on={i === safeFeedAt || undefined} />
                  ))}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="chevronRight"
                  aria-label="→"
                  disabled={safeFeedAt >= part.items.length - 1}
                  onClick={() => setFeedAt((n) => Math.min(part.items.length - 1, n + 1))}
                />
              </div>
            )}
            {captionFold && caption && (
              <div className="spec-block__ig-cap">
                <p>
                  <b>{part.account ? part.account.replace(/^@/, "") : "marca"}</b>{" "}
                  {expanded || !captionFold.truncated ? (
                    caption
                  ) : (
                    <>
                      {captionFold.preview}{" "}
                      <button type="button" className="spec-block__ig-more" onClick={() => setExpanded(true)}>
                        {part.words.moreFold}
                      </button>
                    </>
                  )}
                </p>
                <small className="spec-block__fold" data-fit={captionFold.fitsHook || undefined}>
                  {captionFold.fitsHook ? studio.hookFitsFold : studio.hookOverFold(captionFold.firstLineLen)}
                </small>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}

/** Text to paste as is (a caption), with optional inline edit, fold indicator and Copy button. */
function CopyText({ part, values }: { part: Extract<BlockViewPart, { kind: "copy" }>; values: Values }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="spec-block__copy">
      <div className="spec-block__copy-head">
        <span className="spec-block__copy-title">
          <span className="spec-block__eyebrow">{part.label}</span>
          {part.edited && <span className="spec-block__slide-edited">{part.words.edited}</span>}
        </span>
        <span className="spec-block__copy-acts">
          {part.editable && part.edited && (
            <Button variant="ghost" size="sm" icon="undo" onClick={() => values.set({ [part.stateKey]: null })}>
              {part.words.reset}
            </Button>
          )}
          {part.editable && (
            <Button variant="ghost" size="sm" icon={editing ? "check" : "edit"} onClick={() => setEditing((v) => !v)}>
              {editing ? part.words.doneEditing : part.words.edit}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon={copied ? "check" : "copy"}
            onClick={() => void copyText(part.text, () => setCopied(true))}
          >
            {copied ? t("blocks.copied") : t("blocks.copy")}
          </Button>
        </span>
      </div>
      {editing && part.editable ? (
        <Textarea
          value={part.text}
          maxLength={2200}
          onChange={(e) => values.set({ [part.stateKey]: e.target.value })}
        />
      ) : (
        <p>{part.text}</p>
      )}
      {part.fold && (
        <small className="spec-block__fold" data-fit={part.fold.fitsHook || undefined}>
          {part.fold.hint}
        </small>
      )}
    </div>
  );
}

/** Reel script timeline with Storyboard, clean Teleprompter reading mode, and scene-by-scene cut review. */
function Timeline({ part: p, values }: { part: Extract<BlockViewPart, { kind: "timeline" }>; values: Values }) {
  const { t } = useTranslation();
  const source = useContext(BlockSource);
  const [mode, setMode] = useState<"storyboard" | "teleprompter">("storyboard");
  const [copied, setCopied] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [burned, setBurned] = useState(true);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!playing || p.items.length < 2) return;
    const timer = setInterval(() => {
      setActiveIdx((i) => (i + 1) % p.items.length);
    }, 1400);
    return () => clearInterval(timer);
  }, [playing, p.items.length]);

  const safeIdx = Math.min(activeIdx, Math.max(0, p.items.length - 1));
  const activeBeat = p.items[safeIdx];
  const progressPct = p.items.length > 0 ? Math.round(((safeIdx + 1) / p.items.length) * 100) : 100;

  const toggleSceneFlag = (idx: number) => {
    const raw = values.state[p.stateKey];
    const obj = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const prev =
      typeof obj.flagged === "object" && obj.flagged !== null && !Array.isArray(obj.flagged)
        ? { ...(obj.flagged as Record<string, string>) }
        : {};
    if (prev[String(idx)]) delete prev[String(idx)];
    else prev[String(idx)] = "1";
    values.set({ [p.stateKey]: { ...obj, flagged: prev } });
  };

  return (
    <div className="spec-block__timeline">
      {(p.label || p.pace || p.teleprompter || p.reviewable) && (
        <div className="spec-block__tl-head">
          <div className="spec-block__tl-meta">
            {p.label && <div className="spec-block__eyebrow">{p.label}</div>}
            {p.pace && <span className="spec-block__tl-pace">{p.pace}</span>}
          </div>
          <div className="spec-block__tl-acts">
            {p.reviewable && (
              <Button variant="ghost" size="sm" onClick={() => setBurned((b) => !b)}>
                {burned ? p.words.burnedCaptionsOn : p.words.burnedCaptionsOff}
              </Button>
            )}
            {p.teleprompter && (
              <Segmented
                size="sm"
                label={p.label || p.words.teleprompterMode}
                value={mode}
                onValueChange={(v) => setMode(v as "storyboard" | "teleprompter")}
                options={[
                  { value: "storyboard", label: p.words.storyboardMode },
                  { value: "teleprompter", label: p.words.teleprompterMode },
                ]}
              />
            )}
            <Button
              variant="ghost"
              size="sm"
              icon={copied ? "check" : "copy"}
              onClick={() => void copyText(p.spokenScript, () => setCopied(true))}
            >
              {copied ? t("blocks.copied") : p.words.copyScript}
            </Button>
          </div>
        </div>
      )}
      {p.reviewable && activeBeat && (
        <div className="sb-cut-stage">
          <div className="sb-cut-top">
            <span className="sb-pill">
              {activeBeat.time}
              {activeBeat.stage ? ` · ${activeBeat.stage}` : ""}
            </span>
            {activeBeat.note && <small className="sb-studio-sub">{activeBeat.note}</small>}
          </div>
          <b className="sb-cut-line">{activeBeat.text}</b>
          {burned && activeBeat.screen && <span className="sb-cut-burned">{activeBeat.screen}</span>}
          <div className="spec-block__track">
            <span style={{ width: `${progressPct}%` }} />
          </div>
          <div className="sb-cut-foot">
            <Button variant="default" size="sm" onClick={() => setPlaying((v) => !v)}>
              {playing ? p.words.cutPause : p.words.cutPlay}
            </Button>
            <small className="sb-studio-sub">
              {safeIdx + 1}/{p.items.length} · {p.durationSec}s
            </small>
          </div>
        </div>
      )}
      {p.style && <p className="spec-block__tl-style">{p.style}</p>}
      {mode === "storyboard" || !p.teleprompter ? (
        <ol>
          {p.items.map((x, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: beats stay ordered within a script
              key={i}
              data-lead={(p.reviewable ? i === safeIdx : i === 0) || undefined}
              data-flagged={x.flagged || undefined}
            >
              <button type="button" className="sb-tl-jump" onClick={() => setActiveIdx(i)}>
                <span className="spec-block__time">{x.time}</span>
              </button>
              <span className="spec-block__beat">
                {x.stage && <span className="spec-block__stage">{x.stage}</span>}
                {x.text}
                {x.note && <small>{x.note}</small>}
              </span>
              {p.reviewable ? (
                <Button variant={x.flagged ? "primary" : "ghost"} size="sm" onClick={() => toggleSceneFlag(i)}>
                  {x.flagged ? p.words.sceneFlag : p.words.sceneOk}
                </Button>
              ) : (
                x.screen && <span className="spec-block__screen">{x.screen}</span>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <div className="spec-block__prompter">
          {p.items.map((x, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs of the spoken script, in order
            <p key={i}>{x.text}</p>
          ))}
        </div>
      )}
      {source && <StoryboardPreview key={`${source.id}@${source.version}:${p.key}`} {...source} part={p.key} />}
    </div>
  );
}

function DoneLabel() {
  const { t } = useTranslation();
  return <>{t("blocks.done")}</>;
}

function SaidLabel() {
  const { t } = useTranslation();
  return <>{t("blocks.said")}</>;
}

function MoreLabel() {
  const { t } = useTranslation();
  return <>{t("blocks.more")}</>;
}

/** The block's answer, large. A value the server just drew rolls into place, the same moment for everyone. */
function Result({ label, text, change }: { label: string; text: string; change: BlockChange | undefined }) {
  const first = useRef(true);
  const [roll, setRoll] = useState(0);
  // A new draw is a new `at`.
  const drawnAt = change?.drawn ? change.at : null;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (drawnAt) setRoll((n) => n + 1);
  }, [drawnAt]);
  return (
    <div className="spec-block__result">
      <span>{label}</span>
      <b key={roll} data-roll={roll > 0 || undefined} aria-live="polite">
        {text}
      </b>
    </div>
  );
}

/** A chart in the block, in the style of a message's chart, with a table fallback. */
function BlockChart({ part }: { part: Extract<BlockViewPart, { kind: "chart" }> }) {
  const { t } = useTranslation();
  const [table, setTable] = useState(false);
  const card = useRef<HTMLElement>(null);
  useMotionCue(card, table, "tab");
  const spec: ChartSpec = {
    type: part.chart,
    title: part.label,
    labels: part.labels,
    series: [{ name: "", values: part.values }],
    ...(part.unit ? { unit: part.unit } : {}),
  };
  const source = useContext(BlockSource);
  const change = useBarChange(spec, source ? JSON.stringify([source.orgId, source.id, part.key]) : undefined);
  const enough =
    part.chart === "bar"
      ? part.values.length >= 1
      : part.values.length >= 2 && (part.chart !== "pie" || part.values.some((v) => v > 0));
  if (!part.values.length) return null;
  return (
    <figure ref={card} className="spec-block__chart">
      <figcaption className="ac-actline">
        <span className="spec-block__title">{part.label}</span>
        {enough && (
          <Button variant="ghost" size="sm" aria-pressed={table} onClick={() => setTable((show) => !show)}>
            {t("common.table")}
          </Button>
        )}
        <PinPart path={part.key} />
      </figcaption>
      {table || !enough ? (
        <ChartTable spec={spec} change={change} />
      ) : (
        <>
          <ChartView spec={spec} change={change} />
          <BarChanges spec={spec} change={change} />
        </>
      )}
    </figure>
  );
}
