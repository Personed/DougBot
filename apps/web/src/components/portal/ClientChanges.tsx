import type { PortalPipelineEntry } from "@talos/client";
import { useApi, useChannelMembers, useChannels, usePortalOverview, usePortalPipeline } from "@talos/client";
import {
  changeHandOff,
  changeRequestQuote,
  clientChangeRequests,
  clientRoomOf,
  matchesQuery,
} from "@talos/client/lib/decisions";
import { errorText } from "@talos/client/lib/errors";
import { relativeTime } from "@talos/client/lib/format";
import { PORTAL_CARD_ID, portalClientColors, portalClientLogos, portalClientName } from "@talos/client/lib/portal";
import { shownName } from "@talos/client/lib/shown-name";
import { Button } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { useOrg } from "../org-context";
import { useHiddenTools, usePortalOn } from "../SidebarSetup";
import { ClientMark } from "./client-color";
import { type PortalWho, usePortalPeople } from "./members";
// The client's mark is drawn by the portal's styles; the rows by Decisões' own.
import "@/pages/portal.css";
import "@/pages/decisions.css";

/**
 * Decisões' "Pedidos de alteração dos clientes" (docs/adr/doug-0055-redesign-vidro.md §9): one row per piece of work a
 * client sent back with words, read from the portal's pipeline (no store of its own). The row says what they asked,
 * on which client and piece and when. Its lime "Passar p/ <agent>" (the mock's) hands it to the agent that made the
 * piece (`changeHandOff`: the first agent on the card, else the first other person on it, else the client's group's
 * first agent), as a message in their conversation with the client's words quoted; "Abrir", beside it in glass, and a
 * click on the rest open the card on its board. Nothing here where the workspace has no portal, nobody asked, or
 * `query` finds none.
 */
export function ClientChanges({ query = "" }: { query?: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const portal = usePortalOn();
  const hidden = useHiddenTools();
  const on = portal && !hidden.includes("portal");
  const overview = usePortalOverview(org.id, on).data?.clients;
  const pipeline = usePortalPipeline(org.id, on);
  const people = usePortalPeople();
  const channels = useChannels(org.id).data;
  const kindOf = (id: string) => people.who(id)?.type ?? null;
  const logos = portalClientLogos(overview);
  const colors = portalClientColors(overview);
  const typeWord = (e: PortalPipelineEntry) => t(`portal.typesLower.${e.type}`);
  const requests = clientChangeRequests(pipeline.data?.entries).filter((e) =>
    matchesQuery(query, [e.note, e.title, portalClientName(e.client), typeWord(e)]),
  );
  if (!on || requests.length === 0) return null;
  return (
    <section className="dc-section" aria-labelledby="dc-changes">
      <h2 className="vd-label dc-section__label" id="dc-changes">
        {t("places.portal")} · {t("decisionsPage.changes.title")}
        <span aria-hidden="true"> · {requests.length}</span>
      </h2>
      <ul className="dc-grid">
        {requests.map((e) => {
          const handOff = changeHandOff(e.members, kindOf, me.user.id);
          const room = handOff
            ? null
            : clientRoomOf(channels, { client: e.client, name: overview?.find((c) => c.client === e.client)?.name });
          return (
            <ChangeRow
              key={`${e.client}/${e.id}`}
              entry={e}
              logo={logos.get(e.client)}
              color={colors.get(e.client)}
              meta={[
                portalClientName(e.client),
                typeWord(e),
                e.noteAt ? relativeTime(t, i18n.language, e.noteAt) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              to={handOff ? people.who(handOff) : null}
              room={room?.id ?? null}
            />
          );
        })}
      </ul>
    </section>
  );
}

function ChangeRow({
  entry,
  logo,
  color,
  meta,
  to: on,
  room,
}: {
  entry: PortalPipelineEntry;
  logo: string | undefined;
  color: Parameters<typeof ClientMark>[0]["color"];
  meta: string;
  /** Who made the piece, or the first other person on it. */
  to: PortalWho | null;
  /** Nobody on it: the client's group, whose first agent takes it. */
  room: string | null;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const people = usePortalPeople();
  const roomMembers = useChannelMembers(org.id, room ?? "", !on && room !== null).data;
  const roomAgent = roomMembers?.find((m) => m.type === "agent");
  const to = on ?? (roomAgent ? people.who(roomAgent.id) : null);
  const api = useApi();
  const toast = useToast();
  const navigate = useNavigate();
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const name = to ? shownName(to.name) : "";
  const note = entry.note?.trim() ?? "";
  const search = { client: entry.client, ...(PORTAL_CARD_ID.test(entry.id) ? { card: entry.id } : {}) };
  const pass = async () => {
    if (!to || state !== "idle") return;
    setState("sending");
    try {
      const body = t("decisionsPage.changes.message", {
        client: portalClientName(entry.client),
        title: entry.title,
        quote: changeRequestQuote(note),
      });
      const { channelId } = await api.dms.open(org.id, to.type === "agent" ? { agentId: to.id } : { userId: to.id });
      await api.chat.post(org.id, channelId, { body });
      setState("sent");
      toast.show(t("decisionsPage.changes.passed", { name }), "success", {
        label: t("decisionsPage.changes.openConversation"),
        run: () =>
          void (to.type === "agent"
            ? navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: to.id } })
            : navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: to.id } })),
      });
    } catch (error) {
      setState("idle");
      toast.show(errorText(t, error), "error");
    }
  };
  return (
    <li className="dc-row vd-card">
      <Link
        to="/org/$orgId/portal"
        params={{ orgId: org.id }}
        search={search}
        className="dc-row__main"
        title={t("decisionsPage.changes.openTip")}
      >
        <span className="dc-row__mark">
          <ClientMark client={entry.client} logo={logo} color={color} size={32} />
        </span>
        <span className="dc-row__text">
          <b className="dc-row__title">{t("decisionsPage.changes.quote", { note })}</b>
          <small className="dc-row__meta">{meta}</small>
        </span>
      </Link>
      <span className="dc-row__acts">
        {to && (
          // The row itself opens the piece in the portal: one button, quiet as the mock's (the lime is for Aprovar).
          <Button
            size="sm"
            className="dc-row__act"
            loading={state === "sending"}
            disabled={state === "sent"}
            icon={state === "sent" ? "check" : undefined}
            onClick={() => void pass()}
          >
            {state === "sent" ? t("decisionsPage.changes.sent", { name }) : t("decisionsPage.changes.pass", { name })}
          </Button>
        )}
      </span>
    </li>
  );
}
