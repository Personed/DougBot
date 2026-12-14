import { useSetChatPrefs } from "@talos/client";
import type { ChatPrefs } from "@talos/client/lib/chat-look";
import { useCallback, useEffect, useState } from "react";
import { readValue, STORED, writeValue } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { usePortalOn } from "../portal/hooks";
import { type HomeWidget, homeWidgetsOf, localWidgetsOf, widgetsChosen, withLocalWidgets } from "./widgets";

/**
 * The person's widgets and how to change them. The server keeps them with the person's other choices
 * (`chatPrefs.homeWidgets`, the web's, docs/adr/doug-0057-redesign-vidro-celular.md), so every device shows the same; a server
 * from before that key ignores it, so the phone also keeps the list on itself and reads it while the server sends none.
 */
export function useHomeWidgets(): {
  widgets: HomeWidget[];
  /** The person never chose: the defaults, whose pages are kept full. */
  defaults: boolean;
  setWidgets: (next: HomeWidget[]) => void;
} {
  const { org, orgId } = useOrg();
  const prefs = useSetChatPrefs(orgId);
  const server = (org?.chatPrefs as { homeWidgets?: unknown } | undefined)?.homeWidgets;
  const [local, setLocal] = useState<HomeWidget[] | null>(null);
  useEffect(() => {
    let alive = true;
    void readValue(STORED.homeWidgets).then((raw) => {
      if (alive) setLocal(localWidgetsOf(raw, orgId));
    });
    return () => {
      alive = false;
    };
  }, [orgId]);
  const widgets = homeWidgetsOf(server, local, usePortalOn());
  const defaults = !widgetsChosen(server, local);
  const { mutate } = prefs;
  const setWidgets = useCallback(
    (next: HomeWidget[]) => {
      setLocal(next);
      void readValue(STORED.homeWidgets).then((raw) =>
        writeValue(STORED.homeWidgets, withLocalWidgets(raw, orgId, next)),
      );
      // The key is the web's: until `ChatPrefs` names it here, it goes as one more choice.
      mutate({ homeWidgets: next } as ChatPrefs);
    },
    [orgId, mutate],
  );
  return { widgets, defaults, setWidgets };
}
