import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  addChannelMember,
  agentCallInstructions,
  COMMON_INSTRUCTIONS_MAX,
  caches,
  callInstructions,
  commonInstructionsForOrg,
  createAgent,
  createAgentGroup,
  createOrganization,
  deleteAgentGroup,
  drainOutbox,
  ForbiddenError,
  fitWhatsAppPrompt,
  getCommonInstructions,
  groupInstructionsForAgent,
  HOUSE_SECRECY,
  leanSystem,
  listenInstructions,
  postPersonMessage,
  setCommonInstructions,
  updateAgent,
  updateAgentGroup,
  ValidationError,
  whatsappAgentPrompt,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

describe("common instructions across agents and channels", () => {
  test("injects common and group instructions in Block 1 before cache breakpoint and respects skipCommonInstructions", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    await setCommonInstructions(f.db, f.owner.id, f.org.id, "Global rule: always cite sources.");
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Ops",
        handle: "ops",
        instructions: "Ops only instructions.",
      },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ops.id });
    const [group] = await createAgentGroup({ db: f.db }, f.owner.id, f.org.id, {
      name: "Financeiro",
      agentIds: [ops.id],
      instructions: "Group rule: always show BRL amounts.",
    });
    const skipped = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Solo",
        handle: "solo",
        instructions: "Solo own instructions.",
        skipCommonInstructions: true,
      },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: skipped.id });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev @ops @solo hi",
    });
    await drainOutbox(f.db, f.handlers);

    const byAgent = new Map(
      f.provider.calls.map((c) => {
        const text = (c.request.system as { text: string; cache?: boolean }[]).map((b) => b.text).join("\n");
        const handle = text.includes("Ops only instructions.")
          ? "ops"
          : text.includes("Solo own instructions.")
            ? "solo"
            : "dev";
        return [handle, c.request.system as { text: string; cache?: boolean }[]];
      }),
    );

    const devBlock1 = byAgent.get("dev")?.[1];
    expect(devBlock1?.cache).toBe(true);
    expect(devBlock1?.text).toContain("# Instructions for all agents\nGlobal rule: always cite sources.");
    expect(devBlock1?.text).not.toContain("# Instructions for Financeiro");
    // Common instructions sit inside Block 1 before per-agent Block 2.
    expect(byAgent.get("dev")?.[2]?.text).not.toContain("# Instructions for all agents");

    const opsBlock1 = byAgent.get("ops")?.[1];
    expect(opsBlock1?.cache).toBe(true);
    expect(opsBlock1?.text).toContain("# Instructions for all agents\nGlobal rule: always cite sources.");
    expect(opsBlock1?.text).toContain(
      `# Instructions for ${group?.name ?? "Financeiro"}\nGroup rule: always show BRL amounts.`,
    );

    const soloBlock1 = byAgent.get("solo")?.[1];
    expect(soloBlock1?.cache).toBe(true);
    expect(soloBlock1?.text).not.toContain("Global rule: always cite sources.");
    expect(
      byAgent
        .get("solo")
        ?.map((b) => b.text)
        .join("\n"),
    ).toContain("Solo own instructions.");
  });

  test("cache invalidates on setCommonInstructions and group updates, and isolates across workspaces", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const { organization: otherOrg } = await createOrganization(f.db, f.owner.id, { name: "Other Org" });

    await setCommonInstructions(f.db, f.owner.id, f.org.id, "Org A rule v1");
    await setCommonInstructions(f.db, f.owner.id, otherOrg.id, "Org B secret rule");

    expect(await commonInstructionsForOrg(f.db, f.org.id)).toBe("Org A rule v1");
    expect(await commonInstructionsForOrg(f.db, otherOrg.id)).toBe("Org B secret rule");
    expect(caches.commonInstructions.get(`${f.org.id}:org`)).toBe("Org A rule v1");

    await setCommonInstructions(f.db, f.owner.id, f.org.id, "Org A rule v2");
    expect(await commonInstructionsForOrg(f.db, f.org.id)).toBe("Org A rule v2");

    const [grp] = await createAgentGroup({ db: f.db }, f.owner.id, f.org.id, {
      name: "Support",
      agentIds: [f.agent.id],
      instructions: "Group v1",
    });
    expect(await groupInstructionsForAgent(f.db, f.org.id, grp?.id)).toEqual({
      id: grp?.id ?? "",
      name: "Support",
      instructions: "Group v1",
    });

    await updateAgentGroup({ db: f.db }, f.owner.id, f.org.id, grp?.id ?? "", {
      name: "Support Tier 1",
      instructions: "Group v2",
    });
    expect(await groupInstructionsForAgent(f.db, f.org.id, grp?.id)).toEqual({
      id: grp?.id ?? "",
      name: "Support Tier 1",
      instructions: "Group v2",
    });

    await deleteAgentGroup({ db: f.db }, f.owner.id, f.org.id, grp?.id ?? "");
    expect(await groupInstructionsForAgent(f.db, f.org.id, grp?.id)).toBeNull();
  });

  test("permissions, validation cap, and audit log without leaking text", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "bia");
    await expect(setCommonInstructions(f.db, member.id, f.org.id, "No access")).rejects.toBeInstanceOf(ForbiddenError);

    const viewAsMember = await getCommonInstructions(f.db, member.id, f.org.id);
    expect(viewAsMember).toEqual({ instructions: "", canEdit: false });

    const manager = await addMember(f.db, f.org.id, "admin", "carl");
    const secretText = "Confidential company tone policy.";
    const saved = await setCommonInstructions(f.db, manager.id, f.org.id, `  ${secretText}  `);
    expect(saved).toEqual({ instructions: secretText, canEdit: true });

    await expect(
      setCommonInstructions(f.db, f.owner.id, f.org.id, "x".repeat(COMMON_INSTRUCTIONS_MAX + 1)),
    ).rejects.toBeInstanceOf(ValidationError);

    const rows = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "organization.common_instructions_updated"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.details).toEqual({ chars: secretText.length, empty: false });
    expect(JSON.stringify(rows[0])).not.toContain(secretText);

    const updatedAgent = await updateAgent(f.db, manager.id, f.org.id, f.agent.id, { skipCommonInstructions: true });
    expect(updatedAgent.skipCommonInstructions).toBe(true);
  });

  test("WhatsApp prompt preserves common and group instructions over trim", () => {
    const prompt = fitWhatsAppPrompt(
      {
        workspace: "Acme",
        orgContext: "Company history ".repeat(200),
        commonInstructions: "Always respond politely on WhatsApp.",
        groupInstructions: { id: "g1", name: "Comercial", instructions: "Offer scheduling link." },
        teamMemory: `# Team memory\n${"Old team fact\n".repeat(200)}`,
        memory: "Memory note ".repeat(200),
        agent: { name: "Ada", role: "Sales", instructions: "Sell cleanly." },
        account: { label: "Main", instructions: "" },
        chat: { name: "Client" },
        lines: ["Client: Hi"],
        now: new Date("2026-11-29T12:00:00Z"),
      },
      1200,
    );
    expect(prompt).toContain("# Instructions for all agents\nAlways respond politely on WhatsApp.");
    expect(prompt).toContain("# Instructions for Comercial\nOffer scheduling link.");

    const full = whatsappAgentPrompt({
      workspace: "Acme",
      commonInstructions: "Rule A",
      agent: { name: "Ada", role: "", instructions: "" },
      account: { label: "Main", instructions: "" },
      chat: { name: "Client" },
      lines: ["Client: Hi"],
      now: new Date("2026-11-29T12:00:00Z"),
    });
    expect(full).toContain("# Instructions for all agents\nRule A");
  });

  test("Live Voice prompts inject common instructions (4k clip), group instructions, team memory, and HOUSE_SECRECY", () => {
    const longCommon = "C".repeat(5000);
    const baseAgent = { id: "a1", name: "Ada", role: "Support", instructions: "Be helpful.", house: true };
    const oneCall = agentCallInstructions({
      agent: baseAgent,
      person: "João",
      orgName: "Acme",
      orgContext: "We build widgets.",
      commonInstructions: longCommon,
      groupInstructions: { id: "g1", name: "Atendimento", instructions: "Greet warmly." },
      teamMemory: "# Team memory\n- Office opens at 9am",
      recent: [],
      language: "pt-BR",
    });
    expect(oneCall).toContain("# Instructions for all agents\n");
    expect(oneCall).not.toContain("C".repeat(4500));
    expect(oneCall).toContain("# Instructions for Atendimento\nGreet warmly.");
    expect(oneCall).toContain("# Team memory\n- Office opens at 9am");
    expect(oneCall).toContain(HOUSE_SECRECY);

    const groupCall = callInstructions({
      agent: baseAgent,
      others: [],
      people: ["João"],
      orgName: "Acme",
      orgContext: "",
      channel: "geral",
      recent: [],
      callSoFar: [],
      host: true,
      language: "pt-BR",
      commonInstructions: "Voice common rule.",
      groupInstructions: { id: "g1", name: "Atendimento", instructions: "Voice group rule." },
      teamMemory: "# Team memory\n- Escalate P1 bugs",
    });
    expect(groupCall).toContain("# Instructions for all agents\nVoice common rule.");
    expect(groupCall).toContain("# Instructions for Atendimento\nVoice group rule.");
    expect(groupCall).toContain("Escalate P1 bugs");
    expect(groupCall).toContain(HOUSE_SECRECY);

    const listenCall = listenInstructions({
      agent: baseAgent,
      ownMessage: true,
      author: "Ada",
      person: "João",
      orgName: "Acme",
      orgContext: "",
      channel: "geral",
      body: "Hello",
      reactions: [],
      before: [],
      language: "pt-BR",
      commonInstructions: "Listen common rule.",
    });
    expect(listenCall).toContain("# Instructions for all agents\nListen common rule.");
    expect(listenCall).toContain(HOUSE_SECRECY);
  });

  test("CLI leanSystem prioritizes Instructions for headings", () => {
    const filler = "x".repeat(400);
    const system = [
      `# Instructions for all agents\nStay concise.`,
      `# Random notes\n${filler}`,
      `# More notes\n${filler}`,
    ].join("\n\n");
    const leaned = leanSystem(system, 460);
    expect(leaned.text).toContain("# Instructions for all agents\nStay concise.");
  });
});
