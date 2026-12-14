import {
  useSetWhatsAppGroupConfig,
  useWhatsAppGroupConfig,
  type WhatsAppGroupAutopilotMode,
  type WhatsAppGroupTriggerMode,
} from "@talos/client";
import { Pressable, StyleSheet } from "react-native";
import { Icon, useToast } from "@/ui";
import { pickOne } from "../shared/PickerSheet";
import { useGroupWords } from "./group-words";
import { useWa } from "./look";

const MODES: WhatsAppGroupAutopilotMode[] = ["off", "suggest", "reply_only", "autopilot"];
const TRIGGERS: WhatsAppGroupTriggerMode[] = ["mention", "session", "always"];

/**
 * A WhatsApp group's autopilot on the phone (docs/adr/doug-0161-whatsapp-group-autopilot.md): a button in the
 * conversation's bar, marked when the autopilot is on, that picks what the agent does here and when it answers. Who
 * counts and the group's instructions are set on the web; someone who doesn't manage connectors only reads.
 */
export function GroupAutopilotButton({ orgId, chatId }: { orgId: string; chatId: string }) {
  const w = useGroupWords();
  const wa = useWa();
  const toast = useToast();
  const config = useWhatsAppGroupConfig(orgId, chatId);
  const set = useSetWhatsAppGroupConfig(orgId);
  const data = config.data;
  if (!data) return null;
  const state = data.configured ? data.autopilotMode : "default";
  const open = async () => {
    const mode = await pickOne({
      title: w.title,
      note: data.canEdit ? w.modeNote : w.readOnly,
      value: data.configured ? data.autopilotMode : null,
      options: MODES.map((m) => ({ key: m, label: w.modes[m] })),
    });
    if (!mode || !data.canEdit) return;
    let trigger: string | null = data.triggerMode;
    if (mode !== "off") {
      trigger = await pickOne({
        title: w.trigger,
        value: data.triggerMode,
        options: TRIGGERS.map((t) => ({ key: t, label: w.triggers[t] })),
      });
      if (!trigger) return;
    }
    set.mutate(
      {
        chatId,
        autopilotMode: mode as WhatsAppGroupAutopilotMode,
        triggerMode: trigger as WhatsAppGroupTriggerMode,
      },
      {
        onSuccess: () => toast({ title: w.saved, icon: "check" }),
        onError: () => toast({ title: w.failed, icon: "x" }),
      },
    );
  };
  return (
    <Pressable
      onPress={() => void open()}
      accessibilityRole="button"
      accessibilityLabel={`${w.open}: ${w.state[state]}`}
      hitSlop={8}
      style={styles.button}
    >
      <Icon name="agent" size={21} color={state === "autopilot" ? wa.green : wa.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
