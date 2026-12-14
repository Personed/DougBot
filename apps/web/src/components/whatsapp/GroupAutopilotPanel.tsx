import {
  useAllAgents,
  useSetWhatsAppGroupConfig,
  useSetWhatsAppGroupWorkspace,
  useWhatsAppGroupConfig,
  useWhatsAppShares,
  type WhatsAppGroupAutopilotMode,
  type WhatsAppGroupConfig,
  type WhatsAppGroupSenderPolicy,
  type WhatsAppGroupTriggerMode,
} from "@talos/client";
import { Button, Dialog, DialogBody, DialogFooter, Field, FormStack, Icon, Input, Select, Textarea } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { type GroupWords, useGroupWords } from "./group-words";
import { useWhatsAppError } from "./whatsapp-errors";
import "./whatsapp-dialogs.css";

/**
 * A WhatsApp group's autopilot (docs/adr/doug-0161-whatsapp-group-autopilot.md) for the conversation's header: its
 * name, where it stands in the reader's words, and its settings. The header opens them from the menu of the button
 * that already says how the agent stands here, so a group's header has one such button, not two. Null for a
 * conversation that isn't a group, on a server that has no autopilot and until it is read. Anyone on the number reads
 * the settings; only someone who manages connectors saves.
 */
export function useGroupAutopilot(chatId: string, group: boolean) {
  const { org } = useOrg();
  const w = useGroupWords();
  const config = useWhatsAppGroupConfig(org.id, chatId, group);
  const [open, setOpen] = useState(false);
  if (!group || !config.data) return null;
  const mode = config.data.configured ? config.data.autopilotMode : "default";
  return {
    name: w.open,
    mode,
    state: w.state[mode],
    open: () => setOpen(true),
    dialog: open ? <GroupAutopilotDialog config={config.data} onClose={() => setOpen(false)} w={w} /> : null,
  };
}

const MODES: WhatsAppGroupAutopilotMode[] = ["off", "suggest", "reply_only", "autopilot"];
const TRIGGERS: WhatsAppGroupTriggerMode[] = ["mention", "session", "always"];
const POLICIES: WhatsAppGroupSenderPolicy[] = ["team_only", "allowlist", "anyone"];

/** The allowlist as typed (one per line) and back. */
const linesOf = (text: string) =>
  text
    .split(/[\n,;]+/)
    .map((line) => line.trim())
    .filter(Boolean);
const shownJid = (jid: string) => (jid.endsWith("@s.whatsapp.net") ? `+${jid.split("@")[0]}` : jid);

