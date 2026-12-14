import { channelsQuery, type DougTemplateMember, keys, routinesQuery, type TeamTemplate, useApi } from "@talos/client";
import { joinNames } from "@talos/client/lib/format";
import { teamFailureText } from "@talos/client/lib/team-plan";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from "react-native";
import { AgentAvatar, Button, Icon, Locked, Text } from "@/ui";
import { CENTER } from "@/ui/auth/AuthScaffold";
import { useColors } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import {
  computerMembers,
  countText,
  DOUG_TEMPLATE,
  hasAgents,
  keptHandles,
  memberTree,
  newMembers,
  rightHandMember,
  roleLine,
  toggled,
} from "./logic";

/*
 * The onboarding's Doug team screen (docs/adr/doug-0030-time-doug.md), the phone's own drawing of the web's team step
 * (docs/adr/doug-0042-onboarding-curto.md): who joins it, every agent checked, the Doug fixed. Plain borders and fills
 * only: no shadows on a repeated row.
 */

/** The members the manager's HQ shows before "+N" opens the rest. */
const HQ_PEEK = 3;

/** The Doug team, made as the person checked it: the agents' list is read again before the step moves on. */
export function useDougTeam(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ handles, locale }: { handles: readonly string[]; locale?: string }) =>
      api.agents.applyTeamTemplate(orgId, DOUG_TEMPLATE, locale, handles),
    onSuccess: async ({ channelId, state }) => {
      void qc.invalidateQueries({ queryKey: keys.messages(orgId, channelId) });
      if (state !== "created") return;
      await Promise.all([
        qc.prefetchQuery({ ...routinesQuery(api, orgId), staleTime: 0 }),
        qc.prefetchQuery({ ...channelsQuery(api, orgId), staleTime: 0 }),
      ]);
      await qc.invalidateQueries({ queryKey: keys.me });
      await qc.invalidateQueries({ queryKey: keys.agents(orgId) });
    },
    // A request that failed after the server made the team (the answer lost on the way back) leaves the workspace
    // changed: the two asks the success reads again are read again here too, so a retry sees the team.
    onError: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.me }),
        qc.invalidateQueries({ queryKey: keys.agents(orgId) }),
      ]);
    },
  });
}

/** A square check: the agent's place in the team. */
function Check({ on, fixed = false }: { on: boolean; fixed?: boolean }) {
  const c = useColors();
  return (
    <View
      style={[
        styles.check,
        on ? { backgroundColor: fixed ? c.line2 : c.green, borderColor: fixed ? c.line2 : c.green } : null,
        !on ? { borderColor: c.lineStrong } : null,
      ]}
    >
      {on ? <Icon name="check" size={14} color={fixed ? c.muted : c.greenInk} /> : null}
    </View>
  );
}

