import { useApi } from "@talos/client";
import { Icon } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

/*
 * Who else is on `/reportabug` now (docs/adr/doug-0064-report-a-bug.md, addendum "who else is on"): the other partner
 * developers with the page open, each by first name with their current session's title, so nobody fixes what another
 * one is fixing. Asked every 30 s, which also keeps this person on the others' lists.
 */
export function TeamNow({ agentName }: { agentName: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const now = useQuery({
    queryKey: ["bug-desk-now"],
    queryFn: () => api.system.bugDeskNow(),
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
  });
  const peers = now.data ?? [];
  if (now.isError || !now.data) return null;
  return (
    <section className="t3-group t3-now" aria-label={t("bugReport.teamNow")}>
      <h3 className="t3-group__head">
        <span>{t("bugReport.teamNow")}</span>
        {peers.length > 0 && <span className="t3-group__count">{peers.length}</span>}
      </h3>
      {peers.length === 0 ? (
        <p className="t3-now__alone">{t("bugReport.teamNowAlone")}</p>
      ) : (
        <ul>
          {peers.map((p) => (
            <li key={p.id} className="t3-now__peer">
              <span className="t3-now__avatar" aria-hidden="true">
                {p.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="t3-now__body">
                <span className="t3-now__line">
                  <span className="t3-now__name">{p.name}</span>
                  {p.working && (
                    <span className="t3-thread__working">
                      <Icon name="spinner" size={14} />
                      {t("bugReport.teamNowWorking", { name: agentName })}
                    </span>
                  )}
                </span>
                <span className="t3-now__title" title={p.title ?? undefined}>
                  {p.title ?? t("bugReport.teamNowStarting")}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
