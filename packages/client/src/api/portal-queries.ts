import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  movedInPlan,
  type PortalMove,
  portalListAcross,
  portalOrderAt,
  rememberPortalClientNames,
  renumberedInPlan,
} from "../lib/portal";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { ApiError } from "./http";
import { keys } from "./keys";
import type {
  PortalBoard,
  PortalBoardMode,
  PortalCard,
  PortalCardInput,
  PortalCardState,
  PortalClientColor,
  PortalItemEdit,
  PortalJob,
  PortalLabelColor,
  PortalListKind,
  PortalMadeAs,
  PortalOverview,
  PortalPlan,
  PortalSendInput,
  PortalWeek,
} from "./types";

/** The portal changes when clients act there, with no event to this server: an open page reads it again this often. */
export const PORTAL_REFRESH_MS = 60_000;
/** How often a send still going is asked about. */
export const PORTAL_JOB_POLL_MS = 2000;

/** Whether an error is the server saying it has no approval portal (404 `portal.off`): nothing to retry. */
export const isPortalOff = (error: unknown) => error instanceof ApiError && error.code === "portal.off";

const portalOf = (api: ApiClient) => {
  if (!api.portal) throw new ApiError(404, "portal.off", "This server has no approval portal");
  return api.portal;
};
const refreshPortal = (qc: QueryClient, orgId: string) => qc.invalidateQueries({ queryKey: keys.portal(orgId) });

/** What an approved design piece does for each client (doug-0010 §8): `portal` unless the team set `direct`. */
export const usePortalAfterApprove = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.portal(orgId), "after-approve"] as const,
    queryFn: async () => {
      const read = portalOf(api).clientSettings;
      const rows = read ? (await read(orgId)).settings : [];
      return new Map(rows.map((r) => [r.client, r.afterApprove] as const));
    },
    enabled: enabled && Boolean(orgId),
    retry: false,
    meta: { quiet: true },
  });
};

export function useSetPortalAfterApprove(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ client, afterApprove }: { client: string; afterApprove: "portal" | "direct" }) => {
      const set = portalOf(api).setAfterApprove;
      if (!set) throw new ApiError(404, "portal.off", "This server has no approval portal");
      return set(orgId, client, afterApprove);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [...keys.portal(orgId), "after-approve"] }),
  });
}

/** The approval portal's clients with their counts per column (ADR 9001): any member. */
export const usePortalOverview = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalOverview(orgId),
    queryFn: async () => {
      const overview = await portalOf(api).overview(orgId);
      // Every screen names a client through `portalClientName`: the team's names come with this read.
      rememberPortalClientNames(overview);
      return overview;
    },
    enabled,
    staleTime: 30_000,
    refetchInterval: (q) => (isPortalOff(q.state.error) ? false : PORTAL_REFRESH_MS),
    retry: false,
    retryOnMount: false,
    // Read again by itself every minute: no bar across the page for that.
    meta: { quiet: true },
  });
};

/** One client's board, read again every minute while it is open; null: no client picked. */
export const usePortalBoard = (orgId: string, client: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalBoard(orgId, client ?? ""),
    queryFn: () => portalOf(api).board(orgId, client ?? ""),
    enabled: client !== null,
    refetchInterval: (q) => (isPortalOff(q.state.error) ? false : PORTAL_REFRESH_MS),
    retry: false,
    // Read again by itself every minute: no bar across the page for that.
    meta: { quiet: true },
  });
};

/**
 * Creates a card (`client` and `title`) or changes one (`cardId`), a move between To do and In production included.
 * The screens say what went wrong themselves (the portal's own words), so nothing is toasted here.
 */
export function useSavePortalCard(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      input:
        | ({ cardId?: undefined; client: string; title: string } & PortalCardInput)
        | ({ cardId: string } & PortalCardInput),
    ): Promise<PortalCard> => {
      if (input.cardId === undefined) return portalOf(api).createCard(orgId, input);
      const { cardId, ...fields } = input;
      return portalOf(api).updateCard(orgId, cardId, fields);
    },
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

