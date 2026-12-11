import type { PortalItem, PortalPostEvent, PortalPostNote } from "@talos/client";
import { useApi, usePortalHistory } from "@talos/client";
import { Button, Dialog, DialogBody, Icon } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/**
 * A post's request and history for the team (docs/adr/doug-0105-client-portal-loop.md §4): every point the client
 * marked on each version, with its words, voice note, prints and links, between the post's events (sent, seen, a change
 * asked, a new version, approved), newest version first. What the agent that made the art reads, for the record.
 */
export function PostHistoryDialog({ item, onClose }: { item: PortalItem | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(o) => !o && onClose()}
      title={item?.title ?? t("portal.history.open")}
      description={t("portal.history.open")}
      closeLabel={t("common.close")}
      width={560}
    >
      {item && <History key={item.id} item={item} />}
    </Dialog>
  );
}

type Entry = { at: string; event: PortalPostEvent; note?: never } | { at: string; note: PortalPostNote; event?: never };

function History({ item }: { item: PortalItem }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const history = usePortalHistory(org.id, item.client, item.id);
  if (history.isPending) return <DialogBody aria-busy="true">{null}</DialogBody>;
  if (history.isError) {
    return (
      <DialogBody>
        <div className="ac-actline">
          <p className="portal-history__quiet">{t("portal.history.failed")}</p>
          <Button size="sm" onClick={() => history.refetch()}>
            {t("portal.history.retry")}
          </Button>
        </div>
      </DialogBody>
    );
  }
  const { notes, events } = history.data;
  // The approval's own note is said once, by its note; a version's events and notes read in the order they happened.
  const versions = [...new Set([...notes.map((n) => n.version), ...events.map((e) => e.version)])].sort(
    (a, b) => b - a,
  );
  if (versions.length === 0) {
    return (
      <DialogBody>
        <p className="portal-history__quiet">{t("portal.history.empty")}</p>
      </DialogBody>
    );
  }
  return (
    <DialogBody>
      <div className="portal-history">
        {versions.map((version) => {
          const entries: Entry[] = [
            ...events.filter((e) => e.version === version).map((event) => ({ at: event.at, event })),
            ...notes.filter((n) => n.version === version).map((note) => ({ at: note.at, note })),
          ].sort((a, b) => a.at.localeCompare(b.at));
          return (
            <section
              key={version}
              className="portal-history__version"
              aria-label={t("portal.history.version", { n: version })}
            >
              <h3 className="portal-history__heading">{t("portal.history.version", { n: version })}</h3>
              <ol className="portal-history__list">
                {entries.map((entry) =>
                  entry.event ? (
                    <EventLine key={entry.event.id} event={entry.event} />
                  ) : (
                    <NoteBlock key={entry.note.id} note={entry.note} />
                  ),
                )}
              </ol>
            </section>
          );
        })}
      </div>
    </DialogBody>
  );
}

function useWhen() {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (iso: string) => format.format(new Date(iso));
}

function EventLine({ event }: { event: PortalPostEvent }) {
  const { t } = useTranslation();
  const when = useWhen();
  return (
    <li className="portal-history__event">
      <span className="portal-history__what">
        {t(`portal.history.events.${event.kind}`)}
        {event.by && <span className="portal-history__by"> · {event.by}</span>}
      </span>
      <time className="portal-history__when" dateTime={event.at}>
        {when(event.at)}
      </time>
      {event.text && <p className="portal-history__text">{event.text}</p>}
      {event.auto && <p className="portal-history__text">{t("portal.history.auto")}</p>}
    </li>
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function NoteBlock({ note }: { note: PortalPostNote }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const when = useWhen();
  const fileUrl = (fileId: string) => api.portal?.noteFileUrl?.(org.id, note.id, fileId) ?? null;
  const where =
    note.kind === "approve"
      ? t("portal.history.approvedNote")
      : note.atSeconds !== null
        ? t("portal.history.video", { at: clock(note.atSeconds) })
        : note.page !== null
          ? t(note.x !== null ? "portal.history.slideAt" : "portal.history.slide", { n: note.page })
          : t("portal.history.whole");
  const voiceUrl = note.voice ? fileUrl("voice") : null;
  // Only web addresses open from here: older notes kept other words beside them.
  const links = note.links.filter((link) => /^https?:\/\//i.test(link));
  return (
    <li className="portal-history__note">
      <div className="portal-history__event">
        <span className="portal-history__what">
          {where}
          {note.by && <span className="portal-history__by"> · {note.by}</span>}
        </span>
        <time className="portal-history__when" dateTime={note.at}>
          {when(note.at)}
        </time>
      </div>
      {note.text && <p className="portal-history__text">{note.text}</p>}
      {note.voice && !note.text && (
        <p className="portal-history__quiet">
          {t(note.voice.transcription === "pending" ? "portal.history.voicePending" : "portal.history.voiceFailed")}
        </p>
      )}
      {voiceUrl && (
        // biome-ignore lint/a11y/useMediaCaption: the client's voice note; its words are the transcription above.
        <audio className="portal-history__audio" controls preload="none" src={voiceUrl} />
      )}
      {note.attachments.length > 0 && (
        <div className="portal-history__files">
          {note.attachments.map((file) => {
            const url = fileUrl(file.id);
            if (!url) return null;
            return file.contentType.startsWith("image/") ? (
              <a key={file.id} className="portal-history__print" href={url} target="_blank" rel="noopener noreferrer">
                <img src={url} alt={file.name} loading="lazy" />
              </a>
            ) : (
              <a key={file.id} className="ac-link small" href={url} target="_blank" rel="noopener noreferrer">
                <Icon name="attach" size={14} />
                {file.name}
              </a>
            );
          })}
        </div>
      )}
      {links.length > 0 && (
        <ul className="portal-history__links">
          {links.map((link) => (
            <li key={link}>
              <a className="ac-link small" href={link} target="_blank" rel="noopener noreferrer nofollow">
                <Icon name="link" size={14} />
                {link}
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
