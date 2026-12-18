import { type BlockChange, newClientId, useArtifact, useBlockReply, useKeepBlock, useSharedBlock } from "@talos/client";
import {
  type BlockEvent,
  type BlockHost,
  blockEvent,
  blockPage,
  DRAFT_SETTLE_MS,
  inlineBlockHeight,
} from "@talos/client/lib/blocks";
import { formatTime } from "@talos/client/lib/format";
import { PAGE_SANDBOX } from "@talos/client/lib/isolated-page";
import { Button, Menu, MenuItem, Spinner } from "@talos/ui";
import { chartRamp } from "@talos/ui/sky/chart";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useArtifactViewer } from "@/components/artifacts/ArtifactViewer";
import { usePageUrl } from "@/components/artifacts/HtmlFrame";
import { SaveAsApp, useSaveAsAppAction } from "@/components/local-apps/SaveAsApp";
import { useLocalAppsWords } from "@/components/local-apps/words";
import { useOrg } from "@/components/org-context";
import { CardSky, colorOf } from "@/components/Sky";
import { useLocalAppsOn } from "@/components/sidebar-setup-hooks";
import { useDirectory } from "@/hooks/useDirectory";
import { useReveal } from "@/hooks/useReveal";
import { useDarkTheme } from "@/lib/grow";
import { useToast } from "@/lib/toast";
import { McpAppCard } from "./McpAppCard";
import { useNearScreen } from "./near-screen";
import "./blocks.css";

const LazySpecBlock = lazy(() => import("./SpecBlock").then((m) => ({ default: m.SpecBlock })));

/**
 * In the conversation a block starts this tall while its page is measured: the chat never jumps while it loads.
 * A shorter page then takes its own height; a taller one is cut here with a fade and "Show all" opens it in place.
 */
const INLINE_HEIGHT = 420;

type Kept = { height?: number; open?: boolean; sent?: { text: string; at: string }; run?: boolean };
/**
 * What stays when a frame goes away (scrolled out, opened big). Its state is everyone's and lives on the server
 * (`useSharedBlock`); this is only how tall it was, whether it was shown whole and what this person sent from it.
 */
const kept = new Map<string, Kept>();
const keptOf = (key: string): Kept => {
  const found = kept.get(key);
  if (found) return found;
  const fresh: Kept = {};
  kept.set(key, fresh);
  return fresh;
};

/** What a running page is told: everyone's state, without what this person is still changing. */
type ForPage = { state: Record<string, unknown>; who: Record<string, BlockChange> };

/** Our font for a block, inlined: it has no network. Loaded once, and a block just uses the system's if it fails. */
let fontFace: Promise<string> | null = null;
function loadFontFace() {
  fontFace ??= import("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline")
    .then(
      (m: { default: string }) =>
        `@font-face{font-family:Geist;font-weight:100 900;font-display:swap;src:url(${m.default}) format("woff2")}`,
    )
    .catch(() => "");
  return fontFace;
}

/** The sandboxed frame: the page, how tall it says it is, what it proposes. */
function BlockFrame({
  blockKey,
  html,
  title,
  color,
  initialHeight,
  shared,
  rev,
  scrolls,
  onEvent,
  onFailed,
}: {
  blockKey: string;
  html: string;
  title: string;
  color: Parameters<typeof chartRamp>[0];
  /** Until the page says how tall it is. The frame then takes the page's whole height (never a scroll inside). */
  initialHeight: number;
  /** Everyone's state; the page starts from it and is told each time it moves (`rev`). */
  shared: ForPage | null;
  rev: number;
  /** Only its own screen scrolls the page; in the conversation the fade and "Ver mais" do that instead. */
  scrolls: boolean;
  onEvent: (e: BlockEvent) => void;
  onFailed: () => void;
}) {
  const { i18n, t } = useTranslation();
  const dark = useDarkTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const [face, setFace] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(keptOf(blockKey).height ?? 0);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const sharedRef = useRef(shared);
  sharedRef.current = shared;

  useEffect(() => {
    let alive = true;
    void loadFontFace().then((css) => {
      if (alive) setFace(css);
    });
    return () => {
      alive = false;
    };
  }, []);

  // The page is built once per block: a new theme is sent to it, and a rebuild would lose what the person set.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const page = useMemo(() => {
    if (face === null) return null;
    const host: BlockHost = {
      theme: dark ? "dark" : "light",
      ramp: chartRamp(color),
      locale: i18n.language,
      labels: { send: t("blocks.send"), more: t("blocks.more"), thousand: t("blocks.thousand") },
      state: sharedRef.current?.state,
      who: sharedRef.current?.who,
      fontFace: face,
    };
    return blockPage(html, host);
  }, [face, html, blockKey]);

  const { url, failed } = usePageUrl(page ?? "", ready);
  useEffect(() => {
    if (failed) onFailed();
  }, [failed, onFailed]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const event = blockEvent(e.data);
      if (!event) return;
      if (event.type === "ready") {
        setReady(true);
        // What moved while it was starting.
        if (sharedRef.current) frame.current.contentWindow?.postMessage(sharedRef.current, "*");
      }
      if (event.type === "height") {
        keptOf(blockKey).height = event.height;
        setHeight(event.height);
      }
      onEventRef.current(event);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [blockKey]);

  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ theme: dark ? "dark" : "light" }, "*");
  }, [dark]);

  // Someone changed the block: everyone's page shows it at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rev` is when it moved; the values come from the ref
  useEffect(() => {
    if (sharedRef.current) frame.current?.contentWindow?.postMessage(sharedRef.current, "*");
  }, [rev]);

  if (!page || !url) return <div className="live-block__room" style={{ height: height || initialHeight }} />;
  return (
    <iframe
      ref={frame}
      className="live-block__frame"
      src={url}
      title={title}
      sandbox={PAGE_SANDBOX}
      referrerPolicy="no-referrer"
      scrolling={scrolls ? undefined : "no"}
      style={{ height: height || initialHeight }}
    />
  );
}