export function useDeletePortalCard(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cardId: string) => portalOf(api).deleteCard(orgId, cardId),
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/** Starts a send for a client's approval: the job it answers is followed with `usePortalJob`. */
export function useSendForApproval(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PortalSendInput) => portalOf(api).send(orgId, input),
    meta: { silent: true },
    onSuccess: (job) => {
      qc.setQueryData(keys.portalJob(orgId, job.id), job);
      // A send the portal took at once is already on the board.
      if (job.state !== "sending") void refreshPortal(qc, orgId);
    },
  });
}

/** How a send is going, asked every 2 s while it is `sending`; the overview and the boards are read again as it ends. */
export function usePortalJob(orgId: string, jobId: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: keys.portalJob(orgId, jobId ?? ""),
    queryFn: () => portalOf(api).job(orgId, jobId ?? ""),
    enabled: jobId !== null,
    refetchInterval: (q) => (q.state.data?.state === "sending" ? PORTAL_JOB_POLL_MS : false),
    refetchIntervalInBackground: true,
    meta: { quiet: true },
  });
  const state = query.data?.state;
  const last = useRef<{ jobId: string | null; state: PortalJob["state"] | undefined }>({ jobId, state });
  useEffect(() => {
    const was = last.current;
    last.current = { jobId, state };
    if (was.jobId === jobId && was.state === "sending" && state && state !== "sending") void refreshPortal(qc, orgId);
  }, [qc, orgId, jobId, state]);
  return query;
}

/** A client's posts taken off the portal, the latest first. */
export function usePortalArchived(orgId: string, client: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.portal(orgId), "archived", client ?? ""] as const,
    queryFn: async () => {
      const read = portalOf(api).archived;
      return read ? (await read(orgId, client ?? "")).items : [];
    },
    enabled: client !== null && Boolean(orgId),
    retry: false,
    meta: { quiet: true },
  });
}

/** Takes a post off the portal without deleting it, refreshing the board on settle. */
export function useArchivePortalItem(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { client: string; itemId: string; reason?: string }) => {
      const archive = portalOf(api).archiveItem;
      if (!archive) throw new ApiError(404, "portal.off", "This server can't take posts off the portal");
      return archive(orgId, input.client, input.itemId, input.reason);
    },
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/** Brings back a post taken off the portal, as it was. */
export function useRestorePortalItem(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { client: string; itemId: string }) => {
      const restore = portalOf(api).restoreItem;
      if (!restore) throw new ApiError(404, "portal.off", "This server can't bring posts back to the portal");
      return restore(orgId, input.client, input.itemId);
    },
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/** Completes or changes a post at the portal (title, caption, date, status, editor). */
export function useEditPortalItem(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { client: string; itemId: string; edit: PortalItemEdit }) =>
      portalOf(api).editItem(orgId, input.client, input.itemId, input.edit),
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/**
 * Schedules an approved post: the board and the overview are read again, where it shows in Approved with its date
 * until the publishing service has it (then Scheduled, on a later read).
 */
export function useSchedulePortalItem(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { client: string; itemId: string; scheduledFor: string }) =>
      portalOf(api).schedule(orgId, input.client, input.itemId, input.scheduledFor),
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/** An administrator approves a post in the client's place (ADR 9001 §19): the board is read again, where it shows in Approved. */
export function useApproveForClient(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { client: string; itemId: string; note?: string }) =>
      portalOf(api).approveForClient(orgId, input.client, input.itemId, input.note),
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/** A person's own work is asked about again this often while Home is open, and when the window comes back. */
export const PORTAL_MINE_REFRESH_MS = 5 * 60_000;

/** A client's strategic schedule (ADR 9001 §8), read again every minute while it is open; null: no client picked. */
export const usePortalPlan = (orgId: string, client: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalPlan(orgId, client ?? ""),
    queryFn: () => portalOf(api).plan(orgId, client ?? ""),
    enabled: client !== null,
    refetchInterval: (q) => (isPortalOff(q.state.error) ? false : PORTAL_REFRESH_MS),
    retry: false,
    meta: { quiet: true },
  });
};

