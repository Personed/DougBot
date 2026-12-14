import { ApiError, useAuthConfig } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { withHumanCheck } from "@talos/client/lib/human-check";
import { isStrictEmail } from "@talos/client/lib/text";
import { Button, Input, Locked, Spinner } from "@talos/ui";
import { Link, useSearch } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AuthShell } from "@/components/AuthLayout";
import { TYPED_VALUES } from "@/i18n";
import { useDocumentTitle } from "@/lib/desktop";
import { useHumanCheck } from "@/lib/human-check";
import { CompaniesLanding, type JoinState } from "./CompaniesLanding";
import "./companies.css";

type State =
  | { step: "form" }
  | { step: "joined" }
  | { step: "confirmed" }
  | { step: "confirm" }
  | { step: "lista" }
  | { step: "delete" }
  | { step: "deleted" }
  | { step: "deleteFailed" };

/**
 * The landing (`/` signed out, and `/empresas`): with first-party Pix it closes into self-service sign-up; otherwise
 * it keeps the waiting list's one email field for the invitations.
 * `?lista=<token>`, the link the list's email carries, confirms the address here (POST from this page, so a scanner
 * that only fetches the link never does). The company requests the page took before keep their links:
 * `?confirm=<token>` confirms one, `?delete=<token>` is the person's own erasure, which this page asks about and erases
 * on a POST, never on the open.
 */
export function CompaniesPage() {
  const { t } = useTranslation();
  const {
    confirm,
    lista,
    delete: deleteToken,
  } = useSearch({ strict: false }) as { confirm?: string; lista?: string; delete?: string };
  useDocumentTitle(t("companies.landing.docTitle"));
  const [state, setState] = useState<State>(
    lista ? { step: "lista" } : confirm ? { step: "confirm" } : deleteToken ? { step: "delete" } : { step: "form" },
  );
  const selfService = useAuthConfig().data?.billingProvider === "mercadopago";

  // The confirmation and delete links keep the calm column of the sign-in: one question, nothing else to read.
  if (state.step === "form" || state.step === "joined" || state.step === "confirmed") {
    const join: JoinState = state.step === "form" ? "open" : state.step;
    return (
      <CompaniesLanding
        join={join}
        selfService={selfService}
        form={!selfService && join === "open" ? <WaitlistForm onDone={() => setState({ step: "joined" })} /> : null}
      />
    );
  }

  return (
    <AuthShell languages={false}>
      <div className="companies">
        {state.step === "lista" && lista ? (
          <ConfirmRequest
            token={lista}
            path="/api/waitlist/confirm"
            onDone={() => setState({ step: "confirmed" })}
            onAgain={() => setState({ step: "form" })}
          />
        ) : state.step === "confirm" && confirm ? (
          <ConfirmRequest
            token={confirm}
            path="/api/companies/confirm"
            onDone={() => setState({ step: "confirmed" })}
            onAgain={() => setState({ step: "form" })}
          />
        ) : state.step === "delete" && deleteToken ? (
          <DeleteRequest
            token={deleteToken}
            onDeleted={() => setState({ step: "deleted" })}
            onFailed={() => setState({ step: "deleteFailed" })}
          />
        ) : (
          <DeleteOutcome failed={state.step === "deleteFailed"} onAgain={() => setState({ step: "form" })} />
        )}
      </div>
    </AuthShell>
  );
}

/**
 * The delete link's page: it asks first, then erases on a POST to `/api/companies/delete` (a scanner that only fetches
 * the link deletes nothing). An unknown or expired link says so, with a way back to the form.
 */
