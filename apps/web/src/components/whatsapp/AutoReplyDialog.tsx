import {
  useApi,
  useSimulateWhatsApp,
  useUpdateWhatsApp,
  useWhatsAppClients,
  type WhatsAppAccount,
  type WhatsAppAutoReplyConfig,
  type WhatsAppSimulationResult,
} from "@talos/client";
import {
  Button,
  CheckboxPill,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormStack,
  Input,
  Segmented,
  Select,
  SettingRow,
  Switch,
  Textarea,
} from "@talos/ui";
import { type FormEvent, useState } from "react";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { type ExtraWords, useExtraWords } from "./extra-words";
import { useWhatsAppError } from "./whatsapp-errors";
import "./whatsapp-dialogs.css";

/** As the server takes them (`packages/engine/src/whatsapp/auto-reply.ts`). */
const TEXT_MAX = 4000;
const KEYWORDS_MAX = 100;
const COOLDOWN_MAX = 7 * 24 * 60;
/** The zones offered; the number's own and this browser's show beside them. */
const ZONES = [
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Cuiaba",
  "America/Rio_Branco",
  "America/Noronha",
  "America/New_York",
  "Europe/Lisbon",
  "UTC",
];
const DAYS = [0, 1, 2, 3, 4, 5, 6];

function configOf(saved: WhatsAppAutoReplyConfig | null | undefined, w: ExtraWords["autoReply"]) {
  const config: WhatsAppAutoReplyConfig = {
    enabled: false,
    aiFallback: true,
    timezone: "America/Sao_Paulo",
    cooldownMin: 60,
    humanize: true,
    alwaysTranscribe: false,
    ...saved,
    welcome: { enabled: false, text: w.welcomeDefault, ...saved?.welcome },
    away: {
      enabled: false,
      start: "08:00",
      end: "18:00",
      days: [1, 2, 3, 4, 5],
      text: w.awayDefault,
      ...saved?.away,
    },
    keywords: saved?.keywords ?? [],
  };
  return config;
}

/** An id no rule of the list has (`crypto.randomUUID` isn't there on a server opened over plain HTTP). */
function newRuleId(rules: readonly { id: string }[]) {
  let n = rules.length + 1;
  while (rules.some((rule) => rule.id === `k${n}`)) n += 1;
  return `k${n}`;
}

function zonesWith(own: string) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return [...new Set([...ZONES, own, here])].filter(Boolean).map((zone) => ({
    value: zone,
    label: zone.replaceAll("_", " "),
  }));
}

