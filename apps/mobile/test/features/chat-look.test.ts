import { describe, expect, test } from "bun:test";
import {
  CHAT_TEXT_SIZES,
  chatLookOf,
  facesShown,
  mineOnRight,
  openAtOf,
  textSizeOf,
} from "@talos/client/lib/chat-look";
import { AGENT_GRADIENTS, type AgentColorName, contrastOf, gradientOf, mixHex } from "@talos/ui/agent/engine";
import {
  BUBBLES_EDGE,
  BUBBLES_FACE,
  BUBBLES_GAP,
  BUBBLES_INSET,
  bubbleFill,
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
  chatCellOf,
  chatCodeOf,
  chatNameOf,
  chatTimeOf,
  MSG_INSET,
  MSG_TEXT,
  nameInk,
  quietInset,
  ROW_BODY_INSET,
  rowBodyInset,
} from "../../src/features/chat/logic";
import { appColors } from "../../src/ui/palette";
import { typeScale } from "../../src/ui/type-scale";

const read = (rel: string) => Bun.file(new URL(`../../src/features/${rel}`, import.meta.url).pathname).text();

describe("the bubbles' colors", () => {
  test("light is a tint of the agent's deep color on the page, stronger on a dark page; strong is the color darkened", () => {
    const deep = gradientOf("green")[1];
    expect(bubbleFill("green", "light", "#ffffff", false)).toBe(mixHex("#ffffff", deep, 0.2));
    expect(bubbleFill("green", "light", "#111110", true)).toBe(mixHex("#111110", deep, 0.3));
    expect(bubbleFill("green", "strong", "#ffffff", false)).toBe(mixHex(deep, "#000000", 0.18));
  });

  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ffffff"] as AgentColorName[];

  test("every color: white on the strong bubble is AA", () => {
    for (const color of colors) {
      expect(contrastOf("#ffffff", bubbleFill(color, "strong", "#ffffff", false))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("every color: a name is AA on the bubble of both themes", () => {
    for (const color of colors) {
      expect(contrastOf(nameInk(color, false), appColors("light").bubble)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(nameInk(color, true), appColors("dark").bubble)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("someone else's bubble", () => {
  test("dark: a step past the glass, so it stands off the textured backdrop; light keeps the glass's step", () => {
    const dark = appColors("dark");
    expect(contrastOf(dark.bubbleTheirs, dark.bg)).toBeGreaterThan(contrastOf("#1A1A1A", dark.bg));
    expect(appColors("light").bubbleTheirs).toBe(appColors("light").raised2);
  });

  test("its words, time and quiet words stay AA in both themes", () => {
    for (const scheme of ["light", "dark"] as const) {
      const c = appColors(scheme);
      for (const ink of [c.ink, c.ink2, c.muted]) expect(contrastOf(ink, c.bubbleTheirs)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("list ordinals keep AA contrast in faint while quiet bubble words stay muted", async () => {
    for (const scheme of ["dark", "light"] as const) {
      const c = appColors(scheme);
      expect(contrastOf(c.faint, c.bubbleTheirs)).toBeGreaterThanOrEqual(4.5);
    }
    const dark = appColors("dark");
    expect(contrastOf(dark.faint, dark.bubbleTheirs)).toBeLessThan(contrastOf(dark.muted, dark.bubbleTheirs));
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain('tone={inBubble ? "muted" : "faint"}');
    expect(row).toContain("<HelpingTag consultation={helping} channelId={m.channelId} inBubble={inBubble} />");
    expect(await read("chat/MessageText.tsx")).toContain(
      '<Text variant={variant} tone="faint" style={[line, styles.ordinal, inked]}',
    );
  });

  test("the words start under the name and never pass the bubble's edge", async () => {
    const row = await read("chat/MessageRow.tsx");
    // The words are a block at the bubble's left edge, as wide as the bubble lets them (never a row that slides them
    // right); the time sits over the corner of their last line (`stampRoom`, bubble-stamp.test.ts).
    expect(row).toContain('bubbleLine: { position: "relative" },');
    expect(row).not.toContain('justifyContent: "flex-end",\n    alignItems: "flex-end",\n    columnGap: 8');
    // A text that ends in a card or a table keeps the wrapping row it always had, its words never wider than the bubble.
    expect(row).toContain('bubbleWords: { flexShrink: 1, minWidth: 0, maxWidth: "100%" },');
    expect(row).toContain("{stampBeside ? words : <View style={styles.bubbleWords}>{words}</View>}");
  });
});

describe("the rows follow the same choice as the web", () => {
  test("bubbles for everyone (ADR doug-0046 addendum 2026-12-04): a layout stored before is read by nobody", () => {
    expect(chatLookOf(undefined, false).style).toBe("bubbles");
    expect(chatLookOf({}, false).style).toBe("bubbles");
    expect(chatLookOf(undefined, true).style).toBe("bubbles");
    expect(chatLookOf({ channelStyle: "left" }, false).style).toBe("bubbles");
    expect(chatLookOf({ dmStyle: "compact" }, true).style).toBe("bubbles");
    expect(mineOnRight("bubbles")).toBe(true);
  });

  test("the phone and the web read the same choice, through the same rule", async () => {
    expect(await read("chat/look.ts")).toContain("chatLookOf(org?.chatPrefs, dm, isPersonal(org))");
    const web = await Bun.file(new URL("../../../web/src/chat/look.ts", import.meta.url)).text();
    expect(web).toContain("chatLookOf(org.chatPrefs, inDm, isPersonal(org))");
  });

  test("a personal workspace's conversations are bubbles too (ADR 0159, ADR doug-0046 addendum 2026-12-04)", async () => {
    expect(chatLookOf(undefined, false, true).style).toBe("bubbles");
    expect(chatLookOf(undefined, true, true).style).toBe("bubbles");
    expect(chatLookOf({ channelStyle: "compact" }, false, true).style).toBe("bubbles");
    // Every conversation and the preview read the single unified bubble look.
    expect(await read("chat/look.ts")).toContain("chatLookOf(org?.chatPrefs, dm, isPersonal(org))");
    const page = await read("me/ChatLookPage.tsx");
    expect(page).toContain("chatLookOf(prefs, dm, isPersonal(org))");
    expect(page).not.toContain("dmTone");
    expect(page).not.toContain("channelTone");
  });

  test("my row reads the conversation's look", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("const onRight = mine && mineOnRight(look.style);");
    expect(row).toContain("if (onRight) {");
    const chat = await read("chat/ChatScreen.tsx");
    expect(chat).toContain("<RowLookContext.Provider value={rowLook}>");
    expect(chat).toContain('Boolean(dm) || thread.data?.channelKind === "dm"');
  });

  test("a DM drops the name only where a bubble stands: a card alone keeps it ahead of its time", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("{!inBubble || look.names ? (");
    expect(row).not.toContain("{!bubbled || look.names ? (");
  });

  test("opening at the last read message goes to the line, once, with no glide", async () => {
    const chat = await read("chat/ChatScreen.tsx");
    expect(chat).toContain("firstUnreadId(list, from.at, meId)");
    expect(chat).toContain("holdAt(id ?? undefined, 0, false);");
  });

  test("a DM whose sides say who spoke has no face: its bodies and quiet rows start at the rows' own padding", () => {
    const dm = (style: "comfortable" | "bubbles") => ({ style, faces: facesShown(style, true) });
    expect(rowBodyInset(dm("bubbles"))).toEqual({ left: BUBBLES_INSET, right: ROW_BODY_INSET.bubbles.right });
    expect(rowBodyInset(dm("comfortable"))).toEqual({ left: MSG_INSET, right: ROW_BODY_INSET.comfortable.right });
    expect(quietInset(dm("bubbles"))).toBe(BUBBLES_INSET);
    expect(quietInset(dm("comfortable"))).toBe(MSG_INSET);
    // A channel, and a DM in a look with everyone on the left, keep the face and the words' column.
    for (const style of ["comfortable", "bubbles", "left", "compact"] as const) {
      expect(rowBodyInset({ style, faces: facesShown(style, false) })).toEqual(ROW_BODY_INSET[style]);
      expect(quietInset({ style, faces: facesShown(style, false) })).toBe(MSG_TEXT);
    }
    expect(quietInset({ style: "left", faces: facesShown("left", true) })).toBe(MSG_TEXT);
  });

  test("symmetric screen margins, group avatar spacing, and generous bubble breathing room", async () => {
    expect(BUBBLES_INSET).toBe(BUBBLES_EDGE);
    expect(BUBBLES_INSET).toBe(16);
    expect(MSG_INSET).toBe(16);
    expect(BUBBLES_GAP).toBe(10);
    expect(ROW_BODY_INSET.bubbles.left).toBe(MSG_TEXT);
    expect(MSG_TEXT).toBe(50);
    expect(BUBBLES_INSET + BUBBLES_FACE + BUBBLES_GAP).toBe(50);
    expect(rowBodyInset({ style: "bubbles", faces: false })).toEqual({
      left: 16,
      right: ROW_BODY_INSET.bubbles.right,
    });
    expect(quietInset({ style: "bubbles", faces: false })).toBe(16);
    expect(quietInset({ style: "bubbles", faces: true })).toBe(50);

    const look = await read("chat/look.ts");
    const bubbleMatch = look.match(/bubble:\s*\{[^}]*\}/);
    expect(bubbleMatch).not.toBeNull();
    const bubbleVert = Number(bubbleMatch?.[0].match(/paddingVertical:\s*(\d+)/)?.[1]);
    const bubbleHoriz = Number(bubbleMatch?.[0].match(/paddingHorizontal:\s*(\d+)/)?.[1]);
    expect(bubbleVert).toBeGreaterThanOrEqual(14);
    expect(bubbleHoriz).toBeGreaterThanOrEqual(16);

    const slotMatch = look.match(/bubblesSlot:\s*\{[^}]*\}/);
    expect(slotMatch).not.toBeNull();
    const slotTop = Number(slotMatch?.[0].match(/paddingTop:\s*(\d+)/)?.[1]);
    expect(slotTop).toBeGreaterThanOrEqual(2);
  });

  test("the look says it, and every row with a face column and every quiet row reads it", async () => {
    // 1-on-1 DMs omit the side-avatar gutter for symmetric 16pt margins; multi-speaker channels keep it.
    expect(await read("chat/look.ts")).toContain("faces: facesShown(style, dm)");
    expect(await read("chat/look.ts")).toContain("paddingLeft: BUBBLES_INSET");
    expect(await read("chat/MessageRow.tsx")).toContain("{look.faces ? (");
    const queue = await read("queue/parts.tsx");
    expect(queue).toContain("{faces ? (");
    expect(await read("chat/QuoteLine.tsx")).toContain(
      "look.faces ? WORDS_START[look.style] : rowBodyInset(look).left",
    );
    expect(await read("chat/ConsultGroup.tsx")).toContain("const inset = rowBodyInset(look);");
    expect(await read("chat/ChatScreen.tsx")).toContain("const quiet = quietInset(rowLook);");
    for (const file of [
      "chat/EventLine.tsx",
      "chat/issue-work.tsx",
      "chat/StoppedLine.tsx",
      "chat/AgentReceipts.tsx",
      "queue/parts.tsx",
    ]) {
      const src = await read(file);
      expect(src).toContain("useQuietInset()");
      expect(src).not.toContain("MSG_TEXT");
    }
  });

  test("Conversa's preview draws it as the conversation does", async () => {
    const page = await read("me/ChatLookPage.tsx");
    // One preview, in the look the conversation hands its rows, with the conversation's own words and frames.
    expect(page).toContain("const faced = !right && facesShown(style, dm);");
    expect(page).toContain("<RowLookContext.Provider value={look}>");
    expect(page).toContain("text: CHAT_TEXT[size]");
    expect(page).toContain("body={line.text}");
    expect(page).toContain("lookRows.bubblesRow");
  });

  test("Você opens Conversa, which saves on the server", async () => {
    expect(await read("me/MeScreen.tsx")).toContain('onPress={() => open("/me/chat-look")}');
    const page = await read("me/ChatLookPage.tsx");
    expect(page).toContain("useSetChatPrefs(orgId)");
    // No layout or tone to pick: single unified bubble look everywhere.
    expect(page).not.toContain("StylePicker");
    expect(page).not.toContain("dmStyle");
    expect(page).not.toContain("dmTone");
    expect(page).not.toContain("channelTone");
  });

  test("a conversation opens at the last read message until the person picks the newest, as on the web", async () => {
    expect(openAtOf(undefined)).toBe("read");
    expect(openAtOf({ openAt: "latest" })).toBe("latest");
    expect(await read("me/ChatLookPage.tsx")).toContain("const openAt = openAtOf(prefs);");
    expect(await read("chat/ChatScreen.tsx")).toContain("opensAtLastRead(org?.chatPrefs");
  });
});

describe("Tamanho do texto on the phone", () => {
  /** Points, before the system's own text size: the words and their line. */
  const STEPS = { xs: [11.5, 18], sm: [13.5, 21], md: [15.5, 24], lg: [17.5, 27], xl: [19.5, 30] } as const;

  for (const step of CHAT_TEXT_SIZES)
    test(`${step}: the words and their line follow the step, the name a step under them`, () => {
      const [fontSize, lineHeight] = STEPS[step];
      expect(CHAT_TEXT[step]).toEqual({ fontSize, lineHeight });
      expect(chatNameOf(CHAT_TEXT[step])).toEqual({ fontSize: fontSize - 1, lineHeight: lineHeight - 2 });
      // The redesign's airy lines (the mockups' `.say`: 1.55).
      expect(lineHeight / fontSize).toBeGreaterThanOrEqual(1.5);
      expect(lineHeight / fontSize).toBeLessThanOrEqual(1.6);
      // The time on the name's line, small and never bigger than the name; code two points under the words.
      const time = chatTimeOf(CHAT_TEXT[step]);
      expect(time).toEqual({ fontSize: Math.max(10, fontSize - 4), lineHeight: lineHeight - 2 });
      expect(time.fontSize).toBeLessThan(chatNameOf(CHAT_TEXT[step]).fontSize);
      expect(chatCodeOf(CHAT_TEXT[step])).toEqual({ fontSize: fontSize - 2, lineHeight: lineHeight - 1 });
    });

  test("the default is md: the redesign's conversation words (15.5 on 24), the name a step under it", () => {
    expect(textSizeOf(undefined)).toBe("md");
    const md = CHAT_TEXT.md;
    expect(md).toEqual({ fontSize: typeScale("ios").callout.fontSize, lineHeight: 24 });
    expect(chatNameOf(md)).toEqual({ fontSize: 14.5, lineHeight: 22 });
    const sizes = CHAT_TEXT_SIZES.map((s) => CHAT_TEXT[s].fontSize);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  test("the system's text size still grows the words and the name, up to twice", async () => {
    expect(CHAT_TEXT_MAX_SCALE).toBe(2);
    const words = await read("chat/MessageText.tsx");
    expect(words).toContain("const base = small ? null : look.text;");
    // The person's own bubble a point under it (`.mine`), on the same scale.
    expect(words).toContain(
      "const sized = base && mine ? { fontSize: base.fontSize - 1, lineHeight: base.lineHeight - 3 } : base;",
    );
    expect(words).toContain("const fit = sized ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {};");
    // Outside a conversation (a task's text, a document) the page's own body, as before.
    expect(words).toContain("(sized ?? styles.line)");
    for (const file of ["chat/MessageText.tsx", "chat/MessageRow.tsx", "chat/LiveRows.tsx", "chat/MessageSpans.tsx"])
      expect(await read(file)).not.toContain("allowFontScaling={false}");
    expect(await read("chat/MessageRow.tsx")).toContain(
      "maxFontSizeMultiplier={nameSize ? CHAT_TEXT_MAX_SCALE : undefined}",
    );
  });

  test("every conversation reads the step from its look, and Conversa saves it on the server with a preview", async () => {
    expect(await read("chat/look.ts")).toContain("const text = CHAT_TEXT[textSizeOf(org?.chatPrefs)];");
    expect(await read("chat/look.ts")).toMatch(/ROW_LOOK_DEFAULT: RowLook = \{[^}]*\btext: null,?\s*\}/);
    const page = await read("me/ChatLookPage.tsx");
    // A stepped slider (small A, five steps, big A) the preview follows while it moves; saved when it lands.
    expect(page).toContain("save({ textSize: v })");
    expect(page).toContain("<ChatPreview style={style} tone={tone} size={shownSize} dm={dm} />");
    expect(page).toContain('accessibilityRole="adjustable"');
    expect(page).toContain("accessibilityValue={{ text: labels[value] }}");
    expect(page).toContain("{labels[DEFAULT_TEXT_SIZE]}");
    expect(page).toContain('t("settings.account.chat.textSizePhone")');
  });

  test("the time beside the name and code follow the step, capped as the words", async () => {
    // At the default (15.5 on 24): the time small beside the name (the mockups' 11.5), code two points under the words.
    expect(chatTimeOf(CHAT_TEXT.md).fontSize).toBe(11.5);
    expect(chatCodeOf(CHAT_TEXT.md)).toEqual({ fontSize: 13.5, lineHeight: 23 });
    // Capped as the name is: an uncapped time grows past the name and the words at the system's largest sizes.
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("const timeSize = look.text ? chatTimeOf(look.text) : undefined;");
    expect(row).toContain("maxFontSizeMultiplier={timeSize ? CHAT_TEXT_MAX_SCALE : undefined}");
    // A receipt at the end of someone else's name line centres on that line, as tall as the name's at every step.
    expect(row).toContain("[styles.whoMark, nameSize ? { height: nameSize.lineHeight } : null]");
    const card = await read("chat/CodeCard.tsx");
    expect(card).toContain("sized ? chatCodeOf(sized) : null");
    expect(card).toContain("maxFontSizeMultiplier={sized ? CHAT_TEXT_MAX_SCALE : undefined}");
    expect(await read("chat/MessageSpans.tsx")).toContain("{ fontSize: chatCodeOf(sized).fontSize }");
  });

  test("a table's cells grow and shrink with the words, by the same points, the default table as it is", async () => {
    for (const os of ["ios", "android"] as const) {
      const { subhead, footnote } = typeScale(os);
      for (const step of CHAT_TEXT_SIZES) {
        const by = CHAT_TEXT[step].fontSize - CHAT_TEXT.md.fontSize;
        for (const cell of [subhead, footnote]) {
          const grown = chatCellOf(cell, CHAT_TEXT[step]);
          expect(grown.fontSize).toBe(cell.fontSize + by);
          expect(grown.lineHeight - cell.lineHeight).toBe(Math.round(by * 1.4));
          expect(grown.lineHeight).toBeGreaterThan(grown.fontSize);
        }
      }
      expect(chatCellOf(subhead, CHAT_TEXT.md)).toEqual({ fontSize: subhead.fontSize, lineHeight: subhead.lineHeight });
    }
    const spans = await read("chat/MessageSpans.tsx");
    expect(spans).toContain('sized ? chatCellOf(variantStyle(head ? "label" : "subhead"), sized) : null');
    expect(spans).toContain("maxFontSizeMultiplier={sized ? CHAT_TEXT_MAX_SCALE : undefined}");
  });
});
