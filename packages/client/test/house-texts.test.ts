import { describe, expect, test } from "bun:test";
import { en, ptBR } from "@talos/i18n";
import { houseAskAgainMs, houseAwayKey, houseAwayOf, houseNoticeShows, mayAskHouseAgain } from "../src/lib/house-texts";

/** The rules the web and the phone share for a server without the house's texts (doug-0136). */

const owner = { permissions: ["manage_agents", "create_agents"] };
const member = { permissions: ["post"] };
const doug = [{ houseInstructions: true }];

describe("the house's texts away", () => {
  test("here, or never given: nothing to say", () => {
    expect(houseAwayOf({ state: "ready" })).toBeNull();
    expect(houseAwayOf(undefined)).toBeNull();
    expect(houseAskAgainMs(undefined)).toBe(false);
  });

  test("waiting is asked about soon, refused and ready now and then", () => {
    expect(houseAskAgainMs({ state: "waiting", cause: "relay_unreachable" })).toBe(30_000);
    expect(houseAskAgainMs({ state: "ready" })).toBe(300_000);
  });

  test("each cause has its own sentence, saying it keeps trying only while it does", () => {
    const said = (state: "waiting" | "refused", cause: Parameters<typeof houseAwayKey>[0]["cause"]) => {
      const away = houseAwayOf({ state, cause });
      if (!away) throw new Error("away");
      const key = houseAwayKey(away).split(".").at(-1) as keyof typeof ptBR.dougTeam.away;
      return { pt: ptBR.dougTeam.away[key], en: en.dougTeam.away[key] };
    };
    expect(said("waiting", "relay_unreachable").pt).toBe(
      "O Time Doug está sem as instruções e habilidades da casa porque este servidor não alcança o talos.app. Ele continua tentando.",
    );
    expect(said("waiting", "relay_refused").pt).toContain("continua tentando");
    expect(said("refused", "relay_refused").pt).not.toContain("continua tentando");
    expect(said("refused", "relay_off").en).toContain("turned off");
  });

  test("the notice is for who manages agents, where some were made from the house's material", () => {
    const away = houseAwayOf({ state: "waiting", cause: "relay_unreachable" });
    expect(houseNoticeShows(away, owner, doug)).toBe(true);
    expect(houseNoticeShows(away, member, doug)).toBe(false);
    expect(houseNoticeShows(away, owner, [{ houseInstructions: false }])).toBe(false);
    // A server still opening them says nothing yet.
    expect(houseNoticeShows(houseAwayOf({ state: "waiting", cause: "opening" }), owner, doug)).toBe(false);
  });

  test("trying again is offered only while the server tries, to who may ask it", () => {
    expect(mayAskHouseAgain({ cause: "relay_unreachable", retrying: true }, owner)).toBe(true);
    expect(mayAskHouseAgain({ cause: "relay_unreachable", retrying: true }, member)).toBe(false);
    expect(mayAskHouseAgain({ cause: "relay_refused", retrying: false }, owner)).toBe(false);
  });
});
