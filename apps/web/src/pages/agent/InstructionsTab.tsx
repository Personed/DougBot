import { useAgentGroups, useCommonInstructions, useProposals } from "@talos/client";
import { groupOf } from "@talos/client/lib/agent-groups";
import { FIELD_LIMITS } from "@talos/client/lib/field-limits";
import { modeKey } from "@talos/client/lib/workspace-mode";
import { Button, Card, diffLines, Icon, InfoHint, Switch, Textarea } from "@talos/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InstructionTips } from "@/components/AgentFields";
import { CommonInstructionsDialog } from "@/components/CommonInstructionsCard";
import { HouseLine } from "@/components/HouseTexts";
import { useOrg } from "@/components/org-context";
import { ProseDiff } from "@/components/ProseDiff";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { Markdown } from "@/lib/markdown";
import { CardHead, useAgentEdit } from "./context";
import { ReadOnlyNote } from "./pieces";

/** Instruções: the text, edited in place (admins); what changed, as a diff; tips to add a line. */
export function InstructionsTab() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const { agent, g, draft, saved, set, can, changeOf, goTo } = useAgentEdit();
  const common = useCommonInstructions(org.id);
  const groups = useAgentGroups(org.id);
  const group = groupOf(groups.data, agent.id);
  const proposals = useProposals(org.id);
  const [showDiff, setShowDiff] = useState(false);
  const [editCommon, setEditCommon] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const limit = useTextLimit(FIELD_LIMITS.instructions);
  const editable = can("instructions");
  const canToggleCommon = can("skipCommonInstructions");
  const changed = Boolean(changeOf("instructions"));
  const skipChanged = Boolean(changeOf("skipCommonInstructions"));
  const pending = (proposals.data ?? []).filter(
    (p) => p.agentId === agent.id && p.status === "pending" && p.target.type === "agent_instructions",
  );
  const helper =
    (agent.ownerUserId ? dir.memberById.get(agent.ownerUserId)?.name : me.user.name)?.split(/\s+/)[0] ?? me.user.name;
  return (
    <>
      <ReadOnlyNote field="instructions" />
      <div className="agp-cols">
        <div className="agp-col">
          <Card as="section" className="agp-card" data-changed={skipChanged || undefined}>
            <details>
              <summary className="agp-row" style={{ cursor: "pointer", justifyContent: "space-between" }}>
                <span>
                  <b>{t("commonInstructions.inheritedTitle")}</b>
                  {!common.data?.instructions.trim() && (
                    <span className="small muted" style={{ marginLeft: 8 }}>
                      {t("commonInstructions.empty")}
                    </span>
                  )}
                </span>
                {common.data?.canEdit && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.preventDefault();
                      setEditCommon(true);
                    }}
                  >
                    {t("commonInstructions.edit")}
                  </Button>
                )}
              </summary>
              <div style={{ marginTop: 10 }}>
                {common.data?.instructions.trim() ? (
                  <Markdown
                    source={common.data.instructions}
                    variant="message"
                    className={draft.skipCommonInstructions ? "agp-prose muted" : "agp-prose"}
                  />
                ) : (
                  <p className="small muted">{t("commonInstructions.empty")}</p>
                )}
              </div>
            </details>
            {group?.instructions?.trim() && (
              <details style={{ marginTop: 8 }}>
                <summary className="agp-row" style={{ cursor: "pointer" }}>
                  <b>{t("commonInstructions.groupTitle", { name: group.name })}</b>
                </summary>
                <div style={{ marginTop: 10 }}>
                  <Markdown source={group.instructions} variant="message" className="agp-prose" />
                </div>
              </details>
            )}
            {canToggleCommon && (
              <div className="settings-row ac-actrow" style={{ marginTop: 10 }}>
                <div className="settings-row__text ac-actrow__text">
                  <span className="ac-hintline">
                    <label className="settings-row__label" htmlFor="agp-skip-common">
                      {t("commonInstructions.skipLabel")}
                    </label>
                    <InfoHint name={t("common.about", { label: t("commonInstructions.skipLabel") })}>
                      {t("commonInstructions.skipHint")}
                    </InfoHint>
                  </span>
                </div>
                <div className="settings-row__control">
                  <Switch
                    id="agp-skip-common"
                    checked={draft.skipCommonInstructions}
                    onCheckedChange={(checked) => set("skipCommonInstructions", checked)}
                  />
                </div>
              </div>
            )}
          </Card>
          <Card as="section" className="agp-card" data-changed={changed || undefined} aria-labelledby="in-title">
            <CardHead
              id="in-title"
              icon="document"
              title={t("agent.howWorks", g)}
              hint={{
                name: t("common.about", { label: t("agent.howWorks", g) }),
                text: t(modeKey(org, "agent.instructionsHelp"), { ...g, org: org.name }),
              }}
              changeKeys={["instructions"]}
              lock="instructions"
            />
            <HouseLine house={agent.houseInstructions} here={t("agent.houseInstructions")} />
            {editable ? (
              <>
                <Textarea
                  ref={area}
                  className="newag__textarea agp-instructions"
                  rows={14}
                  limit={limit}
                  aria-label={t("agent.instructions")}
                  placeholder={t("newAgent.instructionsPlaceholder")}
                  value={draft.instructions}
                  onChange={(e) => set("instructions", e.target.value)}
                />
                <div className="newag__ta-meta" style={{ justifyContent: "flex-end" }}>
                  <span className="newag__count ac-num">
                    <span aria-hidden="true">{draft.instructions.length}</span>
                    <span className="ac-visually-hidden">
                      {t("newAgent.characters", { count: draft.instructions.length })}
                    </span>
                  </span>
                </div>
                {changed && (
                  <div className="agp-stack">
                    <Button
                      size="sm"
                      className="agp-self-start"
                      aria-expanded={showDiff}
                      onClick={() => setShowDiff((v) => !v)}
                    >
                      {showDiff ? t("agentPage.instructions.hideDiff") : t("agentPage.instructions.showDiff")}
                    </Button>
                    {showDiff && (
                      <ProseDiff
                        label={t("agentPage.instructions.diff")}
                        lines={diffLines(saved.instructions.split("\n"), draft.instructions.split("\n"))}
                      />
                    )}
                  </div>
                )}
              </>
            ) : agent.instructions.trim() ? (
              <Markdown source={agent.instructions} variant="message" className="agp-prose" />
            ) : agent.houseInstructions ? null : (
              <p className="muted">{t("agent.noInstructions", g)}</p>
            )}
          </Card>
        </div>
        <div className="agp-col">
          {editable && (
            <Card as="section" className="agp-card" aria-labelledby="in-add">
              <CardHead id="in-add" icon="plus" title={t("agentPage.instructions.add")} />
              <InstructionTips
                helper={helper}
                onAdd={(line) => {
                  const v = draft.instructions;
                  set("instructions", (v.trim() ? `${v.replace(/\s+$/, "")}\n` : "") + line);
                  setTimeout(() => {
                    const ta = area.current;
                    ta?.focus();
                    ta?.setSelectionRange?.(ta.value.length, ta.value.length);
                  });
                }}
              />
            </Card>
          )}
          {pending.length > 0 && (
            <div className="agp-attn ac-mediarow">
              <span className="ac-mediarow__face">
                <span className="agp-ib agp-ib--warn">
                  <Icon name="document" size={16} />
                </span>
              </span>
              <span className="ac-mediarow__head">
                <b>{t("agentPage.instructions.proposals", { count: pending.length })}</b>
              </span>
              <span className="ac-mediarow__end ac-mediarow__end--wrap">
                <Button size="sm" onClick={() => goTo("memory")}>
                  {t("agentPage.overview.review")}
                </Button>
              </span>
              <span className="ac-mediarow__body agp-attn__sub">{t("agentPage.overview.proposes", g)}</span>
            </div>
          )}
        </div>
      </div>
      <CommonInstructionsDialog open={editCommon} onClose={() => setEditCommon(false)} />
    </>
  );
}