/** What a number answers by rule, and a message tried on it. Whoever can't change the number only tries it. */
export function AutoReplyDialog({ account, onClose }: { account: WhatsAppAccount; onClose: () => void }) {
  const words = useExtraWords();
  const w = words.autoReply;
  const { org } = useOrg();
  const api = useApi();
  const canSimulate = Boolean(api.whatsapp?.simulate);
  const update = useUpdateWhatsApp(org.id);
  const toast = useToast();
  const say = useWhatsAppError();
  const [tab, setTab] = useState<"rules" | "simulator">(account.manage ? "rules" : "simulator");
  const [config, setConfig] = useState(() => configOf(account.autoReply, w));
  const [cooldown, setCooldown] = useState(String(config.cooldownMin));
  const [touched, setTouched] = useState(false);
  const change = (patch: Partial<WhatsAppAutoReplyConfig>) => {
    setTouched(true);
    setConfig((now) => ({ ...now, ...patch }));
  };
  const minutes = Number(cooldown);
  const cooldownOk = /^\d+$/.test(cooldown.trim()) && minutes <= COOLDOWN_MAX;
  // A rule nobody wrote anything in is dropped; one half written is asked for.
  const keywords = config.keywords.filter((rule) => rule.words.trim() || rule.reply.trim());
  const incomplete =
    (config.welcome.enabled && !config.welcome.text.trim()) ||
    (config.away.enabled && (!config.away.text.trim() || !config.away.start || !config.away.end || !cooldownOk)) ||
    keywords.some((rule) => !rule.words.trim() || !rule.reply.trim());
  const save = () =>
    update.mutate(
      {
        accountId: account.id,
        autoReply: { ...config, keywords, cooldownMin: cooldownOk ? minutes : config.cooldownMin },
      },
      {
        onSuccess: () => {
          toast.show(w.saved);
          onClose();
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={w.title}
      closeLabel={words.close}
      width={680}
      unsaved={touched}
    >
      <DialogBody>
        <FormStack>
          {account.manage && canSimulate && (
            <Segmented
              block
              label={w.tabs}
              value={tab}
              onValueChange={setTab}
              options={[
                { value: "rules", label: w.tabRules },
                { value: "simulator", label: w.tabSimulator },
              ]}
            />
          )}
          {tab === "rules" ? (
            <Rules
              config={config}
              cooldown={cooldown}
              cooldownOk={cooldownOk}
              onChange={change}
              onCooldown={(next) => {
                setTouched(true);
                setCooldown(next);
              }}
              w={w}
            />
          ) : null}
          {/* Kept mounted: a test and its answer stay while the rules are looked at. */}
          {canSimulate && (
            <div hidden={tab !== "simulator"}>
              <Simulator account={account} unsaved={touched} w={w} />
            </div>
          )}
        </FormStack>
      </DialogBody>
      <DialogFooter>
        {tab === "simulator" && !touched ? (
          <Button variant="default" onClick={onClose}>
            {words.close}
          </Button>
        ) : (
          <>
            <Button variant="default" onClick={onClose}>
              {account.manage ? words.cancel : words.close}
            </Button>
            {account.manage && (
              <Button variant="primary" loading={update.isPending} disabled={incomplete} onClick={save}>
                {w.save}
              </Button>
            )}
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}

function Rules({
  config,
  cooldown,
  cooldownOk,
  onChange,
  onCooldown,
  w,
}: {
  config: WhatsAppAutoReplyConfig;
  cooldown: string;
  cooldownOk: boolean;
  onChange: (patch: Partial<WhatsAppAutoReplyConfig>) => void;
  onCooldown: (next: string) => void;
  w: ExtraWords["autoReply"];
}) {
  const { welcome, away, keywords } = config;
  const missing = (text: string) => (text.trim() ? undefined : w.missing);
  const setRule = (id: string, patch: Partial<(typeof keywords)[number]>) =>
    onChange({ keywords: keywords.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)) });
  return (
    <>
      <SettingRow title={w.enabled} hint={{ name: w.enabled, text: w.enabledHint }} htmlFor="wa-auto-on">
        <Switch id="wa-auto-on" checked={config.enabled} onCheckedChange={(enabled) => onChange({ enabled })} />
      </SettingRow>
      <section className="wa-auto__section">
        <SettingRow title={w.welcome} hint={{ name: w.welcome, text: w.welcomeHint }} htmlFor="wa-auto-welcome">
          <Switch
            id="wa-auto-welcome"
            checked={welcome.enabled}
            onCheckedChange={(enabled) => onChange({ welcome: { ...welcome, enabled } })}
          />
        </SettingRow>
        {welcome.enabled && (
          <Field label={w.welcomeText} example={w.nameExample} error={missing(welcome.text)}>
            <Textarea
              value={welcome.text}
              onChange={(e) => onChange({ welcome: { ...welcome, text: e.target.value } })}
              maxLength={TEXT_MAX}
              rows={3}
            />
          </Field>
        )}
      </section>
      <section className="wa-auto__section">
        <SettingRow title={w.away} hint={{ name: w.away, text: w.awayHint }} htmlFor="wa-auto-away">
          <Switch
            id="wa-auto-away"
            checked={away.enabled}
            onCheckedChange={(enabled) => onChange({ away: { ...away, enabled } })}
          />
        </SettingRow>
        {away.enabled && (
          <>
            <div className="wa-auto__grid">
              <Field label={w.start} error={missing(away.start)}>
                <Input
                  type="time"
                  value={away.start}
                  onChange={(e) => onChange({ away: { ...away, start: e.target.value } })}
                />
              </Field>
              <Field label={w.end} error={missing(away.end)}>
                <Input
                  type="time"
                  value={away.end}
                  onChange={(e) => onChange({ away: { ...away, end: e.target.value } })}
                />
              </Field>
            </div>
            <Field label={w.days} group>
              {/* biome-ignore lint/a11y/useSemanticElements: the field draws the label, a fieldset would draw its own */}
              <div className="wa-days" role="group" aria-label={w.days}>
                {DAYS.map((day) => {
                  const on = away.days.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className="wa-days__day"
                      aria-pressed={on}
                      aria-label={w.dayLong[day]}
                      onClick={() =>
                        onChange({
                          away: {
                            ...away,
                            days: on ? away.days.filter((d) => d !== day) : [...away.days, day].sort((a, b) => a - b),
                          },
                        })
                      }
                    >
                      {w.dayShort[day]}
                    </button>
                  );
                })}
              </div>
            </Field>
            <div className="wa-auto__grid">
              <Field label={w.timezone}>
                <Select
                  value={config.timezone}
                  onValueChange={(timezone) => onChange({ timezone })}
                  options={zonesWith(config.timezone)}
                />
              </Field>
              <Field
                label={w.cooldown}
                hint={{ name: w.cooldown, text: w.cooldownHint }}
                error={cooldownOk ? undefined : w.badCooldown}
              >
                <Input
                  type="number"
                  min={0}
                  max={COOLDOWN_MAX}
                  step={1}
                  value={cooldown}
                  onChange={(e) => onCooldown(e.target.value)}
                />
              </Field>
            </div>
            <Field label={w.awayText} example={w.nameExample} error={missing(away.text)}>
              <Textarea
                value={away.text}
                onChange={(e) => onChange({ away: { ...away, text: e.target.value } })}
                maxLength={TEXT_MAX}
                rows={3}
              />
            </Field>
          </>
        )}
      </section>
      <section className="wa-auto__section">
        <SettingRow title={w.keywords} hint={{ name: w.keywords, text: w.keywordsHint }}>
          <Button
            size="sm"
            icon="plus"
            disabled={keywords.length >= KEYWORDS_MAX}
            onClick={() =>
              onChange({ keywords: [...keywords, { id: newRuleId(keywords), words: "", reply: "", enabled: true }] })
            }
          >
            {w.keywordAdd}
          </Button>
        </SettingRow>
        {keywords.map((rule, i) => (
          <div className="wa-keyword" key={rule.id}>
            <div className="wa-keyword__head">
              <span className="wa-keyword__name">{w.keyword(i + 1)}</span>
              <Switch
                aria-label={w.keywordOn(i + 1)}
                checked={rule.enabled}
                onCheckedChange={(enabled) => setRule(rule.id, { enabled })}
              />
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                iconOnly
                aria-label={w.keywordRemove(i + 1)}
                onClick={() => onChange({ keywords: keywords.filter((other) => other.id !== rule.id) })}
              />
            </div>
            <Field label={w.words} example={w.wordsExample} error={rule.reply.trim() ? missing(rule.words) : undefined}>
              <Input
                value={rule.words}
                onChange={(e) => setRule(rule.id, { words: e.target.value })}
                maxLength={TEXT_MAX}
              />
            </Field>
            <Field label={w.reply} example={w.nameExample} error={rule.words.trim() ? missing(rule.reply) : undefined}>
              <Textarea
                value={rule.reply}
                onChange={(e) => setRule(rule.id, { reply: e.target.value })}
                maxLength={TEXT_MAX}
                rows={2}
              />
            </Field>
          </div>
        ))}
      </section>
      <section className="wa-auto__section">
        <h3 className="wa-auto__title">{w.behavior}</h3>
        <SettingRow title={w.aiFallback} hint={{ name: w.aiFallback, text: w.aiFallbackHint }} htmlFor="wa-auto-ai">
          <Switch
            id="wa-auto-ai"
            checked={config.aiFallback}
            onCheckedChange={(aiFallback) => onChange({ aiFallback })}
          />
        </SettingRow>
        <SettingRow title={w.humanize} hint={{ name: w.humanize, text: w.humanizeHint }} htmlFor="wa-auto-human">
          <Switch id="wa-auto-human" checked={config.humanize} onCheckedChange={(humanize) => onChange({ humanize })} />
        </SettingRow>
        <SettingRow
          title={w.alwaysTranscribe}
          hint={{ name: w.alwaysTranscribe, text: w.alwaysTranscribeHint }}
          htmlFor="wa-auto-hear"
        >
          <Switch
            id="wa-auto-hear"
            checked={config.alwaysTranscribe}
            onCheckedChange={(alwaysTranscribe) => onChange({ alwaysTranscribe })}
          />
        </SettingRow>
      </section>
    </>
  );
}

/** A customer's message tried on the number as it is saved: nothing is sent or kept. */
function Simulator({
  account,
  unsaved,
  w,
}: {
  account: WhatsAppAccount;
  unsaved: boolean;
  w: ExtraWords["autoReply"];
}) {
  const { org } = useOrg();
  const say = useWhatsAppError();
  const simulate = useSimulateWhatsApp(org.id, account.id);
  const clients = useWhatsAppClients(org.id);
  const [text, setText] = useState("");
  const [contactName, setContactName] = useState("");
  const [client, setClient] = useState("");
  const [isNew, setIsNew] = useState(true);
  const [outside, setOutside] = useState(false);
  const names = clients.data?.clients ?? [];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const said = text.trim();
    if (!said || simulate.isPending) return;
    simulate.mutate({
      text: said,
      isNew,
      simulateOutsideHours: outside,
      ...(contactName.trim() ? { contactName: contactName.trim() } : {}),
      portalClient: client || null,
    });
  };
  return (
    <form onSubmit={submit}>
      <FormStack>
        {unsaved && <p className="wa-sim__note">{w.unsaved}</p>}
        <Field label={w.message} example={w.messageExample}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={TEXT_MAX} rows={3} />
        </Field>
        <div className="wa-auto__grid">
          <Field label={w.contactName}>
            <Input value={contactName} onChange={(e) => setContactName(e.target.value)} maxLength={120} />
          </Field>
          {names.length > 0 && (
            <Field label={w.portalClient}>
              <Select
                value={client || "none"}
                onValueChange={(next) => setClient(next === "none" ? "" : next)}
                options={[{ value: "none", label: w.noClient }, ...names.map((name) => ({ value: name, label: name }))]}
              />
            </Field>
          )}
        </div>
        <div className="wa-sim__checks">
          <CheckboxPill id="wa-sim-new" checked={isNew} onCheckedChange={setIsNew}>
            {w.isNew}
          </CheckboxPill>
          <CheckboxPill id="wa-sim-outside" checked={outside} onCheckedChange={setOutside}>
            {w.outsideHours}
          </CheckboxPill>
        </div>
        <div>
          <Button type="submit" variant="default" icon="play" loading={simulate.isPending} disabled={!text.trim()}>
            {w.run}
          </Button>
        </div>
        <div aria-live="polite">
          {simulate.isError ? (
            <p className="wa-sim__error">{say(simulate.error)}</p>
          ) : simulate.data && !simulate.isPending ? (
            <SimulationResult result={simulate.data} w={w} />
          ) : null}
        </div>
      </FormStack>
    </form>
  );
}

function SimulationResult({ result, w }: { result: WhatsAppSimulationResult; w: ExtraWords["autoReply"] }) {
  const handoff = result.action === "handoff";
  return (
    // biome-ignore lint/a11y/useSemanticElements: a named group of what came back, not a form's fieldset
    <div className="wa-sim__result" role="group" aria-label={w.result}>
      <h3 className="wa-auto__title">{w.result}</h3>
      <div className="wa-sim__tags">
        <Chip>{w.source[result.source]}</Chip>
        {result.ruleKind && <Chip>{w.ruleKind[result.ruleKind]}</Chip>}
        {handoff && <Chip icon="person">{w.handoff}</Chip>}
        {result.action === "wait" && <Chip icon="clock">{w.wait}</Chip>}
        {result.voice && <Chip icon="mic">{w.voice}</Chip>}
        {result.gif && <Chip icon="image">{w.gif(result.gif)}</Chip>}
      </div>
      {result.messages.map((message, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: messages can repeat; their order is the identity
        <p className="wa-sim__said" key={i}>
          {message}
        </p>
      ))}
      {result.messages.length === 0 && !handoff && result.action !== "wait" && (
        <p className="wa-meta__text">{w.nothing}</p>
      )}
      {result.note && (
        <p className="wa-sim__handoff">
          <strong>{w.note}: </strong>
          {result.note}
        </p>
      )}
    </div>
  );
}
