/** Internal CRM: companies, contacts, merge, CSV and WhatsApp context (`docs/adr/doug-0088-flexible-crm-boards.md`). */

export type CrmDedupeMode = "merge" | "error" | "allow";

export interface CrmCompany {
  id: string;
  name: string;
  domain: string | null;
  segment: string | null;
  notes: string;
  values: Record<string, unknown>;
  ownerUserId: string | null;
  archivedAt: string | null;
  contactCount: number;
  cardCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CrmContact {
  id: string;
  companyId: string | null;
  companyName: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  whatsappJid: string | null;
  role: string | null;
  source: string | null;
  tags: string[];
  values: Record<string, unknown>;
  ownerUserId: string | null;
  archivedAt: string | null;
  cardCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CrmLinkedCard {
  id: string;
  boardId: string;
  boardName: string;
  listId: string;
  listName: string;
  title: string;
  done: boolean;
  archivedAt: string | null;
  values: Record<string, unknown>;
  updatedAt: string;
}

export interface CrmLinkedWhatsAppChat {
  id: string;
  accountId: string;
  accountLabel: string;
  jid: string;
  name: string;
  lastAt: string | null;
  lastText: string;
}

export type CrmTimelineItem =
  | {
      kind: "card_activity";
      id: string;
      at: string;
      boardId: string;
      boardName: string;
      cardId: string;
      cardTitle: string;
      actorType: "person" | "agent" | "system";
      actorId: string;
      activityKind: string;
      diff: Record<string, unknown>;
    }
  | {
      kind: "whatsapp_chat";
      id: string;
      at: string;
      chatId: string;
      accountId: string;
      accountLabel: string;
      jid: string;
      name: string;
      lastText: string;
    };

export interface CrmCompanyDetail extends CrmCompany {
  contacts: CrmContact[];
  cards: CrmLinkedCard[];
}

export interface CrmContactDetail extends CrmContact {
  company: CrmCompany | null;
  cards: CrmLinkedCard[];
  whatsappChats: CrmLinkedWhatsAppChat[];
  timeline: CrmTimelineItem[];
}

export interface CrmWhatsAppContext {
  chat: {
    id: string;
    accountId: string;
    jid: string;
    name: string;
    crmContactId: string | null;
  };
  contact: CrmContact | null;
  company: CrmCompany | null;
  cards: CrmLinkedCard[];
  suggestedContacts: CrmContact[];
}

export interface CreateCrmCompanyInput {
  name: string;
  domain?: string | null;
  segment?: string | null;
  notes?: string;
  values?: Record<string, unknown>;
  ownerUserId?: string | null;
}

export interface UpdateCrmCompanyInput extends Partial<CreateCrmCompanyInput> {
  archived?: boolean;
}

export interface CreateCrmContactInput {
  name: string;
  companyId?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsappJid?: string | null;
  role?: string | null;
  source?: string | null;
  tags?: string[];
  values?: Record<string, unknown>;
  ownerUserId?: string | null;
  dedupe?: CrmDedupeMode;
}

export interface UpdateCrmContactInput extends Omit<Partial<CreateCrmContactInput>, "dedupe"> {
  archived?: boolean;
}
