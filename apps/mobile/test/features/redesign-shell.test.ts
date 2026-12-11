import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "@talos/client";
import { TOOLS } from "../../src/features/chats/all-tools";
import { teamLast } from "../../src/features/chats/logic";
import {
  DEFAULT_HOME_WIDGETS,
  DEFAULT_HOME_WIDGETS_NO_PORTAL,
  dropIndex,
  HOME_WIDGETS,
  type HomeWidget,
  homeWidgetsOf,
  localWidgetsOf,
  moveWidget,
  readWidgets,
  toggleWidget,
  weekBars,
  widgetChoices,
  widgetPages,
  widgetsShown,
  withLocalWidgets,
} from "../../src/features/home/widgets";
import {
  askAsMessage,
  callOver,
  callProblemOf,
  callRequestOf,
  callRouteMissing,
  phoneNumberOf,
} from "../../src/features/phone-call/logic";
import { PLACES, placeItems } from "../../src/features/shell/places";
import { devSectionShown, sheetSections } from "../../src/features/shell/settings-sheet";
import { TOOLS_FIRST, toolLiveLine, toolTiles } from "../../src/features/shell/tools";
import { glassBox, glassInk, glassLook, stageLook } from "../../src/ui/glass-look";
import { translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("the places (rule 3)", () => {
  test("Conversas, Gestão, Revisão and Ferramentas, in that order: what waits is the top bar's bell", () => {
    expect(PLACES.map((p) => p.place)).toEqual(["chats", "portal", "review", "tools"]);
    // Links that already open Revisão keep working; Notificações (`/activity`) is pushed from the top bar.
    expect(PLACES.map((p) => p.route)).toEqual(["(chats)", "portal", "reviews", "tools"]);
  });

  test("a badge where something waits; Portal in every workspace, with none where the portal isn't this one's", async () => {
    const t = await translator("pt-BR");
    const items = placeItems(t, { chats: 0, portal: 2, review: 3, tools: 0 }, true);
    expect(items.map((i) => i.badge)).toEqual([undefined, "2", "3", undefined]);
    expect(items.map((i) => i.label)).toEqual(["Conversas", "Gestão", "Revisão", "Ferramentas"]);
    expect(items[2]?.a11y).toBe("3 esperando");
    // Without the portal the tab stays (it says "Em breve"), never with a dot or a count, whatever was counted.
    const off = placeItems(t, { chats: 0, portal: 2, review: 0, tools: 0 }, false);
    expect(off.map((i) => i.key)).toEqual(["(chats)", "portal", "reviews", "tools"]);
    expect(off[1]).toEqual({ key: "portal", label: "Gestão" });
  });

  test("Portal without the approval portal: 'Em breve' in one glass card, no data, nothing to press", async () => {
    const screen = src("features/portal/PortalScreen.tsx");
    // The one shared check (`portalHere` in @talos/client, the web's too) decides, and a server that answers
    // `portal.off` says the same; then nothing of the portal is asked or drawn.
    expect(src("features/portal/hooks.ts")).toContain("return portalHere(org, useAuthConfig().data?.approvalPortal);");
    expect(screen).toContain("const off = (known && !on) || isPortalOff(overview.error);");
    expect(screen).toContain("if (off) return <PortalSoon title={w.title} />;");
    const soon = screen.slice(screen.indexOf("function PortalSoon("), screen.indexOf("const ClientCard"));
    expect(soon).toContain("<TabScreen title={title} noSearch>");
    expect(soon).toContain("<DougLogo size={56} />");
    for (const part of ["Pressable", "Button", "refreshControl", "find=", "onPress"]) expect(soon).not.toContain(part);
    for (const lang of ["pt-BR", "en"] as const) {
      const t = await translator(lang);
      expect(t("mobile.vidro.board.portal.soonLine")).toBe(
        lang === "pt-BR"
          ? "Aqui você vai organizar o trabalho de cada cliente e projeto: cronograma, tarefas e materiais."
          : "Here you'll organize the work of each client and project: schedule, tasks and materials.",
      );
      expect(t("mobile.vidro.board.portal.soon")).toBe(lang === "pt-BR" ? "Em breve" : "Coming soon");
    }
    // What waits at the portal is neither asked nor counted without it: Decisões' "Pronto para agendar" and its badge.
    expect(src("features/portal/hooks.ts")).toContain("const shown = on && changes;");
  });
});

describe("Ferramentas (rule 2: nothing deleted, it moves)", () => {
  test("the mockup's eight first, then every other tool, places and Buscar left out", () => {
    const tiles = toolTiles(TOOLS).map((t) => t.key);
    expect(tiles.slice(0, TOOLS_FIRST.length)).toEqual([...TOOLS_FIRST]);
    expect(tiles).not.toContain("review");
    expect(tiles).not.toContain("portal");
    expect(tiles).not.toContain("search");
    // Everything else the old sheet and tabs reached is still a tile.
    for (const t of TOOLS) if (!["review", "portal", "search"].includes(t.key)) expect(tiles).toContain(t.key);
  });
});

describe("the settings sheet (rule 4)", () => {
  test("its three workspace sections, in order, only those the person opens", () => {
    const main = [{ id: "usage" }, { id: "account" }, { id: "members" }, { id: "connectors" }];
    expect(sheetSections(main).map((s) => s.id)).toEqual(["members", "connectors", "usage"]);
    expect(sheetSections([{ id: "usage" }]).map((s) => s.id)).toEqual(["usage"]);
  });

  test("Modo Dev is the existing per-person choice (doug-0045's `advanced`): Desenvolvedor follows it", () => {
    expect(devSectionShown({ chatPrefs: {} })).toBe(false);
    expect(devSectionShown({ chatPrefs: { advanced: true } })).toBe(true);
    // A server that can't keep the choice shows every option, as before.
    expect(devSectionShown({} as never)).toBe(true);
    // Switched in Geral (Sua conta for who can't open Geral), as the mockup's sheet has no switch of its own.
    expect(src("features/settings/DevModeSwitch.tsx")).toContain("{ advanced: !on }");
    expect(src("features/shell/SettingsSheet.tsx")).not.toContain("toggle=");
  });
});

describe("the home's widgets (rule 11)", () => {
  test("defaults lead with Decisões and Alterações; a stored list is read back clean", () => {
    expect(DEFAULT_HOME_WIDGETS.slice(0, 2)).toEqual(["decisions", "changes"]);
    expect(readWidgets(["review", "nope", "review", 3, "decisions"])).toEqual(["review", "decisions"]);
    expect(readWidgets("decisions")).toBeNull();
  });

  test("the server's choice first, then the phone's, then the defaults; an empty list is a choice", () => {
    expect(homeWidgetsOf(["tasks"], ["review"])).toEqual(["tasks"]);
    expect(homeWidgetsOf(undefined, ["review"])).toEqual(["review"]);
    expect(homeWidgetsOf(undefined, null)).toEqual([...DEFAULT_HOME_WIDGETS]);
    expect(homeWidgetsOf([], ["review"])).toEqual([]);
  });

  test("the web's defaults and choices (`@talos/client/lib/home-widgets`): without the portal, its own defaults", () => {
    expect(homeWidgetsOf(undefined, null, false)).toEqual([...DEFAULT_HOME_WIDGETS_NO_PORTAL]);
    expect(homeWidgetsOf(["changes", "tasks"], null, false)).toEqual(["tasks"]);
    expect(src("features/home/useHomeWidgets.ts")).toContain("homeWidgetsOf(server, local, usePortalOn())");
  });

  test("by default no page is half empty: a widget that can't show gives way and the next that can closes the row", () => {
    const here = new Set<HomeWidget>(["decisions", "changes", "working", "deliveries", "aiUsage", "tasks"]);
    const shown = widgetsShown(DEFAULT_HOME_WIDGETS, here, true);
    expect(shown).toEqual(["decisions", "changes", "working", "deliveries"]);
    expect(widgetPages(shown).every((p) => p.length === 2)).toBe(true);
    // A person's own choice shows as it is.
    expect(widgetsShown(["decisions", "agenda", "working"], here)).toEqual(["decisions", "working"]);
  });

  test("with the approval portal the defaults as drawn; without it, Time agora takes Alterações' place", () => {
    const every = new Set<HomeWidget>(HOME_WIDGETS);
    expect(widgetsShown(DEFAULT_HOME_WIDGETS, every, true)).toEqual([...DEFAULT_HOME_WIDGETS]);
    // `useAvailableWidgets`: without the portal neither Alterações nor Portal can show, nor be added.
    const noPortal = new Set<HomeWidget>(widgetChoices(false));
    expect(noPortal.has("changes") || noPortal.has("portal")).toBe(false);
    const shown = widgetsShown(homeWidgetsOf(undefined, null, false), noPortal, true);
    expect(shown).toEqual(["decisions", "working", "agenda", "tasks"]);
    expect(widgetPages(shown)[0]).toEqual(["decisions", "working"]);
    expect(src("features/home/WidgetBodies.tsx")).toContain("widgetChoices(portal)");
    expect(src("features/home/AddWidgetSheet.tsx")).toContain("HOME_WIDGETS.filter((w) => available.has(w))");
    // While the person never chose, an edit (the sheet's tap, a "−", a drag) starts from the row as it shows, Time
    // agora and the widget that closed the row included, never from the defaults with Alterações hidden in them.
    const row = src("features/home/HomeWidgets.tsx");
    expect(row).toContain("const base = defaults ? shown : widgets;");
    expect(row).toContain("chosen={base}");
    expect(row).toContain("setWidgets(base.filter((w) => w !== id));");
  });

  test("two to a page, toggled at the end, moved among the others", () => {
    expect(widgetPages(["decisions", "changes", "working"])).toEqual([["decisions", "changes"], ["working"]]);
    expect(toggleWidget(["decisions"], "review")).toEqual(["decisions", "review"]);
    expect(toggleWidget(["decisions", "review"], "decisions")).toEqual(["review"]);
    expect(moveWidget(["decisions", "changes", "working"], "working", 0)).toEqual(["working", "decisions", "changes"]);
    expect(moveWidget(["decisions", "changes"], "decisions", 9)).toEqual(["changes", "decisions"]);
  });

  test("a drag lands a whole slot away, never past either end", () => {
    expect(dropIndex(0, 180, 180, 4)).toBe(1);
    expect(dropIndex(0, 60, 180, 4)).toBe(0);
    expect(dropIndex(1, -900, 180, 4)).toBe(0);
    expect(dropIndex(2, 2000, 180, 4)).toBe(3);
  });

  test("only what this workspace can show", () => {
    expect(widgetsShown(["decisions", "agenda", "changes"], new Set(["decisions", "changes"]))).toEqual([
      "decisions",
      "changes",
    ]);
  });

  test("the phone's own copy is per workspace and survives a bad value", () => {
    const one = withLocalWidgets(null, "a", ["tasks"]);
    const two = withLocalWidgets(one, "b", ["review"]);
    expect(localWidgetsOf(two, "a")).toEqual(["tasks"]);
    expect(localWidgetsOf(two, "b")).toEqual(["review"]);
    expect(localWidgetsOf("{oops", "a")).toBeNull();
    expect(localWidgetsOf(withLocalWidgets("{oops", "a", ["tasks"]), "a")).toEqual(["tasks"]);
  });

  test("the week's deliveries by day, oldest first", () => {
    const now = new Date(2026, 10, 21, 15);
    const bars = weekBars(
      [
        new Date(2026, 10, 21, 9).toISOString(),
        new Date(2026, 10, 21, 10).toISOString(),
        new Date(2026, 10, 15, 9).toISOString(),
        new Date(2026, 10, 1).toISOString(),
        null,
        "bad",
      ],
      now,
    );
    expect(bars).toEqual([1, 0, 0, 0, 0, 0, 2]);
  });
});

describe("the roster's order on the home", () => {
  test("Clientes (channels and categories) first, then Time", () => {
    const keys = teamLast([{ key: "agents" }, { key: "channels" }, { key: "people" }, { key: "category-x" }]).map(
      (s) => s.key,
    );
    expect(keys).toEqual(["channels", "category-x", "agents", "people"]);
  });
});

describe("asking Doug for a phone call", () => {
  test("a number with its country code, or nothing", () => {
    expect(phoneNumberOf("+55 11 99999-8888")).toBe("+5511999998888");
    expect(phoneNumberOf("5511999998888")).toBe("+5511999998888");
    expect(phoneNumberOf("99999-8888")).toBeNull();
    expect(phoneNumberOf("abc")).toBeNull();
  });

  test("the form as the server's request (`POST …/phone-calls`): me with my number once, other with what it's for", () => {
    const form = { mode: "me" as const, mine: "", number: "", name: "", about: "", channelId: "c1" };
    expect(callRequestOf(form)).toEqual({ request: { target: "me", to: null, about: null, channelId: "c1" } });
    expect(callRequestOf({ ...form, mine: "+55 11 99999-0101", about: " o orçamento " })).toEqual({
      request: { target: "me", to: "+5511999990101", about: "o orçamento", channelId: "c1" },
    });
    expect(callRequestOf({ ...form, mine: "9901" })).toEqual({ problem: "badNumber" });
    const other = { ...form, mode: "someone" as const, number: "+55 11 88888-7777", name: " Ana ", about: "" };
    expect(callRequestOf(other)).toEqual({ problem: "needPurpose" });
    expect(callRequestOf({ ...other, about: "a entrega" })).toEqual({
      request: { target: "other", to: "+5511888887777", name: "Ana", about: "a entrega", channelId: "c1" },
    });
  });

  test("the server's refusals in lay words; only a missing route takes the older server's way", () => {
    expect(callProblemOf(new ApiError(422, "phone.number_needed", "x"))).toBe("numberNeeded");
    expect(callProblemOf(new ApiError(403, "phone.not_allowed", "x"))).toBe("notAllowed");
    expect(callProblemOf(new ApiError(400, "phone.no_line", "x"))).toBe("noLine");
    expect(callProblemOf(new ApiError(422, "phone.no_credits", "x"))).toBe("noCredits");
    expect(callProblemOf(new ApiError(429, "rate_limited", "x"))).toBe("tooMany");
    expect(callProblemOf(new Error("offline"))).toBe("failed");
    expect(callRouteMissing(new ApiError(404, "not_found", "Route not found"))).toBe(true);
    expect(callRouteMissing(new ApiError(400, "phone.no_line", "x"))).toBe(false);
  });

  test("the same request as words for Doug, on a server with no call route", () => {
    expect(askAsMessage({ target: "me", to: null, about: "o orçamento" }, "+5511999998888", "pt")).toBe(
      "Me liga no +5511999998888. Sobre: o orçamento",
    );
    expect(askAsMessage({ target: "other", to: "+5511888887777", name: "Ana", about: null }, null, "en")).toBe(
      "Call Ana (+5511888887777)",
    );
    expect(callOver("ended")).toBe(true);
    expect(callOver("calling")).toBe(false);
  });
});

describe("the glass costs nothing per frame", () => {
  test("every glass piece is a fill and per-side border colors, never a box shadow", () => {
    for (const scheme of ["dark", "light"] as const)
      for (const kind of ["card", "clear", "green", "own"] as const) {
        const box = glassBox(glassLook(scheme, kind), 22);
        expect("boxShadow" in box).toBe(false);
        expect(box.borderTopColor).toBeTruthy();
        expect(box.borderBottomColor).toBeTruthy();
      }
  });

  test("only the brand's colors: no blue or teal in the glass (rule 7)", () => {
    const text = src("ui/glass-look.ts");
    for (const hex of text.match(/#[0-9A-F]{6}/gi) ?? []) {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
      expect(b > r + 24 && b > g).toBe(false);
    }
  });

  test("light has no black or gray fills (rule 10): its stage, cards and controls are light with directional white top bevels", () => {
    expect(stageLook("light").base).toBe("#FAFAFA");
    // Flat fill (docs/adr/doug-0070-native-chrome.md, §5) paired with directional per-side specular bevels (addendum 2026-12-03).
    expect(glassLook("light", "card").solid).toBe("#FFFFFF");
    expect(glassLook("light", "clear").solid).toBe("#FAFAFA");
    for (const kind of ["card", "clear", "green", "own", "plate"] as const) {
      const light = glassLook("light", kind);
      const dark = glassLook("dark", kind);
      expect(new Set(light.fill).size).toBe(1);
      expect(new Set(dark.fill).size).toBe(1);
      expect(light.rim.borderTopColor).toBe("#FFFFFF");
      expect(light.rim.borderTopColor).not.toBe(light.rim.borderBottomColor);
      expect(dark.rim.borderTopColor).not.toBe(dark.rim.borderBottomColor);
    }
    expect(glassLook("light", "green").ink).toBe("#050505");
    expect(glassInk("dark").green).not.toBe(glassInk("light").green);
  });

  test("a small label on glass keeps 4.5:1 where a dark card's sheen is brightest, and the stage's faint words too", () => {
    // WCAG's ratio of a translucent ink laid on an opaque color.
    const lum = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const on = (ink: string, bg: number[]) => {
      const [r, g, b, a = 1] = (ink.match(/[\d.]+/g) ?? []).map(Number) as [number, number, number, number?];
      const fg = [r, g, b].map((v, i) => a * v + (1 - a) * (bg[i] ?? 0));
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x) as [number, number];
      return (hi + 0.05) / (lo + 0.05);
    };
    const dark = glassInk("dark");
    // Behind "DECISÕES" on Conversas' first widget and "POST" in a card's editor, measured on the screen; the stage.
    for (const bg of [
      [55, 58, 52],
      [44, 47, 40],
    ])
      expect(on(dark.label, bg)).toBeGreaterThanOrEqual(4.5);
    expect(on(dark.ink3, [7, 8, 7])).toBeGreaterThanOrEqual(4.5);
    expect(on(glassInk("light").label, [238, 240, 236])).toBeGreaterThanOrEqual(4.5);
    expect(src("features/home/WidgetBodies.tsx")).toContain("styles.label, { color: ink.label }");
    expect(src("features/portal/CardScreen.tsx")).toContain("styles.boxLabel, { color: ink.label }");
  });

  test("no blur of ours in the lists, the tab roots' top or the bars: the system's chrome blurs itself", () => {
    for (const file of [
      "features/shell/TabScreen.tsx",
      "features/shared/parts.tsx",
      "features/chat/ChatScreen.tsx",
      "features/home/WidgetBodies.tsx",
      "features/home/HomeWidgets.tsx",
      "features/shell/ToolsScreen.tsx",
      "ui/GlassCard.tsx",
      "ui/GlassMenu.tsx",
      "features/chats/ConversationRowView.tsx",
    ])
      expect(src(file)).not.toContain("BlurView");
  });
});

describe("search in place (Procurar grows over the title)", () => {
  test("each place filters itself as the words come, never a page of its own; Notificações too, pushed", () => {
    for (const file of [
      "features/chats/ChatsScreen.tsx",
      "features/portal/PortalScreen.tsx",
      "features/review/ReviewsScreen.tsx",
      "features/shell/ToolsScreen.tsx",
    ]) {
      expect(src(file)).toContain("find={");
    }
    expect(src("features/activity/ActivityScreen.tsx")).toContain(
      "<SmallSearchField value={query} onChangeText={setQuery}",
    );
    const tab = src("features/shell/TabScreen.tsx");
    // The caret and the selection in the lime; "Cancelar" clears the words and puts the title back.
    expect(tab).toContain("selectionColor={lime}");
    expect(tab).toContain('find.onQuery("")');
  });
});

describe("Ferramentas' tiles say what they know (the ferr mockup)", () => {
  test("tasks in progress, automatic routines, new conversations, agents and people; nothing known, the fixed line", async () => {
    const t = await translator("pt-BR");
    const facts = { doing: 4, automatic: 6, agents: 6, people: 5 };
    expect(toolLiveLine(t, { key: "issues" }, facts)).toBe("4 fazendo agora");
    expect(toolLiveLine(t, { key: "routines" }, facts)).toBe("6 automáticas");
    expect(toolLiveLine(t, { key: "routines" }, { ...facts, automatic: 1 })).toBe("1 automática");
    expect(toolLiveLine(t, { key: "whatsapp", count: 4 }, facts)).toBe("4 conversas novas");
    expect(toolLiveLine(t, { key: "team" }, facts)).toBe("6 agentes · 5 pessoas");
    // Unknown, none, or a tile with no number: its fixed line.
    expect(toolLiveLine(t, { key: "issues" }, { ...facts, doing: null })).toBeNull();
    expect(toolLiveLine(t, { key: "whatsapp", count: 0 }, facts)).toBeNull();
    expect(toolLiveLine(t, { key: "drive" }, facts)).toBeNull();
  });
});
