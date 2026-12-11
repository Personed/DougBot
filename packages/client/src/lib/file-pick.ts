import type { Message } from "../api/types";

/*
 * An agent's options among the files its reply offers (three covers, two versions): which one it would use
 * (`meta.pick`, written by the engine's `suggest_file`, packages/engine/src/file-pick.ts), whether the offer is still
 * open, and how many of them its proof of delivery says were saved (docs/adr/doug-0040-proof-on-delivery.md). The
 * phone has its own copy of these rules (apps/mobile/src/features/chat/logic.ts); the web reads them here.
 */

/**
 * Whether an agent's reply offers its files as options: only when it marked the one it would use (`suggest_file`,
 * `meta.pick`) among two or more it carries. Several files alone are a delivery (a video and its high-quality copy, a
 * contact sheet), never a choice: reading every reply with two files as one put "Usar a 1ª" under deliveries.
 */
export function offersOptions(meta: Message["meta"] | null | undefined): boolean {
  const m = meta as { artifacts?: unknown; pick?: { artifactId?: unknown } } | null | undefined;
  const files = Array.isArray(m?.artifacts) ? (m.artifacts as { id?: unknown }[]) : [];
  const pick = m?.pick?.artifactId;
  return files.length >= 2 && typeof pick === "string" && files.some((f) => f?.id === pick);
}

/**
 * The conversation's open offer: the newest agent message that offers its files as options (`offersOptions`) that no person has answered since. Only
 * it shows "Usar a 1ª" and "Mudar algo": an older offer was answered.
 */
export function openPickOf(messages: readonly Pick<Message, "id" | "author" | "meta" | "createdAt">[]): string | null {
  const sorted = [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i] as (typeof sorted)[number];
    if (m.author.type === "person") return null;
    if (m.author.type === "agent" && offersOptions(m.meta)) return m.id;
  }
  return null;
}

/** The file an agent marked among its options (`meta.pick`); null: the apps take the first one. */
export function pickOf(meta: Message["meta"] | null | undefined): string | null {
  const pick = (meta as { pick?: { artifactId?: unknown } } | null | undefined)?.pick;
  return typeof pick?.artifactId === "string" ? pick.artifactId : null;
}

/** How many of a message's own files its proof says were saved in the Drive: "Salvei as 3 em Arquivos". */
export function savedFilesOf(meta: Message["meta"] | null | undefined): number {
  const m = meta as { artifacts?: unknown; proof?: unknown } | null | undefined;
  const files = new Set(
    (Array.isArray(m?.artifacts) ? (m.artifacts as { id?: unknown }[]) : []).flatMap((a) =>
      typeof a?.id === "string" ? [a.id] : [],
    ),
  );
  const proof = Array.isArray(m?.proof) ? (m.proof as { kind?: unknown; ref?: unknown }[]) : [];
  return new Set(
    proof.filter((p) => p?.kind === "file" && typeof p.ref === "string" && files.has(p.ref)).map((p) => p.ref),
  ).size;
}
