import { type ApprovalPortal, ApprovalPortalError, type PortalCard, type PortalList } from "@talos/adapters";

/**
 * The portal as someone who isn't an administrator sees it (ADR 9001 §21): a client's finance (its lists of what is
 * to be charged and what was paid, and the cards in them) is not there at all. Every member's route and every agent's
 * tool read the portal through this, so nothing but an administrator's own request ever reaches a finance list or
 * card: they are left out of every read, and a change to one (or into one) is answered as if it didn't exist.
 *
 * The workers' own passes keep the whole portal: they skip a finance card by its flag, and say nothing of it.
 */
export function withoutFinance(portal: ApprovalPortal): ApprovalPortal {
  const noList = () => new ApprovalPortalError(404, "list not found");
  const noCard = () => new ApprovalPortalError(404, "card not found");
  const isFinance = (list: PortalList) => list.kind === "finance";

  /** A card this view may touch: not a finance one, else as if there were none. */
  const visibleCard = async (id: string): Promise<PortalCard> => {
    const card = (await portal.cards()).find((c) => c.id === id);
    if (!card || card.finance) throw noCard();
    return card;
  };
  /** A list the card may go to: one of its client's, not a finance one (null: out of every list). */
  const assertListOpen = async (client: string, list: string | null | undefined) => {
    if (!list) return;
    const found = (await portal.lists(client)).find((l) => l.id === list);
    if (found && isFinance(found)) throw noList();
  };
  /**
   * Whether a list id is one of a finance part. The contract reaches a list by its id alone, so its client is
   * found among every client the portal knows (the ones with a card, a post or a look).
   */
  const financeList = async (id: string): Promise<boolean> => {
    const [cards, items, looks] = await Promise.all([portal.cards(), portal.items(), portal.clientLooks()]);
    const clients = new Set([
      ...cards.map((c) => c.client),
      ...items.map((i) => i.client),
      ...Object.keys(looks.colors),
      ...Object.keys(looks.logos),
    ]);
    for (const client of clients) {
      const list = (await portal.lists(client)).find((l) => l.id === id);
      if (list) return isFinance(list);
    }
    return false;
  };
  const assertListVisible = async (id: string) => {
    if (await financeList(id)) throw noList();
  };

  return {
    ...portal,
    cards: async (client) => (await portal.cards(client)).filter((card) => !card.finance),
    createCard: async (client, input, by) => {
      await assertListOpen(client, input.list);
      return portal.createCard(client, input, by);
    },
    updateCard: async (id, input, by) => {
      const card = await visibleCard(id);
      if (input.list !== undefined) await assertListOpen(card.client, input.list);
      return portal.updateCard(id, input, by);
    },
    deleteCard: async (id, by) => {
      await visibleCard(id);
      return portal.deleteCard(id, by);
    },
    comment: async (id, text, by) => {
      await visibleCard(id);
      return portal.comment(id, text, by);
    },
    deleteComment: async (id, comment) => {
      await visibleCard(id);
      return portal.deleteComment(id, comment);
    },
    lists: async (client) => (await portal.lists(client)).filter((list) => !isFinance(list)),
    createList: async (client, name, kind, week) => {
      if (kind === "finance") throw noList();
      // A name the client already has answers that list, and nothing is made: a finance one stays unseen.
      const list = await portal.createList(client, name, kind, week);
      if (isFinance(list)) throw new ApprovalPortalError(409, "That name is taken by another list");
      return list;
    },
    renameList: async (id, name) => {
      await assertListVisible(id);
      return portal.renameList(id, name);
    },
    setListWeek: async (id, week) => {
      await assertListVisible(id);
      return portal.setListWeek(id, week);
    },
    setListKind: async (id, kind) => {
      if (kind === "finance") throw noList();
      await assertListVisible(id);
      return portal.setListKind(id, kind);
    },
    orderLists: async (client, ids) => {
      // The order this view gives covers the lists it sees; each finance list keeps its own place among them.
      const all = await portal.lists(client);
      const seen = all.filter((l) => !isFinance(l));
      if (ids.length !== seen.length || seen.some((l) => !ids.includes(l.id))) {
        throw new ApprovalPortalError(409, "the order must carry every list once");
      }
      const next = [...ids];
      const order = all.map((l) => (isFinance(l) ? l.id : (next.shift() as string)));
      return (await portal.orderLists(client, order)).filter((list) => !isFinance(list));
    },
    deleteList: async (id) => {
      await assertListVisible(id);
      return portal.deleteList(id);
    },
    send: async (input) => {
      if (input.card) await visibleCard(input.card);
      return portal.send(input);
    },
  };
}
