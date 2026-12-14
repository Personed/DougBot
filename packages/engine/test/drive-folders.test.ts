import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import {
  type ArtifactActor,
  ConflictError,
  countByFolder,
  createArtifact,
  createFolder,
  createLiveFile,
  deleteArtifact,
  deleteFolder,
  drainOutbox,
  ForbiddenError,
  fileArtifacts,
  folderAtPath,
  folderPaths,
  getArtifact,
  grantScopes,
  likeFolders,
  listArtifacts,
  listFolders,
  postPersonMessage,
  restoreArtifact,
  setDraft,
  trashExpiredDrafts,
  trashOwnFiles,
  updateArtifact,
  updateFolder,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** The Drive's folders and drafts (docs/adr/doug-0036-drive-folders.md). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DRIVE = ["drive:read", "drive:write"].map((scope) => ({ connectionId: null, scope }));
const person = (userId: string) => ({ type: "person" as const, userId });
const agentActor = (): ArtifactActor => ({ type: "agent", agentId: f.agent.id, channelId: f.general.id });
// A table: a document is a live file now, changed only through its own tools (ADR 0200).
const doc = (text: string) => ({ kind: "table" as const, columns: ["a"], rows: [[text]] });

async function paths() {
  const list = await listFolders(f.db, person(f.owner.id), f.org.id);
  return [...folderPaths(list).values()].sort();
}

describe("folders", () => {
  test("a path is made once, matched whatever its case, and files filed there are listed by folder", async () => {
    f = await setup({});
    const me = person(f.owner.id);
    const a = await createArtifact(f.artifactDeps, me, f.org.id, { title: "Roteiro", content: doc("# 1") });
    const b = await createArtifact(f.artifactDeps, me, f.org.id, { title: "Solto", content: doc("# 2") });
    const made = await folderAtPath(f.artifactDeps, me, f.org.id, "Clientes / Aurora/Roteiros", { create: true });
    expect(made?.made).toEqual(["Clientes", "Aurora", "Roteiros"]);
    const again = await folderAtPath(f.artifactDeps, me, f.org.id, "clientes/AURORA/roteiros", { create: true });
    expect(again).toEqual({ id: made?.id ?? null, made: [], madeIds: [] });
    expect(await paths()).toEqual(["Clientes", "Clientes/Aurora", "Clientes/Aurora/Roteiros"]);

    const [filed] = await fileArtifacts(f.artifactDeps, me, f.org.id, [a.id], made?.id ?? null);
    expect(filed?.folderId).toBe(made?.id ?? "");
    const top = await folderAtPath(f.artifactDeps, me, f.org.id, "Clientes", { create: false });
    const ids = async (folder: { id: string | null; deep?: boolean }) =>
      (await listArtifacts(f.db, me, f.org.id, { folder })).map((x) => x.title);
    expect(await ids({ id: null })).toEqual(["Solto"]);
    expect(await ids({ id: top?.id ?? null })).toEqual([]);
    expect(await ids({ id: top?.id ?? null, deep: true })).toEqual(["Roteiro"]);
    expect(await ids({ id: null, deep: true })).toEqual(["Solto", "Roteiro"]);
    expect(await countByFolder(f.db, me, f.org.id)).toEqual({ "": 1, [made?.id ?? ""]: 1 });
    expect(b.folderId).toBeNull();
  });

  test("names are unique per place, a folder never goes inside itself, and removing one keeps every file", async () => {
    f = await setup({});
    const me = person(f.owner.id);
    const projects = await createFolder(f.artifactDeps, me, f.org.id, { name: "Projetos" });
    await expect(createFolder(f.artifactDeps, me, f.org.id, { name: "projetos" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    await expect(createFolder(f.artifactDeps, me, f.org.id, { name: " / " })).rejects.toBeInstanceOf(ValidationError);
    const site = await createFolder(f.artifactDeps, me, f.org.id, { name: "Site", parentId: projects.id });
    const draftsHere = await createFolder(f.artifactDeps, me, f.org.id, { name: "Rascunhos", parentId: projects.id });
    await expect(updateFolder(f.artifactDeps, me, f.org.id, projects.id, { parentId: site.id })).rejects.toBeInstanceOf(
      ValidationError,
    );
    // A "Rascunhos" at the top already: the one moved up gets a number.
    await createFolder(f.artifactDeps, me, f.org.id, { name: "Rascunhos" });
    const file = await createArtifact(f.artifactDeps, me, f.org.id, { title: "Plano", content: doc("x") });
    await fileArtifacts(f.artifactDeps, me, f.org.id, [file.id], projects.id);

    expect(await deleteFolder(f.artifactDeps, me, f.org.id, projects.id)).toEqual({ files: 1, folders: 2 });
    expect(await paths()).toEqual(["Rascunhos", "Rascunhos (2)", "Site"]);
    const kept = await getArtifact(f.artifactDeps, me, f.org.id, file.id);
    expect(kept.folderId).toBeNull();
    expect(draftsHere.id).toBeTruthy();
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "drive.folder_deleted"));
    expect(audit).toHaveLength(1);
  });

  test("a person without upload_files can't change folders or file files", async () => {
    f = await setup({});
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await f.db
      .update(schema.orgRoles)
      .set({ permissions: sql`array_remove(${schema.orgRoles.permissions}, 'upload_files')` });
    await expect(createFolder(f.artifactDeps, person(bia.id), f.org.id, { name: "Dela" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const file = await createArtifact(f.artifactDeps, person(f.owner.id), f.org.id, { title: "x", content: doc("x") });
    await expect(fileArtifacts(f.artifactDeps, person(bia.id), f.org.id, [file.id], null)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("drafts and clearing out", () => {
  test("a draft goes to the trash after its time unless a new version renews it; restored, it is kept", async () => {
    f = await setup({});
    const actor = agentActor();
    const old = await createArtifact(f.artifactDeps, actor, f.org.id, { title: "Teste", content: doc("a") });
    const worked = await createArtifact(f.artifactDeps, actor, f.org.id, { title: "Export", content: doc("b") });
    await setDraft(f.artifactDeps, actor, f.org.id, old.id, true);
    await setDraft(f.artifactDeps, actor, f.org.id, worked.id, true);
    // Both were made long ago; one gets a new version now.
    await f.db.update(schema.artifacts).set({ expiresAt: new Date(Date.now() - 60_000) });
    await updateArtifact(f.artifactDeps, actor, f.org.id, worked.id, { content: doc("b2"), note: "v2" });

    expect(await trashExpiredDrafts(f.artifactDeps)).toBe(1);
    const rows = await f.db.select().from(schema.artifacts);
    const gone = rows.find((r) => r.id === old.id);
    const renewed = rows.find((r) => r.id === worked.id);
    expect(gone?.deletedAt).toBeInstanceOf(Date);
    expect(renewed?.deletedAt).toBeNull();
    expect(renewed?.expiresAt?.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    const restored = await restoreArtifact(f.artifactDeps, f.owner.id, f.org.id, old.id);
    expect(restored.expiresAt).toBeNull();
    // A person keeps a draft; only its agent makes one.
    const kept = await setDraft(f.artifactDeps, person(f.owner.id), f.org.id, worked.id, false);
    expect(kept.expiresAt).toBeNull();
    await expect(setDraft(f.artifactDeps, person(f.owner.id), f.org.id, worked.id, true)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  test("an agent clears out only its own files", async () => {
    f = await setup({});
    const actor = agentActor() as Extract<ArtifactActor, { type: "agent" }>;
    const mine = await createArtifact(f.artifactDeps, actor, f.org.id, { title: "Meu", content: doc("a") });
    const theirs = await createArtifact(f.artifactDeps, person(f.owner.id), f.org.id, {
      title: "Da Ana",
      content: doc("b"),
    });
    const out = await trashOwnFiles(f.artifactDeps, actor, f.org.id, [mine.id, theirs.id], "substituído pela v2");
    expect(out.trashed.map((a) => a.title)).toEqual(["Meu"]);
    expect(out.refused.map((r) => r.id)).toEqual([theirs.id]);
    const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "artifact.deleted"));
    expect(audit).toMatchObject({ actorType: "agent", details: { title: "Meu", why: "substituído pela v2" } });
  });
});

describe("the agent's tools", () => {
  const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

  test("a folder an agent makes beside one with a like name is said, so a project's files don't split", async () => {
    const results: string[] = [];
    f = await setup({
      artifactTools: true,
      reply: (req) => {
        const text = last(req);
        if (text.includes("tool_result")) {
          results.push(text);
          return { chunks: ["feito"] };
        }
        if (text.includes("salva a peca"))
          return {
            chunks: [],
            toolUses: [
              {
                name: "create_artifact",
                input: { title: "Peca v3", kind: "document", markdown: "# v3", folder: "Post 15 - Lideres de dados" },
              },
            ],
          };
        return { chunks: ["ok"] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, DRIVE);
    await folderAtPath(f.artifactDeps, person(f.owner.id), f.org.id, "Aurora/Post 15 Líderes", { create: true });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev salva a peca",
    });
    await drainOutbox(f.db, f.handlers);
    expect(results.at(-1)).toContain("(new folder: Post 15 - Lideres de dados)");
    expect(results.at(-1)).toContain('Folders already here with a like name: \\"Aurora/Post 15 Líderes\\".');
  });

  test("likeFolders: half the words in common, accents and case aside, numbers alone never", () => {
    const list = [
      { id: "a", parentId: null, name: "Aurora" },
      { id: "b", parentId: "a", name: "Post 15 Líderes" },
      { id: "c", parentId: null, name: "Post 16" },
      { id: "d", parentId: null, name: "15" },
    ];
    expect(likeFolders(list, "post 15 - lideres de dados")).toEqual(["Aurora/Post 15 Líderes"]);
    expect(likeFolders(list, "15")).toEqual([]);
    expect(likeFolders(list, "Post 15 Líderes", new Set(["b"]))).toEqual([]);
    expect(likeFolders(list, "Roteiros")).toEqual([]);
  });

  test("an agent saves into a project folder as a draft, sees the folders and files loose files", async () => {
    const results: string[] = [];
    let filing = "";
    f = await setup({
      artifactTools: true,
      reply: (req) => {
        const text = last(req);
        if (text.includes("tool_result")) {
          results.push(text);
          return { chunks: ["feito"] };
        }
        if (text.includes("salva o teste"))
          return {
            chunks: [],
            toolUses: [
              {
                name: "create_artifact",
                input: {
                  title: "Teste de cor",
                  kind: "document",
                  markdown: "# x",
                  folder: "Clientes/Aurora",
                  draft: true,
                },
              },
            ],
          };
        if (text.includes("quais pastas")) return { chunks: [], toolUses: [{ name: "drive_folders", input: {} }] };
        if (text.includes("arquiva o teste"))
          return {
            chunks: [],
            toolUses: [{ name: "file_artifacts", input: { artifact_ids: [filing], folder: "Arquivo" } }],
          };
        return { chunks: ["ok"] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, DRIVE);
    const post = (body: string) =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
    await post("@dev salva o teste");
    await drainOutbox(f.db, f.handlers);
    expect(results.at(-1)).toContain('Filed in the folder \\"Clientes/Aurora\\" (new folders: Clientes, Aurora).');
    expect(results.at(-1)).toContain("A draft: it goes to the trash on its own 7 days after its last version.");
    const [row] = await f.db.select().from(schema.artifacts);
    expect(row?.folderId).toBeTruthy();
    expect(row?.expiresAt).toBeInstanceOf(Date);
    expect(await paths()).toEqual(["Clientes", "Clientes/Aurora"]);

    await post("@dev quais pastas tem?");
    await drainOutbox(f.db, f.handlers);
    expect(results.at(-1)).toContain("Clientes/Aurora — 1 file");
    expect(results.at(-1)).toContain("In no folder: 0 files.");

    // Filing says what it did as counts, for the line under its step (`stepOutcome`): "1 arquivo salvo".
    filing = row?.id ?? "";
    await post("@dev arquiva o teste");
    await drainOutbox(f.db, f.handlers);
    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "tool_result"));
    const filed = steps.find((s) => (s.data as { name?: string }).name === "file_artifacts");
    const filedData = filed?.data as { data?: { outcome?: unknown } } | undefined;
    expect(filedData?.data?.outcome).toEqual({ code: "files_saved", count: 1 });
  });
});

describe("live files (docs/adr/doug-0048-live-files.md)", () => {
  test("a spreadsheet goes in a folder, moves, lists there, goes to the trash and comes back in its folder", async () => {
    f = await setup({});
    const owner = person(f.owner.id);
    const budget = await createFolder(f.artifactDeps, owner, f.org.id, { name: "Financeiro" });
    const archive = await createFolder(f.artifactDeps, owner, f.org.id, { name: "Arquivo" });
    const sheet = await createLiveFile(f.artifactDeps, owner, f.org.id, { kind: "spreadsheet", title: "Orçamento" });
    await fileArtifacts(f.artifactDeps, owner, f.org.id, [sheet.id], budget.id);
    const inBudget = await listArtifacts(f.db, owner, f.org.id, { folder: { id: budget.id } });
    expect(inBudget.map((a) => a.id)).toEqual([sheet.id]);
    expect(inBudget[0]).toMatchObject({ kind: "spreadsheet", folderId: budget.id });
    await fileArtifacts(f.artifactDeps, owner, f.org.id, [sheet.id], archive.id);
    expect((await countByFolder(f.db, owner, f.org.id))[archive.id]).toBe(1);
    await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, sheet.id);
    expect(await listArtifacts(f.db, owner, f.org.id, { folder: { id: archive.id } })).toEqual([]);
    await restoreArtifact(f.artifactDeps, f.owner.id, f.org.id, sheet.id);
    const back = await getArtifact(f.artifactDeps, owner, f.org.id, sheet.id);
    expect(back).toMatchObject({ kind: "spreadsheet", folderId: archive.id });
  });
});
