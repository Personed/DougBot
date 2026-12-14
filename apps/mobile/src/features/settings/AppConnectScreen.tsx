import { useApps } from "@talos/client";
import { APP_CLIENT_GROUPS, APP_CLIENTS, type AppClient, type GuideStep } from "@talos/client/lib/app-clients";
import { newlyConnected } from "@talos/client/lib/apps";
import { settingsFrozen } from "@talos/client/lib/deletion";
import { useLocalSearchParams } from "expo-router";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Text as RNText, StyleSheet, View } from "react-native";
import { openLink } from "@/lib/open-link";
import { useOrg } from "@/providers/org";
import {
  Button,
  fonts,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  ProviderLogo,
  Text,
  textLineOf,
} from "@/ui";
import { router } from "@/ui/navigation";
import { Note, OpenPage, Waiting } from "../ai/parts";
import { useColors } from "../shared/hooks";
import { goBack, Loaded } from "../shared/parts";
import { CommandBlock, Gap, SettingsPage } from "./parts";

/** How long the connect screen polls for the newly connected app, and how often. */
const WATCH_MS = 10 * 60_000;
const POLL_MS = 5_000;

/** Renders `<code>…</code>` spans inside a translated guide line as inline monospace pills. */
function CodeTagText({ text }: { text: string }) {
  const c = useColors();
  const parts = text.split(/(<code>[\s\S]*?<\/code>)/g);
  return parts.map((part, i) => {
    const match = /^<code>([\s\S]*)<\/code>$/.exec(part);
    if (!match) return part;
    return (
      <RNText
        // biome-ignore lint/suspicious/noArrayIndexKey: static split segments of one translated sentence
        key={i}
        style={[styles.inlineCode, { backgroundColor: c.sunken, color: c.ink2 }]}
      >
        {match[1]}
      </RNText>
    );
  });
}

/** Strips `<code>…</code>` tags for plain button labels. */
const plainTagText = (text: string) => text.replace(/<\/?code>/g, "");

/**
 * Configurações › Apps de IA › Conectar um app (ADR 0119): pick an AI client, follow its steps with copyable server
 * URL / commands, poll until it connects, or jump to Create personal token.
 */
