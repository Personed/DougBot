import type { CliMcpWriteView } from "@talos/client";
import { CLI_MCP_ENGINE_NAMES } from "@talos/client/lib/cli-mcps";
import { Chip } from "@talos/ui";

/** What a write did on each CLI: its name, done or not, and the computer's words when not. */
export function WriteResults({
  result,
  lead,
  ok,
  failed,
}: {
  result: CliMcpWriteView;
  lead: string;
  ok: string;
  failed: string;
}) {
  return (
    <div className="cmcp-results" role="status">
      <p className="small">{lead}</p>
      <ul className="cmcp-results__list">
        {result.results.map((r) => (
          <li key={r.engine} className="cmcp-results__row">
            <b>{CLI_MCP_ENGINE_NAMES[r.engine]}</b>
            <Chip icon={r.ok ? "check" : "alert"} tone={r.ok ? "done" : "neutral"}>
              {r.ok ? ok : failed}
            </Chip>
            {!r.ok && r.error && <span className="small muted cmcp-results__why">{r.error}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
