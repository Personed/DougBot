import type { WhatsAppChatFilter } from "@talos/client";
import { isUuid } from "@talos/client/lib/format";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { CHAT_FILTERS, WhatsAppPage } from "@/pages/WhatsAppPage";

type Search = { account?: string; chat?: string; filter?: WhatsAppChatFilter };
const id = (value: unknown) => (typeof value === "string" && isUuid(value) ? value : undefined);

function WhatsAppRoute() {
  const { account, chat, filter } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <main className="shell__main shell__main--chat">
      <WhatsAppPage
        chatFilter={filter ?? "all"}
        setChatFilter={(next) =>
          void navigate({ search: { account, chat, filter: next === "all" ? undefined : next }, replace: true })
        }
        accountId={account}
        chatId={chat}
        // Picking a number or a conversation is a place of its own: Back returns to the list.
        onPick={(next) =>
          void navigate({
            search: {
              account: next.account,
              chat: next.chat,
              filter: next.account === account || !account ? filter : undefined,
            },
          })
        }
      />
    </main>
  );
}

/** WhatsApp; `?account={id}&chat={id}` opens a number on one of its conversations. */
export const Route = createFileRoute("/org/$orgId/whatsapp")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    account: id(search.account),
    chat: id(search.chat),
    filter: CHAT_FILTERS.find((key) => key === search.filter),
  }),
  component: WhatsAppRoute,
});