/** The caller's own open work by production day, for Home: every 5 minutes and when the window comes back. */
export const usePortalMine = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalMine(orgId),
    queryFn: () => portalOf(api).mine(orgId),
    enabled,
    refetchInterval: (q) => (q.state.error ? false : PORTAL_MINE_REFRESH_MS),
    refetchOnWindowFocus: "always",
    retry: false,
    meta: { quiet: true },
  });
};

/**
 * Moves a card to a list and a place in it. The schedule shows it there at once and goes back to what it had when the
 * portal refuses; either way it is read again after.
 */
export function useMovePortalCard(orgId: string, client: string) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.portalPlan(orgId, client);
  return useMutation({
    mutationFn: async (input: PortalMove) => {
      // The list's other cards first, a few at a time (`portalPlaceAt` numbers a list again only when a drop has no
      // room between two orders), then the card itself.
      const rest = input.renumber ?? [];
      for (let i = 0; i < rest.length; i += 4) {
        await Promise.all(
          rest.slice(i, i + 4).map((r) => portalOf(api).updateCard(orgId, r.cardId, { order: r.order })),
        );
      }
      return portalOf(api).updateCard(orgId, input.cardId, {
        list: input.list,
        order: input.order,
        ...(input.date !== undefined ? { date: input.date } : {}),
      });
    },
    meta: { silent: true },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<PortalPlan>(key);
      if (before) {
        const renumbered = renumberedInPlan(before, input.renumber ?? []);
        qc.setQueryData<PortalPlan>(key, movedInPlan(renumbered, input.cardId, input.list, input.order, input.date));
      }
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(key, context.before);
    },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/**
 * Moves a card to the other part of the client's page (ADR 9001 §20), dropped on that part's tab: to the end of the
 * list there named as the one it left, else of the first list there. With no list there yet, the schedule takes it in
 * no list, and the materials in a new list named `newList` (the portal answers a list of a name it has with that
 * one, so a new one can't take the name of the list the card left). The schedule is read first, since the board that
 * drops it may not show the other part. Answers the list it went to, null for none.
 */
export function useMovePortalCardAcross(orgId: string, client: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { cardId: string; kind: PortalListKind; newList: string }) => {
      const portal = portalOf(api);
      const plan = await qc.fetchQuery({
        queryKey: keys.portalPlan(orgId, client),
        queryFn: () => portal.plan(orgId, client),
        staleTime: 5_000,
      });
      const found = portalListAcross(plan, input.kind, planListOf(plan, input.cardId));
      const list =
        found ?? (input.kind === "plan" ? null : await portal.createList(orgId, client, input.newList, input.kind));
      const cards = (found ? found.cards : list ? [] : plan.unlisted).filter((c) => c.id !== input.cardId);
      await portal.updateCard(orgId, input.cardId, {
        list: list?.id ?? null,
        order: portalOrderAt(cards, cards.length),
      });
      return list;
    },
    meta: { silent: true },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

const planListOf = (plan: PortalPlan, cardId: string) =>
  plan.lists.find((l) => l.cards.some((c) => c.id === cardId))?.id ?? null;

/** Creates, renames, reorders or deletes a list of a client's schedule. */
export function usePortalLists(orgId: string, client: string) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.portalPlan(orgId, client);
  const done = { meta: { silent: true }, onSettled: () => refreshPortal(qc, orgId) } as const;
  return {
    create: useMutation({
      mutationFn: (input: string | { name: string; kind: PortalListKind; week?: PortalWeek | null }) =>
        typeof input === "string"
          ? portalOf(api).createList(orgId, client, input)
          : portalOf(api).createList(orgId, client, input.name, input.kind, input.week),
      ...done,
    }),
    /**
     * A list made at the head of the schedule, before every other ("New list" on the page): the portal adds it at the
     * end, so the order is set right after, from the schedule as it is now. The team moves it from there.
     */
    createFirst: useMutation({
      mutationFn: async (input: string | { name: string; kind: PortalListKind; week?: PortalWeek | null }) => {
        const portal = portalOf(api);
        const { name, kind, week } =
          typeof input === "string" ? { name: input, kind: "plan" as const, week: null } : input;
        const list = await portal.createList(orgId, client, name, kind, week);
        const plan = await portal.plan(orgId, client);
        const ids = [list.id, ...plan.lists.map((l) => l.id).filter((id) => id !== list.id)];
        if (ids.length > 1) await portal.orderLists(orgId, client, ids);
        return list;
      },
      ...done,
    }),
    /** A schedule list's own week (null clears it). */
    week: useMutation({
      mutationFn: (input: { listId: string; week: PortalWeek | null }) =>
        portalOf(api).setListWeek(orgId, input.listId, input.week),
      ...done,
    }),
    rename: useMutation({
      mutationFn: (input: { listId: string; name: string }) =>
        portalOf(api).renameList(orgId, input.listId, input.name),
      ...done,
    }),
    /** Between the schedule and the client's materials, with its cards. */
    kind: useMutation({
      mutationFn: (input: { listId: string; kind: PortalListKind }) =>
        portalOf(api).setListKind(orgId, input.listId, input.kind),
      ...done,
    }),
    remove: useMutation({ mutationFn: (listId: string) => portalOf(api).deleteList(orgId, listId), ...done }),
    /** The new order shows at once, and the old one comes back when the portal refuses it. */
    order: useMutation({
      // A board shows one kind of list at a time: the lists it doesn't show keep their place after the ones it moved.
      mutationFn: (ids: string[]) => {
        const rest = (qc.getQueryData<PortalPlan>(key)?.lists ?? []).map((l) => l.id).filter((id) => !ids.includes(id));
        return portalOf(api).orderLists(orgId, client, [...ids, ...rest]);
      },
      meta: { silent: true },
      onMutate: async (ids: string[]) => {
        await qc.cancelQueries({ queryKey: key });
        const before = qc.getQueryData<PortalPlan>(key);
        if (before) {
          const byId = new Map(before.lists.map((l) => [l.id, l]));
          const lists = ids.flatMap((id) => byId.get(id) ?? []);
          qc.setQueryData<PortalPlan>(key, {
            ...before,
            lists: [...lists, ...before.lists.filter((l) => !ids.includes(l.id))],
          });
        }
        return { before };
      },
      onError: (_error: unknown, _ids: string[], context: { before?: PortalPlan } | undefined) => {
        if (context?.before) qc.setQueryData(key, context.before);
      },
      onSettled: () => refreshPortal(qc, orgId),
    }),
  };
}