function DeleteRequest({ token, onDeleted, onFailed }: { token: string; onDeleted: () => void; onFailed: () => void }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);

  const erase = async () => {
    if (pending) return;
    setPending(true);
    try {
      const res = await fetch("/api/companies/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok) onDeleted();
      else onFailed();
    } catch {
      onFailed();
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <header className="companies__head">
        <h1 className="auth__title">{t("companies.page.deleteTitle")}</h1>
        <p className="auth__lead">{t("companies.page.deleteLead")}</p>
      </header>
      <div className="companies__done">
        <Button variant="danger" onClick={erase} loading={pending} disabled={pending}>
          {t("companies.page.deleteConfirm")}
        </Button>
      </div>
    </>
  );
}

/** What the delete link answered: erased, or a link that no longer works, with a way back to the form. */
function DeleteOutcome({ failed, onAgain }: { failed: boolean; onAgain: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <header className="companies__head">
        <h1 className="auth__title">
          {failed ? t("companies.page.deleteFailedTitle") : t("companies.page.deletedTitle")}
        </h1>
        <p className="auth__lead">{failed ? t("companies.page.deleteFailedLead") : t("companies.page.deletedLead")}</p>
      </header>
      <div className="companies__done">
        <Button variant="primary" onClick={onAgain}>
          {t("companies.page.again")}
        </Button>
      </div>
    </>
  );
}

/**
 * The confirmation link's page: it confirms the address on open (POST, so a scanner that only fetches the URL sends
 * nothing), then says it is with the team. An unknown or expired link says so, with a way back to the form.
 */
function ConfirmRequest({
  token,
  path,
  onDone,
  onAgain,
}: {
  token: string;
  path: "/api/waitlist/confirm" | "/api/companies/confirm";
  onDone: () => void;
  onAgain: () => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(true);
  // The confirm runs once per token, whatever renders the parent does (its `onDone` is a new function each time).
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        if (!live) return;
        if (res.ok) done.current();
        else setFailed(true);
      } catch {
        if (live) setFailed(true);
      } finally {
        if (live) setPending(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [token, path]);

  return (
    <>
      <header className="companies__head">
        <h1 className="auth__title">
          {failed ? t("companies.page.confirmFailedTitle") : t("companies.page.confirmTitle")}
        </h1>
        <p className="auth__lead">{failed ? t("companies.page.confirmFailedLead") : t("companies.page.confirmLead")}</p>
      </header>
      {failed ? (
        <div className="companies__done">
          <Button variant="primary" onClick={onAgain}>
            {t("companies.page.confirmAgain")}
          </Button>
        </div>
      ) : (
        pending && <Spinner />
      )}
    </>
  );
}

/**
 * The waiting list's one field (`POST /api/waitlist`): the email alone, kept in `waitlist_entries` for the invitations
 * (ADR 0078's waves), with the bot check a public form gets. The server emails a link that confirms the address; the
 * answer is the same whether the address was there or not, so the list can't be probed.
 */
function WaitlistForm({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const emailId = useId();
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const human = useHumanCheck("waitlist");
  const field = useRef<HTMLInputElement>(null);
  const ready = isStrictEmail(email);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (!ready) {
      setError(t("companies.page.invalidEmail"));
      field.current?.focus();
      return;
    }
    setPending(true);
    setError(null);
    try {
      // The app's own resolved language, never the browser's raw tag: the invitation goes out in it.
      await withHumanCheck(human.check, (token) => postWaitlist({ email: email.trim(), locale: i18n.language }, token));
      onDone();
    } catch (err) {
      setError(waitlistErrorText(t, err));
      field.current?.focus();
    } finally {
      setPending(false);
    }
  };

  return (
    <form className="companies__list" onSubmit={submit} noValidate>
      <Locked when={pending}>
        <label className="ac-visually-hidden" htmlFor={emailId}>
          {t("companies.landing.join.emailLabel")}
        </label>
        <div className="companies__row">
          <Input
            ref={field}
            id={emailId}
            type="email"
            inputMode="email"
            value={email}
            autoComplete="email"
            placeholder={t("companies.page.emailExample")}
            invalid={error ? true : undefined}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
          />
          <Button type="submit" variant="primary" loading={pending}>
            {t("companies.landing.join.submit")}
          </Button>
        </div>
        {human.slot}
        {error && (
          <p className="ac-field__error" role="alert">
            {error}
          </p>
        )}
        <p className="companies__privacy">
          <Trans
            i18nKey="companies.landing.join.privacy"
            components={{
              link: (
                <Link
                  className="ac-link"
                  to={i18n.language?.toLowerCase().startsWith("pt") ? "/privacidade" : "/privacy"}
                  target="_blank"
                  rel="noreferrer"
                />
              ),
            }}
            {...TYPED_VALUES}
          />
        </p>
      </Locked>
    </form>
  );
}

/** Sends the address to the public route, with the bot check's token when the page made one. */
async function postWaitlist(body: Record<string, unknown>, token: string | undefined) {
  const res = await fetch("/api/waitlist", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-captcha-response": token } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    throw new ApiError(res.status, data?.error?.code ?? "request_failed", data?.error?.message ?? res.statusText);
  }
}

/** The line under the field: the address where the server refused it, the check where it refused, else the page's own. */
function waitlistErrorText(t: TFunction, error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "invalid_email":
        return t("companies.page.invalidEmail") as string;
      case "human_check":
      case "human_check_blocked":
      case "rate_limited":
      case "bad_origin":
      case "invalid_request":
        return errorText(t as never, error);
      default:
        return t("companies.page.failed") as string;
    }
  }
  return t("companies.page.failed") as string;
}
