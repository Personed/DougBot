import {
  type AiSourcesPolicyConfig,
  type CodeExecApprovalScope,
  type DlpDetectorsConfig,
  type DlpMode,
  type DlpScope,
  type DlpTestResult,
  type DomainPolicyMode,
  type GovernanceOverview,
  type GuardrailPoliciesPatch,
  type MandatoryApprovalCategory,
  useTestDlp,
  useUpdateGuardrailPolicies,
  type WorkspaceGuardrailsConfig,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import {
  aiSourcesOf,
  CODE_EXEC_APPROVAL_SCOPES,
  DLP_DETECTOR_IDS,
  DLP_MODES,
  DLP_SCOPES,
  DOMAIN_POLICY_MODES,
  formatListLines,
  MANDATORY_APPROVAL_CATEGORIES,
  parseListLines,
} from "@talos/client/lib/governance";
import { can } from "@talos/client/lib/permissions";
import {
  Button,
  Card,
  CardHeader,
  Checkbox,
  Field,
  Icon,
  Locked,
  Segmented,
  Select,
  SettingNote,
  SettingRow,
  Switch,
  Textarea,
} from "@talos/ui";
import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommonInstructionsCard } from "@/components/CommonInstructionsCard";
import { InstinctModeCard } from "@/components/InstinctModeCard";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** The server's caps on each list (`GUARDRAIL_LIMITS` in packages/engine/src/guardrails.ts), said beside each field. */
const LIMITS = { domains: 100, emailDomains: 100, whatsappNumbers: 100, tools: 50, customTerms: 50 } as const;

/** The policies as the form edits them: lists as the text their fields hold, parsed only when saved or tried. */
interface Draft {
  dlpMode: DlpMode;
  dlpScope: DlpScope;
  detectors: DlpDetectorsConfig;
  customTerms: string;
  categories: MandatoryApprovalCategory[];
  codeExecScope: CodeExecApprovalScope;
  tools: string;
  overrideNeverAsk: boolean;
  domainsMode: DomainPolicyMode;
  domains: string;
  emailMode: DomainPolicyMode;
  emails: string;
  whatsappMode: DomainPolicyMode;
  whatsapp: string;
  aiSources: AiSourcesPolicyConfig;
}

const draftOf = (c: WorkspaceGuardrailsConfig): Draft => ({
  dlpMode: c.dlp.mode,
  dlpScope: c.dlp.scope,
  detectors: { ...c.dlp.detectors },
  customTerms: formatListLines(c.dlp.customTerms),
  categories: [...c.requireApproval.categories],
  codeExecScope: c.requireApproval.codeExecScope ?? "all",
  tools: formatListLines(c.requireApproval.tools),
  overrideNeverAsk: c.requireApproval.overrideNeverAsk,
  domainsMode: c.domains.mode,
  domains: formatListLines(c.domains.list),
  emailMode: c.outbound.emailDomainsMode,
  emails: formatListLines(c.outbound.emailDomains),
  whatsappMode: c.outbound.whatsappMode,
  whatsapp: formatListLines(c.outbound.whatsappNumbers),
  aiSources: aiSourcesOf(c),
});

/** Everything but the pause, as the server takes it: the categories in their fixed order. */
const patchOf = (d: Draft) =>
  ({
    dlp: {
      mode: d.dlpMode,
      scope: d.dlpScope,
      detectors: { ...d.detectors },
      customTerms: parseListLines(d.customTerms),
    },
    requireApproval: {
      categories: MANDATORY_APPROVAL_CATEGORIES.filter((c) => d.categories.includes(c)),
      codeExecScope: d.codeExecScope,
      tools: parseListLines(d.tools),
      overrideNeverAsk: d.overrideNeverAsk,
    },
    domains: { mode: d.domainsMode, list: parseListLines(d.domains) },
    outbound: {
      emailDomainsMode: d.emailMode,
      emailDomains: parseListLines(d.emails),
      whatsappMode: d.whatsappMode,
      whatsappNumbers: parseListLines(d.whatsapp),
    },
    aiSources: { ...d.aiSources },
  }) satisfies GuardrailPoliciesPatch;

