import { instanceQuery, type ServerUpdate, useRequestServerUpdate, useServerUpdate } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { CLOUD_SERVER, originOf } from "@talos/client/lib/server";
import { Alert, Button, Dialog, DialogBody, DialogFooter, GroupHeading } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { CommandBlock } from "./machine-bits";

/**
 * What the owner runs once in TALOS's folder on the server to turn the button on (`/install/doug-update.sh`). The
 * download too under `sudo`: an install made as the administrator keeps its folder (`/opt/talos`) to root.
 */
export function updaterCommand(serverOrigin?: string | null): string {
  const base = originOf(serverOrigin ?? "") ?? CLOUD_SERVER;
  return `sudo curl -fsSL ${base}/install/doug-update.sh -o doug-update.sh && sudo sh doug-update.sh install`;
}

const short = (commit: string | null) => (commit ? commit.slice(0, 7) : "");

/** The button shows while there is something to install or an update to follow. */
export const updateShown = (u: ServerUpdate | null | undefined): u is ServerUpdate =>
  Boolean(u && (u.available || u.state === "requested" || u.state === "updating" || u.state === "failed"));

/**
 * The owner's update button (docs/adr/doug-0063-update-from-the-app.md): at the sidebar's foot when a newer TALOS is
 * published, opening what it brings and "Atualizar agora". Nothing for anyone else (the server answers 404).
 */
export function ServerUpdateButton({ className }: { className?: string }) {
  const { t } = useTranslation();
  const update = useServerUpdate().data;
  const [open, setOpen] = useState(false);
  if (!updateShown(update)) return null;
  return (
    <>
      <Button
        variant="ghost"
        iconOnly
        icon="update"
        className={className}
        data-state={update.state}
        aria-label={t("serverUpdate.title")}
        title={t("serverUpdate.title")}
        onClick={() => setOpen(true)}
      />
      <ServerUpdateDialog open={open} onClose={() => setOpen(false)} update={update} />
    </>
  );
}

export function ServerUpdateDialog({
  open,
  onClose,
  update,
}: {
  open: boolean;
  onClose: () => void;
  update: ServerUpdate;
}) {
  const { t } = useTranslation();
  const ask = useRequestServerUpdate();
  const instance = useQuery(instanceQuery(useApi())).data;
  const command = updaterCommand(instance?.url ?? (typeof window === "undefined" ? null : window.location.origin));
  const busy = update.state === "requested" || update.state === "updating";
  const version = update.current
    ? t("serverUpdate.from", { from: short(update.current), to: short(update.latest) })
    : t("serverUpdate.to", { to: short(update.latest) });
  const stateLine =
    update.state === "requested"
      ? t("serverUpdate.requested")
      : update.state === "updating"
        ? t("serverUpdate.updating")
        : null;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("serverUpdate.title")}
      subtitle={update.latest ? version : undefined}
      description={t("serverUpdate.what")}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody className="server-update">
        {stateLine && <Alert tone="neutral">{stateLine}</Alert>}
        {update.state === "failed" && <Alert>{t("serverUpdate.failed")}</Alert>}
        {ask.error && <Alert>{errorText(t, ask.error)}</Alert>}
        {update.changes.length > 0 && (
          <section className="server-update__changes">
            <GroupHeading title={t("serverUpdate.changes")} level={3} />
            <ul>
              {update.changes.map((line, i) => (
                // Commit subjects repeat across merges at times: the place keeps the key unique.
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
                <li key={i}>{line}</li>
              ))}
            </ul>
          </section>
        )}
        {!update.updater && (
          <section className="server-update__setup">
            <p>{t("serverUpdate.setup")}</p>
            <CommandBlock command={command} labelled />
          </section>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          {t("common.close")}
        </Button>
        <Button
          type="button"
          variant="primary"
          icon="update"
          disabled={!update.updater || !update.available || busy || ask.isPending}
          loading={ask.isPending}
          onClick={() => ask.mutate()}
        >
          {t("serverUpdate.now")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
