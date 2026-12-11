import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");
const mobileSrc = resolve(here, "../../src");

function readMobile(rel: string): string {
  return readFileSync(resolve(mobileSrc, rel), "utf8");
}

function readRepo(rel: string): string {
  return readFileSync(resolve(repoRoot, rel), "utf8");
}

describe("mobile hybrid Vidro message UX", () => {
  test("restores hybrid Vidro bubbles while keeping full-width bareRow cards below agent replies", () => {
    const messageRow = readMobile("features/chat/MessageRow.tsx");
    const chatLook = readMobile("features/me/ChatLookPage.tsx");

    expect(messageRow).toContain(
      "const inBubble = bubbled && Boolean(body) && !brainWait && !deviceWait && !choiceReply;",
    );
    expect(messageRow).toContain("const agentFrame = bubbled && isAgent && !mentionsMe;");
    expect(messageRow).toContain("agentFrame && lookRows.bareRow,");
    expect(messageRow).not.toContain("editorial={");

    expect(chatLook).toContain("const theirsGlass = bubbleGlass(scheme, false);");
    expect(chatLook).toContain("otherCorner: { borderTopLeftRadius: 4 }");
    expect(chatLook).toContain("stampRoom(line.time, false)");
  });

  test("parses Markdown horizontal dividers in logic.ts and renders hairline dividers in MessageText.tsx", () => {
    const logic = readMobile("features/chat/logic.ts");
    const messageText = readMobile("features/chat/MessageText.tsx");

    expect(logic).toContain('| { kind: "divider" }');
    expect(logic).toContain('out.push({ kind: "divider" });');
    expect(messageText).toContain('case "divider":');
    expect(messageText).toContain("StyleSheet.hairlineWidth");
  });

  test("ChannelDraftPart and approval email previews use structured Vidro cards, pill metadata, MessageText, and solid bottom sheets", () => {
    const studioParts = readMobile("features/blocks/StudioParts.tsx");
    const approvalParts = readMobile("features/approvals/parts.tsx");
    const draftSheet = readMobile("features/approvals/ApprovalDraftSheet.tsx");
    const cards = readMobile("features/chat/cards.tsx");
    const approvalSheet = readMobile("features/approvals/ApprovalSheet.tsx");

    expect(studioParts).toContain("calmCardSurface(scheme)");
    expect(studioParts).toContain("p.words.fromLabel");
    expect(studioParts).toContain("p.words.toLabel");
    expect(studioParts).toContain("p.words.draftBadge");
    expect(studioParts).toContain("<MessageText body={p.text} small selectable={false} />");
    expect(studioParts).toContain("<Sheet open={editing && p.editable} onClose={() => setEditing(false)} solid>");
    expect(studioParts).toContain("Clipboard.setStringAsync");

    expect(approvalParts).toContain("calmCardSurface(scheme)");
    expect(approvalParts).toContain("previewDivider");
    expect(approvalParts).toContain("<MessageText body={a.email.body} small selectable={false} />");
    expect(approvalParts).toContain("<MessageText body={email.body} small selectable={false} />");

    expect(draftSheet).toContain("@talos/client/lib/approval-draft");
    expect(draftSheet).toContain("export function useMobileDraftButton");
    expect(draftSheet).toContain("export function ApprovalDraftPreview");
    expect(draftSheet).toContain("<Sheet open={open} onClose={() => setOpen(false)} solid>");

    expect(cards).toContain("ApprovalDraftPreview");
    expect(cards).toContain("useMobileDraftButton");
    expect(cards).toContain("disabled={pending || refusing || draft.blocked}");

    expect(approvalSheet).toContain("ApprovalDraftPreview");
    expect(approvalSheet).toContain("useMobileDraftButton");
    expect(approvalSheet).toContain("disabled={draft.blocked}");
  });

  test("SpecBlock row with 2+ cards renders a horizontal snap carousel with pagination dots", () => {
    const specBlock = readMobile("features/blocks/SpecBlock.tsx");

    expect(specBlock).toContain('if (p.parts.length >= 2 && p.parts.every((child) => child.kind === "card"))');
    expect(specBlock).toContain("return <RowCarousel parts={p.parts} values={values} accent={accent} />;");
    expect(specBlock).toContain("function RowCarousel(");
    expect(specBlock).toContain("snapToInterval={step}");
    expect(specBlock).toContain('decelerationRate="fast"');
  });

  test("engine says when a visual block fits where show_block is offered, and in show_block's description", () => {
    // system[0] names no tool (docs/adr/doug-0142): the trigger is said with the capabilities it belongs to.
    const capabilitiesTs = readRepo("packages/engine/src/capabilities.ts");
    const blocksTs = readRepo("packages/engine/src/blocks.ts");

    expect(capabilitiesTs).toContain("`show_block` (`channel_draft`, `compare`, `checklist`, `meeting_actions`)");
    expect(blocksTs).toContain("an email/WhatsApp/post draft with `channel_draft`");
    expect(blocksTs).toContain(
      '{"type":"channel_draft","channel":"email|linkedin|whatsapp","from","to","subject","attachment","tones":[{"label","text"}],"text","editable":true}',
    );
  });

  test("message UX views follow mobile rendering rules (no BlurView, no allowFontScaling={false}, and no boxShadow on touched cards)", () => {
    const files = [
      "features/chat/MessageRow.tsx",
      "features/chat/MessageText.tsx",
      "features/me/ChatLookPage.tsx",
      "features/approvals/ApprovalDraftSheet.tsx",
      "features/approvals/ApprovalSheet.tsx",
      "features/approvals/parts.tsx",
      "features/chat/cards.tsx",
      "features/blocks/StudioParts.tsx",
      "features/blocks/SpecBlock.tsx",
    ];
    for (const rel of files) {
      const src = readMobile(rel);
      expect(src).not.toContain("allowFontScaling={false}");
      expect(src).not.toContain("BlurView");
    }
    for (const rel of [
      "features/chat/MessageText.tsx",
      "features/approvals/ApprovalDraftSheet.tsx",
      "features/approvals/ApprovalSheet.tsx",
      "features/approvals/parts.tsx",
      "features/chat/cards.tsx",
      "features/blocks/StudioParts.tsx",
    ]) {
      expect(readMobile(rel)).not.toContain("boxShadow");
    }
  });
});
