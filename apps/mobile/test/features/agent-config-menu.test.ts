import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentAccess, AgentSkill, Routine } from "@talos/client";
import { agentRoutinesCount, enabledSkillsCount, permissionsSummary } from "../../src/features/agents/logic";
import { ICONS } from "../../src/ui/icons.data";
import { translator } from "./fixtures";

const flat = (file: string) => readFileSync(join(import.meta.dir, "..", "..", file), "utf8").replace(/\s+/g, " ");
const raw = (file: string) => readFileSync(join(import.meta.dir, "..", "..", file), "utf8");

describe("agent profile config menu helpers", () => {
  const tool = (scope: string, state: string) => ({
    name: scope,
    label: scope,
    description: "",
    readOnly: scope.endsWith("read"),
    connectionId: "c1",
    scope,
    sensitive: false,
    state,
  });

  test("permissionsSummary counts enabled connectors and total enabled resources", () => {
    const access = {
      all: false,
      builtins: [
        { scope: "drive:read", label: "Drive", state: "granted", tools: [tool("drive:read", "granted")] },
        { scope: "issues:read", label: "Issues", state: "off", tools: [tool("issues:read", "off")] },
      ],
      connectors: [
        {
          connectionId: "c1",
          connector: "github",
          label: "GitHub",
          custom: false,
          state: "granted",
          scopes: [
            {
              scope: "github:repo.read",
              label: "Read",
              state: "granted",
              tools: [tool("github:repo.read", "granted")],
            },
          ],
        },
        {
          connectionId: "c2",
          connector: "slack",
          label: "Slack",
          custom: false,
          state: "off",
          scopes: [{ scope: "slack:read", label: "Read", state: "off", tools: [tool("slack:read", "off")] }],
        },
      ],
    } as unknown as AgentAccess;

    expect(permissionsSummary(access)).toEqual({ apps: 1, total: 2 });
    expect(permissionsSummary(null)).toEqual({ apps: 0, total: 0 });
    expect(permissionsSummary(undefined)).toEqual({ apps: 0, total: 0 });
  });

  test("enabledSkillsCount counts enabled skills", () => {
    const skills = [{ enabled: true }, { enabled: false }, { enabled: true }] as readonly Pick<AgentSkill, "enabled">[];
    expect(enabledSkillsCount(skills)).toBe(2);
    expect(enabledSkillsCount(undefined)).toBe(0);
  });

  test("agentRoutinesCount counts routines belonging to the agent", () => {
    const routines = [{ agentId: "a1" }, { agentId: "a2" }, { agentId: "a1" }] as readonly Pick<Routine, "agentId">[];
    expect(agentRoutinesCount(routines, "a1")).toBe(2);
    expect(agentRoutinesCount(routines, "a3")).toBe(0);
    expect(agentRoutinesCount(undefined, "a1")).toBe(0);
  });
});

describe("agent profile icons and GlassMenu danger tint", () => {
  test("cpu, puzzle, and gauge icons are defined in ICONS", () => {
    expect(ICONS.cpu.length).toBeGreaterThan(0);
    expect(ICONS.puzzle.length).toBeGreaterThan(0);
    expect(ICONS.gauge.length).toBeGreaterThan(0);
  });

  test("GlassMenu applies danger color to both icon and label", () => {
    const menu = flat("src/ui/GlassMenu.tsx");
    expect(menu).toContain('const dangerColor = scheme === "dark" ? "#FF8A8A" : colors.danger;');
    expect(menu).toContain("<Icon name={icon} size={18} color={danger ? dangerColor : ink.ink} />");
    expect(menu).toContain("{ color: danger ? dangerColor : ink.ink }");
  });
});

