import { type PortalItem, useSchedulePortalItem } from "@talos/client";
import { PORTAL_ZONE, portalClientName, portalErrorText, portalWhen, zoneInstant } from "@talos/client/lib/portal";
import { timezoneName } from "@talos/client/lib/routines";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Locked, Text, useToast } from "@/ui";
import { DayTimePicker } from "../reminders/DayTimePicker";
import { useNow, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { successHaptic, Tile } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { usePortalWords } from "./hooks";
import { ScheduleZone, useScheduleZone } from "./ScheduleZone";
import {
  type SchedulePick,
  schedulePicked,
  scheduleReady,
  scheduleRezone,
  scheduleSendOf,
  scheduleStart,
} from "./schedule";

/**
 * "Agendar publicação" from Pendentes (ADR 9001): a day and a time on the app's own picker, then Agendar. The rules
 * are the web's `ScheduleDialog`: it starts on the post's proposed date while that is ahead, the day and time are on
 * the clock of the zone picked under them (`ScheduleZone`), a time that passed there can't be confirmed, and the
 * portal has the last word: its refusal shows here in its own words. Once scheduled the post leaves the list on the
 * portal's next read.
 */
export function ScheduleOneSheet({ item }: { item: PortalItem }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const toast = useToast();
  const w = usePortalWords();
  const schedule = useSchedulePortalItem(orgId);
  const kept = useScheduleZone(orgId, item.client);
  const [zone, setZone] = useState(kept.zone);
  // The days offered follow the zone's calendar; the minute turns, so "ahead" is read again.
  const [start] = useState(() => scheduleStart(item, new Date(), kept.zone));
  const [days, setDays] = useState<Date[]>(start.days);
  const [pick, setPick] = useState<SchedulePick>(start.pick);
  const [error, setError] = useState<string | null>(null);
  const now = new Date(useNow(30_000));
  const send = scheduleSendOf(days, pick, zone);
  const ready = scheduleReady(days, pick, now, zone);
  const picked = schedulePicked(days, pick);
  const at = picked ? (portalWhen(i18n.language, picked, now) ?? picked) : "";
  const when = zone === PORTAL_ZONE || !at ? at : `${at} (${timezoneName(zone, i18n.language)})`;
  const submit = () => {
    if (!send || !ready || schedule.isPending) return;
    setError(null);
    schedule.mutate(
      { client: item.client, itemId: item.id, scheduledFor: send },
      {
        onSuccess: () => {
          kept.remember(zone);
          sheet.close();
          successHaptic();
          toast({ title: w.scheduled(when), icon: "check" });
        },
        onError: (failure) => setError(portalErrorText(t, failure, i18n.language)),
      },
    );
  };
  return (
    <>
      <SheetTitle
        leading={<Tile icon="calendar" />}
        title={t("mobile.toSchedule.sheetTitle")}
        subtitle={[portalClientName(item.client), item.title].filter(Boolean).join(" · ")}
      />
      <Locked when={schedule.isPending} style={styles.picker}>
        <DayTimePicker
          days={days}
          value={pick}
          onChange={(next) => {
            setError(null);
            setPick(next);
          }}
        />
        <ScheduleZone
          value={zone}
          onChange={(z) => {
            setError(null);
            const next = scheduleRezone(days, pick, z);
            setZone(z);
            setDays(next.days);
            setPick(next.pick);
          }}
          at={ready && picked ? zoneInstant(picked.slice(0, 10), picked.slice(11), zone) : null}
        />
      </Locked>
      <View accessibilityLiveRegion="polite">
        <Text variant="small" tone={ready ? "muted" : "danger"} style={styles.center}>
          {ready ? t("mobile.toSchedule.when", { when }) : t("mobile.toSchedule.past")}
        </Text>
        {/* The portal's own refusal, as it said it. */}
        {error ? (
          <Text variant="small" tone="danger" style={[styles.center, styles.error]} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </View>
      <Button
        variant="primary"
        wide
        icon="calendar"
        label={t("mobile.toSchedule.confirm")}
        loading={schedule.isPending}
        disabled={!ready || !send}
        onPress={submit}
      />
      <Button variant="ghost" wide label={w.cancel} disabled={schedule.isPending} onPress={() => sheet.close()} />
    </>
  );
}

const styles = StyleSheet.create({
  picker: { gap: 12 },
  center: { textAlign: "center" },
  error: { marginTop: 4 },
});
