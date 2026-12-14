import type { PortalItem } from "@talos/client";
import { useSchedulePortalItem } from "@talos/client";
import {
  PORTAL_ZONE,
  portalAhead,
  portalErrorText,
  portalSendDate,
  portalSendIn,
  portalWallIn,
  portalWhen,
  zoneInstant,
  zoneWall,
} from "@talos/client/lib/portal";
import { browserTimezone, isTimeZone, timezoneName } from "@talos/client/lib/routines";
import { Button, DatePicker, Dialog, DialogBody, DialogFooter, Field, Locked, TimeSelect } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { ZoneSelect } from "@/components/ZoneSelect";
import { useNow } from "@/hooks/useNow";
import { storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";

/** The zone this device last scheduled a client's posts in: a client abroad keeps its own clock. */
const zoneKey = (orgId: string, client: string) => `talos.portal.zone.${orgId}.${client}`;

/**
 * "Schedule post" (ADR 9001), on a post the client approved: a day and a time, and the portal takes it to the
 * publishing service by itself with the caption and files it has there. It starts on the post's own date when it
 * has one (a date proposed for it), else empty. The day and time are on the clock of the zone picked beside them
 * (Brasília's, the portal's own, until a client is scheduled in another; remembered per client on this device), and go
 * to the portal as the same moment on Brasília's clock (`portalSendIn`): a team in Europe schedules a client in the
 * United States at the client's 10:00. A time that already passed in that zone can't be confirmed; the portal has the
 * last word and its refusal shows here in its own words. The post moves to Scheduled once the publishing service has
 * it, within a few minutes: until then it stays in Approved with its date.
 */
export function ScheduleDialog({ item, onClose }: { item: PortalItem | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t("portal.schedule.action")}
      description={t("portal.schedule.text")}
      closeLabel={t("common.close")}
      width={440}
    >
      {item && <ScheduleForm key={item.id} item={item} onClose={onClose} />}
    </Dialog>
  );
}

function ScheduleForm({ item, onClose }: { item: PortalItem; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const schedule = useSchedulePortalItem(org.id);
  const [zone, setZone] = useState(() => {
    const kept = storage.get(zoneKey(org.id, item.client));
    return kept && isTimeZone(kept) ? kept : PORTAL_ZONE;
  });
  // The post's proposed date, on the picked zone's clock.
  const [start] = useState(() => portalWallIn(item.scheduledFor, zone));
  const [day, setDay] = useState<string | null>(start?.day ?? null);
  const [time, setTime] = useState(start?.time ?? "");
  const [error, setError] = useState<string | null>(null);
  // The minute turns while the dialog is open: a time that was ahead may not be any more.
  const now = new Date(useNow(30_000));
  const filled = day !== null && time !== "";
  const ahead = portalAhead(day, time, now, zone);
  // The same moment on this device's clock, when the zone picked is another: what the person lives it as.
  const mine = browserTimezone();
  const at = day && ahead ? zoneInstant(day, time, zone) : null;
  const local = at && mine && mine !== zone ? zoneWall(at, mine) : null;
  const pickZone = (next: string) => {
    setError(null);
    setZone(next);
  };
  const submit = () => {
    if (!day || !ahead) return;
    const scheduledFor = portalSendIn(day, time, zone);
    if (!scheduledFor) return;
    setError(null);
    const picked = portalWhen(i18n.language, portalSendDate(day, time)) ?? scheduledFor;
    const when = zone === PORTAL_ZONE ? picked : `${picked} (${timezoneName(zone, i18n.language)})`;
    schedule.mutate(
      { client: item.client, itemId: item.id, scheduledFor },
      {
        onSuccess: () => {
          storage.set(zoneKey(org.id, item.client), zone);
          toast.show(t("portal.schedule.done", { when }));
          onClose();
        },
        onError: (failure) => setError(portalErrorText(t, failure, i18n.language)),
      },
    );
  };
  return (
    <form
      className="portal-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Locked when={schedule.isPending}>
        <DialogBody>
          <div className="portal-form__pair">
            <Field label={t("portal.form.date")}>
              <DatePicker
                value={day}
                short
                onChange={setDay}
                min={zoneWall(now, zone)?.day}
                locale={i18n.language}
                placeholder={t("common.chooseDate")}
                labels={{
                  previousMonth: t("common.previousMonth"),
                  nextMonth: t("common.nextMonth"),
                  choose: t("common.chooseDate"),
                }}
              />
            </Field>
            <Field label={t("portal.form.time")} error={filled && !ahead ? t("portal.schedule.past") : undefined}>
              <TimeSelect value={time} onChange={setTime} />
            </Field>
          </div>
          <Field
            label={t("portal.form.zone")}
            example={
              local
                ? t("portal.schedule.yours", { when: portalWhen(i18n.language, portalSendDate(local.day, local.time)) })
                : undefined
            }
          >
            <ZoneSelect value={zone} onChange={pickZone} aria-label={t("portal.form.zone")} />
          </Field>
          {/* The portal's own refusal, as it said it. */}
          {error && (
            <p className="ac-field__error" role="alert">
              {error}
            </p>
          )}
        </DialogBody>
      </Locked>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!ahead} loading={schedule.isPending}>
          {t("portal.schedule.confirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}
