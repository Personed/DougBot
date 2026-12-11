import { type Message, useBlockedPeople } from "@talos/client";
import { fromBlocked } from "@talos/client/lib/safety";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { EventPill, EventPillAction } from "@/ui";
import { useOrgId, useWhen } from "../shared/hooks";
import { keepOpen, keptOpen } from "./kept-sizes";
import { useQuietInset } from "./look";

/**
 * A message from someone the person blocked (docs/adr/doug-0120-report-and-block.md): in a channel it is folded into one
 * quiet line with "Mostrar", which opens it for as long as the conversation stays (`keptOpen`, so it comes back open
 * when its row comes back into view). Anyone else's message is drawn as it is.
 */
export function BlockedGate({ message, gap, children }: { message: Message; gap: number; children: ReactNode }) {
  const { t } = useTranslation();
  const when = useWhen();
  const inset = useQuietInset();
  const orgId = useOrgId();
  const blocked = useBlockedPeople(orgId).data;
  const ids = useMemo(() => new Set((blocked ?? []).map((b) => b.userId)), [blocked]);
  const keep = `blocked:${message.id}`;
  const [shown, setShown] = useState(() => keptOpen(keep));
  if (shown || !fromBlocked(message, ids)) return <>{children}</>;
  return (
    <View style={[styles.line, { paddingLeft: inset, marginTop: gap }]}>
      <EventPill
        mark="person"
        time={when.time(message.createdAt)}
        actions={
          <EventPillAction
            label={t("safety.show")}
            onPress={() => {
              keepOpen(keep, true);
              setShown(true);
            }}
          />
        }
      >
        {t("safety.blockedMessage")}
      </EventPill>
    </View>
  );
}

const styles = StyleSheet.create({
  // Aligned with the messages' words, like `EventLine`; left aligned, never centered.
  line: { paddingRight: 16 },
});
