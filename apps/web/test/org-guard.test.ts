import { describe, expect, test } from "bun:test";
import type { ApiClient, Me } from "@talos/client";
import { keys } from "@talos/client";
import { QueryClient } from "@tanstack/react-query";
import { landingIn, requireUserIn } from "@/app/guards";

const user = { id: "u1", name: "Walter", email: "w@example.com", image: null };

describe("opening a workspace", () => {
  test("a workspace just created (not in the cached list yet) is checked with the server, not refused", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<Me>(keys.me, { user, organizations: [{ id: "old", name: "Old", role: "owner" }] });
    let calls = 0;
    const fresh: Me = {
      user,
      organizations: [
        { id: "old", name: "Old", role: "owner" },
        { id: "new", name: "Acme", role: "owner" },
      ],
    };
    const api = {
      account: {
        me: async () => {
          calls++;
          return fresh;
        },
      },
    } as unknown as ApiClient;
    const me = await requireUserIn({ queryClient, api }, "/org/new", "new");
    expect(me.organizations.some((o) => o.id === "new")).toBe(true);
    expect(calls).toBe(1);
    // Already in the list: no extra request.
    await requireUserIn({ queryClient, api }, "/org/old", "old");
    expect(calls).toBe(1);
  });

  const stale = {
    user,
    organizations: [{ id: "o1", name: "Acme", role: "owner", onboarding: { step: "ai", generalChannelId: "c1" } }],
  } as unknown as Me;
  const done: Me = { user, organizations: [{ id: "o1", name: "Acme", role: "owner" }] };
  const context = (me: () => Promise<Me | null>) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(keys.me, stale);
    return { queryClient, api: { account: { me } } as unknown as ApiClient };
  };
  const offline = async () => {
    throw new Error("offline");
  };

  test("a kept copy from before the onboarding ended doesn't open it again", async () => {
    const me = await requireUserIn(
      context(async () => done),
      "/org/o1",
      "o1",
    );
    expect(me.organizations[0]?.onboarding).toBeUndefined();
    expect(
      await landingIn(
        context(async () => done),
        stale,
        "o1",
      ),
    ).toEqual({ orgId: "o1" });
  });

  test("an onboarding still open, or a server that can't answer, opens it", async () => {
    expect(
      await landingIn(
        context(async () => stale),
        stale,
        "o1",
      ),
    ).toEqual({ to: "/onboarding" });
    expect(await landingIn(context(offline), stale, "o1")).toEqual({ to: "/onboarding" });
    expect(await requireUserIn(context(offline), "/org/o1", "o1")).toEqual(stale);
  });
});
