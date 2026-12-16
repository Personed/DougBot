import {
  type Approval,
  type ApprovalEmail,
  useCancelApproval,
  useCatalog,
  useCustomServers,
  useDecideApproval,
} from "@talos/client";
import { aheadPhase } from "@talos/client/lib/approval-kind";
import { approvalOriginShort, approvalOriginWords } from "@talos/client/lib/approval-origin";
import {
  type ApprovalChangeKind,
  type ApprovalWarning,
  approvalPlace,
  approvalWarning,
  whereOnCard,
} from "@talos/client/lib/approval-review";
import {
  alwaysRoutineName,
  approvalDoing,
  approvalLetter,
  approvalLetterTo,
  approvalTitle,
} from "@talos/client/lib/approval-words";
import { fromServer, itemName } from "@talos/client/lib/connected";
import { nextLabel } from "@talos/client/lib/format";
import { connectorName } from "@talos/client/lib/scopes";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Platform, Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { Button, Chip, haptics, type IconName, LineIcon, Text, useTheme, useToast } from "@/ui";
import { useInfoHint } from "@/ui/InfoHint";
import { useOpenMotion } from "@/ui/motion/light";
import { router } from "@/ui/navigation";
import { calmCardSurface } from "../chat/bubble-glass";
import { parseInline } from "../chat/logic";
import { Spans } from "../chat/MessageSpans";
import { MessageText } from "../chat/MessageText";
import { ConnectorIcon, IconTile } from "../connectors/ConnectorIcon";
import { hasOwnMark } from "../connectors/logic";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useOrgId } from "../shared/hooks";
import { genderOf } from "../shared/logic";
import { successHaptic } from "../shared/parts";
import {
  actsOnTitle,
  approvalRisk,
  approvalSaid,
  approvalTable,
  approvalTraits,
  approveAlwaysHint,
  approveAlwaysLabel,
  approveAlwaysOffered,
  approveAlwaysToast,
  outgoingAct,
} from "./logic";

/**
 * The exact request, in reading order: the action in words, the action itself (an email as it will be,
 * else the details table: Por onde, then the values it runs with), what the agent said, what it affects,
 * and its one warning. Nothing counts down on an approval (ADR 0273). The chat's card and the request's
 * screen draw the same pieces.
 */

const TRAIT_ICON = {
  production: "globe",
  irreversible: "x",
  reversible: "undo",
  external: "send",
  unsent: "archive",
  deletable: "undo",
} as const;

/**
 * A trait's words. What leaves a personal workspace (ADR 0159) leaves its person's workspace, not a company: the one
 * trait with a personal sibling.
 */
export const traitKey = (trait: keyof typeof TRAIT_ICON, personal: boolean) =>
  trait === "external" && personal ? "mobile.approval.trait.externalPersonal" : `mobile.approval.trait.${trait}`;

/**
 * The action in words, as the web says it: an email's ("Salvar um rascunho de resposta para…"), a tool run by
 * name ("Ver stack trace do evento", never "Sentry: Execute sentry tool"), the app's own tools, else the server's.
 */
export function approvalTitleText(
  t: TFunction,
  a: Pick<Approval, "tool" | "title" | "params" | "email"> & Partial<Pick<Approval, "connector" | "scope" | "why">>,
) {
  return approvalTitle(t, a);
}

/** "rotina «X»" / "sem ninguém acompanhando", for the card's top line; null when a person was there. */
export function useOriginShort(a: Pick<Approval, "origin">) {
  const { t } = useTranslation();
  const origin = approvalOriginShort(a);
  if (!origin) return null;
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  return tt(origin.key, origin.values);
}

/**
 * The action as a card's title, in words and in the person's language: an email's and the app's own titles as
 * `approvalTitle` says them; a connector's tool by what it does ("Gerar imagem", never the server's
 * "mcp.higgsfield.ai: Generate image", which the details keep).
 */
