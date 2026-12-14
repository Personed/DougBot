import { type PageAnnotation, type PageRef, pageHost } from "@talos/client/lib/page-ref";
import { type ScreenRef, screenSnippet } from "@talos/client/lib/screen-ref";
import { Button, Icon } from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  annotationSummaryLabel,
  dropPendingAnnotatedPage,
  removePendingPin,
  updatePendingPinNote,
  usePendingAnnotatedPage,
} from "@/lib/annotations";
import {
  besideClick,
  captureBesideAnnotate,
  dropBesidePage,
  inExtension,
  readBesidePage,
  removeBesidePin,
  startBesideAnnotate,
  startTabLinkBridge,
  stopBesideAnnotate,
  updateBesidePinNote,
  useExtensionAnnotate,
  useExtensionPage,
} from "@/lib/extension";
import { useRealtimeConnection } from "@/realtime/context";

/*
 * The web page beside the conversation in the browser extension's side panel (docs/adr/doug-0078-browser-extension.md)
 * and visual element annotations from the extension or Agent Browser (docs/adr/doug-0087-browser-annotation-mode.md):
 * the bar over the composer that attaches them to the next message, and the line over a message sent with them.
 */

function PinChipList({
  annotations,
  onChangeNote,
  onRemove,
}: {
  annotations: PageAnnotation[];
  onChangeNote: (index: number, note: string) => void;
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation();
  if (annotations.length === 0) return null;
  return (
    <ul className="composer-pins" aria-label={t("channel.page.annotationsList")}>
      {annotations.map((pin) => (
        <li key={pin.index} className="composer-pin">
          <span className="composer-pin__badge" aria-hidden="true">
            #{pin.index}
          </span>
          <span className="composer-pin__meta" title={pin.selector}>
            {annotationSummaryLabel(pin)}
          </span>
          <input
            type="text"
            className="composer-pin__input"
            value={pin.note}
            maxLength={1000}
            placeholder={t("channel.page.notePlaceholder")}
            aria-label={t("channel.page.pinNoteLabel", { index: pin.index })}
            onChange={(e) => onChangeNote(pin.index, e.target.value)}
          />
          <button
            type="button"
            className="composer-pin__remove"
            aria-label={t("channel.page.removePin", { index: pin.index })}
            onClick={() => onRemove(pin.index)}
          >
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Over the composer:
 * - In the extension side panel: "Usar esta página" and "Anotar elementos" for the tab beside it, live annotation
 *   controls while picking elements, or the attached page once read.
 * - Anywhere (extension or regular web app): the captured annotated page preview + editable pin chips (from either
 *   the extension or Agent Browser `BrowserCard`).
 */
export function PageBar({ onDrop }: { onDrop?: () => void }) {
  const { t } = useTranslation();
  const beside = useExtensionPage();
  const annotate = useExtensionAnnotate();
  const pending = usePendingAnnotatedPage();
  const ext = inExtension();

  if (ext && annotate.active) {
    return (
      <section className="composer-annotations" aria-label={t("channel.page.annotatingTitle")}>
        <div className="composer-quote composer-page composer-page--annotating">
          <span className="composer-page__lead ac-iconline">
            <Icon name="pin" size={16} />
            <span className="composer-quote__who composer-page__title">
              {t("channel.page.annotating", { count: annotate.annotations.length, max: 10 })}
            </span>
          </span>
          <div className="composer-page__actions">
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={annotate.annotations.length === 0 || annotate.capturing}
              loading={annotate.capturing}
              onClick={captureBesideAnnotate}
            >
              {t("channel.page.finishAnnotate")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={stopBesideAnnotate}>
              {t("channel.page.cancelAnnotate")}
            </Button>
          </div>
        </div>
        {annotate.annotations.length === 0 ? (
          <p className="composer-pins__hint">{t("channel.page.clickToPin")}</p>
        ) : (
          <PinChipList
            annotations={annotate.annotations}
            onChangeNote={updateBesidePinNote}
            onRemove={removeBesidePin}
          />
        )}
      </section>
    );
  }

  if (pending) {
    const count = pending.page.annotations?.length ?? 0;
    return (
      <div className="composer-annotations" role="note">
        <div className="composer-quote composer-page">
          <span className="composer-page__lead ac-iconline">
            <Icon name="pin" size={16} />
            <span className="composer-quote__who composer-page__title">
              {t("channel.page.attached", { title: pending.page.title })}
            </span>
          </span>
          {count > 0 && <span className="composer-page__count">{t("channel.page.annotationsCount", { count })}</span>}
          <button
            type="button"
            className="composer-reply__close"
            aria-label={t("channel.page.drop")}
            onClick={() => {
              dropPendingAnnotatedPage();
              onDrop?.();
            }}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
        {pending.previewUrl && (
          <div className="composer-pins__preview">
            <img src={pending.previewUrl} alt={t("channel.page.previewAlt")} />
          </div>
        )}
        {pending.page.annotations && pending.page.annotations.length > 0 && (
          <PinChipList
            annotations={pending.page.annotations}
            onChangeNote={updatePendingPinNote}
            onRemove={removePendingPin}
          />
        )}
      </div>
    );
  }

  if (!ext) return null;

  if (beside.status === "ready" && beside.page) {
    return (
      <div className="composer-quote composer-page" role="note">
        <span className="composer-page__lead ac-iconline">
          <Icon name="globe" size={16} />
          <span className="composer-quote__who composer-page__title">
            {t("channel.page.attached", { title: beside.page.title })}
          </span>
        </span>
        <button
          type="button"
          className="composer-reply__close"
          aria-label={t("channel.page.drop")}
          onClick={() => {
            dropBesidePage();
            onDrop?.();
          }}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    );
  }
  if (beside.status === "reading") {
    return (
      <div className="composer-quote composer-page" role="status">
        <span className="composer-page__lead ac-iconline">
          <Icon name="spinner" size={16} />
          <span className="composer-quote__who">{t("channel.page.reading")}</span>
        </span>
      </div>
    );
  }
  if (!beside.tab) return null;
  return (
    <div className="composer-page-row">
      <button type="button" className="composer-quote composer-page composer-page--use" onClick={readBesidePage}>
        <span className="composer-page__lead ac-iconline">
          <Icon name="globe" size={16} />
          <span className="composer-quote__who">{t("channel.page.use")}</span>
        </span>
        <span className="composer-page__host">
          {beside.failed || annotate.failed ? t("channel.page.failed") : pageHost(beside.tab.url)}
        </span>
      </button>
      <button
        type="button"
        className="composer-quote composer-page composer-page--annotate"
        onClick={startBesideAnnotate}
      >
        <span className="composer-page__lead ac-iconline">
          <Icon name="pin" size={14} />
          <span>{t("channel.page.annotate")}</span>
        </span>
      </button>
    </div>
  );
}

/**
 * The line over a message sent by pointing at an element on screen from the desktop floating overlay:
 * shows the source app name and the pointed snippet.
 */
export function ScreenRefLine({ screen }: { screen: ScreenRef }) {
  const excerpt = screenSnippet(screen, 72);
  const pinCount = screen.items && screen.items.length > 1 ? screen.items.length : 0;
  return (
    <div className="msg-page-wrap">
      <div className="msg-page-head">
        <div className="msg-quote msg-page" title={excerpt ? `${screen.app}: ${excerpt}` : screen.app}>
          <span className="msg-page__lead ac-iconline">
            <Icon name="pin" size={14} />
            <span className="msg-quote__who" aria-hidden="true">
              {pinCount > 0 ? `${screen.app} (+${pinCount - 1})` : screen.app}
            </span>
          </span>
          {excerpt && (
            <span className="msg-quote__excerpt" aria-hidden="true">
              {excerpt}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The line over a message sent with a page: the site and the page's title (opens the page beside in the panel),
 * plus an expandable `"N anotações"` badge when visual element annotations were sent with it.
 */
export function PageRefLine({ page }: { page: PageRef }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const host = pageHost(page.url);
  const annotations = page.annotations ?? [];
  return (
    <div className="msg-page-wrap">
      <div className="msg-page-head">
        <a
          href={page.url}
          target="_blank"
          rel="noopener noreferrer"
          className="msg-quote msg-page"
          aria-label={t("channel.page.line", { title: page.title, host })}
          onClick={(e) => besideClick(e, page.url)}
        >
          <span className="msg-page__lead ac-iconline">
            <Icon name="globe" size={14} />
            <span className="msg-quote__who" aria-hidden="true">
              {host}
            </span>
          </span>
          <span className="msg-quote__excerpt" aria-hidden="true">
            {page.title}
          </span>
        </a>
        {annotations.length > 0 && (
          <button
            type="button"
            className="msg-page__badge"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon name="pin" size={14} />
            <span>{t("channel.page.annotationsCount", { count: annotations.length })}</span>
            <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} />
          </button>
        )}
      </div>
      {expanded && annotations.length > 0 && (
        <ul className="msg-page__pins">
          {annotations.map((pin) => {
            const src = pin.framework?.source
              ? `${pin.framework.source.file}${pin.framework.source.line !== undefined ? `:${pin.framework.source.line}` : ""}`
              : null;
            return (
              <li key={pin.index} className="msg-page__pin">
                <span className="msg-page__pin-num">#{pin.index}</span>
                <div className="msg-page__pin-body">
                  {pin.note && <span className="msg-page__pin-note">{pin.note}</span>}
                  <span className="msg-page__pin-el">
                    <code>{annotationSummaryLabel(pin)}</code>
                    {src && <span className="msg-page__pin-src">{src}</span>}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * In the side panel: the panel's link to this workspace for agents that act in the person's browser
 * (docs/adr/doug-0079-person-browser.md). Draws nothing.
 */
export function TabLinkBridge({ orgId }: { orgId: string }) {
  const connection = useRealtimeConnection();
  useEffect(() => {
    if (!connection || !inExtension()) return;
    return startTabLinkBridge(orgId, (listener) => connection.onUserEvent(listener));
  }, [connection, orgId]);
  return null;
}