function GroupAutopilotDialog({
  config,
  onClose,
  w,
}: {
  config: WhatsAppGroupConfig;
  onClose: () => void;
  w: GroupWords;
}) {
  const { org } = useOrg();
  const agents = useAllAgents(org.id);
  const set = useSetWhatsAppGroupConfig(org.id);
  const shares = useWhatsAppShares(org.id, config.accountId, config.canEdit);
  const setWorkspace = useSetWhatsAppGroupWorkspace(org.id, config.accountId, config.chatId);
  const toast = useToast();
  const say = useWhatsAppError();
  const sharedOrgs = shares.data?.sharedWith ?? [];
  const [mode, setMode] = useState(config.autopilotMode);
  const [trigger, setTrigger] = useState(config.triggerMode);
  const [policy, setPolicy] = useState(config.senderPolicy);
  const [agentId, setAgentId] = useState(config.agentId ?? "number");
  const [allowed, setAllowed] = useState(config.allowedSenderJids.map(shownJid).join("\n"));
  const [instructions, setInstructions] = useState(config.instructions);
  const [quiet, setQuiet] = useState(config.quietMinutes === null ? "" : String(config.quietMinutes));
  const [touched, setTouched] = useState(false);
  const touch =
    <T,>(apply: (v: T) => void) =>
    (v: T) => {
      setTouched(true);
      apply(v);
    };
  const quietOk = quiet.trim() === "" || (/^\d+$/.test(quiet.trim()) && Number(quiet) <= 24 * 60);
  const edit = config.canEdit;
  const save = () =>
    set.mutate(
      {
        chatId: config.chatId,
        autopilotMode: mode,
        triggerMode: trigger,
        senderPolicy: policy,
        agentId: agentId === "number" ? null : agentId,
        allowedSenderJids: policy === "allowlist" ? linesOf(allowed) : config.allowedSenderJids,
        instructions: instructions.trim() || null,
        quietMinutes: quiet.trim() === "" ? null : Number(quiet),
      },
      {
        onSuccess: () => {
          toast.show(w.saved);
          onClose();
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  const on = mode !== "off";
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={w.title}
      closeLabel={w.close}
      width={560}
      unsaved={touched}
    >
      <DialogBody>
        <FormStack>
          {!edit && <p className="wa-group__note">{w.readOnly}</p>}
          {edit && sharedOrgs.length > 0 && (
            <Field
              label="Workspace deste grupo"
              hint={{
                name: "Workspace deste grupo",
                text: "Este número é compartilhado entre workspaces. Escolha qual workspace atende este grupo (ou use /ws dentro do grupo).",
              }}
            >
              <Select
                value={org.id}
                disabled={setWorkspace.isPending}
                onValueChange={(nextOrgId) => {
                  if (nextOrgId === org.id) return;
                  setWorkspace.mutate(nextOrgId, {
                    onSuccess: (res) => {
                      toast.show(`Grupo conectado ao workspace ${res.orgName}`);
                      onClose();
                    },
                    onError: (e) => toast.show(say(e), "error"),
                  });
                }}
                options={[
                  { value: org.id, label: org.name },
                  ...sharedOrgs.map((s) => ({ value: s.orgId, label: s.name })),
                ]}
              />
            </Field>
          )}
          <Field label={w.mode} hint={{ name: w.mode, text: w.modeHint }}>
            <Select
              value={mode}
              disabled={!edit}
              onValueChange={touch((next: string) => setMode(next as WhatsAppGroupAutopilotMode))}
              options={MODES.map((m) => ({ value: m, label: w.modes[m] }))}
            />
          </Field>
          {on && (
            <>
              <Field label={w.agent}>
                <Select
                  value={agentId}
                  disabled={!edit}
                  onValueChange={touch(setAgentId)}
                  options={[
                    { value: "number", label: w.agentNumber },
                    ...(agents.data ?? [])
                      .filter((a) => a.listed !== false || a.id === config.agentId)
                      .map((a) => ({ value: a.id, label: a.name })),
                  ]}
                />
              </Field>
              <Field label={w.trigger}>
                <Select
                  value={trigger}
                  disabled={!edit}
                  onValueChange={touch((next: string) => setTrigger(next as WhatsAppGroupTriggerMode))}
                  options={TRIGGERS.map((t) => ({ value: t, label: w.triggers[t] }))}
                />
              </Field>
              <Field label={w.senders} hint={{ name: w.senders, text: w.sendersHint }}>
                <Select
                  value={policy}
                  disabled={!edit}
                  onValueChange={touch((next: string) => setPolicy(next as WhatsAppGroupSenderPolicy))}
                  options={POLICIES.map((p) => ({ value: p, label: w.senderPolicies[p] }))}
                />
              </Field>
              {policy === "allowlist" && (
                <Field label={w.allowlist} example={w.allowlistExample}>
                  <Textarea
                    rows={3}
                    value={allowed}
                    disabled={!edit}
                    onChange={(e) => touch(setAllowed)(e.target.value)}
                  />
                </Field>
              )}
              {policy !== "team_only" && <p className="wa-group__note">{w.mixedWarning}</p>}
              <Field label={w.instructions} example={w.instructionsExample}>
                <Textarea
                  rows={3}
                  maxLength={4000}
                  value={instructions}
                  disabled={!edit}
                  onChange={(e) => touch(setInstructions)(e.target.value)}
                />
              </Field>
              <Field label={w.quiet} example={w.quietExample} error={quietOk ? undefined : w.quietExample}>
                <Input
                  inputMode="numeric"
                  value={quiet}
                  disabled={!edit}
                  onChange={(e) => touch(setQuiet)(e.target.value)}
                />
              </Field>
              {mode === "autopilot" && <p className="wa-group__note">{w.approvals}</p>}
              {mode === "autopilot" && config.linkedChannelId && (
                <Link
                  className="wa-group__channel"
                  to="/org/$orgId/c/$channelId"
                  params={{ orgId: org.id, channelId: config.linkedChannelId }}
                >
                  <Icon name="channel" size={16} />
                  {w.channel}
                </Link>
              )}
            </>
          )}
        </FormStack>
      </DialogBody>
      <DialogFooter>
        <Button variant="default" onClick={onClose}>
          {edit ? w.cancel : w.close}
        </Button>
        {edit && (
          <Button variant="primary" loading={set.isPending} disabled={!touched || !quietOk} onClick={save}>
            {w.save}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
