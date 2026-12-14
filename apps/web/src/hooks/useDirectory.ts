import type { Actor, Agent, ApiClient, FormerAgent, Member, Message, OrgRoles } from "@talos/client";
import { useApi } from "@talos/client/boot";
import { allAgentsQuery, formerAgentsQuery, membersQuery, rolesQuery } from "@talos/client/core-queries";
import { agentsByAnyHandle, formerById } from "@talos/client/lib/directory";
import { memberRoleColor } from "@talos/client/lib/member-groups";
import { shownName } from "@talos/client/lib/shown-name";
import { appAuthor } from "@talos/client/lib/via";
import { type AgentColor, agentGradient } from "@talos/ui/boot";
import { botDoAgente, corDoBot, TALOS } from "@talos/ui/brand/talos-time";
import { type QueryClient, QueryObserver, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { createContext, createElement, type ReactNode, useContext, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { lookOf } from "@/lib/look";

/** What a directory is built from: the four lists as the cache holds them, and whether two are still on their way. */
export interface DirectoryInput {
  agents: Agent[] | undefined;
  former: FormerAgent[] | undefined;
  members: Member[] | undefined;
  roles: OrgRoles | undefined;
  agentsPending: boolean;
  membersPending: boolean;
}

/**
 * People and agents of the organization, by id and handle, for names and avatars. `agents` is what lists and pickers
 * offer (`listed`); the lookups also resolve an agent unlisted to me, whose messages and public card still show. Pure:
 * the same input gives a directory that answers the same, so the one built once per workspace stands for all.
 */
export function buildDirectory(input: DirectoryInput, t: TFunction) {
  const roleList = input.roles?.roles ?? [];
  const roleById = new Map(roleList.map((r) => [r.id, r]));
  /** A role's name, for whom an agent answers ("Suporte"). */
  const roleName = (id: string) => roleById.get(id)?.name;
  const agentList = input.agents ?? [];
  const agentById = new Map<string, Agent>(agentList.map((a) => [a.id, a]));
  const gone = formerById(input.former);
  /** The team's agent, or one no longer in it (archived or deleted): what it left still names it. */
  const anyAgent = (id: string) => agentById.get(id) ?? gone.get(id);
  const agentByHandle = agentsByAnyHandle(agentList);
  // The uploaded photo wins over the sign-in image (`image` is what every avatar reads).
  const memberList = input.members ?? [];
  const people = memberList.map((m) => (m.avatarUrl ? { ...m, image: m.avatarUrl } : m));
  const memberById = new Map<string, Member>(people.map((m) => [m.userId, m]));
  const memberByHandle = new Map<string, Member>(
    memberList.filter((m) => m.handle).map((m) => [m.handle.toLowerCase(), m]),
  );
  /** An integration app's name (ADR 0251) is in its message's `meta.app`: pass `meta` where one may be an app's. */
  const authorName = (author: Message["author"], meta?: Record<string, unknown>) =>
    author.type === "app"
      ? (appAuthor(meta)?.name ?? t("integrations.unknownApp"))
      : author.type === "agent"
        ? shownName(anyAgent(author.id ?? "")?.name ?? t("channel.unknownAgent"))
        : (memberById.get(author.id ?? "")?.name ?? t("channel.unknownPerson"));
  // Agents sharing a first letter get two (Ada "A", Atlas "At").
  const initials = new Map<string, string>();
  const used = new Set<string>();
  for (const a of agentList) {
    const first = (a.name.trim()[0] ?? "?").toUpperCase();
    const value = used.has(first) ? `${first}${a.name.trim()[1] ?? ""}` : first;
    used.add(first);
    initials.set(a.id, value);
  }
  const agentInitials = (agentId: string) => initials.get(agentId);
  /** `@ada` → "Ada", `@joao` → "João"; unknown handles stay as typed. */
  const mentionName = (handle: string) =>
    (agentByHandle.get(handle.toLowerCase())?.name && shownName(agentByHandle.get(handle.toLowerCase())?.name ?? "")) ??
    memberByHandle.get(handle.toLowerCase())?.name ??
    null;
  /** The workspace member a handle names (with their photo); undefined for an agent or an unknown handle. */
  const mentionPerson = (handle: string) => {
    const key = handle.toLowerCase();
    if (agentByHandle.has(key)) return undefined;
    const member = memberByHandle.get(key);
    return member ? (memberById.get(member.userId) ?? member) : undefined;
  };
  /**
   * A mention's color: an agent's bot's, a person's role's, as their name shows in the bubbles (`nameColorOf`); none
   * for a person with no colored role or an unknown handle (a neutral chip).
   */
  const mentionTone = (handle: string): AgentColor | undefined => {
    const agent = agentByHandle.get(handle.toLowerCase());
    // Its bot's color (IDENTIDADE.md: a bot's color shows where it is), a hex the chip's gradient takes.
    if (agent)
      return corDoBot(
        botDoAgente({
          name: agent.name,
          handle: agent.handle,
          role: agent.role,
          builtin: agent.builtin,
          look: lookOf(agent),
        }),
      ) as AgentColor;
    const person = mentionPerson(handle);
    return person ? (memberRoleColor(person, roleList) as AgentColor | undefined) : undefined;
  };
  /** Who a handle names, for the face before their mention: an agent or a member; undefined for anyone else. */
  const mentionWho = (handle: string): (Actor & { id: string; name: string }) | undefined => {
    const agent = agentByHandle.get(handle.toLowerCase());
    if (agent) return { type: "agent", id: agent.id, name: agent.name };
    const person = mentionPerson(handle);
    return person ? { type: "person", id: person.userId, name: person.name } : undefined;
  };
  /** A name's color in the bubbles, on a light and a dark surface: an agent's own, a person's role's; none: the ink. */
  const nameColorOf = (author: Message["author"]) => {
    // An agent's name in its bot's color (IDENTIDADE.md §6 "Mensagem"); on a light surface a darker tone of it, to
    // read AA on white.
    if (author.type === "agent") {
      const a = anyAgent(author.id ?? "");
      const cor = corDoBot(
        botDoAgente(
          a ? { name: a.name, handle: a.handle, role: a.role, builtin: a.builtin, look: lookOf(a) } : { name: "" },
        ),
      );
      return [TALOS.mix(cor, "#000000", 0.55), cor] as const;
    }
    const color = memberRoleColor(memberById.get(author.id ?? "") ?? { role: "member" }, roleList);
    if (!color) return undefined;
    const [top, deep] = agentGradient(color as AgentColor);
    return [deep, top] as const;
  };
  return {
    agents: agentList.filter((a) => a.listed !== false),
    members: people,
    agentById,
    anyAgent,
    agentByHandle,
    memberById,
    memberByHandle,
    authorName,
    mentionName,
    mentionPerson,
    mentionWho,
    mentionTone,
    agentInitials,
    nameColorOf,
    roleName,
    loading: input.agentsPending || input.membersPending,
  };
}

export type Directory = ReturnType<typeof buildDirectory>;

/** The parts of the input a directory is rebuilt on: any other change of the four queries keeps the one built. */
const inputParts = (i: DirectoryInput) =>
  [i.agents, i.former, i.members, i.roles, i.agentsPending, i.membersPending] as const;

/** Whether two inputs would build the same directory: the same lists (by reference) and the same pending flags. */
export const sameDirectoryInput = (a: DirectoryInput, b: DirectoryInput) => {
  const x = inputParts(a);
  const y = inputParts(b);
  return x.every((v, i) => Object.is(v, y[i]));
};

/**
 * One workspace's directory, shared by every reader: the four lists observed once (whoever reads it, a row of a long
 * conversation included, adds no query observer of its own), the directory rebuilt only when one of them changes.
 */
export interface DirectoryStore {
  orgId: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): Directory;
}

export function createDirectoryStore(qc: QueryClient, api: ApiClient, orgId: string, t: TFunction): DirectoryStore {
  const agents = new QueryObserver(qc, allAgentsQuery(api, orgId));
  const former = new QueryObserver(qc, formerAgentsQuery(api, orgId));
  const members = new QueryObserver(qc, membersQuery(api, orgId));
  const roles = new QueryObserver(qc, rolesQuery(api, orgId));
  const observers = [agents, former, members, roles] as const;
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];
  let last: { input: DirectoryInput; directory: Directory } | null = null;
  // While observed, a list's change is told (an observer with no tracked fields tells every change of its result):
  // until then every reader gets the directory already built, at the cost of one comparison.
  let dirty = true;
  // Before anyone subscribes (a reader's first render) the cache's answer as `useQuery` would read it then.
  const live = () => stops.length > 0;
  const changed = () => {
    dirty = true;
    for (const listener of [...listeners]) listener();
  };
  return {
    orgId,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        stops = observers.map((o) => o.subscribe(changed));
        dirty = true;
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        for (const stop of stops) stop();
        stops = [];
      };
    },
    getSnapshot() {
      if (last && !dirty && live()) return last.directory;
      dirty = false;
      const a = live() ? agents.getCurrentResult() : agents.getOptimisticResult(qc.defaultQueryOptions(agents.options));
      const f = live() ? former.getCurrentResult() : former.getOptimisticResult(qc.defaultQueryOptions(former.options));
      const m = live()
        ? members.getCurrentResult()
        : members.getOptimisticResult(qc.defaultQueryOptions(members.options));
      const r = live() ? roles.getCurrentResult() : roles.getOptimisticResult(qc.defaultQueryOptions(roles.options));
      const input: DirectoryInput = {
        agents: a.data,
        former: f.data,
        members: m.data,
        roles: r.data,
        agentsPending: a.isPending,
        membersPending: m.isPending,
      };
      if (last && sameDirectoryInput(last.input, input)) return last.directory;
      last = { input, directory: buildDirectory(input, t) };
      return last.directory;
    },
  };
}

interface DirectoryRegistry {
  get(orgId: string): DirectoryStore;
}

const DirectoryContext = createContext<DirectoryRegistry | null>(null);

/**
 * The directories of the workspaces on screen, one store each, for every `useDirectory` under it (`OrgProvider`
 * places it). A new language builds them again, since their fallback names are in it.
 */
export function DirectoryProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const api = useApi();
  const { t } = useTranslation();
  const registry = useMemo<DirectoryRegistry>(() => {
    const stores = new Map<string, DirectoryStore>();
    return {
      get(orgId) {
        let store = stores.get(orgId);
        if (!store) {
          store = createDirectoryStore(qc, api, orgId, t);
          stores.set(orgId, store);
        }
        return store;
      },
    };
  }, [qc, api, t]);
  return createElement(DirectoryContext.Provider, { value: registry }, children);
}

/**
 * The workspace's directory (see `buildDirectory`): read from the store its `DirectoryProvider` keeps, so each of the
 * hundreds of readers on a screen costs a context read, never a rebuild or four query observers of its own.
 */
export function useDirectory(orgId: string): Directory {
  const registry = useContext(DirectoryContext);
  if (!registry) throw new Error("useDirectory must be used inside an organization route");
  const store = registry.get(orgId);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