describe("agent profile grouped menu and sub-screens", () => {
  test("new routes are registered in _layout.tsx", () => {
    const layout = flat("app/(app)/_layout.tsx");
    expect(layout).toContain('<Stack.Screen name="agent-permissions/[id]" options={{ ...pushed, ...scrollUnder }} />');
    expect(layout).toContain('<Stack.Screen name="agent-skills/[id]" options={{ ...pushed, ...scrollUnder }} />');
  });

  test("AgentProfileScreen and AgentInfoSheet wire the grouped menu and useRemoveAgent", () => {
    const profile = raw("src/features/agents/AgentProfileScreen.tsx");
    const info = raw("src/features/agents/AgentInfoSheet.tsx");
    const elsewhere = raw("src/features/agents/elsewhere.ts");

    for (const screen of [profile, info]) {
      expect(screen).toContain('t("mobile.vidro.places.brainSection")');
      expect(screen).toContain('t("mobile.vidro.places.knowsSection")');
      expect(screen).toContain('t("mobile.vidro.places.memories")');
      expect(screen).toContain('t("agentPage.fields.skills")');
      expect(screen).toContain('t("agentPage.tabs.files")');
      expect(screen).toContain('t("mobile.vidro.places.doesSection")');
      expect(screen).toContain('t("routines.title")');
      expect(screen).toContain('t("agentPage.tabs.usage")');
      expect(screen).toContain('t("mobile.vidro.places.rulesSection")');
      expect(screen).toContain('t("mobile.vidro.places.permissions")');
      expect(screen).toContain('t("mobile.vidro.places.deleteAgent")');
      expect(screen).toContain("!rightHand && managesAgent(agent)");
      expect(screen).toContain("useRemoveAgent(");
    }

    expect(profile).not.toContain("apps={apps}");
    expect(profile).not.toContain("how={how}");
    expect(elsewhere).toContain("api.agents.archive(orgId, agentId)");
    expect(elsewhere).toContain("api.agents.purge(orgId, agentId)");
  });

  test("AgentPermissionsScreen renders connectors, builtins, approval level picker, and AlwaysApproved", () => {
    const perms = raw("src/features/agents/AgentPermissionsScreen.tsx");
    expect(perms).toContain("useAgentAccess(orgId, agentId, details)");
    expect(perms).toContain("resourcesOf(access.data)");
    expect(perms).toContain("useSetLevels()");
    expect(perms).toContain("APPROVALS_LEVELS");
    expect(perms).toContain("pickOne(");
    expect(perms).toContain("useUpdateAgent(orgId, agentId)");
    expect(perms).toContain("<AlwaysApproved");
    expect(perms).toContain("openAgentAccess(agentId)");
  });

  test("AgentSkillsScreen sends the full library assignment array on toggle", () => {
    const skills = flat("src/features/agents/AgentSkillsScreen.tsx");
    expect(skills).toContain(
      "skills: all.map((s) => ({ skillId: s.id, enabled: s.id === target.id ? next : isEnabled(s), }))",
    );
    expect(skills).toContain("const editable = editsAgent(agent) || managesAgent(agent);");
    expect(skills).toContain("list.length > 8");
    expect(skills).toContain('t("skills.manage")');
    expect(skills).toContain('t("skills.unavailable")');
  });

  test("Drive and Routines routes and screens forward agent query param", () => {
    expect(flat("app/(app)/drive/index.tsx")).toContain("agentId={agentId}");
    expect(flat("app/(app)/drive/index.tsx")).toContain("isSafeId(agent) ? agent : null");
    expect(flat("src/features/drive/DriveScreen.tsx")).toContain(
      '() => (agentId ? { type: "agent", id: agentId } : null)',
    );
    expect(flat("app/(app)/routines/index.tsx")).toContain("RoutinesScreen agentId={isSafeId(agent) ? agent : null}");
    expect(flat("src/features/routines/RoutinesScreen.tsx")).toContain(
      "routineSections(list, { status, kind, agentId, query: q }, whenText)",
    );
    expect(flat("src/features/routines/RoutinesScreen.tsx")).toContain(
      'agentId ? { pathname: "/routines/new", params: { agent: agentId } } : "/routines/new"',
    );
    expect(flat("app/(app)/routines/new.tsx")).toContain("initialAgentId={isSafeId(agent) ? agent : null}");
    expect(flat("src/features/routines/RoutineForm.tsx")).toContain(
      "!editing && initialAgentId ? agents.find((a) => a.id === initialAgentId) : undefined",
    );
  });

  test("new i18n keys resolve in pt-BR and en", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect([
      pt("mobile.vidro.places.brainSection"),
      pt("mobile.vidro.places.knowsSection"),
      pt("mobile.vidro.places.doesSection"),
      pt("mobile.vidro.places.rulesSection"),
      pt("mobile.vidro.places.memories"),
      pt("mobile.vidro.places.permissions"),
      pt("mobile.vidro.places.deleteAgent"),
    ]).toEqual(["Cérebro", "Sabe", "Faz", "Regras", "Memórias", "Permissões", "Excluir"]);
    expect([
      en("mobile.vidro.places.brainSection"),
      en("mobile.vidro.places.knowsSection"),
      en("mobile.vidro.places.doesSection"),
      en("mobile.vidro.places.rulesSection"),
      en("mobile.vidro.places.memories"),
      en("mobile.vidro.places.permissions"),
      en("mobile.vidro.places.deleteAgent"),
    ]).toEqual(["Brain", "Knows", "Does", "Rules", "Memories", "Permissions", "Delete"]);
  });
});