/**
 * A live block that is the agent's own page (ADR 0113): what no part of ours could show (a game, a free drawing).
 * It runs only when the person asks, in its frame, and under it, outside the frame, sits what would go back to the
 * agent and the button that sends it. The page only proposes: it can't reach this button, and the person reads the
 * text before it goes.
 */
export function LiveBlock({
  id,
  version,
  title,
  html,
  agentId,
  big = false,
}: {
  id: string;
  version: number;
  title: string;
  html: string;
  agentId: string;
  big?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.anyAgent(agentId);
  const blockKey = `${id}@${version}`;
  // The same page can measure differently in the conversation and in the viewer, whose widths are not the same.
  const heightKey = `${blockKey}:${big ? "big" : "inline"}`;
  const { ref, near } = useNearScreen<HTMLDivElement>();
  const [draft, setDraft] = useState<Extract<BlockEvent, { type: "draft" }> | null>(null);
  const [broken, setBroken] = useState(false);
  const [sent, setSent] = useState(keptOf(blockKey).sent ?? null);
  const [height, setHeight] = useState(keptOf(heightKey).height ?? 0);
  const [open, setOpen] = useState(keptOf(blockKey).open ?? false);
  const shown = useRef<HTMLDivElement>(null);
  const reveal = useReveal(shown, open);
  const [run, setRun] = useState(big || (keptOf(blockKey).run ?? false));
  const changedAt = useRef(0);
  // Taller than the card: cut with a fade, "Ver mais" under it, which opens it whole for good.
  const tall = !big && height > INLINE_HEIGHT;
  const openWhole = () => {
    reveal();
    keptOf(blockKey).open = true;
    setOpen(true);
  };
  const reply = useBlockReply(org.id, id);
  const shared = useSharedBlock(org.id, id, version);
  const toast = useToast();

  const say = (text: string, then?: () => void) =>
    reply.mutate(
      { text, clientId: newClientId() },
      { onSuccess: then, onError: () => toast.show(t("blocks.sendFailed"), "error") },
    );

  const onEvent = (e: BlockEvent) => {
    if (e.type === "height") setHeight(e.height);
    if (e.type === "state") shared.fromPage(e.state, e.used);
    if (e.type === "draw") void shared.draw(e.name, e.options);
    if (e.type !== "draft") return;
    setDraft((old) => {
      if (old?.text !== e.text) changedAt.current = Date.now();
      return e;
    });
  };

  const send = () => {
    if (!draft?.ready || reply.isPending) return;
    // A page can't swap the words under a click: a text that just changed needs a moment on screen.
    if (Date.now() - changedAt.current < DRAFT_SETTLE_MS) return;
    const text = draft.text;
    say(text, () => {
      const done = { text, at: new Date().toISOString() };
      keptOf(blockKey).sent = done;
      setSent(done);
    });
  };

  if (!run) {
    return (
      <div className="live-block__gate">
        <span>
          <b>{t("blocks.pageTitle")}</b>
          <small>{t("blocks.pageBody")}</small>
        </span>
        <Button
          size="sm"
          onClick={() => {
            keptOf(blockKey).run = true;
            setRun(true);
          }}
        >
          {t("blocks.runPage")}
        </Button>
      </div>
    );
  }

  if (broken) {
    return (
      <div className="live-block__broken">
        <span>
          <b>{t("blocks.brokenTitle")}</b>
          <small>{t("blocks.brokenBody")}</small>
        </span>
        <Button size="sm" disabled={reply.isPending} onClick={() => say(t("blocks.retryText"))}>
          {t("blocks.retry")}
        </Button>
      </div>
    );
  }

  const same = sent !== null && sent.text === draft?.text;
  const inlineHeight = inlineBlockHeight(height, INLINE_HEIGHT, open);
  return (
    <div ref={ref}>
      <div
        ref={shown}
        className="live-block__view"
        data-cut={(tall && !open) || undefined}
        style={big ? undefined : { height: inlineHeight }}
      >
        {(near || big) && shared.loaded ? (
          <BlockFrame
            blockKey={heightKey}
            html={html}
            title={title}
            color={colorOf(agent)}
            initialHeight={INLINE_HEIGHT}
            shared={shared.forPage}
            rev={shared.block?.rev ?? 0}
            scrolls={big}
            onEvent={onEvent}
            onFailed={() => setBroken(true)}
          />
        ) : (
          <div
            className="live-block__room"
            style={{ height: big ? (keptOf(heightKey).height ?? INLINE_HEIGHT) : "100%" }}
          />
        )}
      </div>
      {tall && !open && (
        <div className="live-block__more">
          <Button variant="ghost" size="sm" icon="chevronDown" onClick={openWhole}>
            {t("channel.long.more")}
          </Button>
        </div>
      )}
      {same ? (
        <div className="live-block__foot">
          <span className="live-block__sent">
            <span className="live-block__mark" aria-hidden="true" />
            {t("blocks.sentAt", { time: formatTime(i18n.language, sent.at) })}
          </span>
        </div>
      ) : draft ? (
        <div className="live-block__foot">
          <span className="live-block__draft">
            {draft.ready ? (
              <>
                {t("blocks.goesTo", { name: agent?.name ?? t("channel.unknownAgent") })} <b>{draft.text}</b>
              </>
            ) : (
              draft.hint
            )}
          </span>
          <Button variant="primary" size="sm" disabled={!draft.ready || reply.isPending} onClick={send}>
            {draft.label}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** A block on its message: the agent's card, its title, and the block itself. */
export function LiveBlockCard({ id, version }: { id: string; version?: number }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const viewer = useArtifactViewer();
  const query = useArtifact(org.id, id, version);
  const keep = useKeepBlock(org.id, id);
  const toast = useToast();
  const localAppsOn = useLocalAppsOn();
  const localAppsWords = useLocalAppsWords();
  const saveApp = useSaveAsAppAction(org.id, id);
  const a = query.data;
  if (a?.content.kind !== "block") {
    return (
      <div className="live-block live-block--loading" aria-busy="true">
        <div className="live-block__skel-head">
          <Spinner />
          <span>{t("blocks.building")}</span>
        </div>
        <div className="live-block__skel-chips" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="live-block__skel-cards" aria-hidden="true">
          <div />
          <div />
        </div>
      </div>
    );
  }
  // A connected app's view of a call (docs/adr/doug-0133-mcp-apps-inline-cards.md), run by its own bridge.
  if (a.content.app) {
    return (
      <McpAppCard
        id={a.id}
        version={a.shownVersion}
        html={a.content.html ?? ""}
        app={a.content.app}
        inDrive={a.inDrive === true}
      />
    );
  }
  const agentId = a.createdBy.id;
  const subtitle = a.inDrive ? t("blocks.inDrive") : a.content.subtitle;
  const canSaveApp = localAppsOn && !a.content.spec && Boolean(a.content.html?.trim());
  return (
    <section className="live-block" aria-label={a.title}>
      <CardSky color={colorOf(dir.anyAgent(agentId))} />
      <header className="live-block__head ac-actline">
        <span className="live-block__titles">
          <b>{a.title}</b>
          {subtitle && <small>{subtitle}</small>}
        </span>
        <span className="ac-acts">
          {canSaveApp && <SaveAsApp orgId={org.id} artifactId={a.id} />}
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="expand"
            aria-label={t("blocks.openBig")}
            title={t("blocks.openBig")}
            onClick={() => viewer.open(a.id)}
          />
          <Menu
            align="end"
            label={t("blocks.more")}
            trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={t("blocks.more")} />}
          >
            {canSaveApp && (
              <MenuItem icon="layers" disabled={saveApp.isPending} onSelect={() => void saveApp.run()}>
                {localAppsWords.saveAsApp}
              </MenuItem>
            )}
            <MenuItem
              icon="drive"
              disabled={a.inDrive || keep.isPending}
              onSelect={() => keep.mutate(undefined, { onSuccess: () => toast.show(t("blocks.kept")) })}
            >
              {a.inDrive ? t("blocks.inDrive") : t("blocks.keep")}
            </MenuItem>
          </Menu>
        </span>
      </header>
      {a.content.spec ? (
        <Suspense fallback={null}>
          <LazySpecBlock
            id={a.id}
            version={a.shownVersion}
            currentVersion={a.version}
            spec={a.content.spec}
            agentId={agentId}
            title={a.title}
          />
        </Suspense>
      ) : (
        <LiveBlock id={a.id} version={a.shownVersion} title={a.title} html={a.content.html ?? ""} agentId={agentId} />
      )}
    </section>
  );
}
