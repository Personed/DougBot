import { useCatalog, useKeepBlock } from "@talos/client";
import { DRAFT_SETTLE_MS } from "@talos/client/lib/blocks";
import { PAGE_SANDBOX } from "@talos/client/lib/isolated-page";
import {
  createMcpAppBridge,
  MCP_APP_INITIALIZED_WAIT_MS,
  MCP_APP_PRESS_MS,
  MCP_APP_START_HEIGHT,
  type McpAppEvent,
  type McpAppHost,
  mcpAppKey,
  mcpAppPage,
  mcpAppPress,
  mcpAppStarted,
} from "@talos/client/lib/mcp-apps";
import { Button, Menu, MenuItem } from "@talos/ui";
import type { McpAppInfo } from "@talos/ui/mcp-apps";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useArtifactViewer } from "@/components/artifacts/ArtifactViewer";
import { usePageUrl } from "@/components/artifacts/HtmlFrame";
import { useChannelActions } from "@/components/channel-actions";
import { ConnectorIcon } from "@/components/connector-icon";
import { useOrg } from "@/components/org-context";
import { useDarkTheme } from "@/lib/grow";
import { useToast } from "@/lib/toast";
import { useFocusGuard } from "./focus-guard";
import { useNearScreen } from "./near-screen";
import "./blocks.css";

/** How tall each view was last, so a frame that comes back never moves the conversation. */
const heights = new Map<string, number>();

type Proposal = { type: "message"; text: string; at: number } | { type: "link"; url: string; at: number };

const proposed = (p: Proposal) => (p.type === "link" ? p.url : p.text);

/**
 * The frame has the focus and the browser saw a click or a key a moment ago (activation reaches the frames above).
 * Not enough alone: a page can take the focus by itself right after the person types beside it, so a press inside it
 * is asked for too.
 */
function actingIn(frame: HTMLIFrameElement | null) {
  return Boolean(frame) && document.activeElement === frame && navigator.userActivation?.isActive === true;
}

/**
 * The running page in its sandbox, and our side of its bridge. Mounted only while it runs: a frame that comes back
 * starts a new page and a new conversation with it.
 */
