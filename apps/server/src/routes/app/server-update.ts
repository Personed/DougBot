import { NotFoundError } from "@dougbot/engine/errors";
import { pinnedOwner } from "@dougbot/engine/organizations";
import { requestServerUpdate, type ServerUpdateDeps, serverUpdateView } from "@dougbot/engine/server-update";
import { isAgentesCloud } from "@dougbot/engine/telemetry";
import { createRoute, z } from "@hono/zod-openapi";
import { installMode } from "../../telemetry";
import { type AppDeps, createAppRouter, errors, json, requireSession, security } from "./context";

const tags = ["System"];

const ServerUpdate = z
  .object({
    current: z.string().nullable().openapi({ description: "This server's commit; null when its image doesn't say." }),
    latest: z.string().nullable().openapi({ description: "The newest published image's commit, when it says." }),
    available: z.boolean().openapi({ description: "A newer image is published." }),
    behind: z.number().int().nullable().openapi({ description: "How many commits behind, when the source says." }),
    changes: z.array(z.string()).openapi({ description: "The newest changes' first lines, newest first." }),
    updater: z
      .boolean()
      .openapi({ description: "The machine's updater (`deploy/update/doug-update.sh`) answered in the last minutes." }),
    state: z.enum(["idle", "requested", "updating", "done", "failed"]),
    since: z.string().nullable().openapi({ description: "When the state last changed." }),
    howTo: z
      .object({
        guideUrl: z.string(),
        command: z.string().openapi({ example: "docker compose pull && docker compose up -d" }),
        pinned: z.literal(true).optional().openapi({
          description: "`DOUGBOT_IMAGE` holds this server on a version: the command takes that line out of .env first.",
        }),
      })
      .openapi({ description: "How to update by hand, where the machine has no updater for the button." }),
  })
  .openapi("ServerUpdate");

/**
 * The owner's update button (docs/adr/doug-0063-update-from-the-app.md): only the installation's pinned owner, only a
 * Docker install with `FILES_DIR` and `UPDATES` on, never on DougBot's own servers. Everyone else gets 404.
 */
export function serverUpdateRoutes(deps: AppDeps, options: { fetch?: typeof fetch } = {}) {
  const { db, config } = deps;
  const app = createAppRouter(deps);
  app.use("/server-update", requireSession(deps.auth));

  const offered = () =>
    config.UPDATES === "on" &&
    Boolean(config.FILES_DIR) &&
    installMode(config) === "docker" &&
    !isAgentesCloud(config.PUBLIC_URL);
  const requireOwner = async (userId: string) => {
    if (!offered() || (await pinnedOwner(db)) !== userId) throw new NotFoundError("Not found");
  };
  const updateDeps = (): ServerUpdateDeps => ({
    filesDir: config.FILES_DIR,
    commit: config.DOUG_COMMIT,
    image: config.UPDATE_IMAGE,
    pinnedImage: config.DOUGBOT_IMAGE,
    sourceUrl: config.SOURCE_URL,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/server-update",
      tags,
      summary: "Whether a newer DougBot is published, for the installation's owner",
      description:
        "404 for everyone but the installation's owner, and where the app can't update the server (no Docker, no `FILES_DIR`, `UPDATES=off`, DougBot's own servers).",
      security,
      responses: { 200: json(ServerUpdate), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      await requireOwner(c.get("user").id);
      return c.json(await serverUpdateView(updateDeps()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/server-update",
      tags,
      summary: "Ask the machine's updater to install the newest image",
      description:
        "Leaves the request where the updater looks; it backs the database up, waits for the agents to reach a stopping point, swaps the image and goes back to the old one if the new one doesn't come up. Nothing happens without a newer image or a running updater.",
      security,
      responses: { 200: json(ServerUpdate), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      await requireOwner(c.get("user").id);
      return c.json(await requestServerUpdate(updateDeps()), 200);
    },
  );

  return app;
}
