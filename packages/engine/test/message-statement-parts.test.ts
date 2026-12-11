import { afterEach, expect, test } from "bun:test";
import { rowsOf, sql } from "@talos/db";
import { createIssue, createLiveFile, openDm, openFileConversation, openTaskConversation } from "../src";
import { insertMessageWithRuns, type NewMessage } from "../src/messages";
import { addMember, type Fixture, setup } from "./fixtures";

// A message is written by one statement whose parts each find what the message does (`insertMessageWithRuns`). A part
// that can find no row for a message is left out of its statement, so the database starts nothing for it on every call
// (docs/adr/doug-0143-built-in-database-keeps-its-statements.md). What each part does is held by the tests of each
// flow (mentions, questions, missions, threads, steering, resends); these hold which parts a message's statement has.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** The statements kept so far that wrote a message (the tests' database keeps them, as the built-in one does). */
const kept = async () =>
  new Set(
    rowsOf<{ statement: string }>(
      await f.db.execute(sql`select statement from pg_prepared_statements where statement like 'with archived as (%'`),
    ).map((r) => r.statement),
  );

/** The statement that wrote this message. */
async function statementOf(input: Omit<NewMessage, "orgId" | "channelId">, startRuns: boolean) {
  const before = await kept();
  await insertMessageWithRuns(f.db, { orgId: f.org.id, channelId: f.general.id, ...input }, { startRuns });
  const added = [...(await kept())].filter((s) => !before.has(s));
  expect(added).toHaveLength(1);
  return added[0] as string;
}

test("a message's statement holds the parts that can find rows for it, and only those", async () => {
  f = await setup();
  const person = { type: "person", userId: f.owner.id } as const;

  // An agent's message in the channel: it reaches no run, answers no question and starts nothing.
  const agent = await statementOf(
    { author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null }, body: "Pronto." },
    false,
  );
  for (const table of ['"agent_questions"', '"missions"', '"agent_works"', '"message_client_ids"', '"threads"']) {
    expect(agent).not.toContain(table);
  }
  expect(agent).toContain("'message.posted'");

  // A person's message in the channel's timeline: it may reach or start runs, never a thread's mission, work or
  // state. Quoting nothing in the app, it answers no question: only a quote of the card does
  // (docs/adr/doug-0152-task-scoped-cards.md).
  const root = await statementOf({ author: person, body: "Bom dia" }, true);
  expect(root).not.toContain('"agent_questions"');
  expect(root).toContain("waiting_input");
  for (const table of ['"missions"', '"agent_works"', '"message_client_ids"', '"threads"']) {
    expect(root).not.toContain(table);
  }

  // A reply in a thread, sent with the app's id: the thread's parts and the resend's claim too.
  const [first] = rowsOf<{ id: string }>(
    await f.db.execute(sql`select id from messages where org_id = ${f.org.id}::uuid and body = 'Bom dia'`),
  );
  const reply = await statementOf({ author: person, body: "Respondendo", threadId: first?.id, clientId: "c-1" }, true);
  for (const table of ['"missions"', '"agent_works"', '"message_client_ids"', '"threads"']) {
    expect(reply).toContain(table);
  }

  // A quote may answer the question its card asks; a message from a surface with no cards (WhatsApp) may too.
  const quote = {
    messageId: first?.id ?? "",
    threadId: null,
    author: { type: "person" as const, id: f.owner.id },
    authorName: "Owner",
    excerpt: "Bom dia",
  };
  const quoted = await statementOf({ author: person, body: "Sim", meta: { replyTo: quote } }, true);
  expect(quoted).toContain('"agent_questions"');
  const cardless = await statementOf({ author: person, body: "Sim, pode", origin: "whatsapp" }, true);
  expect(cardless).toContain('"agent_questions"');

  // Naming someone brings in who is named.
  const named = await statementOf({ author: person, body: "@dev olha isso" }, true);
  expect(named).toContain("om.handle = any(");
  expect(root).not.toContain("om.handle = any(");
});

