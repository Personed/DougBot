/*
 * Memória, one page like a notes app (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): the notes on the left
 * with a search, the open note on the right, `[[links]]` that open the note they name and, under it, the notes that
 * link to it. The team's notes are the wiki's pages (the same store, routes and rules: who may write, versions, the
 * agents reading them); each agent's learned memories read as one more note, "O que a Rosa aprendeu", whose words link
 * to the notes they name. Nothing new on the server: the wiki and the memories' own calls.
 */
import type { Memory, WikiPageSummary } from "@talos/client";
import { useOrgMemories, useWikiAction, useWikiPage, useWikiTree } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { can } from "@talos/client/lib/permissions";
import { resolveWikiLink } from "@talos/client/lib/wiki";
import { Button, EmptyState, Input, SearchField, Textarea } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { Markdown, type WikiLinkRenderer } from "@/lib/markdown";
import { memorySource } from "@/pages/MemoryPage";

/** What is open: a note by its slug, an agent's learned note, a new note, or nothing yet. */
export type MemoryOpen = { note?: string; agent?: string; new?: boolean };

/** `[[Título]]` opens that note here; one that doesn't exist yet reads as plain words. */
function useNoteLinks(pages: WikiPageSummary[], open: (slug: string) => void): WikiLinkRenderer {
  return (title, label, key): ReactNode => {
    const page = resolveWikiLink(pages, title);
    if (!page) return <span key={key}>{label}</span>;
    return (
      <button key={key} type="button" className="wiki-link memo__link" onClick={() => open(page.slug)}>
        {label}
      </button>
    );
  };
}

export function MemoryNotesPage({ open }: { open: MemoryOpen }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const tree = useWikiTree(org.id);
  const memories = useOrgMemories(org.id);
  const dir = useDirectory(org.id);
  const [query, setQuery] = useState("");
  const pages = tree.data ?? [];
  const go = (search: MemoryOpen) => void navigate({ to: "/org/$orgId/memory", params: { orgId: org.id }, search });
  const openNote = (slug: string) => go({ note: slug });
  const links = useNoteLinks(pages, openNote);
  const writes = can(org, "edit_wiki");

  // Each agent's memories in force, one note per agent that has any.
  const byAgent = useMemo(() => {
    const map = new Map<string, Memory[]>();
    for (const m of memories.data ?? []) {
      if (m.archived) continue;
      map.set(m.agentId, [...(map.get(m.agentId) ?? []), m]);
    }
    return map;
  }, [memories.data]);
  const learned = dir.agents.filter((a) => byAgent.has(a.id));

  const q = query.trim().toLowerCase();
  const notes = [...pages]
    .filter((p) => !q || `${p.title} ${p.folder} ${p.tags.join(" ")}`.toLowerCase().includes(q))
    .sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || a.title.localeCompare(b.title));
  const agentsShown = learned.filter(
    (a) =>
      !q ||
      a.name.toLowerCase().includes(q) ||
      (byAgent.get(a.id) ?? []).some((m) => `${m.summary ?? ""} ${m.text}`.toLowerCase().includes(q)),
  );

  return (
    <main className="shell__main memo">
      <aside className="memo__side" aria-label={t("lab.memory")}>
        <div className="memo__head">
          <h1 className="memo__title">{t("lab.memory")}</h1>
          {writes && (
            <Button size="sm" variant="ghost" icon="plus" onClick={() => go({ new: true })}>
              {t("lab.memoryNew")}
            </Button>
          )}
        </div>
        <SearchField
          size="md"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          clearLabel={t("lab.clear")}
          placeholder={t("lab.memorySearch")}
          aria-label={t("lab.memorySearch")}
        />
        <div className="memo__lists">
          {tree.isPending ? (
            <LoadingLine />
          ) : tree.isError ? (
            <ErrorState error={tree.error} onRetry={() => void tree.refetch()} />
          ) : (
            <section aria-label={t("lab.memoryNotes")}>
              <h2 className="memo__heading">{t("lab.memoryNotes")}</h2>
              {notes.length === 0 ? (
                <p className="memo__none">{q ? t("lab.noMatch") : t("lab.memoryNoNotes")}</p>
              ) : (
                notes.map((p) => (
                  <button
                    key={p.slug}
                    type="button"
                    className="memo__item"
                    aria-current={open.note === p.slug || undefined}
                    onClick={() => openNote(p.slug)}
                  >
                    <span className="memo__item-title">{p.title}</span>
                    {p.folder && <span className="memo__item-meta">{p.folder}</span>}
                  </button>
                ))
              )}
            </section>
          )}
          {agentsShown.length > 0 && (
            <section aria-label={t("lab.memoryLearned")}>
              <h2 className="memo__heading">{t("lab.memoryLearned")}</h2>
              {agentsShown.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="memo__item memo__item--agent"
                  aria-current={open.agent === a.id || undefined}
                  onClick={() => go({ agent: a.id })}
                >
                  <AgentAvatar agentId={a.id} name={a.name} size="xs" />
                  <span className="memo__item-title">{a.name}</span>
                  <span className="memo__item-meta">{byAgent.get(a.id)?.length ?? 0}</span>
                </button>
              ))}
            </section>
          )}
        </div>
      </aside>
      <article className="memo__note">
        {open.new && writes ? (
          <NewNote onMade={openNote} onCancel={() => go({})} />
        ) : open.note ? (
          <Note slug={open.note} links={links} onOpen={openNote} />
        ) : open.agent && byAgent.has(open.agent) ? (
          <AgentNote
            name={dir.agents.find((a) => a.id === open.agent)?.name ?? ""}
            agentId={open.agent}
            list={byAgent.get(open.agent) ?? []}
            links={links}
          />
        ) : tree.isPending ? (
          <LoadingLine />
        ) : tree.isError ? null : pages.length > 0 || learned.length > 0 ? (
          <EmptyState icon="book" title={t("lab.memoryPick")} />
        ) : (
          <EmptyState
            icon="book"
            title={t("lab.memoryNoNotes")}
            actions={
              writes && (
                <Button variant="primary" icon="plus" onClick={() => go({ new: true })}>
                  {t("lab.memoryNew")}
                </Button>
              )
            }
          >
            {t(writes ? "ux.memoryGuide" : "ux.memoryAskEditor")}
          </EmptyState>
        )}
      </article>
    </main>
  );
}

