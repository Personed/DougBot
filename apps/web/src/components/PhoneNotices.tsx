import { labShape } from "@talos/client/lib/simple-mode";
import { Icon } from "@talos/ui/boot";
import { Link, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAfterBoot } from "@/lib/after-boot";
import { useOrg } from "./org-context";
import { phoneNotices } from "./phone-places";

const LazyPhoneNoticesBadge = lazy(() => import("./PhoneNoticesBadge").then((m) => ({ default: m.PhoneNoticesBadge })));

/**
 * The bell in the phone browser's top bar (`ShellBar`), before the person's face: a round button that opens what waits
 * on them, its count on its corner in the tab bar's red.
 */
export function PhoneNotices() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const badgesReady = useAfterBoot();
  const [count, setCount] = useState(0);

  const bell = phoneNotices(t, org.id, pathname, count, labShape(org));
  return (
    <>
      {badgesReady && (
        <Suspense fallback={null}>
          <LazyPhoneNoticesBadge orgId={org.id} onCount={setCount} />
        </Suspense>
      )}
      <Link
        to={bell.href as never}
        className="shell__bar-round shell__bar-bell"
        aria-label={bell.label}
        aria-current={bell.active ? "page" : undefined}
      >
        <Icon name={bell.icon} size={18} />
        {bell.badge ? (
          <span className="shell__bar-count" aria-hidden="true">
            {bell.badge}
          </span>
        ) : null}
      </Link>
    </>
  );
}