test("with the conversation's kind, a channel's statement leaves out what only a task, a file or a DM finds", async () => {
  f = await setup();
  const person = { type: "person", userId: f.owner.id } as const;
  const shapeOf = async (kind?: "channel") => {
    const before = await kept();
    await insertMessageWithRuns(
      f.db,
      { orgId: f.org.id, channelId: f.general.id, author: person, body: `@dev olha isso ${kind ?? ""}` },
      { startRuns: true, ...(kind ? { kind } : {}) },
    );
    return [...(await kept())].filter((s) => !before.has(s));
  };
  const [read] = await shapeOf();
  const [known] = await shapeOf("channel");
  // The task's and the live file's reader rules, and the task's agent.
  for (const table of ['"issues"', '"artifacts"']) {
    expect(read).toContain(table);
    expect(known).not.toContain(table);
  }
  expect(read).toContain("kc.kind in ('dm')");
  expect(known).not.toContain("kc.kind");
});

test("a message given its conversation's kind writes, starts and reaches what one that reads the kind does", async () => {
  f = await setup();
  const deps = { db: f.db, pubsub: f.pubsub };
  const owner = { type: "person", userId: f.owner.id } as const;
  const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, threadId: null };
  // An administrator outside the channel, named: they hear it from a channel, never from a DM (ADR 0151).
  const bia = await addMember(f.db, f.org.id, "admin", "Bia");
  await f.db.execute(
    sql`update organization_members set handle = 'bia' where org_id = ${f.org.id}::uuid and user_id = ${bia.id}`,
  );
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const issue = await createIssue(deps, byDev, f.org.id, {
    title: "Estorno do pedido",
    assignees: [{ type: "agent", id: f.agent.id }],
  });
  const task = await openTaskConversation(f.db, owner, f.org.id, issue.id);
  const canvas = await createLiveFile(f.artifactDeps, byDev, f.org.id, { kind: "canvas", title: "Campanha" });
  const file = await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, canvas.id);
  const root = await insertMessageWithRuns(
    f.db,
    { orgId: f.org.id, channelId: f.general.id, author: owner, body: "raiz" },
    { startRuns: false },
  );
  const places = [
    { kind: "channel", channelId: f.general.id, threadId: null },
    { kind: "channel", channelId: f.general.id, threadId: root.message.id },
    { kind: "dm", channelId: dm.id, threadId: null },
    { kind: "task", channelId: task.channelId, threadId: task.rootId },
    { kind: "file", channelId: file.channelId, threadId: file.rootId },
  ] as const;
  const authors = [owner, { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null }] as const;
  // What is there before the message: nothing, the agent's open question, or its run at work.
  const scenes = ["quiet", "question", "running"] as const;
  const bodies = ["Bom dia", "@dev olha isso", "@bia veja", "@todos atenção"];

  class Rollback extends Error {}
  /** Writes the message in a transaction that is rolled back, and returns what it wrote, started and reached. */
  const outcome = async (
    place: (typeof places)[number],
    author: (typeof authors)[number],
    scene: (typeof scenes)[number],
    body: string,
    kind: boolean,
  ) => {
    let seen: unknown;
    await f.db
      .transaction(async (tx) => {
        let runId: string | null = null;
        let triggerId: string | null = null;
        let questionId: string | undefined;
        if (scene !== "quiet") {
          // The person's request the run answers, where the message goes.
          const asked = await insertMessageWithRuns(
            tx,
            { orgId: f.org.id, channelId: place.channelId, threadId: place.threadId, author: owner, body: "Pedido" },
            { startRuns: false },
          );
          triggerId = asked.message.id;
          const [run] = rowsOf<{ id: string }>(
            await tx.execute(sql`insert into agent_runs (id, org_id, agent_id, channel_id, thread_root_id, trigger,
                status, trigger_message_id, hop)
              values (gen_random_uuid(), ${f.org.id}::uuid, ${f.agent.id}::uuid, ${place.channelId}::uuid,
                coalesce(${place.threadId}::uuid, ${triggerId}::uuid), 'mention',
                ${scene === "question" ? "waiting_input" : "running"}, ${triggerId}::uuid, 1)
              returning id`),
          );
          runId = run?.id ?? null;
          if (scene === "question")
            [questionId] = rowsOf<{ id: string }>(
              await tx.execute(sql`insert into agent_questions (id, org_id, run_id, agent_id, channel_id, thread_id,
                tool_use_id, text, expires_at)
              values (gen_random_uuid(), ${f.org.id}::uuid, ${runId}::uuid, ${f.agent.id}::uuid, ${place.channelId}::uuid,
                ${place.threadId}::uuid, 'ask-1', 'Qual pedido?', now() + interval '1 hour')
              returning id`),
            ).map((q) => q.id);
        }
        const queued = rowsOf<{ id: string }>(await tx.execute(sql`select id from outbox where created_at = now()`));
        const result = await insertMessageWithRuns(
          tx,
          { orgId: f.org.id, channelId: place.channelId, threadId: place.threadId, author, body },
          { startRuns: author.type === "person", ...(kind ? { kind: place.kind } : {}) },
        );
        const id = result.message.id;
        const started = rowsOf<{ id: string; agent: string }>(
          await tx.execute(sql`select id, agent_id as agent from agent_runs where trigger_message_id = ${id}::uuid`),
        );
        const ids = (text: string) =>
          started.reduce(
            (out, r) => out.replaceAll(r.id, `<run of ${r.agent}>`),
            text
              .replaceAll(id, "<message>")
              .replaceAll(runId ?? "<none>", "<run>")
              .replaceAll(triggerId ?? "<none>", "<trigger>")
              .replaceAll(questionId ?? "<none>", "<question>"),
          );
        seen = {
          message: ids(
            JSON.stringify({
              body: result.message.body,
              agents: result.message.mentionedAgentIds,
              people: [...result.message.mentionedUserIds].sort(),
              meta: result.message.meta,
            }),
          ),
          runs: rowsOf(
            await tx.execute(sql`select agent_id, trigger, reply_in_thread, thread_root_id = ${id}::uuid as own
              from agent_runs where trigger_message_id = ${id}::uuid order by agent_id`),
          ),
          jobs: rowsOf<{ kind: string; key: string }>(
            await tx.execute(sql`select kind, dedupe_key as key from outbox where created_at = now()
              and id <> all(${`{${queued.map((q) => q.id).join(",")}}`}::uuid[]) order by kind`),
          ).map((j) => ids(`${j.kind} ${j.key}`)),
          questions: rowsOf(await tx.execute(sql`select status, answered_by_user_id from agent_questions`)),
          held: rowsOf<{ pending: string[]; after: string[] }>(
            await tx.execute(sql`select pending_message_ids::text[] as pending, after_message_ids::text[] as after
              from agent_runs where id = ${runId}::uuid`),
          ).map((r) => ids(JSON.stringify(r))),
          returned: ids(
            JSON.stringify({
              runs: result.runs.map((r) => [r.agentId, r.replyInThread]),
              blocked: result.blocked,
              steered: result.steered,
              answered: result.answered,
              reopened: result.reopened,
              duplicate: result.duplicate,
            }),
          ),
        };
        throw new Rollback();
      })
      .catch((error) => {
        if (!(error instanceof Rollback)) throw error;
      });
    return seen;
  };

  let compared = 0;
  for (const place of places)
    for (const author of authors)
      for (const scene of scenes)
        for (const body of bodies) {
          const read = await outcome(place, author, scene, body, false);
          const given = await outcome(place, author, scene, body, true);
          expect({ place, author: author.type, scene, body, ...(given as object) }).toEqual({
            place,
            author: author.type,
            scene,
            body,
            ...(read as object),
          });
          compared++;
        }
  expect(compared).toBe(places.length * authors.length * scenes.length * bodies.length);
});
