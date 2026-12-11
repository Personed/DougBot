import { PORTAL_SCHEDULE_ZONES, PORTAL_ZONE, portalSendDate, portalWhen, zoneWall } from "@talos/client/lib/portal";
import { browserTimezone, isTimeZone, timezoneName } from "@talos/client/lib/routines";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { readValueSync, writeValueSync } from "@/lib/storage";
import { Filters, Text } from "@/ui";
import { usePortalWords } from "./hooks";

/**
 * The time zone a post is scheduled in on the phone, as the web's `ScheduleDialog` picks it: Brasília's (the portal's
 * own) until a client is scheduled in another, remembered per client on this phone. The day and time picked are on
 * that zone's clock and reach the portal as the same moment on Brasília's (`portalSendIn`), so a team in Europe
 * schedules a client in the United States at the client's 10:00.
 */

/** SecureStore takes letters, digits, ".", "-" and "_" only: anything else in a client's slug becomes "_". */
const zoneKey = (orgId: string, client: string) => `portal.zone.${orgId}.${client}`.replace(/[^A-Za-z0-9._-]/g, "_");

/** The zone this client was last scheduled in on this phone, and the call that remembers a new one. */
export function useScheduleZone(orgId: string, client: string) {
  const [zone] = useState(() => {
    const kept = readValueSync(zoneKey(orgId, client));
    return kept && isTimeZone(kept) ? kept : PORTAL_ZONE;
  });
  return { zone, remember: (next: string) => writeValueSync(zoneKey(orgId, client), next) };
}

/** The zones offered: the portal's and the clients' usual ones, this phone's own, and the one picked, each once. */
function zoneChoices(picked: string): string[] {
  const mine = browserTimezone();
  return [...new Set([...PORTAL_SCHEDULE_ZONES, ...(mine ? [mine] : []), picked])].filter(isTimeZone);
}

/** "Fuso horário" as a row of chips, with the moment on this phone's clock under it when the zone is another. */
export function ScheduleZone({
  value,
  onChange,
  at,
}: {
  value: string;
  onChange: (zone: string) => void;
  /** The moment picked, when it is one still ahead. */
  at: Date | null;
}) {
  const w = usePortalWords();
  const { i18n } = useTranslation();
  const mine = browserTimezone();
  const local = at && mine && mine !== value ? zoneWall(at, mine) : null;
  return (
    <View style={styles.zone}>
      <Text variant="footnote" tone="muted">
        {w.scheduleZone}
      </Text>
      <Filters
        items={zoneChoices(value).map((z) => ({ key: z, label: timezoneName(z, i18n.language) }))}
        value={value}
        onChange={onChange}
      />
      {local ? (
        <Text variant="footnote" tone="muted">
          {w.scheduleYours(portalWhen(i18n.language, portalSendDate(local.day, local.time)) ?? "")}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  zone: { gap: 6 },
});
