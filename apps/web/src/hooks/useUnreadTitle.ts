import { useChannels, useDms } from "@talos/client";
import { titledWithUnread, unreadTotal } from "@talos/client/lib/unread";
import { useEffect, useRef } from "react";

/**
 * The tab's title carries the unread total, "(3) TALOS" (unread DM messages and mentions of me, what the
 * sidebar's numbers add up to; DMs with `hiddenAgents` left out, as the sidebar leaves them), over whatever title a
 * page sets.
 */
export function useUnreadTitle(orgId: string, hiddenAgents: ReadonlySet<string>) {
  const channels = useChannels(orgId).data;
  const dms = useDms(orgId).data;
  const total = unreadTotal(channels ?? [], dms ?? [], hiddenAgents);
  const mine = useRef("");
  // The whole title written last: a page's own "(4) …" is never taken for our "(4) " (`titledWithUnread`).
  const written = useRef<string | undefined>(undefined);
  useEffect(() => {
    const apply = () => {
      const next = titledWithUnread(document.title, total, mine.current, written.current);
      mine.current = next.prefix;
      written.current = next.title;
      if (next.title !== document.title) document.title = next.title;
    };
    apply();
    // Pages set their own titles: put the total back in front each time.
    const head = document.querySelector("head");
    const watch = head ? new MutationObserver(apply) : null;
    if (head) watch?.observe(head, { subtree: true, childList: true, characterData: true });
    return () => {
      watch?.disconnect();
      document.title = titledWithUnread(document.title, 0, mine.current, written.current).title;
      mine.current = "";
      written.current = undefined;
    };
  }, [total]);
}
