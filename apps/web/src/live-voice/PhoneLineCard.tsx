import {
  type PhoneEngine,
  usePhoneCallerId,
  usePhoneLine,
  useRemovePhoneLine,
  useSavePhoneLine,
  useSetPhoneEngine,
  useSetUseCallerId,
  useVerifyCallerId,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import {
  Button,
  Card,
  CardFooter,
  CardHeader,
  Chip,
  Dialog,
  DialogFooter,
  Field,
  Input,
  List,
  Locked,
  Segmented,
  Switch,
} from "@talos/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { CreditsLink } from "@/components/wallet/wallet-links";

/*
 * Configurações › Voz, phone calls (docs/adr/doug-0035-phone-calls.md): works plug-and-play when the server has a
 * built-in house calling service (`source === "house"`), or an owner connects their own calling service (`source ===
 * "owner"`). Supports choosing the call voice (GPT-Live 1 or house Qwen in credits) and 1-step Verified Caller ID so
 * eligible outbound calls show the person's own number.
 */

const TOKEN_MIN = 16;

function formatCode(code: string) {
  const clean = code.replace(/\s+/g, "");
  return clean.length === 6 ? `${clean.slice(0, 3)} ${clean.slice(3)}` : code;
}

export function PhoneLineCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const view = usePhoneLine(org.id).data;
  const save = useSavePhoneLine(org.id);
  const remove = useRemovePhoneLine(org.id);
  const setEngine = useSetPhoneEngine(org.id);
  const callerId = usePhoneCallerId(org.id, Boolean(view && view.state === "ok")).data;
  const verify = useVerifyCallerId(org.id);
  const setUseCallerId = useSetUseCallerId(org.id);

  const [engineError, setEngineError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyInput, setVerifyInput] = useState("");
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const id = useId();
  if (!view) return null;
  const on = view.state === "ok";
  const supportsCallerId = (view.capabilities ?? []).includes("caller_id");
  const close = () => {
    setOpen(false);
    setUrl("");
    setToken("");
    setError(null);
  };
  const ready = url.trim().startsWith("https://") && token.trim().length >= TOKEN_MIN;
  const submit = () => {
    if (!ready || save.isPending) return;
    save.mutate(
      { url: url.trim(), token: token.trim() },
      { onSuccess: close, onError: (e) => setError(errorText(t, e)) },
    );
  };

  const startVerify = () => {
    const trimmed = verifyInput.trim();
    if (!trimmed || verify.isPending) return;
    setVerifyError(null);
    verify.mutate(trimmed, {
      onSuccess: () => {
        setVerifyOpen(false);
        setVerifyInput("");
      },
      onError: (e) => setVerifyError(errorText(t, e)),
    });
  };

  const form = (
    <form
      className="jev-ready"
      style={{ width: "100%", minWidth: 0 }}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Locked when={save.isPending}>
        <Field label={t("liveVoice.phoneLine.url")} example="https://ligar.exemplo.com">
          <Input
            type="url"
            value={url}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field
          label={t("liveVoice.phoneLine.token")}
          error={error ?? undefined}
          example={t("liveVoice.phoneLine.sealed")}
        >
          <Input
            type="password"
            value={token}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setToken(e.target.value);
              setError(null);
            }}
          />
        </Field>
      </Locked>
      <span className="ac-acts">
        <Button type="submit" variant="primary" disabled={!ready} loading={save.isPending}>
          {t("liveVoice.phoneLine.save")}
        </Button>
        <Button variant="ghost" onClick={close}>
          {t("common.cancel")}
        </Button>
      </span>
    </form>
  );

  const showCallerIdRow = on && (supportsCallerId || callerId?.verified || callerId?.pending);

  return (
    <Card aria-labelledby={`${id}-title`}>
      <CardHeader
        id={`${id}-title`}
        icon="phone"
        title={t("liveVoice.phoneLine.title")}
        subtitle={t("liveVoice.phoneLine.lead")}
        action={
          <Chip icon={on ? "check" : undefined} tone={on ? "done" : undefined}>
            {t(on ? "liveVoice.phoneLine.on" : "liveVoice.phoneLine.off")}
          </Chip>
        }
      />
      <List>
        {on && view.source === "house" && (
          <div className="ac-list__row jev__body">
            <div className="jev-ready__key" style={{ width: "100%", minWidth: 0 }}>
              <span className="ai-accounts__name">{t("liveVoice.phoneLine.houseReady")}</span>
              {view.fromNumber && (
                <span className="small muted">{t("liveVoice.phoneLine.fromHere", { number: view.fromNumber })}</span>
              )}
            </div>
          </div>
        )}
        {on && view.source !== "house" && view.fromNumber && (
          <div className="ac-list__row jev__body">
            <span className="small muted">{t("liveVoice.phoneLine.fromHere", { number: view.fromNumber })}</span>
          </div>
        )}
        {on && (
          <div className="ac-list__row jev__body">
            <div className="jev-ready" style={{ width: "100%", minWidth: 0 }}>
              <span className="ai-accounts__name">{t("liveVoice.phoneLine.voice")}</span>
              <Locked when={setEngine.isPending}>
                <Segmented<PhoneEngine>
                  size="sm"
                  label={t("liveVoice.phoneLine.voice")}
                  value={view.engine}
                  disabled={!view.canChoose}
                  onValueChange={(engine) => {
                    setEngineError(null);
                    setEngine.mutate(engine, { onError: (e) => setEngineError(errorText(t, e)) });
                  }}
                  options={view.engines.map((engine) => ({
                    value: engine,
                    label: t(engine === "qwen" ? "liveVoice.phoneLine.qwen" : "liveVoice.phoneLine.gptLive"),
                  }))}
                />
              </Locked>
              <span className={engineError ? "small ac-field__error" : "small muted"}>
                {engineError ??
                  (view.engine === "qwen"
                    ? view.credits
                      ? t("liveVoice.phoneLine.qwenCredits", {
                          perMinute: view.credits.perMinute,
                          balance: view.credits.balance,
                          minutes: Math.floor(view.credits.balance / view.credits.perMinute),
                        })
                      : t("liveVoice.phoneLine.qwenNoWallet")
                    : t("liveVoice.phoneLine.gptLiveHint"))}
              </span>
              {view.engine === "qwen" && view.credits && (
                <CreditsLink className="small">{t("liveVoice.phoneLine.addCredits")}</CreditsLink>
              )}
            </div>
          </div>
        )}
        {showCallerIdRow && (
          <div className="ac-list__row jev__body">
            <div className="jev-ready" style={{ width: "100%", minWidth: 0 }}>
              <span className="ai-accounts__name">{t("liveVoice.phoneLine.callerIdTitle")}</span>
              {callerId?.pending ? (
                <>
                  <span className="small muted">
                    {t("liveVoice.phoneLine.callerIdPending", { number: callerId.pending.number })}
                  </span>
                  <code
                    className="ac-inlinecode"
                    style={{ fontSize: "1.1em", letterSpacing: "0.08em", alignSelf: "flex-start" }}
                  >
                    {formatCode(callerId.pending.code)}
                  </code>
                  <span className="ac-acts">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setVerifyInput(callerId.pending?.number ?? "");
                        setVerifyOpen(true);
                      }}
                    >
                      {t("liveVoice.phoneLine.callerIdRetry")}
                    </Button>
                  </span>
                </>
              ) : callerId?.verified && callerId.number && !verifyOpen ? (
                <>
                  <span className="ac-acts" style={{ alignItems: "center" }}>
                    <span className="small">{callerId.number}</span>
                    <Chip icon="check" tone="done">
                      {t("liveVoice.phoneLine.callerIdVerified")}
                    </Chip>
                  </span>
                  <span className="ac-actrow" style={{ alignItems: "center", gap: "var(--space-2) var(--space-3)" }}>
                    <label htmlFor={`${id}-use-cid`} className="small ac-actrow__text">
                      {t("liveVoice.phoneLine.callerIdUse")}
                    </label>
                    <Switch
                      id={`${id}-use-cid`}
                      checked={callerId.useAsCallerId}
                      disabled={setUseCallerId.isPending}
                      onCheckedChange={(checked) => setUseCallerId.mutate(checked)}
                    />
                  </span>
                  {callerId.number.startsWith("+55") && (
                    <span className="small muted">{t("liveVoice.phoneLine.callerIdBrazilNote")}</span>
                  )}
                  <span className="ac-acts">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setVerifyInput(callerId.number ?? "");
                        setVerifyOpen(true);
                      }}
                    >
                      {t("liveVoice.phoneLine.callerIdChange")}
                    </Button>
                  </span>
                </>
              ) : (
                <form
                  className="jev-ready"
                  style={{ width: "100%", minWidth: 0 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    startVerify();
                  }}
                >
                  <span className="small muted">{t("liveVoice.phoneLine.callerIdLead")}</span>
                  <Field label={t("places.call.myNumber")} example="+1 415 555 0142" error={verifyError ?? undefined}>
                    <Input
                      type="tel"
                      value={verifyInput}
                      placeholder="+1 415 555 0142"
                      autoComplete="tel"
                      onChange={(e) => {
                        setVerifyInput(e.target.value);
                        setVerifyError(null);
                      }}
                    />
                  </Field>
                  <span className="ac-acts">
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      disabled={!verifyInput.trim()}
                      loading={verify.isPending}
                    >
                      {t("liveVoice.phoneLine.callerIdVerify")}
                    </Button>
                    {verifyOpen && (
                      <Button size="sm" variant="ghost" onClick={() => setVerifyOpen(false)}>
                        {t("common.cancel")}
                      </Button>
                    )}
                  </span>
                </form>
              )}
            </div>
          </div>
        )}
        {view.mine ? (
          <div className="ac-list__row jev__key">
            <span className="list-col">
              <span className="ai-accounts__name">{t("liveVoice.phoneLine.mine")}</span>
              <span className="small muted">
                {t("liveVoice.phoneLine.mineHint", { number: view.mine.fromNumber || "—", hint: view.mine.hint })}
              </span>
            </span>
            {view.editable && (
              <span className="ac-acts">
                <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
                  {t("settings.rotate")}
                </Button>
                <Button size="sm" variant="ghost" className="ac-btn--danger" onClick={() => setRemoving(true)}>
                  {t("settings.remove")}
                </Button>
              </span>
            )}
          </div>
        ) : (
          !open &&
          (view.source === "house" ? (
            view.editable && (
              <div className="ac-list__row jev__body">
                <span className="small muted">{t("liveVoice.phoneLine.ownLineHint")}</span>
                <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
                  {t("liveVoice.phoneLine.useOwn")}
                </Button>
              </div>
            )
          ) : (
            <div className="ac-list__row jev__body">
              <span className="small muted">
                {t(view.editable ? "liveVoice.phoneLine.without" : "liveVoice.phoneLine.ownerOnly")}
              </span>
              {view.editable && (
                <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
                  {t("liveVoice.phoneLine.setUp")}
                </Button>
              )}
            </div>
          ))
        )}
        {open && <div className="ac-list__row jev__body">{form}</div>}
      </List>
      {view.editable && <CardFooter>{t("liveVoice.phoneLine.footer")}</CardFooter>}
      <Dialog
        open={removing}
        onOpenChange={setRemoving}
        title={t("liveVoice.phoneLine.removeTitle")}
        description={t("liveVoice.phoneLine.removeText")}
        closeLabel={t("common.close")}
        width={440}
      >
        <DialogFooter>
          <Button onClick={() => setRemoving(false)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => remove.mutate(undefined, { onSuccess: () => setRemoving(false) })}
          >
            {t("settings.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
    </Card>
  );
}
