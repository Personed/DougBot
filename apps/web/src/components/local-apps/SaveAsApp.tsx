import type { LocalApp } from "@talos/client";
import { useSaveLocalApp } from "@talos/client";
import { Button } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useLocalAppsOn } from "@/components/SidebarSetup";
import { useToast } from "@/lib/toast";
import { useLocalAppError, useLocalAppsWords } from "./words";

/** Hook wrapping saving an agent HTML page or HTML Live Block into a standalone workspace Mini-App. */
export function useSaveAsAppAction(orgId: string, artifactId: string, onSaved?: (app: LocalApp) => void) {
  const navigate = useNavigate();
  const toast = useToast();
  const say = useLocalAppError();
  const save = useSaveLocalApp(orgId);

  const run = async () => {
    try {
      const { app } = await save.mutateAsync({ artifactId });
      if (onSaved) {
        onSaved(app);
      } else {
        await navigate({ to: "/org/$orgId/apps/$appId", params: { orgId, appId: app.id } });
      }
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  return { run, isPending: save.isPending };
}

/**
 * Action button shown on agent-created HTML pages and HTML Live Blocks to install/save them as Mini-Apps.
 */
export function SaveAsApp({
  orgId,
  artifactId,
  size = "sm",
  variant = "ghost",
  compact = false,
  onSaved,
}: {
  orgId: string;
  artifactId: string;
  size?: "sm" | "md";
  variant?: "ghost" | "default";
  compact?: boolean;
  onSaved?: (app: LocalApp) => void;
}) {
  const localAppsOn = useLocalAppsOn();
  const w = useLocalAppsWords();
  const { run, isPending } = useSaveAsAppAction(orgId, artifactId, onSaved);
  if (!localAppsOn) return null;
  return (
    <Button
      type="button"
      size={size}
      variant={variant}
      icon="layers"
      loading={isPending}
      disabled={isPending}
      title={w.saveAsApp}
      aria-label={w.saveAsApp}
      onClick={() => void run()}
    >
      {compact ? null : isPending ? w.saving : w.saveAsApp}
    </Button>
  );
}