export function approvalHeadline(t: TFunction, a: Approval, locale: string) {
  // What it acts on, in the agent's own words, when the act itself is one word the button says ('Post "Cacau e
  // canela"' over "Pode postar", the mockups' card): never a server's raw title ("App: TOOL_NAME").
  if (!a.email && actsOnTitle(a)) return a.title.trim();
  if (a.email || !a.connector) return approvalTitle(t, a);
  const doing = approvalDoing(t, a, locale);
  return doing.charAt(0).toLocaleUpperCase(locale) + doing.slice(1);
}

/** An approval's one button: "Pode postar" or "Pode enviar" for what goes out, Aprovar for the rest. */
export function approveLabel(t: TFunction, a: Pick<Approval, "tool" | "scope">): string {
  const goes = outgoingAct(a);
  return goes ? t(`mobile.vidro.chat.approveAs.${goes}`) : t("mobile.approval.approve");
}

/**
 * The app a request goes through: the connector (a server connected by address goes by its preset's mark and its
 * own name), a mailbox for an email, our own tools otherwise. Its name heads the request's source line. `logo`: a
 * connector with a mark of its own (`hasOwnMark`), which a line of words may carry in place of its name.
 */
export function useApprovalSource(a: Approval) {
  return useApprovalSources([a])(a);
}

/**
 * Each request's app as `useApprovalSource` says it, for a list read at once (a digest's rows): the servers connected
 * by address are asked for only when one of the requests goes through one.
 */
export function useApprovalSources(list: readonly Pick<Approval, "connector">[]) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const catalog = useCatalog();
  const servers = useCustomServers(
    orgId,
    list.some((a) => a.connector?.startsWith("custom:")),
  );
  const defs = catalog.data?.connectors ?? [];
  return (a: Approval) => {
    if (a.email) return { kind: "mail" as const, name: a.email.mailbox, def: null, image: undefined, logo: false };
    if (!a.connector)
      return { kind: "builtin" as const, name: t("approvals.panel.builtIn"), def: null, image: undefined, logo: false };
    const customId = a.connector.startsWith("custom:") ? a.connector.slice("custom:".length) : null;
    const server = customId ? servers.data?.find((s) => s.id === customId) : undefined;
    const custom = server ? fromServer(server, defs) : null;
    const def = custom ? custom.def : (defs.find((d) => d.id === a.connector) ?? null);
    const name = custom
      ? itemName(t, custom)
      : customId
        ? t("approvals.panel.orgConnector")
        : def
          ? connectorName(t, def)
          : a.connector;
    return { kind: "connector" as const, name, def, image: custom?.image, logo: hasOwnMark(def, custom?.image) };
  };
}

/**
 * Approving a request where it shows (the conversation's card, Atividade's): a success haptic unless it was held to
 * approve (a high-risk one already buzzed), then a toast saying what follows (or that it failed); `onApproved` lets
 * the card's place know it is settled.
 */
export function useApproveNow(a: Approval, onApproved?: () => void) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const decide = useDecideApproval(orgId);
  const name = dir.agentById.get(a.agentId)?.name ?? "";
  const g = genderOf(name);
  const high = approvalRisk(a) === "high";
  const approve = (always = false) =>
    decide.mutate(
      { id: a.id, decision: "approve", always },
      {
        onSuccess: () => {
          if (!high) successHaptic();
          onApproved?.();
          toast({
            ...(always
              ? approveAlwaysToast(t, name, alwaysRoutineName(t, a))
              : {
                  title: t("mobile.approval.approved"),
                  subtitle: a.runAt
                    ? t("mobile.approval.approvedAhead", { when: nextLabel(i18n.language, a.runAt) })
                    : t(`mobile.approval.approvedSub${g}`, { name }),
                }),
            agentId: a.agentId,
          });
        },
        onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      },
    );
  return { approve, pending: decide.isPending, high };
}

/**
 * "Recusar" from a card or the request's sheet: the system's alert asks once, with the reason as an optional
 * field and Recusar in red; Cancelar leaves everything as it was (no mode of the sheet). Where the platform's
 * alerts take no text (Android), the request's sheet opens on its refusing step instead. A firm tap when it goes
 * through, then the toast saying the agent learns from it; `onRefused` lets the card's place know it is settled.
 */