/** Creates, changes or deletes a label: every schedule is read again, since the labels are the team's. */
export function usePortalLabels(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const done = { meta: { silent: true }, onSettled: () => refreshPortal(qc, orgId) } as const;
  return {
    create: useMutation({
      mutationFn: (input: { name: string; color: PortalLabelColor }) => portalOf(api).createLabel(orgId, input),
      ...done,
    }),
    update: useMutation({
      mutationFn: (input: { labelId: string; name?: string; color?: PortalLabelColor }) => {
        const { labelId, ...change } = input;
        return portalOf(api).updateLabel(orgId, labelId, change);
      },
      ...done,
    }),
    remove: useMutation({ mutationFn: (labelId: string) => portalOf(api).deleteLabel(orgId, labelId), ...done }),
  };
}

/**
 * Gives a client its colour (`null`: none). It shows at once wherever the overview is read, and goes back if the
 * server refuses.
 */
export function useSetPortalClientColor(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ client, color }: { client: string; color: PortalClientColor | null }) =>
      portalOf(api).setClientColor(orgId, client, color),
    onMutate: async ({ client, color }) => {
      await qc.cancelQueries({ queryKey: keys.portalOverview(orgId) });
      const before = qc.getQueryData<PortalOverview>(keys.portalOverview(orgId));
      qc.setQueryData<PortalOverview>(keys.portalOverview(orgId), (now) =>
        now ? { ...now, clients: now.clients.map((c) => (c.client === client ? { ...c, color } : c)) } : now,
      );
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(keys.portalOverview(orgId), context.before);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.portalOverview(orgId) }),
  });
}