/**
 * Governança › Políticas (docs/adr/doug-0136-guardrails-and-governance.md): sensitive data, required approvals, websites
 * and recipients, edited together and saved from one bar. Who doesn't configure the workspace reads them locked.
 * Instinct mode and the common instructions, the workspace's other rules for every agent, follow.
 */
export function PoliciesTab({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useUpdateGuardrailPolicies(org.id);
  const saved = draftOf(overview.config);
  const savedKey = JSON.stringify(patchOf(saved));
  const [draft, setDraft] = useState<Draft>(saved);
  // A save (or another person's) changes what is saved: the form starts from it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `savedKey` stands for `overview.config`'s content.
  useEffect(() => setDraft(draftOf(overview.config)), [savedKey]);
  const readOnly = !overview.canEdit;
  const dirty = JSON.stringify(patchOf(draft)) !== savedKey;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const busy = readOnly || save.isPending;

  const submit = () => {
    if (!dirty || busy) return;
    save.mutate(patchOf(draft), {
      onSuccess: () => toast.show(t("governance.saved")),
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  return (
    <>
      {readOnly && (
        <SettingNote icon="lock" quiet>
          {t("governance.readOnly")}
        </SettingNote>
      )}
      <Locked when={readOnly}>
        <AiSourcesCard draft={draft} set={set} disabled={busy} />
        <DlpCard draft={draft} set={set} disabled={busy} />
      </Locked>
      <DlpTester orgId={org.id} draft={draft} />
      <Locked when={readOnly}>
        <MandatoryCard draft={draft} set={set} disabled={busy} />
        <DomainsCard draft={draft} set={set} disabled={busy} />
        <OutboundCard draft={draft} set={set} disabled={busy} />
      </Locked>
      {can(org, "configure") && (
        <>
          <InstinctModeCard />
          <CommonInstructionsCard />
        </>
      )}
      {dirty && !readOnly && (
        <section className="agp-savebar" aria-label={t("governance.unsaved")}>
          <span className="agp-savebar__hint ac-iconline">
            <Icon name="edit" size={14} />
            <b>{t("governance.unsaved")}</b>
          </span>
          <Button disabled={save.isPending} onClick={() => setDraft(draftOf(overview.config))}>
            {t("governance.discard")}
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {t("governance.save")}
          </Button>
        </section>
      )}
    </>
  );
}

type SetDraft = <K extends keyof Draft>(key: K, value: Draft[K]) => void;
interface PartProps {
  draft: Draft;
  set: SetDraft;
  disabled: boolean;
}

/** A labelled checkbox with its line under the label, one per row. */
function CheckRow({
  checked,
  onChange,
  disabled,
  label,
  text,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
  label: ReactNode;
  text?: ReactNode;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="scope-row gov-check">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
      <span className="scope-row__text">
        <span>{label}</span>
        {text && <span className="gov-check__text">{text}</span>}
      </span>
    </label>
  );
}

function AiSourcesCard({ draft, set, disabled }: PartProps) {
  const { t } = useTranslation();
  const blockId = useId();
  const subsId = useId();
  const freeId = useId();
  const update = (patch: Partial<AiSourcesPolicyConfig>) => set("aiSources", { ...draft.aiSources, ...patch });

  return (
    <Card aria-labelledby="gov-ai-sources">
      <CardHeader
        id="gov-ai-sources"
        icon="shield"
        title={t("aiCockpit.aiSources.title")}
        subtitle={t("aiCockpit.aiSources.subtitle")}
      />
      <div className="gov-form">
        <SettingRow
          title={t("aiCockpit.aiSources.blockPaidApis")}
          htmlFor={blockId}
          hint={{
            name: t("common.about", { label: t("aiCockpit.aiSources.blockPaidApis") }),
            text: t("aiCockpit.aiSources.blockPaidApisText"),
          }}
        >
          <Switch
            id={blockId}
            checked={draft.aiSources.blockPaidApis}
            onCheckedChange={(on) => update({ blockPaidApis: on })}
            disabled={disabled}
          />
        </SettingRow>
        <SettingRow
          title={t("aiCockpit.aiSources.allowSubscriptions")}
          htmlFor={subsId}
          hint={{
            name: t("common.about", { label: t("aiCockpit.aiSources.allowSubscriptions") }),
            text: t("aiCockpit.aiSources.allowSubscriptionsText"),
          }}
        >
          <Switch
            id={subsId}
            checked={draft.aiSources.allowSubscriptions}
            onCheckedChange={(on) => update({ allowSubscriptions: on })}
            disabled={disabled}
          />
        </SettingRow>
        <SettingRow
          title={t("aiCockpit.aiSources.allowFreeModels")}
          htmlFor={freeId}
          hint={{
            name: t("common.about", { label: t("aiCockpit.aiSources.allowFreeModels") }),
            text: t("aiCockpit.aiSources.allowFreeModelsText"),
          }}
        >
          <Switch
            id={freeId}
            checked={draft.aiSources.allowFreeModels}
            onCheckedChange={(on) => update({ allowFreeModels: on })}
            disabled={disabled}
          />
        </SettingRow>
      </div>
    </Card>
  );
}

function DlpCard({ draft, set, disabled }: PartProps) {
  const { t } = useTranslation();
  const off = draft.dlpMode === "off";
  return (
    <Card aria-labelledby="gov-dlp">
      <CardHeader id="gov-dlp" icon="eye" title={t("governance.dlp.title")} subtitle={t("governance.dlp.lead")} />
      <div className="gov-form">
        <Field label={t("governance.dlp.mode")} example={t(`governance.dlp.modeText.${draft.dlpMode}`)}>
          <Select<DlpMode>
            value={draft.dlpMode}
            onValueChange={(v) => set("dlpMode", v)}
            disabled={disabled}
            options={DLP_MODES.map((m) => ({ value: m, label: t(`governance.dlp.modes.${m}`) }))}
          />
        </Field>
        {!off && (
          <>
            <Field group label={t("governance.dlp.scope")} example={t(`governance.dlp.scopeText.${draft.dlpScope}`)}>
              <Segmented<DlpScope>
                block
                value={draft.dlpScope}
                onValueChange={(v) => set("dlpScope", v)}
                disabled={disabled}
                label={t("governance.dlp.scope")}
                options={DLP_SCOPES.map((s) => ({ value: s, label: t(`governance.dlp.scopes.${s}`) }))}
              />
            </Field>
            <Field group label={t("governance.dlp.detectors")}>
              <div className="gov-checks">
                {DLP_DETECTOR_IDS.map((id) => (
                  <CheckRow
                    key={id}
                    checked={draft.detectors[id]}
                    onChange={(on) => set("detectors", { ...draft.detectors, [id]: on })}
                    disabled={disabled}
                    label={t(`governance.dlp.detector.${id}`)}
                    text={t(`governance.dlp.detectorText.${id}`)}
                  />
                ))}
              </div>
            </Field>
            <Field
              label={t("governance.dlp.customTerms")}
              example={t("governance.dlp.customTermsText", { max: LIMITS.customTerms })}
            >
              <Textarea
                rows={3}
                value={draft.customTerms}
                placeholder={t("governance.dlp.customTermsPlaceholder")}
                onChange={(e) => set("customTerms", e.target.value)}
                disabled={disabled}
              />
            </Field>
          </>
        )}
      </div>
    </Card>
  );
}

/** Tries a text against the settings on screen, saved or not. Nothing is recorded. */
function DlpTester({ orgId, draft }: { orgId: string; draft: Draft }) {
  const { t } = useTranslation();
  const toast = useToast();
  const test = useTestDlp(orgId);
  const [text, setText] = useState("");
  const [result, setResult] = useState<DlpTestResult | null>(null);
  const run = () => {
    if (!text.trim() || test.isPending) return;
    test.mutate(
      { text, dlp: patchOf(draft).dlp },
      { onSuccess: setResult, onError: (err) => toast.show(errorText(t, err), "error") },
    );
  };
  return (
    <Card aria-labelledby="gov-dlp-test">
      <CardHeader
        id="gov-dlp-test"
        icon="search"
        title={t("governance.dlp.tester.title")}
        subtitle={t("governance.dlp.tester.lead")}
      />
      <div className="gov-form">
        <Textarea
          rows={3}
          value={text}
          aria-label={t("governance.dlp.tester.placeholder")}
          placeholder={t("governance.dlp.tester.placeholder")}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
        />
        <div className="gov-acts">
          <Button loading={test.isPending} disabled={!text.trim()} onClick={run}>
            {test.isPending ? t("governance.dlp.tester.running") : t("governance.dlp.tester.run")}
          </Button>
        </div>
        {result && (
          <div className="gov-result" role="status">
            {!result.matched ? (
              <p className="gov-result__none">{t("governance.dlp.tester.nothing")}</p>
            ) : (
              <>
                <b className="gov-result__title">{t("governance.dlp.tester.found")}</b>
                <ul className="gov-result__list">
                  {result.findings.map((f) => (
                    <li key={f.detector} className="gov-result__row">
                      <span>
                        {t("governance.dlp.tester.count", {
                          detector: t(`governance.dlp.detector.${f.detector}`),
                          count: f.count,
                        })}
                      </span>
                      {f.samplesMasked.length > 0 && (
                        <span className="gov-result__samples">
                          <span className="ac-visually-hidden">{t("governance.dlp.tester.samples")}</span>
                          {f.samplesMasked.map((s) => (
                            <code key={s} className="ac-inlinecode">
                              {s}
                            </code>
                          ))}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <b className="gov-result__title">{t("governance.dlp.tester.redacted")}</b>
                <pre className="gov-result__redacted">{result.redacted}</pre>
              </>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function MandatoryCard({ draft, set, disabled }: PartProps) {
  const { t } = useTranslation();
  const toggle = (c: MandatoryApprovalCategory, on: boolean) =>
    set("categories", on ? [...draft.categories.filter((x) => x !== c), c] : draft.categories.filter((x) => x !== c));
  return (
    <Card aria-labelledby="gov-mandatory">
      <CardHeader
        id="gov-mandatory"
        icon="approve"
        title={t("governance.mandatory.title")}
        subtitle={t("governance.mandatory.lead")}
      />
      <div className="gov-form">
        <div className="gov-checks">
          {MANDATORY_APPROVAL_CATEGORIES.map((c) => (
            <Fragment key={c}>
              <CheckRow
                checked={draft.categories.includes(c)}
                onChange={(on) => toggle(c, on)}
                disabled={disabled}
                label={t(`governance.mandatory.categories.${c}`)}
                text={t(`governance.mandatory.categoryText.${c}`)}
              />
              {c === "code_exec" && draft.categories.includes("code_exec") && (
                <div className="gov-check__sub">
                  <Field
                    label={t("governance.mandatory.codeExecScope")}
                    example={t(`governance.mandatory.codeExecScopeText.${draft.codeExecScope}`)}
                  >
                    <Select<CodeExecApprovalScope>
                      value={draft.codeExecScope}
                      onValueChange={(v) => set("codeExecScope", v)}
                      disabled={disabled}
                      options={CODE_EXEC_APPROVAL_SCOPES.map((s) => ({
                        value: s,
                        label: t(`governance.mandatory.codeExecScopes.${s}`),
                      }))}
                    />
                  </Field>
                </div>
              )}
            </Fragment>
          ))}
        </div>
        <Field
          label={t("governance.mandatory.tools")}
          example={t("governance.mandatory.toolsText", { max: LIMITS.tools })}
        >
          <Textarea
            rows={3}
            value={draft.tools}
            placeholder={t("governance.mandatory.toolsPlaceholder")}
            onChange={(e) => set("tools", e.target.value)}
            disabled={disabled}
          />
        </Field>
        <SettingRow
          title={t("governance.mandatory.overrideNeverAsk")}
          htmlFor="gov-override-never"
          hint={{
            name: t("common.about", { label: t("governance.mandatory.overrideNeverAsk") }),
            text: t("governance.mandatory.overrideNeverAskText"),
          }}
        >
          <Switch
            id="gov-override-never"
            checked={draft.overrideNeverAsk}
            onCheckedChange={(on) => set("overrideNeverAsk", on)}
            disabled={disabled}
          />
        </SettingRow>
      </div>
    </Card>
  );
}

/**
 * A list's mode and, once it isn't off, the list itself, labelled by the mode chosen ("Only these websites"). With
 * `bare`, the card's title already names the choice: the select goes without a visible label.
 */
function ListPolicy({
  bare,
  modeLabel,
  mode,
  onMode,
  modes,
  list,
  onList,
  example,
  placeholder,
  disabled,
}: {
  bare?: boolean;
  modeLabel: string;
  mode: DomainPolicyMode;
  onMode: (m: DomainPolicyMode) => void;
  modes: (m: DomainPolicyMode) => string;
  list: string;
  onList: (text: string) => void;
  example: string;
  placeholder: string;
  disabled: boolean;
}) {
  const select = (
    <Select<DomainPolicyMode>
      value={mode}
      onValueChange={onMode}
      disabled={disabled}
      aria-label={bare ? modeLabel : undefined}
      options={DOMAIN_POLICY_MODES.map((m) => ({ value: m, label: modes(m) }))}
    />
  );
  return (
    <>
      {bare ? select : <Field label={modeLabel}>{select}</Field>}
      {mode !== "off" && (
        <Field label={modes(mode)} example={example}>
          <Textarea
            rows={4}
            value={list}
            placeholder={placeholder}
            onChange={(e) => onList(e.target.value)}
            disabled={disabled}
          />
        </Field>
      )}
    </>
  );
}

function DomainsCard({ draft, set, disabled }: PartProps) {
  const { t } = useTranslation();
  const title = t("governance.domains.title");
  return (
    <Card aria-labelledby="gov-domains">
      <CardHeader id="gov-domains" icon="globe" title={title} subtitle={t("governance.domains.lead")} />
      <div className="gov-form">
        <ListPolicy
          bare
          modeLabel={title}
          mode={draft.domainsMode}
          onMode={(m) => set("domainsMode", m)}
          modes={(m) => t(`governance.domains.modes.${m}`)}
          list={draft.domains}
          onList={(v) => set("domains", v)}
          example={t("governance.domains.listText", { max: LIMITS.domains })}
          placeholder={t("governance.domains.placeholder")}
          disabled={disabled}
        />
      </div>
    </Card>
  );
}

function OutboundCard({ draft, set, disabled }: PartProps) {
  const { t } = useTranslation();
  return (
    <Card aria-labelledby="gov-outbound">
      <CardHeader
        id="gov-outbound"
        icon="send"
        title={t("governance.outbound.title")}
        subtitle={t("governance.outbound.lead")}
      />
      <div className="gov-form">
        <ListPolicy
          modeLabel={t("governance.outbound.email")}
          mode={draft.emailMode}
          onMode={(m) => set("emailMode", m)}
          modes={(m) => t(`governance.outbound.emailModes.${m}`)}
          list={draft.emails}
          onList={(v) => set("emails", v)}
          example={t("governance.outbound.emailText", { max: LIMITS.emailDomains })}
          placeholder={t("governance.outbound.emailPlaceholder")}
          disabled={disabled}
        />
        <ListPolicy
          modeLabel={t("governance.outbound.whatsapp")}
          mode={draft.whatsappMode}
          onMode={(m) => set("whatsappMode", m)}
          modes={(m) => t(`governance.outbound.whatsappModes.${m}`)}
          list={draft.whatsapp}
          onList={(v) => set("whatsapp", v)}
          example={t("governance.outbound.whatsappText", { max: LIMITS.whatsappNumbers })}
          placeholder={t("governance.outbound.whatsappPlaceholder")}
          disabled={disabled}
        />
      </div>
    </Card>
  );
}
