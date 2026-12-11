import "@/lib/crypto-global";
import { mayAsk } from "@talos/client/lib/audience";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { createApi } from "@/lib/api";
import { readCookie } from "@/lib/auth";
import { chooseOrg, openOrgs } from "@/lib/org-choice";
import { orgValueName, placeKey } from "@/lib/server";
import { readValue } from "@/lib/storage";
import { setupI18n } from "@/providers/i18n";
import { callActive, carCall } from "../call/active";
import { speechLanguage } from "../call/language";
import { PhoneAgentCall } from "../call/phone-agent-call";
import { talkSettings } from "../shortcuts/store";
import { type CarAgent, CarController } from "./controller";
import { carNative } from "./native";

let started = false;

/**
 * At launch, before any screen, and with no screen at all when only the car opened the app: the conversation in the car
 * (docs/adr/doug-0130-carplay-voice.md). The agent is the one chosen in Atalhos, else the right hand.
 */
export function startCar() {
  const native = carNative();
  if (!native || started) return;
  started = true;
  const i18n = setupI18n();
  const api = () => createApi(placeKey());
  const controller = new CarController({
    native,
    now: () => Date.now(),
    busy: () => callActive.get(),
    // "Calling {{name}}" is the phone's own line for a call starting (Atalhos).
    t: (key, values) =>
      key === "calling" ? i18n.t("mobile.shortcuts.starting", values) : i18n.t(`mobile.carplay.${key}`, values),
    async agents() {
      const place = placeKey();
      if (!(await readCookie(place))) return "signedOut";
      const me = await api().account.me();
      if (!me) return "signedOut";
      const orgs = openOrgs(me.organizations);
      const chosen = talkSettings().agent;
      // The agent chosen in Atalhos is in an account or a workspace of its own: only where this account is in.
      const wanted = chosen && chosen.place === place ? chosen : null;
      const orgId = chooseOrg(orgs, wanted?.orgId ?? (await readValue(orgValueName(place))));
      const org = orgs.find((o) => o.id === orgId);
      if (!orgId || !org) return { agents: [], chosen: null };
      const list = (await api().agents.list(orgId)).filter((a) => a.listed !== false && mayAsk(org, a));
      const entry = (a: { id: string; name: string }): CarAgent => ({ orgId, id: a.id, name: a.name });
      const lead = list.find((a) => a.id === wanted?.id) ?? rightHandOf(list) ?? list[0];
      const agents = (lead ? [lead, ...list.filter((a) => a.id !== lead.id)] : list).map(entry);
      return { agents, chosen: lead ? entry(lead) : null };
    },
    async call(agent, rules) {
      const { channelId } = await api().dms.open(agent.orgId, { agentId: agent.id });
      const call = new PhoneAgentCall({
        api: api(),
        orgId: agent.orgId,
        agentId: agent.id,
        channelId,
        language: speechLanguage(i18n.language),
        rules,
      });
      call.setRoute("car");
      carCall.set(() => void call.stop());
      return call;
    },
    approvals: (agent) => api().approvals.list(agent.orgId, { status: "pending", agentId: agent.id }),
  });
  void controller.start();
}