function McpAppFrame({
  html,
  app,
  height,
  onEvent,
  onUsed,
  onGrabbing,
}: {
  html: string;
  app: McpAppInfo;
  height: number;
  /** `byPerson`: right after the person's own press inside the page, once for each press. */
  onEvent: (e: McpAppEvent, byPerson: boolean) => void;
  onUsed: () => void;
  /** The page kept taking the focus from what the person was writing. */
  onGrabbing: () => void;
}) {
  const { t, i18n } = useTranslation();
  const dark = useDarkTheme();
  const theme = dark ? "dark" : "light";
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const hostRef = useRef<() => McpAppHost>(null as never);
  hostRef.current = () => ({
    theme,
    locale: i18n.language,
    width: frame.current?.clientWidth,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const handlers = useRef({ onEvent, onUsed, onGrabbing });
  handlers.current = { onEvent, onUsed, onGrabbing };

  // Built once per view: a new theme is told to the running page, and a rebuild would lose what the person set.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const page = useMemo(() => mcpAppPage(html, theme), [html]);
  const { url, failed } = usePageUrl(page, ready, { nullOrigin: true });

  // A page loaded again talks from the start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `app` is the same call whenever its page is
  const bridge = useMemo(() => createMcpAppBridge(app, () => hostRef.current()), [url]);
  /** What our shim told of this page's presses: its word, and when a pointer last went down and was last let go. */
  const pressed = useRef({ key: null as string | null, down: Number.NEGATIVE_INFINITY, up: Number.NEGATIVE_INFINITY });

  useEffect(() => {
    pressed.current = { key: null, down: Number.NEGATIVE_INFINITY, up: Number.NEGATIVE_INFINITY };
    let fallback: ReturnType<typeof setTimeout> | undefined;
    // The frame's origin is opaque: "*" is the only name it has.
    const post = (messages: Record<string, unknown>[]) => {
      for (const message of messages) frame.current?.contentWindow?.postMessage(message, "*");
    };
    const onMessage = (e: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || e.source !== target) return;
      if (mcpAppStarted(e.data)) {
        pressed.current.key ??= mcpAppKey(e.data);
        setReady(true);
        return;
      }
      const press = mcpAppPress(e.data, pressed.current.key);
      if (press) {
        pressed.current[press] = Date.now();
        handlers.current.onUsed();
        return;
      }
      const reaction = bridge.receive(e.data);
      post(reaction.send);
      // A page that never says `initialized` still gets the call's data.
      if (reaction.awaitInitialized) {
        clearTimeout(fallback);
        fallback = setTimeout(() => post(bridge.handOver()), MCP_APP_INITIALIZED_WAIT_MS);
      }
      if (!reaction.event) return;
      let byPerson = false;
      if (reaction.event.type === "message" && Date.now() - pressed.current.up < MCP_APP_PRESS_MS) {
        byPerson = actingIn(frame.current);
        if (byPerson) pressed.current.up = Number.NEGATIVE_INFINITY;
      }
      handlers.current.onEvent(reaction.event, byPerson);
    };
    window.addEventListener("message", onMessage);
    return () => {
      clearTimeout(fallback);
      window.removeEventListener("message", onMessage);
    };
  }, [bridge]);

  useFocusGuard(
    frame,
    url,
    () => pressed.current.down,
    () => handlers.current.onUsed(),
    () => handlers.current.onGrabbing(),
  );

  useEffect(() => {
    const message = bridge.contextChanged({ theme });
    if (message) frame.current?.contentWindow?.postMessage(message, "*");
  }, [bridge, theme]);

  useEffect(() => {
    const el = frame.current;
    if (!el || !url || typeof ResizeObserver !== "function") return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width || el.clientWidth === 0) return;
      width = el.clientWidth;
      const message = bridge.contextChanged({ width });
      if (message) el.contentWindow?.postMessage(message, "*");
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [bridge, url]);

  if (failed) {
    return (
      <div className="mcp-app__failed">
        <b>{t("blocks.app.failedTitle")}</b>
        <small>{t("blocks.app.failedBody")}</small>
        {app.result.content.length > 0 && <pre>{app.result.content.map((c) => c.text).join("\n")}</pre>}
      </div>
    );
  }
  if (!url) return <div className="live-block__room" style={{ height }} />;
  return (
    <iframe
      ref={frame}
      className="live-block__frame"
      src={url}
      title={t("blocks.app.label", { server: app.server, title: app.title })}
      sandbox={PAGE_SANDBOX}
      referrerPolicy="no-referrer"
      style={{ height }}
    />
  );
}

/** One view: its page while it is near the screen, and under it what the page asked for that only the person can do. */
export function McpAppView({
  blockKey,
  html,
  app,
  big = false,
  hidden = false,
}: {
  blockKey: string;
  html: string;
  app: McpAppInfo;
  big?: boolean;
  /** Folded under its card's head. */
  hidden?: boolean;
}) {
  const { t } = useTranslation();
  const actions = useChannelActions();
  const toast = useToast();
  // Watched on a box that is never hidden: a folded view still counts as near the screen, so its page stays.
  const { ref, near } = useNearScreen<HTMLDivElement>();
  /** The person used the page: it stays running when it scrolls away, so what they did in it stays. */
  const [used, setUsed] = useState(false);
  const [height, setHeight] = useState(heights.get(blockKey) ?? MCP_APP_START_HEIGHT);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  /** Taken down for taking the keyboard, until the person asks for it again. */
  const [paused, setPaused] = useState(false);

  /** The same words or address asked again keep their moment on screen: a page repeating itself can't hold the button. */
  const propose = (next: Proposal) =>
    setProposal((now) =>
      now && now.type === next.type && proposed(now) === proposed(next) ? now : { ...next, at: Date.now() },
    );

  const onEvent = (event: McpAppEvent, byPerson: boolean) => {
    if (event.type === "height") {
      heights.set(blockKey, event.height);
      setHeight(event.height);
    }
    if (event.type === "link") propose({ type: "link", url: event.url, at: 0 });
    if (event.type !== "message") return;
    // Their own press in the page, where there is a box to write in: the words go into it, theirs to send.
    if (byPerson && actions?.addToComposer) {
      setProposal(null);
      actions.addToComposer(event.text);
      return;
    }
    propose({ type: "message", text: event.text, at: 0 });
  };

  /** A proposal that just changed needs a moment on screen: a page can't swap it under a click. */
  const settled = () => proposal !== null && Date.now() - proposal.at >= DRAFT_SETTLE_MS;
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.show(t("blocks.copied")),
      () => toast.show(t("blocks.app.copyFailed"), "error"),
    );
  const accept = () => {
    if (!proposal || !settled()) return;
    if (proposal.type === "link") window.open(proposal.url, "_blank", "noopener,noreferrer");
    else if (actions?.addToComposer) actions.addToComposer(proposal.text);
    else void copy(proposal.text);
    setProposal(null);
  };

  return (
    <div ref={ref}>
      <div className="mcp-app__body" hidden={hidden}>
        {paused ? (
          <div className="mcp-app__failed" role="status">
            <b>{t("blocks.app.pausedTitle")}</b>
            <small>{t("blocks.app.pausedBody")}</small>
            <Button size="sm" onClick={() => setPaused(false)}>
              {t("blocks.app.show")}
            </Button>
          </div>
        ) : near || used || big ? (
          <McpAppFrame
            html={html}
            app={app}
            height={height}
            onEvent={onEvent}
            onUsed={() => setUsed(true)}
            onGrabbing={() => {
              setPaused(true);
              setProposal(null);
            }}
          />
        ) : (
          <div className="live-block__room" style={{ height }} />
        )}
        {proposal && (
          <div className="mcp-app__ask" role="status">
            <div className="mcp-app__line ac-actline">
              <span className="mcp-app__words">
                {proposal.type === "link"
                  ? t("blocks.app.linkAsk", { server: app.server })
                  : t("blocks.app.messageAsk", { server: app.server })}
                <b>{proposed(proposal)}</b>
              </span>
              <Button variant="primary" size="sm" onClick={accept}>
                {proposal.type === "link"
                  ? t("blocks.app.openLink")
                  : actions?.addToComposer
                    ? t("blocks.app.addToMessage")
                    : t("blocks.copy")}
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="close"
              aria-label={t("blocks.app.dismiss")}
              title={t("blocks.app.dismiss")}
              onClick={() => setProposal(null)}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** A connected app's view on its message: the service's mark, the tool, and the view itself, at its whole height. */
export function McpAppCard({
  id,
  version,
  html,
  app,
  inDrive,
}: {
  id: string;
  version: number;
  html: string;
  app: McpAppInfo;
  inDrive: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const viewer = useArtifactViewer();
  const keep = useKeepBlock(org.id, id);
  const catalog = useCatalog();
  const toast = useToast();
  const [open, setOpen] = useState(true);
  const def = catalog.data?.connectors.find((c) => c.id === app.service) ?? null;
  return (
    <section
      className="live-block mcp-app"
      aria-label={t("blocks.app.label", { server: app.server, title: app.title })}
    >
      <header className="live-block__head mcp-app__head">
        <ConnectorIcon def={def} image={app.icon} label={app.server} />
        <span className="ac-actline">
          <span className="live-block__titles">
            <b className="ac-captop">{app.title}</b>
            <small>{inDrive ? `${app.server} · ${t("blocks.inDrive")}` : app.server}</small>
          </span>
          <span className="ac-acts">
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={open ? "chevronUp" : "chevronDown"}
              aria-expanded={open}
              aria-label={open ? t("blocks.app.hide") : t("blocks.app.show")}
              title={open ? t("blocks.app.hide") : t("blocks.app.show")}
              onClick={() => setOpen((o) => !o)}
            />
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="expand"
              aria-label={t("blocks.openBig")}
              title={t("blocks.openBig")}
              onClick={() => viewer.open(id)}
            />
            <Menu
              align="end"
              label={t("blocks.more")}
              trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={t("blocks.more")} />}
            >
              <MenuItem
                icon="drive"
                disabled={inDrive || keep.isPending}
                onSelect={() => keep.mutate(undefined, { onSuccess: () => toast.show(t("blocks.kept")) })}
              >
                {inDrive ? t("blocks.inDrive") : t("blocks.keep")}
              </MenuItem>
            </Menu>
          </span>
        </span>
      </header>
      {/* Folded, never unmounted: the page keeps what the person did in it. */}
      <McpAppView blockKey={`${id}@${version}`} html={html} app={app} hidden={!open} />
    </section>
  );
}
