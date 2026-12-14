import {
  CHANGELOG,
  type ChangeEntry,
  type ChangeKind,
  changesByDay,
  changeWords,
  dayMark,
  unseenChanges,
} from "@talos/client/lib/changelog";
import { Button, Icon, type IconName } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useEscClose } from "@/hooks/useEscClose";
import { SidePanel } from "../SidePanel";
import "../threads/threads.css";
import "./updates.css";

/**
 * Novidades (docs/adr/doug-0166-novidades.md): what changed, in people's words, with an example of each. Opened from
 * the rail's "…". The words are this instance's own, beside it, in Portuguese and English: any other language reads
 * English.
 */
const WORDS = {
  pt: {
    title: "Novidades",
    kinds: { new: "Novo", better: "Melhorou", fixed: "Corrigido" } satisfies Record<ChangeKind, string>,
    try: "Abrir",
  },
  en: {
    title: "What's new",
    kinds: { new: "New", better: "Improved", fixed: "Fixed" } satisfies Record<ChangeKind, string>,
    try: "Open",
  },
};

export type UpdatesWords = (typeof WORDS)["pt"];

export function useUpdatesWords(): UpdatesWords {
  const { i18n } = useTranslation();
  return i18n.language?.toLowerCase().startsWith("pt") ? WORDS.pt : WORDS.en;
}

/** The last entry this person saw, in this browser (a convenience: forgetting it only shows the dot again). */
const SEEN_KEY = "talos.updates.seen";

function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

/** How many entries this person hasn't seen, and a way to mark them all seen. */
export function useUnseenUpdates(): { unseen: number; markSeen: () => void } {
  const [seen, setSeen] = useState(readSeen);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === SEEN_KEY && setSeen(e.newValue);
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const markSeen = useCallback(() => {
    const newest = CHANGELOG[0]?.id ?? null;
    if (!newest) return;
    try {
      localStorage.setItem(SEEN_KEY, newest);
    } catch {
      // A private window keeps no storage: the dot just shows again next time.
    }
    setSeen(newest);
  }, []);
  return { unseen: unseenChanges(CHANGELOG, seen), markSeen };
}

/** The day in full, for a screen reader ("9 de dezembro de 2026"). */
const dayInFull = (date: string, language: string) =>
  new Intl.DateTimeFormat(language, { day: "numeric", month: "long", year: "numeric" }).format(
    new Date(`${date}T12:00:00`),
  );

export function UpdatesPanel({ orgId, onClose }: { orgId: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const w = useUpdatesWords();
  const navigate = useNavigate();
  const days = changesByDay(CHANGELOG);
  useEscClose(onClose);
  const go = (where: string) => {
    onClose();
    void navigate({ to: `/org/${orgId}${where}` } as never);
  };
  // Each row comes in after the one above it, as the panel lands (`--i`, updates.css).
  let index = 0;
  return (
    <SidePanel label={w.title} onClose={onClose} className="updates-panel">
      <header className="updates-panel__head">
        <h2 className="updates-panel__title">
          <Icon name="news" size={18} inline />
          {w.title}
        </h2>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="close"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        />
      </header>
      <div className="updates" data-updates>
        {days.map((day) => (
          <section key={day.date} className="updates__day" aria-label={dayInFull(day.date, i18n.language)}>
            <h3 className="updates__date" style={{ "--i": index } as CSSProperties}>
              {dayMark(day.date, i18n.language)}
            </h3>
            <ul className="updates__list">
              {day.entries.map((entry) => (
                <UpdateRow key={entry.id} entry={entry} w={w} language={i18n.language} onTry={go} at={++index} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </SidePanel>
  );
}

function UpdateRow({
  entry,
  w,
  language,
  onTry,
  at,
}: {
  entry: ChangeEntry;
  w: UpdatesWords;
  language: string;
  onTry: (where: string) => void;
  at: number;
}) {
  const words = changeWords(entry, language);
  return (
    <li className="updates__row" style={{ "--i": at } as CSSProperties}>
      <div className="updates__line">
        <h4 className="updates__title">
          <Icon name={entry.icon as IconName} size={16} inline />
          {words.title}
        </h4>
        <span className="updates__kind" data-kind={entry.kind}>
          {w.kinds[entry.kind]}
        </span>
      </div>
      <p className="updates__body">{words.body}</p>
      {words.example && <q className="updates__example">{words.example}</q>}
      {entry.where && (
        <Button
          size="sm"
          variant="link"
          className="updates__try ac-link--muted"
          onClick={() => onTry(entry.where ?? "")}
        >
          {w.try}
          <Icon name="chevronRight" size={14} />
        </Button>
      )}
    </li>
  );
}