export function useRefuseApproval(a: Approval, onRefused?: () => void) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const decide = useDecideApproval(orgId);
  const name = dir.agentById.get(a.agentId)?.name ?? "";
  const g = genderOf(name);
  const send = (reason: string) =>
    decide.mutate(
      { id: a.id, decision: "refuse", ...(reason.trim() ? { reason: reason.trim() } : {}) },
      {
        onSuccess: () => {
          haptics.medium();
          onRefused?.();
          toast({
            title: t("mobile.approval.refused"),
            subtitle: t(`mobile.approval.refusedSub${g}`, { name }),
            agentId: a.agentId,
          });
        },
        onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      },
    );
  const refuse = () => {
    if (Platform.OS !== "ios") {
      router.push(`/approval/${a.id}?mode=refuse`);
      return;
    }
    Alert.prompt(
      t("mobile.approval.refuseAsk"),
      t(`mobile.approval.refuseWhy${g}`, { name }),
      [
        { text: t("mobile.common.cancel"), style: "cancel" },
        { text: t("mobile.approval.refuse"), style: "destructive", onPress: (reason) => send(reason ?? "") },
      ],
      "plain-text",
    );
  };
  return { refuse, pending: decide.isPending };
}

/**
 * The name of the app a request goes through, for its "Por onde" row: the catalog's ("GitHub"), a server connected
 * by address by its own name, the raw id until they load.
 */
export function useConnectorNamer(a: Pick<Approval, "connector">): (id: string) => string {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const catalog = useCatalog();
  const customId = a.connector?.startsWith("custom:") ? a.connector.slice("custom:".length) : null;
  const servers = useCustomServers(orgId, customId !== null);
  return (id) => {
    if (customId) {
      const server = servers.data?.find((s) => s.id === customId);
      return server
        ? itemName(t, fromServer(server, catalog.data?.connectors ?? []))
        : t("approvals.panel.orgConnector");
    }
    const def = catalog.data?.connectors.find((d) => d.id === id);
    return def ? connectorName(t, def) : id;
  };
}

/**
 * The app a request goes through, as a mark on a tile (`useApprovalSource`); its name is read aloud. `bare`: the mark
 * alone, as a request card's name line draws it.
 */
export function ApprovalMark({
  approval: a,
  size = 20,
  bare = false,
}: {
  approval: Approval;
  size?: number;
  bare?: boolean;
}) {
  const source = useApprovalSource(a);
  return (
    <View accessible accessibilityLabel={source.name}>
      {source.kind === "mail" ? (
        <IconTile name="mail" size={size} bare={bare} />
      ) : source.kind === "builtin" ? (
        <IconTile name="shield" size={size} bare={bare} />
      ) : (
        <ConnectorIcon def={source.def} image={source.image} label={source.name} size={size} bare={bare} />
      )}
    </View>
  );
}

/**
 * Where a request acts and through what (ADR 0273). On its card (`card`), under `title`: only a connector's, only what
 * the title doesn't already say, the service once (its mark when it has one, else its name: `whereOnCard`); the card
 * of one request and each request on a card of several read it here, never from the values it runs with. On its screen
 * (`target`), beside the service's mark: the place alone, else the service's name; an email, the mailbox it goes from.
 */
export function useApprovalWhere(a: Approval, title = ""): { card: string | null; marked: boolean; target: string } {
  const { t } = useTranslation();
  const source = useApprovalSource(a);
  if (a.email) {
    const from = t("mobile.approval.fromMailbox", { from: a.email.from || a.email.mailbox });
    return { card: null, marked: false, target: from };
  }
  const place = approvalPlace(a);
  return { ...whereOnCard(place, title, source), target: place ?? source.name };
}

/** Each warning's mark: a revert's undo, what leaves the arrow out, the rest a flag. */
const WARNING_ICON: Record<ApprovalWarning, IconName> = {
  production: "flag",
  leaves: "out",
  noUndo: "flag",
  revert: "undo",
  unsent: "archive",
};

