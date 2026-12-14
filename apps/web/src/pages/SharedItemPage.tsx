import type { SharedMarketplaceItem } from "@talos/client";
import {
  useAuthConfig,
  useImportSharedMarketplace,
  useMe,
  useReportSharedMarketplace,
  useSharedMarketplaceItem,
} from "@talos/client";
import { signInPath } from "@talos/client/lib/guards";
import { can } from "@talos/client/lib/permissions";
import { Button, Icon, Input, PixelSpinner, Select } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { coverOf, MoreInMarketplace } from "@/components/marketplace/PublicCard";
import { categoryName, useMarketplaceError, useMarketplaceWords } from "@/components/marketplace/words";
import { LandingBar, LandingFoot } from "./SharedItemFrame";
import "./shared-item.css";

/** Instructions longer than this open folded, "Ler mais" showing the rest. */
const FOLDED_CHARS = 360;

/** The folded start, cut at a word. */
const foldedText = (text: string) => {
  // A paragraph that ends past the fold's middle ends it, so it never stops on a paragraph's first word.
  const paragraph = text.slice(0, FOLDED_CHARS).lastIndexOf("\n\n");
  if (paragraph > FOLDED_CHARS * 0.5) return `${text.slice(0, paragraph).replace(/[\s.,;:!?-]+$/, "")}…`;
  const cut = text.slice(0, FOLDED_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${(space > FOLDED_CHARS * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
};

/** Where "Abrir lá" remembers the person's own server, for the next link (a convenience: nothing breaks without it). */
const SERVER_KEY = "dougbot.share.server";

function rememberedServer(): string | null {
  try {
    return localStorage.getItem(SERVER_KEY);
  } catch {
    return null;
  }
}

/**
 * A typed server address as an origin (`https://` unless said), or null for one that isn't an address. A name with no
 * dot (a machine on the person's network, `http://doug:3000`) counts once its scheme or port says it is an address.
 */
export function serverOrigin(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
    const url = new URL(schemed ? text : `https://${text}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".") && url.hostname !== "localhost" && !schemed && !url.port) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * A shared bot's or skill's page (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): a page of the
 * site, under its bar and over its foot, with one card in the middle: a cover in the bot's colour, the bot itself big
 * over it, what it does, its instructions folded, and the way in. Most DougBots are a server of their own, so the way
 * in starts with that server's address, in sight, before this server's sign-in (links live on DougBot's site for every
 * server, docs/adr/doug-0151-marketplace-feed.md, addendum 2026-12-10).
 */
export function SharedItemPage({ shareId }: { shareId: string }) {
  const w = useMarketplaceWords().share;
  const item = useSharedMarketplaceItem(shareId);
  const adder = useSharedAdder(shareId);
  return (
    <ItemPageFrame>
      {item.isPending ? (
        <div className="share-card share-card--plain cl-glass" aria-live="polite">
          <PixelSpinner aria-label={w.loading} />
        </div>
      ) : item.isError || !item.data ? (
        <div className="share-card share-card--plain cl-glass">
          <h1 className="share-card__name">{w.gone}</h1>
          <p className="share-card__summary">{w.goneHint}</p>
        </div>
      ) : (
        <>
          <ItemCard
            item={item.data}
            kindLabel={item.data.kind === "bot" ? w.kindBot : w.kindSkill}
            path={`/s/${shareId}`}
            adder={adder}
          />
          <ReportShared shareId={shareId} />
          <MoreInMarketplace kind={item.data.kind} />
        </>
      )}
    </ItemPageFrame>
  );
}

/** The site's frame for a public Marketplace page: the landing's bar and foot, the dark stage between. */
export function ItemPageFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const config = useAuthConfig();
  const me = useMe();
  return (
    <div className="cl share-page" data-theme="dark">
      <LandingBar away sections={config.data?.landingPage === true} signIn={!me.data} marketplace={Boolean(me.data)} />
      <main className={wide ? "share-page__main share-page__main--wide" : "share-page__main"}>{children}</main>
      <LandingFoot marketplace={Boolean(me.data)} />
    </div>
  );
}

/** What a public item's page shows: a shared link's item or a Marketplace item, without how it is reached. */
export type PageItem = Omit<SharedMarketplaceItem, "shareId">;

/** Adding the item on this server: to a workspace the person picks, then where it landed. */
export interface ItemAdder {
  pending: boolean;
  add(orgId: string, done: (href: string) => void, fail: (error: unknown) => void): void;
}

/** Where an added bot or skill opens: the bot's conversation, or the workspace's skills. */
export const addedHref = (orgId: string, done: { kind: "bot" | "skill"; agentId?: string | null }) =>
  done.kind === "bot" && done.agentId ? `/org/${orgId}/dm/agent/${done.agentId}` : `/org/${orgId}/settings/skills`;

function useSharedAdder(shareId: string): ItemAdder {
  const { i18n } = useTranslation();
  const add = useImportSharedMarketplace();
  return {
    pending: add.isPending,
    add: (orgId, done, fail) =>
      add.mutate(
        { orgId, shareId, input: { locale: i18n.language } },
        { onSuccess: (result) => done(addedHref(orgId, result)), onError: fail },
      ),
  };
}

/** One bot's or skill's card: cover, face, what it does, instructions folded, and the way in. */
export function ItemCard({
  item,
  kindLabel,
  path,
  elsewhere = path,
  adder,
}: {
  item: PageItem;
  kindLabel: string;
  /** The item's page here, `/s/<shareId>` or `/marketplace/<id>`. */
  path: string;
  /** Its page on another DougBot, when that isn't `path`: a listing of this server's goes by its public link. */
  elsewhere?: string;
  adder: ItemAdder;
}) {
  const marketplace = useMarketplaceWords();
  const w = marketplace.share;
  const [open, setOpen] = useState(false);
  const text = item.bot?.instructions ?? item.skill?.body ?? "";
  // A preview is already only the start (the server cut it for someone not signed in): no fold, a way to read it all.
  const foldable = !item.preview && text.length > FOLDED_CHARS;
  const folded = !open && foldable;
  const chips = [
    item.category ? categoryName(marketplace, item.category) : null,
    item.bot && item.bot.skills.length > 0 ? w.skills(item.bot.skills.length) : null,
    item.bot && item.bot.knowledgeCount > 0 ? w.memories(item.bot.knowledgeCount) : null,
    item.installCount > 0 ? w.uses(item.installCount) : null,
  ].filter((f): f is string => Boolean(f));

  return (
    <article className="share-card cl-glass" style={coverOf(item)}>
      <div className="share-card__cover" aria-hidden="true" />
      <header className="share-card__head">
        <span className="share-card__face">
          {item.bot ? (
            <AgentAvatar
              agent={{
                name: item.name,
                handle: item.bot.handle,
                role: item.bot.role,
                appearance: item.bot.appearance ?? undefined,
              }}
              name={item.name}
              size="xl"
            />
          ) : (
            <span className="share-card__tile">
              <Icon name="bulb" size={20} />
            </span>
          )}
        </span>
        <p className="share-card__kind">{kindLabel}</p>
        <h1 className="share-card__name">{item.name}</h1>
        {item.authorName && <p className="share-card__by">{w.by(item.authorName)}</p>}
        {chips.length > 0 && (
          <ul className="share-card__chips">
            {chips.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        )}
      </header>
      {(item.summary || item.bot?.role) && <p className="share-card__summary">{item.summary || item.bot?.role}</p>}

      {text && (
        <section className="share-card__section">
          <h2 className="share-card__label">{item.bot ? w.instructions : w.content}</h2>
          <div className="share-card__text">{folded ? foldedText(text) : text}</div>
          {foldable && (
            <button type="button" className="share-card__more ac-link" onClick={() => setOpen((v) => !v)}>
              {open ? w.readLess : w.readMore}
            </button>
          )}
          {item.preview && (
            <p className="share-card__note">
              {w.previewNote}{" "}
              <a className="ac-link" href={signInPath(path)}>
                {w.readAll}
              </a>
            </p>
          )}
        </section>
      )}

      {item.bot && item.bot.skills.length > 0 && (
        <section className="share-card__section">
          <h2 className="share-card__label">{w.bundled}</h2>
          <ul className="share-card__skills">
            {item.bot.skills.map((s) => (
              <li key={s.slug}>
                <span className="share-card__skill-name">{s.name}</span>
                {s.description && <span className="share-card__skill-desc">{s.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <AddWays kind={item.kind} path={path} elsewhere={elsewhere} adder={adder} />
      <p className="share-card__trust">{w.trust}</p>
    </article>
  );
}

/**
 * "Adicione ao seu DougBot": the person's own server first (most DougBots are one), its address in sight or the one
 * this browser remembers as one button; then this server's way in. Someone signed in here with a workspace that can
 * take it sees this server's button first.
 */
function AddWays({
  kind,
  path,
  elsewhere,
  adder,
}: {
  kind: PageItem["kind"];
  path: string;
  elsewhere: string;
  adder: ItemAdder;
}) {
  const w = useMarketplaceWords().share;
  const me = useMe();
  const signedInHere = Boolean(me.data && (me.data.organizations ?? []).length > 0);
  // A server that takes no new accounts (DougBot's own site) is a way in only for who already has one there.
  const signupOpen = useAuthConfig().data?.signupOpen !== false;
  return (
    <section className="share-add" aria-labelledby="share-add-title">
      <h2 id="share-add-title" className="share-add__title">
        {w.addTitle}
      </h2>
      {signedInHere ? (
        <>
          <AddHere kind={kind} path={path} adder={adder} />
          <OtherServer path={elsewhere} />
        </>
      ) : (
        <>
          <OtherServer path={elsewhere} first />
          <div className="share-add__here">
            <p className="share-add__label">
              {signupOpen ? w.onHere(window.location.host) : w.accountHere(window.location.host)}
            </p>
            <AddHere kind={kind} path={path} adder={adder} />
          </div>
        </>
      )}
    </section>
  );
}

/** The way in on this server: the person's workspaces where they may add it, or sign in first. */
function AddHere({ kind, path, adder }: { kind: PageItem["kind"]; path: string; adder: ItemAdder }) {
  const w = useMarketplaceWords().share;
  const say = useMarketplaceError();
  const navigate = useNavigate();
  const me = useMe();
  const signupOpen = useAuthConfig().data?.signupOpen !== false;
  // A bot needs who may create agents; a skill goes to anyone, as their own when they may not change the team's.
  const places = (me.data?.organizations ?? []).filter((o) => kind === "skill" || can(o, "create_agents"));
  const [orgId, setOrgId] = useState<string | undefined>(undefined);
  const chosen = places.find((o) => o.id === orgId) ?? places[0];
  const [error, setError] = useState<string | null>(null);

  if (me.isPending) return null;
  if (!me.data) {
    return (
      <div className="share-add__pair">
        <Button size="lg" onClick={() => void navigate({ href: signInPath(path) })}>
          {w.signIn}
        </Button>
        {signupOpen && (
          <Button
            size="lg"
            variant="ghost"
            onClick={() => void navigate({ href: `/signup?${new URLSearchParams({ redirect: path })}` })}
          >
            {w.signUp}
          </Button>
        )}
      </div>
    );
  }
  if (!chosen) return <p className="share-card__note">{w.noWorkspace}</p>;

  const submit = () => {
    setError(null);
    adder.add(
      chosen.id,
      (href) => void navigate({ href }),
      (e) => setError(say(e)),
    );
  };

  return (
    <div className="share-add__stack">
      {places.length > 1 && (
        <Select
          aria-label={w.workspace}
          value={chosen.id}
          onValueChange={setOrgId}
          options={places.map((o) => ({ value: o.id, label: o.name }))}
        />
      )}
      <Button variant="primary" size="lg" block loading={adder.pending} onClick={submit}>
        {places.length > 1 ? w.add : w.addTo(chosen.name)}
      </Button>
      {error && (
        <p className="share-card__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The same link opened on the person's own server, remembered for next time. `first`: the main way in, its field in
 * sight; otherwise a link that opens it.
 */
function OtherServer({ path, first = false }: { path: string; first?: boolean }) {
  const w = useMarketplaceWords().share;
  const [kept] = useState(() => {
    const origin = rememberedServer();
    return origin && serverOrigin(origin) === origin && origin !== window.location.origin ? origin : null;
  });
  const [open, setOpen] = useState(first && !kept);
  const [typed, setTyped] = useState("");
  const [invalid, setInvalid] = useState(false);
  const go = (origin: string) => {
    try {
      localStorage.setItem(SERVER_KEY, origin);
    } catch {
      // Remembered next time only where the browser lets it.
    }
    window.location.assign(`${origin}${path}`);
  };

  if (kept && !open) {
    return (
      <div className="share-add__stack">
        <Button variant={first ? "primary" : "default"} size="lg" block onClick={() => go(kept)}>
          {w.openOn(new URL(kept).host)}
        </Button>
        <button type="button" className="share-card__more ac-link" onClick={() => setOpen(true)}>
          {w.otherAddress}
        </button>
      </div>
    );
  }
  if (!open) {
    return (
      <button type="button" className="share-card__more ac-link" onClick={() => setOpen(true)}>
        {w.otherServer}
      </button>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const origin = serverOrigin(typed);
    if (!origin || origin === window.location.origin) return setInvalid(true);
    go(origin);
  };
  return (
    <form className="share-add__server" onSubmit={submit}>
      <label className="share-add__label" htmlFor="share-server">
        {first ? w.onServer : w.serverAddress}
      </label>
      <div className="share-add__field">
        <Input
          id="share-server"
          value={typed}
          invalid={invalid}
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={w.serverPlaceholder}
          aria-label={w.serverAddress}
          aria-describedby={invalid ? "share-server-error" : "share-server-hint"}
          onChange={(e) => {
            setTyped(e.target.value);
            setInvalid(false);
          }}
        />
        <Button type="submit" variant={first ? "primary" : "default"} size="lg">
          {w.openThere}
        </Button>
      </div>
      {invalid ? (
        <p id="share-server-error" className="share-card__error" role="alert">
          {w.serverInvalid}
        </p>
      ) : (
        <p id="share-server-hint" className="share-add__hint">
          {w.onServerHint}
        </p>
      )}
    </form>
  );
}

/** "Denunciar": to whoever can take the link down (DougBot's site for a link there, else this server's workspace). */
function ReportShared({ shareId }: { shareId: string }) {
  const w = useMarketplaceWords().share;
  const report = useReportSharedMarketplace();
  if (report.isSuccess) return <p className="share-report">{w.reported}</p>;
  return (
    <button
      type="button"
      className="share-report ac-link"
      disabled={report.isPending}
      onClick={() => report.mutate(shareId)}
    >
      {w.report}
    </button>
  );
}
