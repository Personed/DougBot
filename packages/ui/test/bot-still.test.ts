import { expect, test } from "bun:test";
import { BRANCO, CABECA, kitFaceSpec, stillFaceSpec, TINTA } from "../src/brand/bot-kit";
import TALOS, { type TALOSAcessorio, type TALOSNome } from "../src/brand/talos-avatar.js";
import * as kit from "../src/brand/talos-avatares.js";
import { FIGURAS_LIVRES, FORMAS_LIVRES, OLHOS_LIVRES } from "../src/brand/talos-time";

// An agent has one face: what stands still is the figure that moves (ui-polish).
test("a still face is the living face's figure, for every bot", () => {
  for (const bot of Object.keys(TALOS.TIME) as TALOSNome[]) {
    expect(stillFaceSpec({ bot })).toEqual(kitFaceSpec({ bot }));
  }
  const acessorios: (TALOSAcessorio | undefined)[] = [undefined, "fone", "gravata", "chaves"];
  for (const forma of FORMAS_LIVRES)
    for (const olhos of [undefined, ...OLHOS_LIVRES])
      for (const acessorio of acessorios) {
        const bot = { forma, olhos, acessorio, cor: "#ec4899" };
        expect(stillFaceSpec(bot)).toEqual(kitFaceSpec(bot));
      }
  for (const figura of FIGURAS_LIVRES)
    for (const olhos of [undefined, ...OLHOS_LIVRES])
      for (const acessorio of acessorios) {
        const bot = { forma: "squircle" as const, figura, olhos, acessorio, cor: "#2dd4bf" };
        expect(stillFaceSpec(bot)).toEqual(kitFaceSpec(bot));
        // The figure itself, never the drawer's squircle under it.
        expect(kitFaceSpec(bot).corpo).not.toEqual(kitFaceSpec({ forma: "squircle" }).corpo);
      }
});

test("its ink, white, Doug's head and color mixing are the kit's own", () => {
  expect([TINTA, BRANCO, CABECA]).toEqual([kit.TINTA, kit.BRANCO, kit.CABECA]);
  for (const t of [0, 0.3, 0.62, 1]) expect(TALOS.mix("#ec4899", "#ffffff", t)).toBe(kit.mix("#ec4899", "#ffffff", t));
});