/**
 * A request's one warning (`approvalWarning`, ADR 0273): its mark and its words — red (`danger`) only when it goes to
 * real production, amber (`warn`) for what leaves or can't be undone, quiet otherwise; nothing when it has none. What
 * leaves a personal workspace (ADR 0159) goes to someone else, not out of a company. `large`: on the request's screen,
 * a step up from the card's.
 */
export function ApprovalWarningLine({ approval: a, large = false }: { approval: Approval; large?: boolean }) {
  const { t } = useTranslation();
  const c = useColors();
  const personal = isPersonal(useOrg().org);
  const found = approvalWarning(a);
  if (!found) return null;
  const key = found.warning === "leaves" && personal ? "leavesPersonal" : found.warning;
  const color = found.tone === "danger" ? c.danger : found.tone === "warn" ? c.amberInk : c.muted;
  const variant = large ? "subhead" : "footnote";
  return (
    // Its mark on the words' first line, also when they wrap.
    <View style={styles.warning}>
      <LineIcon variant={variant} name={WARNING_ICON[found.warning]} size={large ? 16 : 15} color={color} />
      <Text variant={variant} style={[styles.grow, { color }]}>
        {t(`approval.warning.${key}`)}
      </Text>
    </View>
  );
}

/**
 * The text a request will write, on its card (`approvalChange`): what it is in a small label ("New description"), then
 * the text as the app draws a message (headings, lists), at the card's smaller size. The card cuts it with its fade.
 */
export function ApprovalChangePreview({ change }: { change: { kind: ApprovalChangeKind; text: string } }) {
  const { t } = useTranslation();
  return (
    <View style={styles.change}>
      <Text variant="caption" tone="faint" style={styles.medium}>
        {t(`approval.change.${change.kind}`)}
      </Text>
      <MessageText body={change.text} small selectable={false} />
    </View>
  );
}

/**
 * What an approval will do, drawn on its card (its preview): an email as it goes, its subject in bold, to whom under
 * it, then its text. Only an email: an action's values stay on its line (their names are the tool's own, often
 * English), the whole call under "Ver detalhes". `hasApprovalPreview` says whether there is one.
 */