/** One agent of the list: its check, its bot, its name and what it is; the right hand's check is fixed. */
function MemberRow({
  m,
  on,
  small = false,
  onToggle,
}: {
  m: DougTemplateMember;
  on: boolean;
  small?: boolean;
  onToggle: (handle: string) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const line = roleLine(m);
  return (
    <Pressable
      disabled={m.rightHand}
      onPress={() => {
        tapHaptic();
        onToggle(m.handle);
      }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on, disabled: m.rightHand }}
      accessibilityLabel={m.rightHand ? t("mobile.dougOnb.fixedA11y", { name: m.name }) : m.name}
      accessibilityHint={m.rightHand ? undefined : t("mobile.dougOnb.toggleHint", { name: m.name })}
      style={small ? styles.under : [styles.member, { backgroundColor: c.raised, borderColor: c.line2 }]}
    >
      <Check on={on} fixed={m.rightHand} />
      <AgentAvatar
        agent={{ color: "sky", eyes: "round", id: m.handle, name: m.name, handle: m.handle, role: m.role }}
        size={small ? 28 : 40}
        live={false}
      />
      <View style={styles.grow}>
        <Text variant={small ? "small" : "subhead"} style={styles.bold} numberOfLines={1}>
          {m.name}
        </Text>
        {/* Its role only when it says more than its name: a "Copywriter" named after its role said it twice. */}
        {line ? (
          <Text variant="footnote" tone="muted" numberOfLines={small ? 1 : 2}>
            {line}
          </Text>
        ) : null}
        {/* Its own line, as the computer's is, rather than a third "·" on the role's: a chain reads dense. */}
        {m.rightHand && !small ? (
          <View style={styles.tag}>
            <Icon name="lock" size={12} color={c.muted} />
            <Text variant="caption" tone="muted">
              {t("mobile.dougOnb.fixed")}
            </Text>
          </View>
        ) : null}
        {m.needsComputer && on && !small ? (
          <View style={styles.tag}>
            <Icon name="server" size={12} color={c.muted} />
            <Text variant="caption" tone="muted">
              {t("mobile.dougOnb.usesComputer")}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * "Quem entra no seu time?": every agent checked, the Doug fixed, the manager's HQ under it (three shown, "+N" opens
 * the rest) with each one's own check. Agents that work on a computer say so; the computer comes up when one of them
 * needs it, never as a step here (docs/adr/doug-0042-onboarding-curto.md).
 */
export function MembersStep({
  doug,
  unchecked,
  onToggle,
  failed,
  creating,
  onCreate,
}: {
  doug: TeamTemplate & { members: DougTemplateMember[] };
  unchecked: ReadonlySet<string>;
  onToggle: (handle: string) => void;
  failed: string | null;
  creating: boolean;
  onCreate: (handles: string[]) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const { top, under } = memberTree(doug.members);
  const kept = keptHandles(doug.members, unchecked);
  const computers = computerMembers(doug.members, kept);
  const adding = newMembers(doug.members, kept).length;
  const rightHand = rightHandMember(doug.members);
  const count = countText(t, adding, rightHand?.name ?? null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const ready = hasAgents(doug.members, kept);
  // A count that changes and a failure are said aloud on iOS: the line is quiet type, and VoiceOver reads a change
  // here only when told. `accessibilityLiveRegion` is Android's; there has to be an announcement of its own.
  const said = useRef({ count, failed });
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    if (said.current.count !== count) AccessibilityInfo.announceForAccessibility(count);
    said.current.count = count;
  }, [count]);
  useEffect(() => {
    if (!failed) {
      // A failure that comes back with the same words is said again.
      said.current.failed = null;
      return;
    }
    if (Platform.OS !== "ios" || said.current.failed === failed) return;
    AccessibilityInfo.announceForAccessibility(failed);
    said.current.failed = failed;
  }, [failed]);
  return (
    <>
      <Locked when={creating} style={styles.stack}>
        <Text variant="footnote" tone="faint" style={styles.count} accessibilityLiveRegion="polite">
          {count}
        </Text>
        <View style={styles.stack}>
          {top.map((m) => {
            const reports = under.get(m.handle) ?? [];
            const shown = open.has(m.handle) ? reports : reports.slice(0, HQ_PEEK);
            return (
              <View key={m.handle} style={styles.group}>
                <MemberRow m={m} on={m.rightHand || !unchecked.has(m.handle)} onToggle={onToggle} />
                {reports.length > 0 ? (
                  <View style={[styles.reports, { borderLeftColor: c.green }]}>
                    {shown.map((r) => (
                      <MemberRow key={r.handle} m={r} small on={!unchecked.has(r.handle)} onToggle={onToggle} />
                    ))}
                    {reports.length > HQ_PEEK ? (
                      <Pressable
                        onPress={() => setOpen((s) => toggled(s, m.handle))}
                        accessibilityRole="button"
                        // A 32-point line: 8 of slop around it reaches past the 44-point target.
                        hitSlop={8}
                        style={styles.more}
                      >
                        <Text variant="footnote" tone="muted">
                          {open.has(m.handle)
                            ? t("mobile.dougOnb.less")
                            : t("mobile.dougOnb.more", { n: reports.length - HQ_PEEK })}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
        {computers.length > 0 ? (
          <View style={[styles.notice, { borderColor: c.line2, backgroundColor: c.raised }]}>
            <Icon name="server" size={18} color={c.muted} />
            <View style={styles.grow}>
              <Text variant="small" tone="ink2">
                {t("mobile.dougOnb.computerText", {
                  names: joinNames(
                    computers.map((m) => m.name),
                    t,
                  ),
                })}
              </Text>
            </View>
          </View>
        ) : null}
      </Locked>
      {ready ? null : (
        <Text variant="small" tone="muted" style={CENTER}>
          {t("mobile.dougOnb.needOne")}
        </Text>
      )}
      {failed ? (
        <Text variant="small" tone="danger" accessibilityRole="alert" style={CENTER}>
          {failed}
        </Text>
      ) : null}
      <View style={styles.action}>
        <Button
          variant="primary"
          wide
          label={t(failed ? "teamPlan.card.retry" : "mobile.dougOnb.create")}
          loading={creating}
          disabled={!ready}
          onPress={() => onCreate(kept)}
        />
      </View>
    </>
  );
}

/** The reason a Doug team that was made with a step failed, or the request's own. */
export const dougFailure = (
  t: Parameters<typeof teamFailureText>[0],
  out: { state: string; error?: Parameters<typeof teamFailureText>[1] | null },
  locale: string,
) => (out.state !== "created" && out.error ? teamFailureText(t, out.error, locale) : null);

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  stack: { gap: 12 },
  action: { marginTop: 8 },
  check: { width: 22, height: 22, borderRadius: 7, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  count: { textAlign: "right" },
  group: { gap: 8 },
  member: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  // The HQ's agents hang from the manager by a line, in the same column of the list.
  reports: { marginLeft: 22, paddingLeft: 12, borderLeftWidth: 2, gap: 4 },
  under: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 },
  more: { minHeight: 32, justifyContent: "center", paddingLeft: 2 },
  tag: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  notice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
