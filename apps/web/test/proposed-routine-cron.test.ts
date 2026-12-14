import { expect, test } from "bun:test";
import type { ProposedRoutine } from "@talos/client";
import { ptBR } from "@talos/i18n";
import i18next from "i18next";
import { proposedRoutineWhen as phone } from "../../mobile/src/features/routines/rule";
import { proposedRoutineWhen as web } from "../src/lib/recurrence";

// The team card and a proposed agent's card say a routine's schedule in words, never the cron the agent wrote.

const routine = (cron: string): ProposedRoutine => ({
  name: "Pesquisa",
  prompt: "p",
  schedule: cron,
  rule: null,
  cron,
  timezone: "America/Sao_Paulo",
  description: "cron",
  report: "channel" as ProposedRoutine["report"],
  access: "read" as ProposedRoutine["access"],
});

test("a cron no rule holds is said in Portuguese on both apps", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "pt-BR", resources: { "pt-BR": { translation: ptBR } }, initAsync: false });
  for (const say of [web, phone]) {
    for (const [cron, time] of [
      ["0 9 */2 * *", "09:00"],
      ["0 8-20 * * *", "08:00"],
    ] as const) {
      const line = say(i18n.t, "pt-BR", routine(cron));
      expect(line).not.toContain("*");
      expect(line).toContain(time);
    }
  }
});
