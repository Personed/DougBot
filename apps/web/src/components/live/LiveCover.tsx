import type { ArtifactContent, ArtifactLiveContent, LivePresent, PresenceSummary } from "@talos/client";
import { useApi, useLivePresence } from "@talos/client";
import { joinNames } from "@talos/client/lib/format";
import { colName } from "@talos/live";
import { type SlidesPreview, THEMES } from "@talos/live/slides";
import { type SheetPreview, sheetList, sheetLocale } from "@talos/live/spreadsheet";
import { AvatarStack, cx } from "@talos/ui";
import { type CSSProperties, createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { CanvasMini } from "./canvas/CanvasMini";
import { DocCover } from "./document/DocCover";
import { relocalize } from "./live-cover-helpers";
import { PeerFace, usePeerLooks } from "./peers";
import { SlideThumb } from "./slides/SlideThumb";
import "./covers.css";

export { relocalize };

/**
 * Live files drawn small (ADR 0196 §7, §9), from the preview the server keeps with each file: a spreadsheet's first
 * cells on its grid, a presentation's first slide, a canvas's map, a document's first page (ADR 0200); and the faces
 * of who is in the file now. The Drive's cards and rows (`DrivePreview`) and the cards in messages (`ArtifactCard`)
 * draw these.
 */

export type LiveCoverSize = "sm" | "md" | "lg" | "tile";

/** The faces a cover shows before it stops (who else is in the file). */
export const HERE_FACES = 3;

/** Who is in each of the files on screen, asked once for all of them (the Drive's page). */
const PresenceContext = createContext<{ ids: ReadonlySet<string>; summary: PresenceSummary | undefined } | null>(null);

/**
 * Asks who is in the live files among `ids` in one request for the whole page (refreshed every 15 seconds and when a
 * conversation says someone came or left); the covers inside read from it.
 */
export function LivePresenceScope({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
  const { org } = useOrg();
  const query = useLivePresence(org.id, ids);
  const value = useMemo(() => ({ ids: new Set(ids), summary: query.data }), [ids, query.data]);
  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
}

/** Who is in the file now, but the person reading (a page's scope, else a request of its own). */
export function useHere(fileId: string): LivePresent[] {
  const { org, me } = useOrg();
  const scope = useContext(PresenceContext);
  const inScope = Boolean(scope?.ids.has(fileId));
  const own = useLivePresence(org.id, inScope ? [] : [fileId], { enabled: !inScope });
  const list = (inScope ? scope?.summary : own.data)?.[fileId] ?? [];
  return list.filter((p) => !(p.kind === "person" && p.id === me.user.id));
}

/** Up to three faces of who is in the file now (an agent's alive while it edits), at the cover's bottom right. */
export function HereFaces({ fileId, className }: { fileId: string; className?: string }) {
  const { t } = useTranslation();
  const here = useHere(fileId);
  const looks = usePeerLooks();
  if (here.length === 0) return null;
  const label = t("live.shell.presence.inNow", {
    names: joinNames(
      here.map((p) => looks(p).name),
      t,
    ),
  });
  return (
    <AvatarStack className={cx("lf-here", className)} role="img" aria-label={label}>
      {here.slice(0, HERE_FACES).map((p) => {
        const look = looks(p);
        return (
          <PeerFace
            key={`${p.kind}:${p.id}`}
            user={{ kind: p.kind, id: p.id }}
            name={look.name}
            size="xs"
            working={p.kind === "agent" && p.mode === "editing"}
          />
        );
      })}
    </AvatarStack>
  );
}

/** What a live file's cover draws from: a kind's preview, or a document's (ADR 0200). */
export type LiveCoverContent = ArtifactLiveContent | Extract<ArtifactContent, { kind: "document" }>;

/** A live file's cover: what it holds, drawn small, and who is in it now. */
export function LiveCover({
  content,
  fileId,
  size = "md",
  here = true,
}: {
  content: LiveCoverContent;
  fileId: string;
  size?: LiveCoverSize;
  /** The faces of who is in it (off where the row shows them itself, or the box is too small). */
  here?: boolean;
}) {
  const body =
    content.kind === "document" ? (
      <DocCover preview={content.preview} markdown={content.markdown} fileId={fileId} tiny={size === "sm"} />
    ) : content.kind === "spreadsheet" ? (
      size === "tile" ? (
        <SheetListCover preview={content.preview} />
      ) : (
        <SheetCover preview={content.preview} tiny={size === "sm"} />
      )
    ) : content.kind === "slides" ? (
      <SlidesCover preview={content.preview} fileId={fileId} />
    ) : (
      <div className="lf-cover lf-cover--canvas">
        <CanvasMini preview={content.preview} fileId={fileId} />
      </div>
    );
  return (
    <>
      {body}
      {here && size !== "sm" && <HereFaces fileId={fileId} />}
    </>
  );
}

// ── Spreadsheet ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Rows and columns a cover draws at most (what the preview keeps: 12 by 8). */
const SHEET_ROWS = 12;
const SHEET_COLS = 8;
const DEFAULT_WIDTH = 100;

/**
 * A spreadsheet's first cells on its own grid, as it shows them: the column letters and row numbers, the cells' words
 * in the reader's language, bold and aligned as they are, the columns in their widths. The list's small thumbnail
 * draws the grid's lines only.
 */
function SheetCover({ preview, tiny }: { preview: SheetPreview; tiny: boolean }) {
  const { i18n } = useTranslation();
  const locale = useMemo(() => sheetLocale(i18n.language), [i18n.language]);
  if (tiny) return <div className="lf-cover lf-cover--sheet lf-cover--tiny" />;
  const rows = Math.max(SHEET_ROWS, preview.rows.length);
  const cols = Math.max(SHEET_COLS, preview.widths.length);
  const widths = Array.from({ length: cols }, (_, c) => preview.widths[c] ?? DEFAULT_WIDTH);
  return (
    <div className="lf-cover lf-cover--sheet">
      <table className="lf-mini-grid">
        <colgroup>
          <col className="lf-mini-grid__num" />
          {widths.map((w, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed grid of columns.
            <col key={c} style={{ "--w": String(w) } as CSSProperties} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="lf-mini-grid__corner" />
            {widths.map((_, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed grid of columns.
              <th key={c}>{colName(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed grid of rows.
            <tr key={r}>
              <th>{r + 1}</th>
              {widths.map((_, c) => {
                const text = preview.rows[r]?.[c] ?? "";
                return (
                  <td
                    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed grid of cells.
                    key={c}
                    className={preview.bold[r]?.[c] ? "is-b" : undefined}
                    data-align={preview.align?.[r]?.[c] ?? undefined}
                  >
                    {text ? relocalize(text, locale) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Rows a message's card lists before "+ N rows". */
const LIST_ROWS = 5;

/**
 * A spreadsheet in a message's card: its rows as a list the reader reads whole, never a grid drawn small. While the
 * card is wide the cells stand in columns under the header's names; when it is narrow each row is its label and its
 * words, the rest of its cells in a quiet line under them (`covers.css`, a container query).
 */
function SheetListCover({ preview }: { preview: SheetPreview }) {
  const { t, i18n } = useTranslation();
  const locale = useMemo(() => sheetLocale(i18n.language), [i18n.language]);
  const list = useMemo(() => sheetList(preview, LIST_ROWS), [preview]);
  const shown = (text: string) => (text ? relocalize(text, locale) : "");
  const { header, hasLead, rows, more } = list;
  return (
    <div className="lf-cover lf-cover--sheet lf-sheet">
      {rows.length > 0 && (
        <table className="lf-sheet__table">
          {header && (
            <thead>
              <tr>
                {hasLead && <th className="lf-sheet__lead">{shown(header.lead)}</th>}
                <th>{shown(header.main)}</th>
                {header.rest.map((name, k) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the sheet's columns, in order.
                  <th key={k} className="lf-sheet__rest">
                    {shown(name)}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((row, r) => {
              const quiet = row.rest.filter(Boolean).map(shown).join(" · ");
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the sheet's rows, in order.
                <tr key={r}>
                  {hasLead && (
                    <td className="lf-sheet__lead">
                      {row.lead && (
                        <span className="lf-sheet__tag" data-tone={row.leadTone}>
                          {shown(row.lead)}
                        </span>
                      )}
                    </td>
                  )}
                  <td className="lf-sheet__main" data-align={row.mainAlign}>
                    {shown(row.main)}
                    {quiet && <span className="lf-sheet__quiet">{quiet}</span>}
                  </td>
                  {row.rest.map((text, k) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the sheet's columns, in order.
                    <td key={k} className="lf-sheet__rest" data-align={row.restAlign[k]}>
                      {shown(text)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {more.count > 0 && (
        <p className="lf-sheet__more">
          {t("artifacts.moreRows", { count: more.count })}
          {more.atLeast ? "+" : ""}
        </p>
      )}
    </div>
  );
}

// ── Slides ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The width of an element, followed as it changes (0 until known). */
function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, width];
}

/** A presentation's first slide, itself drawn small (never a picture of it), on the cover's sunken ground. */
function SlidesCover({ preview, fileId }: { preview: SlidesPreview; fileId: string }) {
  const api = useApi();
  const { org } = useOrg();
  const [ref, width] = useWidth<HTMLDivElement>();
  const first = preview.first;
  // An empty deck still shows its theme's ground.
  const ground = (THEMES[preview.theme] ?? THEMES.sky).colors.bg;
  return (
    <div className="lf-cover lf-cover--slides">
      <div ref={ref} className="lf-cover__slide" style={{ background: ground }}>
        {first && width > 0 ? (
          <SlideThumb
            slide={first}
            theme={preview.theme}
            width={width}
            imageUrl={(asset) => api.live.assetUrl(org.id, fileId, asset)}
          />
        ) : null}
      </div>
    </div>
  );
}