function Note({ slug, links, onOpen }: { slug: string; links: WikiLinkRenderer; onOpen: (slug: string) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const page = useWikiPage(org.id, slug);
  const act = useWikiAction(org.id);
  const [draft, setDraft] = useState<string | null>(null);
  if (page.isPending) return <LoadingLine />;
  if (page.isError) return <ErrorState error={page.error} onRetry={() => void page.refetch()} />;
  const p = page.data;
  const editable = can(org, "edit_wiki") && p.canEdit !== false;
  // The notes that link here (a message that quoted it stays on the wiki's own page).
  const linksHere = p.backlinks.flatMap((b) => (b.kind === "page" ? [b] : []));
  const save = () =>
    draft !== null &&
    act.mutate(
      { type: "update", slug: p.slug, input: { body: draft, baseVersion: p.version } },
      {
        onSuccess: () => setDraft(null),
      },
    );
  return (
    <>
      <header className="memo__note-head">
        <h2 className="memo__note-title">{p.title}</h2>
        {editable && draft === null && (
          <Button size="sm" variant="ghost" icon="edit" onClick={() => setDraft(p.body)}>
            {t("lab.edit")}
          </Button>
        )}
      </header>
      {draft !== null ? (
        <div className="memo__edit">
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={16} aria-label={p.title} />
          {act.isError && <p className="memo__error">{errorText(t, act.error)}</p>}
          <div className="ac-acts">
            <Button variant="primary" onClick={save} disabled={act.isPending}>
              {t("common.save")}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="memo__body">
          <Markdown source={p.body} title={p.title} wikiLink={links} />
        </div>
      )}
      {linksHere.length > 0 && (
        <section className="memo__backlinks" aria-label={t("lab.memoryLinksHere")}>
          <h3 className="memo__heading">{t("lab.memoryLinksHere")}</h3>
          {linksHere.map((b) => (
            <button key={b.slug} type="button" className="memo__item" onClick={() => onOpen(b.slug)}>
              <span className="memo__item-title">{b.title}</span>
            </button>
          ))}
        </section>
      )}
    </>
  );
}

function AgentNote({
  agentId,
  name,
  list,
  links,
}: {
  agentId: string;
  name: string;
  list: Memory[];
  links: WikiLinkRenderer;
}) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <header className="memo__note-head">
        <AgentAvatar agentId={agentId} name={name} size="sm" />
        <h2 className="memo__note-title">{t("lab.memoryOf", { name })}</h2>
      </header>
      <ul className="memo__facts">
        {list.map((m) => (
          <li key={m.id} className="memo__fact">
            <Markdown source={m.summary || m.text} variant="message" wikiLink={links} />
            <span className="memo__item-meta">{memorySource(t, i18n.language, m)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function NewNote({ onMade, onCancel }: { onMade: (slug: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const act = useWikiAction(org.id);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const make = () =>
    title.trim() &&
    act.mutate({ type: "create", input: { title: title.trim(), body } }, { onSuccess: (page) => onMade(page.slug) });
  return (
    <div className="memo__edit">
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("lab.memoryNoteTitle")}
        aria-label={t("lab.memoryNoteTitle")}
      />
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={14}
        placeholder={t("lab.memoryNoteBody")}
        aria-label={t("lab.memoryNoteBody")}
      />
      {act.isError && <p className="memo__error">{errorText(t, act.error)}</p>}
      <div className="ac-acts">
        <Button variant="primary" onClick={make} disabled={!title.trim() || act.isPending}>
          {t("lab.memoryCreate")}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