/**
 * The name the team shows for a client (`null`: back to its id's). It shows at once wherever the overview is read
 * (ADR 9001, addendum 2026-11-18), and goes back if the server refuses.
 */
export function useSetPortalClientName(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ client, name }: { client: string; name: string | null }) => {
      const set = portalOf(api).setClientName;
      if (!set) throw new ApiError(404, "portal.off", "This server has no approval portal");
      return set(orgId, client, name);
    },
    onMutate: async ({ client, name }) => {
      await qc.cancelQueries({ queryKey: keys.portalOverview(orgId) });
      const before = qc.getQueryData<PortalOverview>(keys.portalOverview(orgId));
      const kept = name?.replace(/\s+/g, " ").trim() || null;
      const now = qc.setQueryData<PortalOverview>(keys.portalOverview(orgId), (was) =>
        was ? { ...was, clients: was.clients.map((c) => (c.client === client ? { ...c, name: kept } : c)) } : was,
      );
      if (now) rememberPortalClientNames(now);
      return { before };
    },
    onError: (_error, _input, context) => {
      if (!context?.before) return;
      qc.setQueryData(keys.portalOverview(orgId), context.before);
      rememberPortalClientNames(context.before);
    },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/**
 * A client's board (ADR 9001 §21): the schedule by week, or production states with no dates. It shows at once
 * wherever the overview is read, and goes back if the server refuses.
 */
export function useSetPortalClientMode(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ client, mode }: { client: string; mode: PortalBoardMode }) => {
      const set = portalOf(api).setClientMode;
      if (!set) throw new ApiError(404, "portal.off", "This server has no approval portal");
      return set(orgId, client, mode);
    },
    onMutate: async ({ client, mode }) => {
      await qc.cancelQueries({ queryKey: keys.portalOverview(orgId) });
      const before = qc.getQueryData<PortalOverview>(keys.portalOverview(orgId));
      qc.setQueryData<PortalOverview>(keys.portalOverview(orgId), (was) =>
        was ? { ...was, clients: was.clients.map((c) => (c.client === client ? { ...c, mode } : c)) } : was,
      );
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(keys.portalOverview(orgId), context.before);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.portalOverview(orgId) }),
  });
}

/** Makes a client or a project in Gestão de projetos (docs/adr/doug-0111-project-management-name.md). */
export function useMakePortalClient(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: { name: string; as: PortalMadeAs }) => {
      const make = portalOf(api).makeClient;
      if (!make) throw new ApiError(404, "portal.off", "This server has no approval portal");
      return make(orgId, input);
    },
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.portalOverview(orgId) }),
        qc.invalidateQueries({ queryKey: ["portal-clients", orgId] }),
      ]),
  });
}

/**
 * Hides a client from every list and count, or shows it again (ADR 9001, addendum 2026-11-18). Nothing changes at
 * the portal; every portal read is asked again, since each one leaves the hidden clients out.
 */
export function useSetPortalClientHidden(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ client, hidden }: { client: string; hidden: boolean }) => {
      const set = portalOf(api).setClientHidden;
      if (!set) throw new ApiError(404, "portal.off", "This server has no approval portal");
      return set(orgId, client, hidden);
    },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/** Sets a client's logo (`null`: none); the overview is read again, where every page takes it from. */
export function useSetPortalClientLogo(orgId: string, client: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (image: { imageBase64: string; contentType: string } | null) =>
      portalOf(api).setClientLogo(orgId, client, image),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.portalOverview(orgId) }),
  });
}

