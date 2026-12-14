import {
  type BillingPlanPrice,
  type BillingPlansResponse,
  type PixPaymentOrder,
  type SubscriptionPlan,
  useApi,
} from "@talos/client";
import { Button, Dialog, DialogBody, DialogFooter, Icon, Spinner } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import "./pix-checkout.css";

const OPEN_EVENT = "talos:pix-checkout";
const PLANS: SubscriptionPlan[] = ["monthly", "quarterly", "semi_annual", "annual"];
const POLL_MS = 3_000;

type OpenDetail = { orgId: string; planType?: string };

/** Asks the workspace-wide host to open the first-party Pix checkout. */
export function openPixCheckout(orgId: string, planType?: string) {
  window.dispatchEvent(new CustomEvent<OpenDetail>(OPEN_EVENT, { detail: { orgId, planType } }));
}

const money = (lang: string, cents: number) =>
  new Intl.NumberFormat(lang, { style: "currency", currency: "BRL" }).format(cents / 100);

function planOf(value: string | undefined): SubscriptionPlan | null {
  return PLANS.includes(value as SubscriptionPlan) ? (value as SubscriptionPlan) : null;
}

/**
 * The workspace-wide Mercado Pago Pix checkout (docs/adr/9015): plan choice, the QR code, copy-and-paste Pix and
 * instant polling until the webhook activates the tenant's subscription.
 */
export function PixCheckoutHost() {
  const [open, setOpen] = useState<OpenDetail | null>(null);
  useEffect(() => {
    const listener = (event: Event) => setOpen((event as CustomEvent<OpenDetail>).detail);
    window.addEventListener(OPEN_EVENT, listener);
    return () => window.removeEventListener(OPEN_EVENT, listener);
  }, []);
  if (!open) return null;
  return <PixCheckoutDialog detail={open} onClose={() => setOpen(null)} />;
}

function PixCheckoutDialog({ detail, onClose }: { detail: OpenDetail; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [plans, setPlans] = useState<BillingPlanPrice[] | null>(null);
  const [order, setOrder] = useState<PixPaymentOrder | null>(null);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState<SubscriptionPlan | null>(null);
  const [failed, setFailed] = useState(false);
  const requested = planOf(detail.planType);

  useEffect(() => {
    let alive = true;
    api.orgs
      .billingPlans()
      .then((answer: BillingPlansResponse) => {
        if (!alive) return;
        const sorted = [...answer.plans].sort((a, b) => PLANS.indexOf(a.planType) - PLANS.indexOf(b.planType));
        setPlans(sorted);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [api]);

  useEffect(() => {
    if (!requested || order || starting) return;
    setStarting(requested);
    api.orgs
      .pixCheckout(detail.orgId, requested)
      .then((created) => setOrder(created))
      .catch(() => setFailed(true))
      .finally(() => setStarting(null));
  }, [api, detail.orgId, order, requested, starting]);

  useEffect(() => {
    if (!order || active) return;
    let alive = true;
    const tick = async () => {
      try {
        const answer = await api.orgs.pixOrder(order.orderId);
        if (!alive) return;
        if (answer.order.status === "approved" && answer.subscription?.status === "active") {
          setActive(true);
          void queryClient.invalidateQueries();
        } else if (answer.order.status === "rejected") {
          setOrder(null);
          setFailed(true);
        }
      } catch {
        // The next poll tries again; a transient read failure must not lose a payment already made.
      }
    };
    const timer = setInterval(tick, POLL_MS);
    void tick();
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [active, api, order, queryClient]);

  const start = (planType: SubscriptionPlan) => {
    setFailed(false);
    setStarting(planType);
    api.orgs
      .pixCheckout(detail.orgId, planType)
      .then((created) => setOrder(created))
      .catch(() => setFailed(true))
      .finally(() => setStarting(null));
  };

  const copy = async () => {
    if (!order?.qrCodeText) return;
    try {
      await navigator.clipboard.writeText(order.qrCodeText);
      toast.show(t("billing.pix.copied" as never), "success");
    } catch {
      toast.show(t("billing.pix.copyFailed" as never), "error");
    }
  };

  const title = active
    ? t("billing.pix.activeTitle" as never)
    : order
      ? t("billing.pix.payTitle" as never)
      : t("billing.pix.title" as never);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()} title={title} closeLabel={t("common.close")} width={520}>
      <DialogBody className="pix-checkout">
        {active ? (
          <div className="pix-checkout__done" role="status">
            <span className="pix-checkout__doneIcon">
              <Icon name="check" size={20} />
            </span>
            <h3>{t("billing.pix.activeHeading" as never)}</h3>
            <p>{t("billing.pix.activeText" as never)}</p>
          </div>
        ) : order ? (
          <>
            <div className="pix-checkout__qrWrap">
              {order.qrCodeBase64 ? (
                <img
                  className="pix-checkout__qr"
                  src={`data:image/png;base64,${order.qrCodeBase64}`}
                  alt={t("billing.pix.qrAlt" as never)}
                  width={224}
                  height={224}
                />
              ) : (
                <Spinner size={28} />
              )}
            </div>
            <div className="pix-checkout__amount">
              <span>{t(`billing.pix.plan.${order.planType}` as never)}</span>
              <strong>{money(i18n.language, order.amountCents)}</strong>
            </div>
            <p className="pix-checkout__hint">{t("billing.pix.scanHint" as never)}</p>
            <div className="pix-checkout__code">
              <code>{order.qrCodeText}</code>
            </div>
            <div className="pix-checkout__waiting" role="status">
              <Spinner size={14} />
              {t("billing.pix.waiting" as never)}
            </div>
          </>
        ) : (
          <>
            <p className="pix-checkout__lead">{t("billing.pix.lead" as never)}</p>
            <div className="pix-checkout__plans">
              {(plans ?? []).map((plan) => (
                <button
                  key={plan.planType}
                  type="button"
                  className="pix-checkout__plan"
                  data-best={plan.bestValue || undefined}
                  disabled={starting !== null}
                  onClick={() => start(plan.planType)}
                  style={{ "--d": PLANS.indexOf(plan.planType) } as CSSProperties}
                >
                  <span>
                    <strong>{t(`billing.pix.plan.${plan.planType}` as never)}</strong>
                    <small>{t(`billing.pix.period.${plan.planType}` as never)}</small>
                  </span>
                  <span className="pix-checkout__price">
                    {plan.discounted && <del>{money(i18n.language, plan.baseAmountCents)}</del>}
                    <b>{money(i18n.language, plan.amountCents)}</b>
                  </span>
                </button>
              ))}
              {!plans && !failed && (
                <div className="pix-checkout__loading" role="status">
                  <Spinner size={20} />
                </div>
              )}
            </div>
            {failed && <p className="pix-checkout__error">{t("billing.pix.failed" as never)}</p>}
          </>
        )}
      </DialogBody>
      {!active && order && (
        <DialogFooter>
          <Button onClick={onClose}>{t("billing.pix.close" as never)}</Button>
          <Button variant="primary" icon="document" onClick={copy} disabled={!order.qrCodeText}>
            {t("billing.pix.copy" as never)}
          </Button>
        </DialogFooter>
      )}
      {active && (
        <DialogFooter>
          <Button variant="primary" onClick={onClose}>
            {t("billing.pix.done" as never)}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}