export function ApprovalPreview({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const surface = calmCardSurface(scheme);
  const letter = approvalLetter(a);
  if (letter) return <ApprovalLetter letter={letter} />;
  if (!a.email) return null;
  const sender = a.email.from || a.email.mailbox;
  return (
    <View style={styles.previewMail}>
      <Text variant="subhead" tone="ink" style={styles.medium} numberOfLines={2}>
        {a.email.subject || t("approval.email.noSubject")}
      </Text>
      {sender || a.email.to.length > 0 ? (
        <View style={styles.previewPills}>
          {sender ? (
            <View style={[styles.emailChip, { backgroundColor: surface.chipBg, borderColor: surface.chipBorder }]}>
              <Text variant="caption" tone="faint">
                {t("approval.email.from")}{" "}
              </Text>
              <Text variant="caption" tone="ink" numberOfLines={1}>
                {sender}
              </Text>
            </View>
          ) : null}
          {a.email.to.length > 0 ? (
            <View style={[styles.emailChip, { backgroundColor: surface.chipBg, borderColor: surface.chipBorder }]}>
              <Text variant="caption" tone="faint">
                {t("approval.email.to")}{" "}
              </Text>
              <Text variant="caption" tone="ink" numberOfLines={1}>
                {a.email.to.join(", ")}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {a.email.body ? (
        <View style={[styles.previewDivider, { borderTopColor: c.line }]}>
          <MessageText body={a.email.body} small selectable={false} />
        </View>
      ) : null}
    </View>
  );
}

export const hasApprovalPreview = (a: Approval) => Boolean(a.email || approvalLetter(a));

/**
 * A connector's message (`approvalLetter`): its subject, to whom, the first three lines of its text; the whole call
 * under "Ver detalhes".
 */
export function ApprovalLetter({ letter }: { letter: NonNullable<ReturnType<typeof approvalLetter>> }) {
  const { t } = useTranslation();
  const to = approvalLetterTo(t, letter);
  return (
    <View style={styles.previewMail}>
      {letter.subject ? (
        <Text variant="subhead" tone="ink" style={styles.medium}>
          {letter.subject}
        </Text>
      ) : null}
      {to ? (
        <Text variant="footnote" tone="muted">
          {to}
        </Text>
      ) : null}
      <Text variant="small" tone="ink2" style={[styles.said, styles.previewBody]} numberOfLines={3}>
        {letter.body}
      </Text>
    </View>
  );
}

/**
 * The email an approval writes, as it will be: its subject in bold, then De (the mailbox and its provider), Para,
 * Cc, Cco, each label above its value (never beside it), the text folded to four lines until "Ver mais" opens it in
 * place (unless `full`), and the message it answers. `flat`: drawn on a request card, no frame of its own (never a
 * box in a card).
 */
export function ApprovalEmailLetter({
  email,
  full,
  flat = false,
}: {
  email: ApprovalEmail;
  full?: boolean;
  flat?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const surface = calmCardSurface(scheme);
  const reveal = useOpenMotion().slide;
  const [open, setOpen] = useState(false);
  const long = email.body.length > 180 || email.body.split("\n").length > 4;
  const rows: { label: string; value: string; note?: string }[] = [
    { label: t("approval.email.from"), value: email.from || email.mailbox, note: email.provider ?? undefined },
    ...(email.to.length > 0 ? [{ label: t("approval.email.to"), value: email.to.join(", ") }] : []),
    ...(email.cc.length > 0 ? [{ label: t("approval.email.cc"), value: email.cc.join(", ") }] : []),
    ...(email.bcc.length > 0 ? [{ label: t("approval.email.bcc"), value: email.bcc.join(", ") }] : []),
    ...(email.attachments?.length
      ? [{ label: t("approval.email.attachments"), value: email.attachments.join(", ") }]
      : []),
  ];
  const answers = email.original
    ? t(
        email.verb === "forward"
          ? email.original.from
            ? "mobile.approval.forwardsFrom"
            : "mobile.approval.forwards"
          : email.original.from
            ? "mobile.approval.answersFrom"
            : "mobile.approval.answers",
        { subject: email.original.subject, from: email.original.from ?? "" },
      )
    : null;
  return (
    <View style={flat ? styles.letterFlat : [styles.letter, { borderColor: c.line2 }]}>
      <View style={[flat ? styles.letterHeadFlat : styles.letterHead, { borderBottomColor: c.line2 }]}>
        <Text variant="subhead" tone="ink" style={styles.medium}>
          {email.subject || t("approval.email.noSubject")}
        </Text>
        {rows.map((r) => (
          <View key={r.label} style={styles.letterRow}>
            <Text variant="footnote" tone="muted" style={styles.letterKey}>
              {r.label}
            </Text>
            <View style={[styles.emailChip, { backgroundColor: surface.chipBg, borderColor: surface.chipBorder }]}>
              <Text variant="caption" tone="ink" numberOfLines={1}>
                {r.value}
              </Text>
            </View>
            {r.note ? (
              <Text variant="footnote" tone="muted">
                {r.note}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
      {email.body ? (
        <View style={flat ? styles.letterBodyFlat : styles.letterBody}>
          <Animated.View layout={open ? reveal : undefined} style={styles.clip}>
            {full || open ? (
              <MessageText body={email.body} small selectable={false} />
            ) : (
              <Text variant="small" tone="ink2" style={styles.said} numberOfLines={4}>
                {email.body}
              </Text>
            )}
          </Animated.View>
          {!full && long && !open ? (
            // An 18-point line: 13 of slop around it gives the 44-point target.
            <Pressable
              accessibilityRole="button"
              hitSlop={13}
              onPress={() => setOpen(true)}
              style={({ pressed }) => (pressed ? styles.pressed : null)}
            >
              <Text variant="footnote" tone="ink2" style={[styles.medium, styles.underline]}>
                {t("channel.long.more")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {answers ? (
        <View
          style={[
            flat ? styles.answersFlat : styles.answers,
            { borderTopColor: c.line2 },
            !flat && { backgroundColor: c.sunken },
          ]}
        >
          <Text variant="footnote" tone="muted" style={styles.grow}>
            {answers}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** What the agent said before asking, after the action: its face, "Lisa:" and its words. */
export function ApprovalSaid({
  approval: a,
  name,
}: {
  approval: Pick<Approval, "agentId" | "why" | "trail">;
  name: string;
}) {
  const { t } = useTranslation();
  const said = approvalSaid(a);
  if (!said) return null;
  return (
    <View style={styles.saidRow}>
      <AgentFace agentId={a.agentId} size={20} />
      <Text variant="small" tone="ink2" style={[styles.grow, styles.said]}>
        <Text variant="small" tone="ink" style={styles.medium}>
          {name}:{" "}
        </Text>
        {t("mobile.approval.saidText", { text: said })}
      </Text>
    </View>
  );
}

/** "Para todos, em produção", "Dá para desfazer": only what the request itself says. */
export function ApprovalTraits({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const personal = isPersonal(useOrg().org);
  const traits = approvalTraits(a);
  if (traits.length === 0) return null;
  return (
    <View style={styles.chips}>
      {traits.map((tr) => (
        <Chip key={tr} icon={TRAIT_ICON[tr]} label={t(traitKey(tr, personal))} />
      ))}
    </View>
  );
}

/**
 * Por onde, then the exact values (at most `max` rows; `long`: whole, every one), on a sunken plate.
 * `stacked`: each label above its value and no plate, for a request card where a label column squeezes the values.
 */
export function ApprovalDetails({
  approval: a,
  max = 3,
  long = false,
  stacked = false,
}: {
  approval: Approval;
  max?: number;
  long?: boolean;
  stacked?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const nameOf = useConnectorNamer(a);
  const rows = approvalTable(a, max, nameOf, long, t);
  if (rows.length === 0) return null;
  return (
    // Stacked it opens inside a request card: flat on it, divided by hairlines (never a plate in a card).
    <View style={stacked ? undefined : [styles.facts, { backgroundColor: c.sunken }]}>
      {rows.map((r, i) => (
        <View
          key={r.label ?? "via"}
          style={[
            stacked ? styles.factStacked : styles.fact,
            i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line2 },
          ]}
        >
          <Text
            variant={stacked ? "footnote" : "small"}
            tone="muted"
            style={stacked ? undefined : styles.factKey}
            numberOfLines={1}
          >
            {r.label ?? t("mobile.approval.via")}
          </Text>
          <Text
            variant="small"
            tone="ink"
            style={stacked ? styles.wrapAnywhere : styles.grow}
            numberOfLines={long ? undefined : stacked ? 4 : 2}
          >
            <Spans inline={parseInline(r.value)} />
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * Why it asks, read before the action (ADR 0053 §8): "Pedido pela rotina «X» enquanto ninguém
 * acompanhava" when nobody was watching, then "Theo disse: “…”" (its reason, else its last words).
 * The request itself, or its notification (only its origin and why).
 */
export function ApprovalWhy({
  approval: a,
  name,
}: {
  approval: Pick<Approval, "origin" | "why" | "trail">;
  name: string;
}) {
  const { t } = useTranslation();
  const said = approvalSaid(a);
  const origin = approvalOriginWords(a);
  if (!said && !origin) return null;
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  return (
    <View style={styles.why}>
      {/* No icon before it: these words wrap, and an icon would set them in from the title and the quote. */}
      {origin ? (
        <Text variant="footnote" tone="muted">
          {tt(origin.key, origin.values)}
        </Text>
      ) : null}
      {said ? (
        <Text variant="small" tone="ink2" style={styles.said}>
          {t("mobile.approval.why", { name, text: said })}
        </Text>
      ) : null}
    </View>
  );
}

/** A request for an action prepared ahead: that approving covers a later run, and when, as on the web. */
export function ApprovalAheadLine({
  approval: a,
}: {
  approval: Pick<Approval, "runAt" | "status" | "executedAt" | "decidedAt">;
}) {
  const { t, i18n } = useTranslation();
  if (aheadPhase(a) !== "asking" || !a.runAt) return null;
  // No icon before it: the sentence wraps, and an icon would set it in from the words around it.
  return (
    <Text variant="small" tone="ink" style={styles.medium}>
      {t("approval.ahead.line", { when: nextLabel(i18n.language, a.runAt) })}
    </Text>
  );
}

/** Withdraws an action approved ahead before its time (its routine's run won't do it), and says so. */
export function useCancelAhead() {
  const { t } = useTranslation();
  const toast = useToast();
  const cancel = useCancelApproval(useOrgId());
  return {
    pending: cancel.isPending,
    cancel: (id: string, onDone?: () => void) =>
      cancel.mutate(id, {
        onSuccess: () => {
          toast({ title: t("approval.ahead.canceled") });
          onDone?.();
        },
        onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      }),
  };
}

/** "Aprovar sempre" in a request card's row of buttons, the same size as the others (its ⓘ: `ApproveAlwaysInfo`). */
export function ApproveAlwaysButton({
  approval: a,
  disabled,
  onPress,
}: {
  approval: Approval;
  disabled: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  if (!approveAlwaysOffered(a)) return null;
  return (
    <Button variant="secondary" size="card" label={approveAlwaysLabel(t, a)} disabled={disabled} onPress={onPress} />
  );
}

/**
 * What "Aprovar sempre" covers and where to undo it, behind an ⓘ (a touch screen has no tooltip): `children` puts the
 * ⓘ after the button, in the row that holds only buttons, and its words under the row (null while closed, so the row
 * keeps no room for them). Both null where the request doesn't offer it.
 */
export function ApproveAlwaysInfo({
  approval: a,
  name,
  children,
}: {
  approval: Approval | undefined;
  name: string;
  children: (info: { button: ReactNode; text: ReactNode }) => ReactNode;
}) {
  const { t } = useTranslation();
  const offered = a ? approveAlwaysOffered(a) : false;
  const info = useInfoHint({
    name: t("common.about", { label: a ? approveAlwaysLabel(t, a) : "" }),
    text: a && offered ? approveAlwaysHint(t, a, name || t("channel.unknownAgent")) : "",
  });
  return (
    <>
      {children(offered ? { button: info.button, text: info.open ? info.text : null } : { button: null, text: null })}
    </>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  facts: { borderRadius: 14, paddingHorizontal: 12, paddingVertical: 4 },
  // With the box's 4, the first and last fact sit 10 from its edge, as the letter's head and body do.
  fact: { flexDirection: "row", gap: 10, paddingVertical: 6 },
  factStacked: { gap: 2, paddingVertical: 6 },
  wrapAnywhere: { flexShrink: 1 },
  factKey: { width: 92 },
  grow: { flex: 1, minWidth: 0 },
  said: { lineHeight: 20 },
  clip: { overflow: "hidden" },
  why: { gap: 4 },
  letter: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, borderBottomLeftRadius: 6, overflow: "hidden" },
  letterHead: { gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  letterBody: { gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
  // On a request card: no frame, the head and the text divided by a hairline.
  letterFlat: { gap: 0 },
  letterHeadFlat: { gap: 8, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  letterBodyFlat: { gap: 6, paddingTop: 10 },
  answersFlat: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  previewMail: { gap: 8 },
  previewPills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  previewDivider: { paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  previewBody: { marginTop: 6 },
  letterRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  letterKey: { minWidth: 42 },
  emailChip: {
    flexDirection: "row",
    alignItems: "center",
    maxWidth: "100%",
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  // The values side by side as they fit, each label above its value.
  answers: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  medium: { fontWeight: "600" },
  underline: { textDecorationLine: "underline" },
  pressed: { opacity: 0.6 },
  saidRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  // A warning: its mark on the words' first line, the words wrapping beside it.
  warning: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  change: { gap: 4 },
});