/** Posts a comment on a card, or deletes one. */
export function usePortalComments(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const done = { meta: { silent: true }, onSettled: () => refreshPortal(qc, orgId) } as const;
  return {
    add: useMutation({
      mutationFn: (input: { cardId: string; text: string }) =>
        portalOf(api).addComment(orgId, input.cardId, input.text),
      ...done,
    }),
    remove: useMutation({
      mutationFn: (input: { cardId: string; commentId: string }) =>
        portalOf(api).deleteComment(orgId, input.cardId, input.commentId),
      ...done,
    }),
  };
}

/** Opens a card's conversation in its client's group (made on first use); null: the client has no group here. */
export function usePortalCardThread(orgId: string) {
  const api = useApi();
  return useMutation({
    mutationFn: (cardId: string) => portalOf(api).cardThread(orgId, cardId),
    meta: { silent: true },
  });
}

/**
 * Moves a team card between To do and In production on a client's board. The board shows it there at once and puts
 * it back when the portal refuses; either way it is read again after.
 */
export function useMovePortalCardState(orgId: string, client: string) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.portalBoard(orgId, client);
  return useMutation({
    mutationFn: (input: { cardId: string; state: PortalCardState }) =>
      portalOf(api).updateCard(orgId, input.cardId, { state: input.state }),
    meta: { silent: true },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<PortalBoard>(key);
      const card = before && [...before.cards.todo, ...before.cards.doing].find((c) => c.id === input.cardId);
      if (before && card && card.state !== input.state) {
        const without = (cards: PortalCard[]) => cards.filter((c) => c.id !== input.cardId);
        const moved = { ...card, state: input.state };
        qc.setQueryData<PortalBoard>(key, {
          ...before,
          cards: {
            todo: input.state === "todo" ? [...without(before.cards.todo), moved] : without(before.cards.todo),
            doing: input.state === "doing" ? [...without(before.cards.doing), moved] : without(before.cards.doing),
          },
        });
      }
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(key, context.before);
    },
    onSettled: () => refreshPortal(qc, orgId),
  });
}

/**
 * Every piece of work not posted yet, across all clients (ADR 9001 §10), read again every minute while the overview
 * is open and after any change to a board or a schedule (it sits under the portal's key).
 */
export const usePortalPipeline = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalPipeline(orgId),
    queryFn: () => portalOf(api).pipeline(orgId),
    enabled,
    staleTime: 30_000,
    refetchInterval: (q) => (isPortalOff(q.state.error) ? false : PORTAL_REFRESH_MS),
    retry: false,
    meta: { quiet: true },
  });
};

/**
 * What the client said on a post and its history (docs/adr/doug-0105-client-portal-loop.md §4), read when the team
 * opens it. Under the portal's key, so a new request or version reads it again.
 */
export const usePortalHistory = (orgId: string, client: string, itemId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalHistory(orgId, client, itemId),
    queryFn: () => {
      const portal = portalOf(api);
      return portal.history ? portal.history(orgId, client, itemId) : { notes: [], events: [] };
    },
    enabled,
    retry: false,
    meta: { quiet: true },
  });
};

/**
 * Approved posts nobody scheduled yet (ADR 9001, addendum 2026-11-17): Home's "Waiting on you" lists them with
 * "Schedule". Under the portal's key, so a schedule from anywhere reads it again.
 */
export const usePortalToSchedule = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalToSchedule(orgId),
    queryFn: () => portalOf(api).toSchedule(orgId),
    enabled,
    staleTime: 30_000,
    refetchInterval: (q) => (isPortalOff(q.state.error) ? false : PORTAL_REFRESH_MS),
    retry: false,
    meta: { quiet: true },
  });
};

/**
 * Each card's task (ADR 9001): every card of the board is also a task of the workspace, and this says its number.
 * Under the portal's key, so it is read again after any change to a board (a new card has a task at once).
 */
export const usePortalTasks = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.portalTasks(orgId),
    queryFn: () => portalOf(api).tasks(orgId),
    enabled,
    staleTime: 30_000,
    refetchInterval: (q) => (isPortalOff(q.state.error) ? false : PORTAL_REFRESH_MS),
    retry: false,
    meta: { quiet: true },
  });
};
