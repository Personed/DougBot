import {
  type Agent,
  useAllAgents,
  useApi,
  useConnectMetaWhatsApp,
  useConnectWhatsApp,
  useCreateAgent,
  useDraftWhatsAppInstructions,
  useKanbanBoards,
  useLogoutWhatsApp,
  useModels,
  useReconnectWhatsApp,
  useRemoveWhatsApp,
  useSendWhatsApp,
  useSetWhatsAppBrain,
  useShareWhatsAppAccount,
  useUnshareWhatsAppAccount,
  useUpdateWhatsApp,
  useWhatsApp,
  useWhatsAppBrain,
  useWhatsAppShares,
  useWhatsAppVoices,
  type WhatsAppAccount,
  type WhatsAppAgentMode,
  type WhatsAppPace,
  whatsappVoicePreviewUrl,
} from "@talos/client";
import { agentThinks } from "@talos/client/lib/brain";
import { freeHandle, handleForName } from "@talos/client/lib/new-agent";
import {
  AccessDialog,
  type AccessSubject,
  Avatar,
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Diff,
  diffLines,
  Field,
  FormStack,
  Icon,
  Input,
  Segmented,
  Select,
  SettingRow,
  Spinner,
  Switch,
  Textarea,
} from "@talos/ui";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type BrainTarget, ModelPickerButton } from "@/components/ai/ModelPicker";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { AutoReplyDialog } from "./AutoReplyDialog";
import { useExtraWords } from "./extra-words";
import { useWhatsAppError } from "./whatsapp-errors";
import { useWords, type WhatsAppWords } from "./words";
import "./whatsapp-dialogs.css";

export { useWhatsAppError };

/** As the server takes them (`WHATSAPP_INSTRUCTIONS_MAX`), and the largest file read into them. */
const INSTRUCTIONS_MAX = 20_000;
const INSTRUCTIONS_FILE_MAX = 200_000;
/** A typed direction's and a recording's most, as the server takes them (`packages/engine/src/whatsapp/instructions.ts`). */
const DIRECTION_MAX = 4000;
const DIRECTION_SECONDS_MAX = 5 * 60;
/** Under this a recording has no words in it. */
const DIRECTION_MS_MIN = 700;
/** A Pix key's, a name's and a city's most, as the server takes them. */
const PIX_FIELD_MAX = 100;

