import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A file of the app's chat, as text: the row and its tools live in components the tests can't render. */
const source = (path: string) => readFileSync(join(import.meta.dir, "../../src/features/chat", path), "utf8");

describe("the work behind a reply: a card for long work, one quiet line for a quick reply (ADR doug-0046)", () => {
  test("the row decides with the shared rule and keeps the screens' trails inside what folds", () => {
    const row = source("MessageRow.tsx");
    expect(row).toContain('from "@talos/client/lib/reply-details"');
    expect(row).toContain("replyLook(org, {");
    // Shown only for a person who turned it on; otherwise inside the card's "Passos" or the line, opened on a tap.
    expect(row).toContain("{workShown ? trailCards : null}");
    const fold = row.slice(row.indexOf("<WorkFold"), row.indexOf("</WorkFold>"));
    expect(fold).toContain("{trailCards}");
    expect(fold).toContain("<TurnTools");
    expect(fold).toContain("<SavedTools");
    expect(fold.match(/inDetails/g)?.length).toBe(2);
  });

  test("long work's card holds what it delivered; otherwise the proof keeps its own line, never twice", () => {
    const row = source("MessageRow.tsx");
    expect(row).toContain("chips: <ProofLine message={m} />,");
    expect(row).toContain('{isAgent && (calm || workLook !== "card") ? <ProofLine message={m} /> : null}');
    expect(row).toContain("title: replyCardDone(t, replyDurationMs(meta)),");
    expect(row).toContain(": replyLineText(t, { done: true, steps: stepCount })");
    // A turn still open (waiting, paused) never reads "✓ Feito".
    expect(row).toContain("done={!runOpen}");
    // A long work's quiet status line is its own, under the anchor, with its plan and Parar.
    const line = source("WorkLine.tsx");
    expect(line).toContain("<AnchorWorkLine");
    expect(line).toContain("<PlanSteps plan={work.plan} />");
    expect(line).toContain('{t("work.stop")}');
  });

  test("calm chat (ADR doug-0046 addendum 2026-12-04): no pair, no stand-in lines, no receipts, deliverables only", () => {
    const row = source("MessageRow.tsx");
    expect(row).toContain("const calm = calmChat(org);");
    expect(row).toContain("!calm && isAgent && m.author.id && paired.length > 0 ? (");
    expect(row).toContain(
      "{!calm && isAgent && meta?.speedFallback === true ? <SpeedFallbackLine message={m} /> : null}",
    );
    expect(row).toContain("{!calm && isAgent && standIn ? <ModelStandInLine message={m} text={standIn} /> : null}");
    expect(row).toContain("{!calm && isAgent ? <TeamChecks message={m} /> : null}");
    expect(row).toContain("{!calm && isAgent && m.actions?.length ? <Receipts");
    expect(row).toContain("delivered: m.local ? 0 : (calm ? calmProofOf : proofOf)(meta).length,");
    expect(source("ProofLine.tsx")).toContain("const items = (calm ? calmProofOf : proofOf)(message.meta);");
    // At work (a run, or a long work at work or in line): three small dots, never the step, its clock, "ver" or Parar.
    const live = source("LiveRows.tsx");
    const calmStart = live.indexOf("if (org && calmChat(org) && (agents.length > 0 || busy))");
    const calmEnd = live.indexOf("if (entries.length === 0)", calmStart);
    expect(calmStart).toBeGreaterThanOrEqual(0);
    expect(calmEnd).toBeGreaterThan(calmStart);
    const calm = live.slice(calmStart, calmEnd);
    expect(calm).toContain("<TypingDots color={c.greenText} calm />");
    expect(calm).not.toContain("LineStop");
    expect(calm).not.toContain("took");
    expect(live).toContain("calmBubble: {");
    expect(live).toContain("dotCalm: { width: 6, height: 6, borderRadius: 3 },");
    expect(source("ChatScreen.tsx")).toContain("busy: longBusy,");
    // Background work: nothing in the conversation but a failure, and no bar over the composer.
    expect(row).toContain("workAnchorBody(t, said, meta, m.longWork, { calm })");
    const screen = source("ChatScreen.tsx");
    expect(screen).toContain("silentWorkAnchor(org, m)");
    expect(screen).toContain("const busyWork = worksHere.find(");
    const work = source("WorkLine.tsx");
    expect(work).toContain("calm: calmChat(org),");
    expect(work).toContain("if (!view) return null;");
    expect(work).toContain("if (calmChat(org)) return null;");
    // The connector card and the question card.
    expect(source("../ai/OfferCard.tsx")).toContain('{t("actionCard.connect_app.connector")}');
    const cards = source("cards.tsx");
    expect(cards).toContain("{choiceLetter(i)}");
    expect(cards).toContain('{t("question.answerHere")}');
    expect(cards).toContain('accessibilityLabel={t("question.skip")}');
  });

  test("the card's steps and the line start closed and come back as they were left", () => {
    const card = source("ReplyCard.tsx");
    expect(card.match(/useState\(\(\) => keptOpen\(keep\)\)/g)?.length).toBe(2);
    // The card's "Passos", the done receipt's (its quiet line) and the quick reply's line.
    expect(card.match(/accessibilityState=\{\{ expanded: open \}\}/g)?.length).toBe(3);
  });

  test("simple screens: a step names no tool and opens on nothing it ran, got or gave", () => {
    const tools = source("ToolCalls.tsx");
    const simple = tools.slice(
      tools.indexOf("if (simple)\n    return {"),
      tools.indexOf("  return {\n    key: l.key,"),
    );
    expect(simple).toContain("hint: null");
    expect(simple).toContain("label: toolPhrase(t, l, locale, true)");
    expect(simple).not.toContain("detail");
  });

  test("the working line asks for lay words on simple screens", () => {
    expect(source("LiveRows.tsx")).toContain("barStep(t, away, i18n.language, now, !org || simpleScreens(org))");
  });
});

describe("pages that hid instructions for AI agents (ADR 0117, addendum)", () => {
  test("the line sits under every agent's reply, outside what folds, with the shared words", () => {
    const row = source("MessageRow.tsx");
    expect(row).toContain("{isAgent ? <HiddenInstructionsLine message={m} /> : null}");
    const fold = row.slice(row.indexOf("<WorkFold"), row.indexOf("</WorkFold>"));
    expect(fold).not.toContain("HiddenInstructionsLine");
    expect(source("HiddenInstructionsLine.tsx")).toContain('from "@talos/client/lib/hidden-instructions"');
  });
});