export function AppConnectScreen() {
  const { t } = useTranslation();
  const c = useColors();
  const { orgId, org } = useOrg();
  // `?app=` opens that app's steps at once, as a row of Apps de IA's most used apps does.
  const { app } = useLocalSearchParams<{ app?: string }>();
  const opened = useRef(false);
  const [clientId, setClientId] = useState<string | null>(null);
  const [known, setKnown] = useState<ReadonlySet<string>>(() => new Set());
  const [since, setSince] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const [watching, setWatching] = useState(false);

  const list = useApps(orgId, false, watching ? POLL_MS : false);
  const data = list.data;
  const connected = clientId ? newlyConnected(data, known, since) : null;

  useEffect(() => {
    if (!clientId || connected || timedOut) {
      setWatching(false);
      return;
    }
    setWatching(true);
    const timer = setTimeout(() => setTimedOut(true), WATCH_MS);
    return () => clearTimeout(timer);
  }, [clientId, connected, timedOut]);

  const picked = clientId ? (APP_CLIENTS.find((item) => item.id === clientId) ?? null) : null;
  const nameOf = (client: AppClient) => client.name ?? t("apps.dialog.client.other");
  const openToken = () => router.push("/settings/apps-token" as never);

  const selectClient = (id: string) => {
    setKnown(new Set((data?.apps ?? []).map((a) => a.id)));
    setSince(Date.now());
    setTimedOut(false);
    setClientId(id);
  };

  useEffect(() => {
    if (opened.current || !app || !data || !APP_CLIENTS.some((item) => item.id === app)) return;
    opened.current = true;
    selectClient(app);
  });

  if (!data) {
    return (
      <SettingsPage title={t("apps.connect")}>
        {list.isError ? (
          <View style={styles.note}>
            <Note icon="x">{t("common.loadFailed")}</Note>
          </View>
        ) : (
          <ActivityIndicator color={c.muted} style={styles.loading} />
        )}
      </SettingsPage>
    );
  }

  if (!picked) {
    return (
      <SettingsPage title={t("apps.connect")} frozen={settingsFrozen(org, "apps")}>
        <Loaded>
          <GroupedFooter>{t("apps.dialog.pick")}</GroupedFooter>
          {APP_CLIENT_GROUPS.map((group) => {
            const clients = APP_CLIENTS.filter((item) => item.group === group);
            return (
              <Fragment key={group ?? "other"}>
                {group ? <GroupedHeader>{t(`apps.dialog.group.${group}`)}</GroupedHeader> : <Gap />}
                <GroupedList>
                  {clients.map((client) => (
                    <GroupedRow
                      key={client.id}
                      {...(client.mark
                        ? { leading: <ProviderLogo id={client.mark} size="sm" /> }
                        : { icon: "plug" as const })}
                      label={nameOf(client)}
                      sub={client.site ?? t(`apps.dialog.clientText.${client.kind ?? "other"}`)}
                      chevron
                      onPress={() => selectClient(client.id)}
                    />
                  ))}
                </GroupedList>
              </Fragment>
            );
          })}
          <Gap />
          <GroupedList>
            <GroupedRow icon="key" label={t("apps.tokens.create")} chevron onPress={openToken} />
          </GroupedList>
        </Loaded>
      </SettingsPage>
    );
  }

  if (connected) {
    return (
      <SettingsPage
        title={nameOf(picked)}
        subtitle={t("apps.connect")}
        bottom={<Button variant="primary" wide label={t("apps.dialog.done")} onPress={goBack} />}
      >
        <Gap />
        <View style={styles.note}>
          <Note icon="check" live>
            {t("apps.dialog.connected", { name: connected.name })}
          </Note>
        </View>
        <GroupedFooter>{t("apps.dialog.connectedText")}</GroupedFooter>
      </SettingsPage>
    );
  }

  const guide = picked.guide(data.serverUrl);
  const stepText = (step: GuideStep): string =>
    t(`apps.dialog.${step.text}`, { access: t("apps.consent.manage"), ...step.vars });
  const installs = guide.steps.filter((s) => s.install);
  const steps = guide.steps.filter((s) => !s.install);

  return (
    <SettingsPage title={nameOf(picked)} subtitle={t("apps.connect")} frozen={settingsFrozen(org, "apps")}>
      {guide.lead ? <GroupedFooter>{t(`apps.dialog.${guide.lead}`)}</GroupedFooter> : null}
      {installs.map((s) => (
        <View key={s.text} style={styles.install}>
          <Button
            variant="primary"
            wide
            icon="out"
            label={plainTagText(stepText(s))}
            onPress={() => s.install && openLink(s.install)}
          />
        </View>
      ))}
      {steps.map((s, i) => (
        <View key={`${s.text}${s.code ?? ""}`} style={styles.stepBlock}>
          <View style={styles.stepRow}>
            <View style={[styles.badge, { backgroundColor: c.ink }]}>
              <Text variant="caption" style={[styles.badgeText, { color: c.bg }]}>
                {i + 1}
              </Text>
            </View>
            <Text variant="callout" tone="ink" style={styles.grow}>
              <CodeTagText text={stepText(s)} />
            </Text>
          </View>
          {s.open ? (
            <View style={styles.stepAction}>
              <OpenPage href={s.open} label={t("apps.dialog.open", { app: picked.name ?? "" })} />
            </View>
          ) : null}
          {s.address ? (
            <View style={styles.stepCode}>
              <CommandBlock command={data.serverUrl} copiedTitle={t("apps.serverCopied")} />
            </View>
          ) : null}
          {s.code ? (
            <View style={styles.stepCode}>
              <CommandBlock command={s.code} />
            </View>
          ) : null}
          {s.token ? (
            <View style={styles.stepAction}>
              <Button
                size="sm"
                variant="secondary"
                icon="key"
                label={t("apps.dialog.other.toTokens")}
                onPress={openToken}
              />
            </View>
          ) : null}
        </View>
      ))}
      {guide.notes.map((n) => (
        <View key={n.text} style={styles.note}>
          <Note icon={n.icon}>
            <CodeTagText text={t(`apps.dialog.${n.text}`)} />
          </Note>
        </View>
      ))}
      {timedOut ? (
        <View style={styles.timeout}>
          <Note icon="clock" live>
            {t("apps.dialog.timeout")}
          </Note>
          <View style={styles.stepAction}>
            <Button
              size="sm"
              variant="secondary"
              icon="repeat"
              label={t("apps.dialog.check")}
              loading={list.isFetching}
              onPress={() => {
                setTimedOut(false);
                void list.refetch();
              }}
            />
          </View>
        </View>
      ) : (
        <View style={styles.note}>
          <Waiting label={t("apps.dialog.waiting")} />
        </View>
      )}
      <Gap />
      <GroupedList>
        <GroupedRow
          icon="left"
          label={t("apps.dialog.back")}
          onPress={() => {
            setClientId(null);
            setTimedOut(false);
          }}
        />
      </GroupedList>
    </SettingsPage>
  );
}

const BADGE = 22;

const styles = StyleSheet.create({
  loading: { marginTop: 32 },
  note: { paddingHorizontal: 4, paddingTop: 12 },
  install: { paddingTop: 14 },
  stepBlock: { paddingTop: 14 },
  stepRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 4 },
  badge: {
    width: BADGE,
    height: BADGE,
    borderRadius: BADGE / 2,
    alignItems: "center",
    justifyContent: "center",
    marginTop: textLineOf("callout", 1).middle - BADGE / 2,
  },
  badgeText: { fontWeight: "700", lineHeight: 14 },
  grow: { flex: 1, minWidth: 0 },
  stepAction: { paddingLeft: 4 + BADGE + 10, paddingTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stepCode: { paddingTop: 8 },
  timeout: { paddingTop: 14, gap: 4 },
  inlineCode: { fontFamily: fonts.mono },
});