/** The number's QR code and the three steps on the phone, or what stands in for the code while there is none. */
function QrPanel({ account, w }: { account: WhatsAppAccount; w: WhatsAppWords }) {
  const reconnect = useReconnectWhatsApp(useOrg().org.id);
  const say = useWhatsAppError();
  const toast = useToast();
  // A number stuck in "pending" without a QR code after 10s gets the reconnect button instead of an endless spinner.
  // Each ask starts the wait again: the status stays "pending" across asks, so it alone wouldn't, and the button
  // would stay up to be pressed again and again (each press counts against the person's connects an hour).
  const [late, setLate] = useState(false);
  const [asks, setAsks] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asks` restarts the wait after each new code asked for.
  useEffect(() => {
    setLate(false);
    if (account.status !== "pending" || account.qr) return;
    const timer = setTimeout(() => setLate(true), 10_000);
    return () => clearTimeout(timer);
  }, [account.status, account.qr, asks]);
  if (account.status === "connected") {
    return (
      <div className="wa-qr wa-qr--done" role="status">
        <strong>{w.connectDialog.done}</strong>
        <span>{w.connectDialog.doneText}</span>
      </div>
    );
  }
  // Out for good, or a code nobody read in time: only asking again brings a new one.
  const stale = account.status === "logged_out" || account.status === "disconnected" || late;
  return (
    <div className="wa-qr">
      <div className="wa-qr__code">
        {account.qr ? (
          <img src={account.qr} alt={w.connectDialog.qrLabel} width={224} height={224} />
        ) : stale ? (
          <Button
            variant="primary"
            icon="refresh"
            loading={reconnect.isPending}
            onClick={() =>
              reconnect.mutate(account.id, {
                onSuccess: () => setAsks((n) => n + 1),
                onError: (e) => toast.show(say(e), "error"),
              })
            }
          >
            {w.connectDialog.newCode}
          </Button>
        ) : (
          <span className="wa-qr__wait" role="status">
            <Spinner />
            {w.connectDialog.waiting}
          </span>
        )}
      </div>
      <ol className="wa-qr__steps">
        <li>{w.connectDialog.step1}</li>
        <li>{w.connectDialog.step2}</li>
        <li>{w.connectDialog.step3}</li>
      </ol>
    </div>
  );
}

/**
 * Connecting a number: its name, then its QR code, which follows the number's state by itself (the list refetches
 * while a code is waited for). `accountId`: a number made before, whose code is shown at once.
 */
export function ConnectDialog({ accountId, onClose }: { accountId?: string; onClose: (connectedId?: string) => void }) {
  const w = useWords();
  const extra = useExtraWords().metaConnect;
  const { org } = useOrg();
  const api = useApi();
  const [madeId, setMadeId] = useState(accountId);
  const overview = useWhatsApp(org.id);
  // With no gateway (an install with no Docker), Meta's Cloud API is the only way in.
  const qr = whatsappQr(overview.data);
  const [mode, setMode] = useState<"qr" | "meta">(qr || !api.whatsapp?.connectMeta ? "qr" : "meta");
  /** A Meta number just connected: what Meta's console asks for, told by the server only this once. */
  const [hook, setHook] = useState<{ accountId: string; webhookPath: string; verifyToken: string } | null>(null);
  const [label, setLabel] = useState("");
  const connect = useConnectWhatsApp(org.id);
  const say = useWhatsAppError();
  const account = overview.data?.accounts.find((a) => a.id === madeId);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!label.trim() || connect.isPending) return;
    connect.mutate(label, { onSuccess: (made) => setMadeId(made.id) });
  };
  const close = () => onClose(account?.status === "connected" ? account.id : madeId);
  // An older server connects by QR code alone, and one with no gateway by Meta's Cloud API alone.
  const modes =
    api.whatsapp?.connectMeta && qr ? (
      <Segmented
        block
        label={extra.mode}
        value={mode}
        onValueChange={setMode}
        options={[
          { value: "qr", label: extra.qr },
          { value: "meta", label: extra.meta },
        ]}
      />
    ) : null;
  if (hook) {
    const done = () => onClose(hook.accountId);
    return (
      <Dialog
        open
        onOpenChange={(open) => !open && done()}
        title={extra.doneTitle}
        closeLabel={w.connectDialog.close}
        width={440}
        // Shown only now: a press outside must not lose it.
        unsaved
      >
        <DialogBody>
          <FormStack>
            <p className="wa-meta__text">{extra.doneText}</p>
            <CopyField label={extra.webhook} value={`${window.location.origin}${hook.webhookPath}`} />
            <CopyField label={extra.verifyTokenShort} value={hook.verifyToken} />
          </FormStack>
        </DialogBody>
        <DialogFooter note={extra.once}>
          <Button variant="primary" onClick={done}>
            {extra.done}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={madeId ? w.connectDialog.qrTitle : w.connectDialog.title}
      closeLabel={w.connectDialog.close}
      width={440}
    >
      {madeId ? (
        <>
          <DialogBody>{account ? <QrPanel account={account} w={w} /> : <Spinner />}</DialogBody>
          <DialogFooter note={account?.status === "connected" ? undefined : w.connectDialog.banNote}>
            <Button variant={account?.status === "connected" ? "primary" : "default"} onClick={close}>
              {w.connectDialog.close}
            </Button>
          </DialogFooter>
        </>
      ) : mode === "meta" ? (
        <MetaForm modes={modes} label={label} onLabel={setLabel} onCancel={() => onClose()} onConnected={setHook} />
      ) : (
        <form onSubmit={submit}>
          <DialogBody>
            <FormStack>
              {modes}
              <Field
                label={w.connectDialog.name}
                example={w.connectDialog.nameExample}
                error={connect.isError ? say(connect.error) : undefined}
              >
                <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} autoFocus />
              </Field>
            </FormStack>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="default" onClick={() => onClose()}>
              {w.connectDialog.cancel}
            </Button>
            <Button type="submit" variant="primary" loading={connect.isPending} disabled={!label.trim()}>
              {w.connectDialog.start}
            </Button>
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}

/** A value to paste somewhere else, with its copy button. */
function CopyField({ label, value }: { label: string; value: string }) {
  const extra = useExtraWords().metaConnect;
  const toast = useToast();
  const copy = async () => {
    try {
      // Absent on plain HTTP: these are shown only once, so a copy that didn't happen is said.
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(value);
      toast.show(extra.copied);
    } catch {
      toast.show(extra.copyFailed, "error");
    }
  };
  return (
    <Field label={label}>
      <div className="wa-meta__copy">
        <Input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} />
        <Button icon="copy" aria-label={`${extra.copy}: ${label}`} onClick={() => void copy()}>
          {extra.copy}
        </Button>
      </div>
    </Field>
  );
}

/** A number of Meta's Cloud API: what Meta's console gives, no QR code. */
function MetaForm({
  modes,
  label,
  onLabel,
  onCancel,
  onConnected,
}: {
  modes: ReactNode;
  label: string;
  onLabel: (label: string) => void;
  onCancel: () => void;
  onConnected: (made: { accountId: string; webhookPath: string; verifyToken: string }) => void;
}) {
  const w = useWords();
  const extra = useExtraWords().metaConnect;
  const { org } = useOrg();
  const say = useWhatsAppError();
  const connect = useConnectMetaWhatsApp(org.id);
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const ready = Boolean(label.trim()) && /^\d{5,32}$/.test(phoneNumberId.trim()) && Boolean(accessToken.trim());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || connect.isPending) return;
    connect.mutate(
      {
        label: label.trim(),
        phoneNumberId: phoneNumberId.trim(),
        accessToken: accessToken.trim(),
        ...(verifyToken.trim() ? { verifyToken: verifyToken.trim() } : {}),
        ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
      },
      {
        onSuccess: (made) =>
          onConnected({ accountId: made.account.id, webhookPath: made.webhookPath, verifyToken: made.verifyToken }),
      },
    );
  };
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <FormStack>
          {modes}
          <Field label={w.connectDialog.name} example={w.connectDialog.nameExample}>
            <Input value={label} onChange={(e) => onLabel(e.target.value)} maxLength={40} />
          </Field>
          <Field label={extra.phoneNumberId} example={extra.phoneNumberIdExample}>
            <Input
              value={phoneNumberId}
              onChange={(e) => setPhoneNumberId(e.target.value)}
              inputMode="numeric"
              autoComplete="off"
              maxLength={32}
            />
          </Field>
          <Field label={extra.accessToken}>
            <Input
              type="password"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              autoComplete="off"
              maxLength={2000}
            />
          </Field>
          <Field label={extra.verifyToken} hint={{ name: extra.verifyToken, text: extra.verifyTokenHint }}>
            <Input
              value={verifyToken}
              onChange={(e) => setVerifyToken(e.target.value)}
              autoComplete="off"
              maxLength={2000}
            />
          </Field>
          <Field
            label={extra.appSecret}
            hint={{ name: extra.appSecret, text: extra.appSecretHint }}
            error={connect.isError ? say(connect.error) : undefined}
          >
            <Input
              type="password"
              value={appSecret}
              onChange={(e) => setAppSecret(e.target.value)}
              autoComplete="off"
              maxLength={2000}
            />
          </Field>
        </FormStack>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="default" onClick={onCancel}>
          {w.connectDialog.cancel}
        </Button>
        <Button type="submit" variant="primary" loading={connect.isPending} disabled={!ready}>
          {extra.connect}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The waits and quiet times offered; one set some other way (the API) shows beside them. */
const WAITS = [3, 8, 15, 30, 60, 120];
const QUIETS = [15, 60, 240, 1440];
const PACES: readonly WhatsAppPace[] = ["fast", "natural", "slow"];
const withOwn = (list: number[], own: number) => (list.includes(own) ? list : [...list, own].sort((a, b) => a - b));

/** A number's name, its people, the agent in charge, and removing it. */
export function NumberDialog({ account, onClose }: { account: WhatsAppAccount; onClose: () => void }) {
  const w = useWords();
  const extra = useExtraWords();
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  // Every agent, unlisted ones too (#915): the number's own agent keeps its name, and a new one takes no handle in use.
  const agents = useAllAgents(org.id);
  const update = useUpdateWhatsApp(org.id);
  const remove = useRemoveWhatsApp(org.id);
  const logout = useLogoutWhatsApp(org.id);
  const toast = useToast();
  const say = useWhatsAppError();
  const [label, setLabel] = useState(account.label);
  const [people, setPeople] = useState(account.people);
  const [agentId, setAgentId] = useState(account.agentId ?? "none");
  const [agentOn, setAgentOn] = useState(account.agentOn);
  const [agentMode, setAgentMode] = useState<WhatsAppAgentMode>(account.agentMode ?? "auto");
  const [style, setStyle] = useState(account.agentStyle);
  // The team talks with the Doug through this number (docs/adr/doug-0043-doug-on-whatsapp.md): a setting of the number,
  // as on the phone. A server that doesn't know it tells nothing, and nothing is asked.
  const [teamDoug, setTeamDoug] = useState(account.teamDoug ?? false);
  const createAgent = useCreateAgent(org.id);
  const [newName, setNewName] = useState("");
  const [instructions, setInstructions] = useState(account.instructions ?? "");
  const [drafting, setDrafting] = useState(false);
  const [pixKey, setPixKey] = useState(account.pixConfig?.key ?? "");
  const [pixMerchant, setPixMerchant] = useState(account.pixConfig?.merchantName ?? "");
  const [pixCity, setPixCity] = useState(account.pixConfig?.city ?? "");
  const [boardId, setBoardId] = useState(account.kanbanBoardId ?? "none");
  const boards = useKanbanBoards(org.id);
  const boardOptions = [
    { value: "none", label: extra.pixAndKanban.boardNone },
    ...(boards.data ?? []).map((board) => ({ value: board.id, label: board.name })),
  ];
  // The saved one still shows before the boards load, or once it is gone.
  if (!boardOptions.some((option) => option.value === boardId)) {
    boardOptions.push({ value: boardId, label: extra.pixAndKanban.boardGone });
  }
  const [dropping, setDropping] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  /** A text file's words become the instructions: a .md written elsewhere, dropped here or picked. */
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    const text = /\.(md|markdown|txt)$/i.test(file.name) || file.type.startsWith("text/");
    if (!text || file.size > INSTRUCTIONS_FILE_MAX) {
      toast.show(w.settings.fileRefused, "error");
      return;
    }
    setInstructions((await file.text()).slice(0, INSTRUCTIONS_MAX));
  };
  const [step, setStep] = useState<"form" | "people" | "remove" | "newAgent" | "autoReply">("form");
  const chosen = (agents.data ?? []).find((a) => a.id === agentId);
  /** An agent made here, for this number: named by the person, with a handle nobody has. */
  const makeAgent = () => {
    const name = newName.trim();
    if (!name) return;
    const taken = new Set([
      ...(agents.data ?? []).map((a) => a.handle),
      ...dir.members.map((m) => m.handle).filter((h): h is string => Boolean(h)),
    ]);
    const handle = handleForName(name) || "whatsapp";
    createAgent.mutate(
      { name, handle: taken.has(handle) ? freeHandle(handle, taken) : handle, role: w.settings.newAgentRole },
      {
        onSuccess: (made) => {
          setAgentId(made.id);
          setAgentOn(true);
          setNewName("");
          setStep("form");
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  };
  const names = people.map((id) => dir.memberById.get(id)?.name).filter((name): name is string => Boolean(name));

  // Only what changed goes: a number whose Pix or board nobody touched keeps them as they are.
  const pixChanged =
    pixKey.trim() !== (account.pixConfig?.key ?? "") ||
    (Boolean(pixKey.trim()) &&
      (pixMerchant.trim() !== (account.pixConfig?.merchantName ?? "") ||
        pixCity.trim() !== (account.pixConfig?.city ?? "")));
  const board = boardId === "none" ? null : boardId;
  const save = () =>
    update.mutate(
      {
        accountId: account.id,
        label,
        people,
        agentId: agentId === "none" ? null : agentId,
        agentOn: agentId !== "none" && agentOn,
        ...(agentId !== "none" && account.agentMode !== undefined ? { agentMode } : {}),
        agentStyle: style,
        instructions,
        ...(pixChanged
          ? {
              pixConfig: pixKey.trim()
                ? { key: pixKey.trim(), merchantName: pixMerchant.trim(), city: pixCity.trim() }
                : null,
            }
          : {}),
        ...(board !== (account.kanbanBoardId ?? null) ? { kanbanBoardId: board } : {}),
        ...(account.teamDoug !== undefined && teamDoug !== account.teamDoug ? { teamDoug } : {}),
      },
      {
        onSuccess: () => {
          toast.show(w.settings.saved);
          onClose();
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );

  // What is written in the form stays while its automatic replies are looked at.
  if (step === "autoReply") return <AutoReplyDialog account={account} onClose={() => setStep("form")} />;

  if (step === "people") {
    const subjects: AccessSubject[] = dir.members.map((m) => ({
      id: m.userId,
      name: m.name,
      detail: m.email,
      lead: <Avatar name={m.name} imageUrl={m.avatarUrl ?? m.image} size="sm" />,
    }));
    const use = { value: "use" as const, label: w.access.level };
    return (
      <AccessDialog<"use">
        title={w.access.title}
        description={w.access.text}
        base={[]}
        subjects={subjects}
        levelOf={(s) => (people.includes(s.id) ? "use" : undefined)}
        levelsFor={() => [use]}
        onLevelChange={(s, level) =>
          setPeople((list) => (level ? [...new Set([...list, s.id])] : list.filter((id) => id !== s.id)))
        }
        labels={{
          add: w.access.add,
          addList: w.access.addList,
          addSearch: w.access.addSearch,
          noResults: w.access.noResults,
          removeOf: w.access.removeOf,
          levelOf: w.access.levelOf,
          close: w.connectDialog.close,
          cancel: w.connectDialog.cancel,
          save: t("common.save"),
        }}
        onSave={() => setStep("form")}
        onClose={() => setStep("form")}
      />
    );
  }

  if (step === "newAgent") {
    return (
      <Dialog
        open
        onOpenChange={(open) => !open && setStep("form")}
        title={w.settings.newAgentTitle}
        description={w.settings.newAgentText}
        closeLabel={w.connectDialog.close}
        width={440}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            makeAgent();
          }}
        >
          <DialogBody>
            <FormStack>
              <Field label={w.settings.newAgentName} example={w.settings.newAgentExample}>
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={60} autoFocus />
              </Field>
            </FormStack>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="default" onClick={() => setStep("form")}>
              {w.connectDialog.cancel}
            </Button>
            <Button type="submit" variant="primary" loading={createAgent.isPending} disabled={!newName.trim()}>
              {w.settings.newAgentCreate}
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    );
  }

  if (step === "remove") {
    return (
      <Dialog
        open
        onOpenChange={(open) => !open && setStep("form")}
        title={w.settings.removeTitle}
        description={w.settings.removeText}
        closeLabel={w.connectDialog.close}
        width={440}
      >
        <DialogFooter>
          <Button variant="default" onClick={() => setStep("form")}>
            {w.connectDialog.cancel}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(account.id, {
                onSuccess: () => {
                  toast.show(w.settings.removed);
                  onClose();
                },
                onError: (e) => toast.show(say(e), "error"),
              })
            }
          >
            {w.settings.removeConfirm}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={w.settings.title}
      closeLabel={w.connectDialog.close}
      width={600}
    >
      <DialogBody>
        <FormStack>
          <Field label={w.settings.name}>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} />
          </Field>
          <Field
            label={w.settings.people}
            labelAside={
              <Button variant="link" onClick={() => setStep("people")}>
                {w.settings.peopleEdit}
              </Button>
            }
          >
            <p className="wa-people">{names.length > 0 ? names.join(", ") : w.settings.peopleNone}</p>
          </Field>
          {account.teamDoug !== undefined && (
            <SettingRow title={w.doug.title} hint={{ name: w.doug.about, text: w.doug.hint }} htmlFor="wa-team-doug">
              <Switch id="wa-team-doug" checked={teamDoug} onCheckedChange={setTeamDoug} />
            </SettingRow>
          )}
          {!account.shared && <SharedWorkspacesField orgId={org.id} accountId={account.id} />}
          <Field label={w.settings.agent} hint={{ name: w.settings.agent, text: w.settings.agentHint }}>
            <Select
              value={agentId}
              onValueChange={(next) => {
                if (next === "new") {
                  setStep("newAgent");
                  return;
                }
                // Choosing an agent for a number that had none is asking it to answer: the switch starts on.
                if (agentId === "none" && next !== "none") setAgentOn(true);
                setAgentId(next);
              }}
              options={[
                { value: "none", label: w.settings.agentNone },
                // The agents the person's lists name, and the number's own one.
                ...(agents.data ?? [])
                  .filter((a) => a.listed !== false || a.id === account.agentId)
                  .map((a) => ({ value: a.id, label: a.name })),
                { value: "new", label: w.settings.newAgent },
              ]}
            />
          </Field>
          {chosen && (
            <Field label={w.settings.ai} hint={{ name: w.settings.ai, text: w.settings.aiHint }}>
              {/* The number's own AI is chosen among the saved agent's accounts: a new agent shows its own first. */}
              {chosen.id === account.agentId ? (
                <NumberAi account={account} agent={chosen} />
              ) : (
                <div className="wa-ai">
                  <ModelPickerButton agent={chosen} size="row" />
                </div>
              )}
            </Field>
          )}
          {agentId !== "none" &&
            (account.agentMode !== undefined ? (
              <Field
                label={w.settings.agentBehavior}
                hint={{ name: w.settings.agentBehavior, text: w.settings.agentBehaviorHint }}
              >
                <Segmented
                  block
                  label={w.settings.agentBehavior}
                  value={!agentOn ? "off" : agentMode}
                  onValueChange={(next) => {
                    if (next === "off") {
                      setAgentOn(false);
                    } else {
                      setAgentOn(true);
                      setAgentMode(next as WhatsAppAgentMode);
                    }
                  }}
                  options={[
                    { value: "off", label: w.settings.modeOff },
                    { value: "suggest", label: w.settings.modeSuggest },
                    { value: "auto", label: w.settings.modeAuto },
                  ]}
                />
              </Field>
            ) : (
              <SettingRow
                title={w.settings.agentOn}
                hint={{ name: w.settings.agentOn, text: w.settings.agentOnHint }}
                htmlFor="wa-agent-on"
              >
                <Switch id="wa-agent-on" checked={agentOn} onCheckedChange={setAgentOn} />
              </SettingRow>
            ))}
          {agentId !== "none" && (
            <div className="wa-style">
              <Field label={w.style.wait} hint={{ name: w.style.wait, text: w.style.waitHint }}>
                <Select
                  value={String(style.waitSeconds)}
                  onValueChange={(v) => setStyle((s) => ({ ...s, waitSeconds: Number(v) }))}
                  options={withOwn(WAITS, style.waitSeconds).map((n) => ({
                    value: String(n),
                    label: w.style.seconds(n),
                  }))}
                />
              </Field>
              {!(agentOn && agentMode === "suggest") && (
                <Field label={w.style.pace} hint={{ name: w.style.pace, text: w.style.paceHint }}>
                  <Select
                    value={style.pace}
                    onValueChange={(v) => setStyle((s) => ({ ...s, pace: v as WhatsAppPace }))}
                    options={PACES.map((pace) => ({ value: pace, label: w.style.paces[pace] }))}
                  />
                </Field>
              )}
              <Field label={w.style.messages} hint={{ name: w.style.messages, text: w.style.messagesHint }}>
                <Select
                  value={String(style.messages)}
                  onValueChange={(v) => setStyle((s) => ({ ...s, messages: Number(v) }))}
                  options={[1, 2, 3].map((n) => ({ value: String(n), label: w.style.upTo(n) }))}
                />
              </Field>
              {!(agentOn && agentMode === "suggest") && (
                <Field label={w.style.quiet} hint={{ name: w.style.quiet, text: w.style.quietHint }}>
                  <Select
                    value={String(style.quietMinutes)}
                    onValueChange={(v) => setStyle((s) => ({ ...s, quietMinutes: Number(v) }))}
                    options={withOwn(QUIETS, style.quietMinutes).map((n) => ({
                      value: String(n),
                      label: w.style.minutes(n),
                    }))}
                  />
                </Field>
              )}
            </div>
          )}
          {agentId !== "none" && (
            <VoiceNotes
              on={style.voiceNotes ?? true}
              voice={style.voice ?? null}
              onChange={(next) => setStyle((s) => ({ ...s, ...next }))}
            />
          )}
          <Field
            label={w.settings.instructions}
            hint={{ name: w.settings.instructions, text: w.settings.instructionsHint }}
            labelAside={
              <Button variant="link" onClick={() => filePicker.current?.click()}>
                {w.settings.instructionsFile}
              </Button>
            }
            example={w.settings.instructionsDrop}
          >
            <Textarea
              className="wa-instructions"
              data-dropping={dropping}
              value={instructions}
              disabled={drafting}
              onChange={(e) => setInstructions(e.target.value)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropping(true);
              }}
              onDragLeave={() => setDropping(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDropping(false);
                if (drafting) return;
                void readFile(e.dataTransfer.files[0]);
              }}
              placeholder={w.settings.instructionsPlaceholder}
              maxLength={INSTRUCTIONS_MAX}
              rows={8}
            />
          </Field>
          <input
            ref={filePicker}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            hidden
            onChange={(e) => {
              void readFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {agentId !== "none" && agentId === account.agentId && (
            <Direction
              accountId={account.id}
              current={instructions}
              onDraft={(next) => setInstructions(next.slice(0, INSTRUCTIONS_MAX))}
              onBusy={setDrafting}
            />
          )}
          {account.manage && account.provider !== "meta" && (
            <SettingRow
              title={w.settings.disconnect}
              hint={{ name: w.settings.disconnect, text: w.settings.disconnectHint }}
            >
              <Button
                size="sm"
                variant="default"
                loading={logout.isPending}
                disabled={account.status === "logged_out"}
                onClick={() =>
                  logout.mutate(account.id, {
                    onSuccess: () => toast.show(w.settings.disconnected),
                    onError: (e) => toast.show(say(e), "error"),
                  })
                }
              >
                {w.settings.disconnectButton}
              </Button>
            </SettingRow>
          )}
          {account.manage && account.autoReply !== undefined && (
            <SettingRow
              title={extra.autoReply.title}
              hint={{ name: extra.autoReply.title, text: extra.autoReply.openHint }}
            >
              <Button
                size="sm"
                disabled={drafting}
                aria-label={extra.autoReply.open}
                onClick={() => setStep("autoReply")}
              >
                {extra.autoReply.openButton}
              </Button>
            </SettingRow>
          )}
          {/* A server that keeps neither says nothing of them: what couldn't be saved isn't asked. */}
          {account.pixConfig !== undefined && (
            <Field
              label={extra.pixAndKanban.pixKey}
              hint={{ name: extra.pixAndKanban.pixKey, text: extra.pixAndKanban.pixKeyHint }}
              example={extra.pixAndKanban.pixKeyExample}
            >
              <Input
                value={pixKey}
                onChange={(e) => setPixKey(e.target.value)}
                maxLength={PIX_FIELD_MAX}
                autoComplete="off"
              />
            </Field>
          )}
          {pixKey.trim() && (
            <div className="wa-auto__grid">
              <Field label={extra.pixAndKanban.merchantName}>
                <Input value={pixMerchant} onChange={(e) => setPixMerchant(e.target.value)} maxLength={25} />
              </Field>
              <Field label={extra.pixAndKanban.city}>
                <Input value={pixCity} onChange={(e) => setPixCity(e.target.value)} maxLength={15} />
              </Field>
            </div>
          )}
          {account.kanbanBoardId !== undefined && (
            <Field
              label={extra.pixAndKanban.board}
              hint={{ name: extra.pixAndKanban.board, text: extra.pixAndKanban.boardHint }}
            >
              <Select value={boardId} onValueChange={setBoardId} options={boardOptions} />
            </Field>
          )}
        </FormStack>
      </DialogBody>
      <DialogFooter
        note={
          <Button variant="link" onClick={() => setStep("remove")}>
            {w.settings.remove}
          </Button>
        }
      >
        <Button variant="default" onClick={onClose}>
          {w.connectDialog.cancel}
        </Button>
        <Button variant="primary" loading={update.isPending} disabled={!label.trim() || drafting} onClick={save}>
          {w.settings.save}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** A take of the microphone for one direction, at most `DIRECTION_SECONDS_MAX` long. */
function useDirectionTake(onTake: (take: { file: Blob; fileName: string; seconds: number }) => void) {
  const w = useExtraWords().direction;
  const toast = useToast();
  const [state, setState] = useState<"idle" | "starting" | "recording">("idle");
  const [seconds, setSeconds] = useState(0);
  const live = useRef<{ recorder: MediaRecorder; stream: MediaStream; at: number } | null>(null);
  const gone = useRef(false);
  const latest = useRef(onTake);
  latest.current = onTake;
  const release = (keep: boolean) => {
    const now = live.current;
    if (!now) return;
    live.current = null;
    const ms = Date.now() - now.at;
    const chunks: Blob[] = [];
    now.recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    now.recorder.onstop = () => {
      for (const track of now.stream.getTracks()) track.stop();
      if (!keep || gone.current) return;
      const type = (now.recorder.mimeType || "audio/webm").split(";")[0] ?? "audio/webm";
      const file = new Blob(chunks, { type });
      if (ms < DIRECTION_MS_MIN || file.size === 0) {
        toast.show(w.tooShort, "error");
        return;
      }
      latest.current({
        file,
        fileName: type.includes("mp4") ? "direcao.m4a" : type.includes("ogg") ? "direcao.ogg" : "direcao.webm",
        seconds: Math.min(DIRECTION_SECONDS_MAX, ms / 1000),
      });
    };
    if (now.recorder.state === "inactive") for (const track of now.stream.getTracks()) track.stop();
    else now.recorder.stop();
    if (!gone.current) setState("idle");
  };
  const ending = useRef(release);
  ending.current = release;
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      ending.current(false);
    };
  }, []);
  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => {
      const past = Math.floor((Date.now() - (live.current?.at ?? Date.now())) / 1000);
      setSeconds(past);
      if (past >= DIRECTION_SECONDS_MAX) ending.current(true);
    }, 250);
    return () => clearInterval(timer);
  }, [state]);
  const start = async () => {
    if (state !== "idle") return;
    // Absent on plain HTTP and in older browsers.
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast.show(w.micUnsupported, "error");
      return;
    }
    setState("starting");
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // The dialog closed while the browser was asking.
      if (gone.current) throw new Error("gone");
      const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((one) =>
        MediaRecorder.isTypeSupported(one),
      );
      const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      recorder.start();
      live.current = { recorder, stream, at: Date.now() };
      setSeconds(0);
      setState("recording");
    } catch {
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (gone.current) return;
      setState("idle");
      toast.show(w.micBlocked, "error");
    }
  };
  return { state, seconds, start, stop: () => release(true), cancel: () => release(false) };
}

/**
 * A new direction for the instructions, under them (docs/adr/doug-0004-whatsapp-bridge.md, addendum 2026-11-17): typed
 * or recorded. The number's AI rewrites the whole document with it and the draft takes the field's place, with what
 * changed to read and a way back. Nothing is kept until the settings are saved.
 */
function Direction({
  accountId,
  current,
  onDraft,
  onBusy,
}: {
  accountId: string;
  current: string;
  onDraft: (instructions: string) => void;
  /** Recording or rewriting: the instructions wait for it. */
  onBusy: (busy: boolean) => void;
}) {
  const w = useExtraWords().direction;
  const { org } = useOrg();
  const toast = useToast();
  const say = useWhatsAppError();
  const draft = useDraftWhatsAppInstructions(org.id, accountId);
  const [text, setText] = useState("");
  const [heard, setHeard] = useState("");
  const [change, setChange] = useState<{ before: string; after: string } | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const run = (audio?: { file: Blob; fileName: string; seconds: number }) => {
    const typed = text.trim();
    if (draft.isPending || (!typed && !audio)) return;
    draft.mutate(
      { current, ...(typed ? { text: typed } : {}), ...(audio ? { audio } : {}) },
      {
        onSuccess: (made) => {
          setChange({ before: current, after: made.instructions });
          setHeard(made.heard);
          setText("");
          onDraft(made.instructions);
          toast.show(w.drafted);
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  };
  const take = useDirectionTake(run);
  const busy = draft.isPending || take.state !== "idle";
  const tell = useRef(onBusy);
  tell.current = onBusy;
  useEffect(() => {
    tell.current(busy);
    return () => tell.current(false);
  }, [busy]);
  const clock = `${Math.floor(take.seconds / 60)}:${String(take.seconds % 60).padStart(2, "0")}`;
  return (
    <div className="wa-direction">
      <Field label={w.title} hint={{ name: w.title, text: w.hint }} group>
        <div className="wa-direction__bar">
          {take.state === "recording" ? (
            <>
              <span className="wa-direction__state" data-recording="true">
                <Icon name="mic" />
                {w.recording(clock)}
              </span>
              <Button variant="ghost" icon="trash" iconOnly aria-label={w.discard} onClick={take.cancel} />
              <Button icon="stop" onClick={take.stop}>
                {w.stop}
              </Button>
            </>
          ) : draft.isPending ? (
            <span className="wa-direction__state" role="status">
              <Spinner />
              {w.generating}
            </span>
          ) : (
            <>
              <Input
                aria-label={w.title}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  run();
                }}
                placeholder={w.placeholder}
                maxLength={DIRECTION_MAX}
              />
              <Button
                icon="mic"
                iconOnly
                aria-label={w.record}
                loading={take.state === "starting"}
                onClick={() => void take.start()}
              />
              <Button disabled={!text.trim() || busy} onClick={() => run()}>
                {w.apply}
              </Button>
            </>
          )}
        </div>
      </Field>
      {change && !draft.isPending && (
        <>
          {heard && <p className="wa-direction__heard">{w.heard(heard)}</p>}
          <div className="wa-direction__after">
            <Button variant="link" aria-expanded={showDiff} onClick={() => setShowDiff((now) => !now)}>
              {showDiff ? w.hideDiff : w.showDiff}
            </Button>
            <Button
              variant="link"
              onClick={() => {
                onDraft(change.before);
                setChange(null);
                setHeard("");
                setShowDiff(false);
              }}
            >
              {w.undo}
            </Button>
          </div>
          {showDiff && (
            <div className="wa-direction__diff">
              <Diff
                lines={diffLines(change.before.split("\n"), change.after.split("\n"))}
                addedLabel={w.added}
                removedLabel={w.removed}
                aria-label={w.diff}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A first message to a phone number the number never talked to. */
export function NewChatDialog({ accountId, onClose }: { accountId: string; onClose: (chatId?: string) => void }) {
  const w = useWords();
  const { org } = useOrg();
  const send = useSendWhatsApp(org.id, accountId);
  const say = useWhatsAppError();
  const [phone, setPhone] = useState("");
  const [text, setText] = useState("");
  const ready = phone.replace(/\D/g, "").length >= 8 && text.trim().length > 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || send.isPending) return;
    send.mutate({ phone, text }, { onSuccess: (sent) => onClose(sent.chatId) });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={w.newChatDialog.title}
      closeLabel={w.connectDialog.close}
      width={440}
    >
      <form onSubmit={submit}>
        <DialogBody>
          <FormStack>
            <Field label={w.newChatDialog.phone} example={w.newChatDialog.phoneExample}>
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                inputMode="tel"
                autoComplete="off"
                maxLength={32}
                autoFocus
              />
            </Field>
            <Field label={w.newChatDialog.text} error={send.isError ? say(send.error) : undefined}>
              <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4096} />
            </Field>
          </FormStack>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="default" onClick={() => onClose()}>
            {w.connectDialog.cancel}
          </Button>
          <Button type="submit" variant="primary" loading={send.isPending} disabled={!ready}>
            {w.newChatDialog.send}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/** The kinds a number can answer with (`whatsapp/brain.ts` on the server). */
const NUMBER_KINDS = ["model", "claude_code", "codex", "antigravity"] as const;

/**
 * What thinks on the number (docs/adr/doug-0004-whatsapp-bridge.md): the agent's own AI, changed for the agent
 * everywhere, or one for this number alone, the agent untouched. Either way the agent answers with what it knows.
 */
/**
 * The agent's voice notes (docs/adr/doug-0004-whatsapp-bridge.md, addendum 2026-11-15): on or off, and the voice, with
 * its sample to hear. Saved with the rest of the number's settings. Nothing here when the server has no voice.
 */
function VoiceNotes({
  on,
  voice,
  onChange,
}: {
  on: boolean;
  voice: string | null;
  onChange: (next: { voiceNotes?: boolean; voice?: string | null }) => void;
}) {
  const w = useWords();
  const { org } = useOrg();
  const voices = useWhatsAppVoices(org.id);
  const sample = useRef<HTMLAudioElement | null>(null);
  if (!voices.data?.on) return null;
  const list = voices.data.voices;
  const chosen = voice ?? "default";
  const options = [
    { value: "default", label: w.style.voiceDefault },
    ...list.map((v) => ({ value: v.id, label: v.labels.length ? `${v.name} · ${v.labels.join(", ")}` : v.name })),
  ];
  if (voice && !list.some((v) => v.id === voice)) options.push({ value: voice, label: voice });
  const listen = () => {
    sample.current?.pause();
    const audio = new Audio(whatsappVoicePreviewUrl(org.id, voice ?? voices.data?.default ?? ""));
    sample.current = audio;
    void audio.play().catch(() => {});
  };
  return (
    <>
      <SettingRow
        title={w.style.voiceNotes}
        hint={{ name: w.style.voiceNotes, text: w.style.voiceNotesHint }}
        htmlFor="wa-voice-notes"
      >
        <Switch id="wa-voice-notes" checked={on} onCheckedChange={(next) => onChange({ voiceNotes: next })} />
      </SettingRow>
      {on && (
        <Field label={w.style.voice}>
          <div className="wa-voice">
            <Select
              className="wa-voice__pick"
              value={chosen}
              onValueChange={(next) => onChange({ voice: next === "default" ? null : next })}
              options={options}
            />
            <Button icon="play" onClick={listen}>
              {w.style.listen}
            </Button>
          </div>
        </Field>
      )}
    </>
  );
}

function NumberAi({ account, agent }: { account: WhatsAppAccount; agent: Agent }) {
  const w = useWords();
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const say = useWhatsAppError();
  const dir = useDirectory(org.id);
  const models = useModels();
  const brain = useWhatsAppBrain(org.id, account.id);
  const setBrain = useSetWhatsAppBrain(org.id, account.id);
  // The agent's admin or owner only: anyone else reads the agent's own AI, as before.
  const mayChoose = brain.data?.canEdit === true;
  const own = brain.data?.own ?? account.ownAi ?? false;
  const owner = agent.ownerUserId ? dir.memberById.get(agent.ownerUserId) : undefined;
  const target: BrainTarget | undefined = brain.data
    ? {
        view: brain.data,
        apiModel: brain.data.apiModel,
        kinds: NUMBER_KINDS,
        thinks: agentThinks(
          t,
          { id: agent.id, brain: brain.data.line ?? undefined, model: brain.data.apiModel },
          { owner: owner?.name.split(" ")[0], agents: dir.agents, models: models.data?.models ?? [] },
        ),
        apply: async (pick, model) => {
          await setBrain.mutateAsync({ ...(pick ? { brain: pick } : {}), ...(model !== undefined ? { model } : {}) });
          await brain.refetch();
        },
        saved: (model) => w.settings.aiSaved(model),
      }
    : undefined;
  const choose = (next: string) => {
    if ((next === "own") === own) return;
    // An AI of its own starts as the agent's: what thinks doesn't change until another one is picked.
    setBrain.mutate(next === "own" ? {} : null, {
      onSuccess: () => void brain.refetch(),
      onError: (e) => toast.show(say(e), "error"),
    });
  };
  return (
    <div className="wa-ai">
      {mayChoose && (
        <div className="wa-ai__which">
          <Select
            value={own ? "own" : "same"}
            onValueChange={choose}
            disabled={setBrain.isPending}
            options={[
              { value: "same", label: w.settings.aiSame },
              { value: "own", label: w.settings.aiOwn },
            ]}
          />
        </div>
      )}
      {own && target ? (
        <ModelPickerButton agent={agent} size="row" target={target} />
      ) : (
        <ModelPickerButton agent={agent} size="row" />
      )}
    </div>
  );
}

/** Share an owned WhatsApp number with other workspaces the caller manages (`doug-0172`). */
function SharedWorkspacesField({ orgId, accountId }: { orgId: string; accountId: string }) {
  const api = useApi();
  const toast = useToast();
  const say = useWhatsAppError();
  const shares = useWhatsAppShares(orgId, accountId, Boolean(api.whatsapp?.shares));
  const add = useShareWhatsAppAccount(orgId, accountId);
  const remove = useUnshareWhatsAppAccount(orgId, accountId);
  const sharedWith = shares.data?.sharedWith ?? [];
  const available = shares.data?.availableOrgs ?? [];
  if (!api.whatsapp?.shares || (sharedWith.length === 0 && available.length === 0)) return null;
  return (
    <Field
      label="Compartilhar número do Doug com outros workspaces"
      hint={{
        name: "Número compartilhado do Doug",
        text: "Outros workspaces que você gerencia podem usar este mesmo número para falar 1:1 com o Doug (troca via /ws) e conectar grupos (via /ws no grupo). Conversas de clientes deste workspace nunca ficam visíveis lá.",
      }}
    >
      <div className="wa-shared-orgs" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {sharedWith.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {sharedWith.map((item) => (
              <Chip key={item.orgId}>
                <span>{item.name}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="close"
                  aria-label={`Remover ${item.name}`}
                  onClick={() =>
                    remove.mutate(item.orgId, {
                      onSuccess: () => toast.show(`Compartilhamento removido de ${item.name}`),
                      onError: (e) => toast.show(say(e), "error"),
                    })
                  }
                />
              </Chip>
            ))}
          </div>
        )}
        {available.length > 0 && (
          <Select
            value=""
            placeholder="Adicionar workspace…"
            disabled={add.isPending}
            onValueChange={(targetOrgId) => {
              if (!targetOrgId) return;
              add.mutate(targetOrgId, {
                onSuccess: () => toast.show("Número compartilhado com o workspace"),
                onError: (e) => toast.show(say(e), "error"),
              });
            }}
            options={available.map((o) => ({ value: o.orgId, label: o.name }))}
          />
        )}
      </div>
    </Field>
  );
}
