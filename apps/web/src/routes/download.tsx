import { createFileRoute } from "@tanstack/react-router";
// Doug: from system.ts, not guide.tsx: route files load with the first screen.
import { type InstallSystem, systemOfParam } from "@/components/install/system";
import { DownloadPage } from "@/pages/DownloadPage";

/**
 * The desktop app's download page, public on every server (ADR 0036 §10): the newest build for this computer's
 * system, why the system asks the first time (beta), and each step with a drawing. `?system=mac|windows|linux` opens
 * another system's steps, and `&arch=arm64` its ARM64 build (the "Full step by step" link under a download says
 * which one was picked).
 */
export const Route = createFileRoute("/download")({
  validateSearch: (search: Record<string, unknown>): { system?: InstallSystem; arch?: "arm64" | "x64" } => {
    const system = systemOfParam(search.system);
    const arch = search.arch === "arm64" || search.arch === "x64" ? search.arch : undefined;
    return { ...(system ? { system } : {}), ...(arch ? { arch } : {}) };
  },
  component: function Download() {
    const { system, arch } = Route.useSearch();
    return <DownloadPage initial={system} initialArm={arch === "arm64" ? true : arch === "x64" ? false : undefined} />;
  },
});
