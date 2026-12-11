import type { DashboardSummary } from "@talos/client";
import { useDarkTheme, widgetTileVars } from "@talos/ui";
import { BOARD_COLUMNS } from "@talos/ui/widgets/spec";
import { useOrg } from "@/components/org-context";
import { botColorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";

/** An empty board's plates: two narrow over one wide. */
const EMPTY_SPANS = [BOARD_COLUMNS / 2, BOARD_COLUMNS / 2, BOARD_COLUMNS];

/**
 * A board's thumbnail on the Dashboards list (ADR 0135 §14): its first widgets as small tiles, each in the tones of
 * the agent that looks after it (its bot's color, as its charts take it), as wide as the widget. An empty board
 * shows the quiet plates of a board to come, never a dashed cut-out (it reads as a place to drop a file). Decorative: the card's title and line say what it is.
 */
export function DashboardThumb({ thumbs }: { thumbs: DashboardSummary["thumbs"] }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const dark = useDarkTheme();
  return (
    <span className="db-thumb" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${BOARD_COLUMNS}, 1fr)` }}>
      {thumbs.length === 0
        ? EMPTY_SPANS.map((span, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing
            <i key={i} className="db-thumb__tile db-thumb__tile--empty" style={{ gridColumn: `span ${span}` }} />
          ))
        : thumbs.map((thumb, i) => (
            <i
              // biome-ignore lint/suspicious/noArrayIndexKey: the first widgets in their order, never reordered here
              key={i}
              className="db-thumb__tile"
              style={{
                gridColumn: `span ${thumb.w}`,
                ...widgetTileVars(botColorOf(dir.anyAgent(thumb.agentId)), dark),
              }}
            />
          ))}
    </span>
  );
}
