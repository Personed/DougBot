import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

/*
 * The iPhone QA of 6 December 2026: a PDF card read "Carregando" for minutes and a tap did nothing, and #general showed
 * Bia's initial "B" as its face. The rules are shared with the web (`@talos/client/lib/preview-wait`,
 * `@talos/client/lib/group-faces`, tested in packages/client); this holds the phone to them.
 */
describe("a file's preview gives way to the file's row", () => {
  test("a message's file tile: tappable while it loads, the file's row past the wait or on a failure", () => {
    const tile = src("features/files/AttachmentTile.tsx");
    expect(tile).toContain("const gaveWay = usePreviewGivesWay(!detail, failed, PREVIEW_WAIT_MS, `tile:");
    expect(tile).toContain("if ((detail && !covered) || (!detail && gaveWay))");
    // Opening needs no details: the file screen and the picture viewer load the file by its id.
    expect(tile).not.toContain("if (!detail) return;");
    expect(tile).not.toContain("disabled={!detail}");
  });

  test("a video pressed whose link doesn't come: the file's tile", () => {
    expect(src("features/files/MessageFiles.tsx")).toContain(
      "usePreviewGivesWay(pressed && !source, failed || link.isError, PREVIEW_WAIT_MS, `video:",
    );
  });

  test("the file screen: a PDF, a picture or a video that doesn't draw becomes the file's card", () => {
    const viewer = src("features/files/DocumentViewer.tsx");
    // iOS draws a PDF in a web view: its load's end, its errors and the wait all count.
    expect(viewer).toContain("onLoadEnd={() => setDrawn(true)}");
    expect(viewer).toContain("onError={() => setBroken(true)}");
    expect(viewer).toContain("usePreviewGivesWay(!drawn, broken || link.isError, VIEW_WAIT_MS)");
    expect(viewer).toContain("<WebPdf detail={detail} onFailed={fail} />");
    expect(viewer).toContain("usePreviewGivesWay(!drawn, failed || link.isError, VIEW_WAIT_MS)");
    expect(viewer).toContain("usePreviewGivesWay(!source, failed || link.isError, VIEW_WAIT_MS)");
    // Its details stalled: said past the wait, with Tentar de novo, never a spinner for good.
    expect(viewer).toContain("const stalled = usePreviewGivesWay(true, false, VIEW_WAIT_MS);");
    expect(viewer).toContain('label={t("mobile.common.retry")} onPress={onRetry}');
    expect(src("features/files/PdfPages.tsx")).toContain(
      "usePreviewGivesWay(!pdf.data, pdf.isError || pdf.data?.pages.length === 0, VIEW_WAIT_MS)",
    );
  });
});

describe("a group's face", () => {
  test("its photo, else two of its agents, else the '#': never one face alone nor a person's", () => {
    const photo = src("features/shared/GroupPhoto.tsx");
    expect(photo).toContain("faces.length >= GROUP_FACES");
    expect(photo).toContain("if (!first || !second) return null;");
    expect(photo).not.toContain("if (!second) return <Face");
    // The list's row and the conversation's header pick the faces by the shared rule.
    expect(src("features/chats/RowFace.tsx")).toContain("groupFaces(roster.data ?? [], {");
    const chat = src("features/chat/ChatScreen.tsx");
    expect(chat).toContain("groupFacesOf(roster.data ?? [], {");
    expect(chat).toContain("<GroupPhoto icon={channel.icon} size={34} faces={groupFaces} />");
  });
});
