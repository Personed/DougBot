import { describe, expect, test } from "bun:test";
import { enBoot } from "../src/en-boot";
import { enRest } from "../src/en-rest";
import type { LocaleStrings } from "../src/plurals";
import { ptBRBoot } from "../src/pt-BR-boot";
import { ptBRRest } from "../src/pt-BR-rest";
import { flatten } from "./check-locale";

const FIRST_SCREEN = [
  "agentFront.settings",
  "agentPage.work.brain.account",
  "agentPage.work.brain.v2.finish",
  "agentSetup.count",
  "agentSetup.firstRun.ai.action",
  "agentSetup.firstRun.notNow",
  "agentSetup.firstRun.title",
  "agentSide.label",
  "agentSide.show",
  "approval.group",
  "blocks.building",
  "blocks.more",
  "blocks.openBig",
  "blocks.pageBody",
  "blocks.pageTitle",
  "blocks.runPage",
  "brain.auto.label",
  "brain.picker.open",
  "channelRefs.list",
  "chat.body.first_task_ask",
  "chat.body.no_ai",
  "chat.sayHiAgent",
  "chat.sayHiChannel",
  "chat.sayHiPerson",
  "composer.commands",
  "composer.dictation.start",
  "composer.dictation.stop",
  "composer.dictation.working",
  "composer.format.bold",
  "composer.format.bulletList",
  "composer.format.code",
  "composer.format.codeBlock",
  "composer.format.italic",
  "composer.format.link",
  "composer.format.linkText",
  "composer.format.numberedList",
  "composer.format.quote",
  "composer.format.strike",
  "composer.format.toolbar",
  "composer.pc",
  "composer.pcInsert",
  "composer.pcText",
  "composer.plus",
  "composer.report",
  "composer.reportInsert",
  "composer.reportText",
  "composer.routine",
  "composer.routineText",
  "composer.slash.autocompact",
  "composer.slash.bug",
  "composer.slash.clear",
  "composer.slash.compact",
  "composer.slash.context",
  "composer.slash.cost",
  "composer.slash.effort",
  "composer.slash.fast",
  "composer.slash.goal",
  "composer.slash.mcp",
  "composer.slash.model",
  "composer.slash.new",
  "composer.slash.reload-skills",
  "composer.slash.side",
  "composer.slash.skill",
  "composer.slash.skillsList",
  "composer.slash.usage",
  "composer.slash.watch",
  "contextMenu.copyText",
  "contextMenu.makeTask",
  "contextMenu.pin",
  "contextMenu.react",
  "contextMenu.reply",
  "contextMenu.saveToWiki",
  "dm.emptyAgent",
  "dm.subtitle",
  "liveVoice.call.callAgent",
  "mentions.list",
  "messageRefs.copy",
  "noAi.agent",
  "noAi.cheapest.action",
  "noAi.cheapest.hint",
  "photo.change",
  "presence.appearAs",
  "presence.away",
  "presence.busy",
  "presence.hidden",
  "presence.online",
  "presence.out",
  "presence.placeholder",
  "presence.setStatus",
  "reactions.add",
  "reactions.react",
  "receipts.popoverTitle",
  "receipts.seenBy",
  "receipts.sentToday",
  "rightHand.actsAsYou",
  "rightHand.composerHint",
  "rightHand.label",
  "team.title",
  "ux.contentData",
  "ux.planning",
  "webPushAsk.inline.title",
  "webPushAsk.inline.why",
  "webPushAsk.later",
  "webPushAsk.on",
];

describe("the boot locale split", () => {
  test("the first conversation screen never needs the deferred locale download", () => {
    for (const boot of [enBoot, ptBRBoot]) {
      const leaves = new Set(flatten(boot as LocaleStrings).map(([key]) => key));
      expect(FIRST_SCREEN.filter((key) => !leaves.has(key))).toEqual([]);
    }
  });

  test("boot and rest have no duplicated leaf", () => {
    for (const [boot, rest] of [
      [enBoot, enRest],
      [ptBRBoot, ptBRRest],
    ]) {
      const restLeaves = new Set(flatten(rest as LocaleStrings).map(([key]) => key));
      expect(flatten(boot as LocaleStrings).filter(([key]) => restLeaves.has(key))).toEqual([]);
    }
  });
});
