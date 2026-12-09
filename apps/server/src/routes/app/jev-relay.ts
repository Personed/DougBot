import { eq, schema } from "@dougbot/db";
import { ConflictError, NotFoundError, ValidationError } from "@dougbot/engine/errors";
import { grantJevTrial, JEV_TRIAL_DAYS, jevTrialOf } from "@dougbot/engine/jev-relay";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, requireSession, security } from "./context";

const tags = ["System"];

const Trial = z
  .object({
    startedAt: z.string(),
    endsAt: z.string(),
    ended: z.boolean(),
    origin: z
      .string()
      .nullable()
      .openapi({ description: "The installation using it now, as its owner saw it on the consent page." }),
  })
  .openapi("JevCourtesyTrial");

const TrialOfMe = z
  .object({
    trial: Trial.nullable().openapi({ description: "This account's courtesy week; null when it never started one." }),
    days: z.number().int().openapi({ description: "How long a week lasts, in days." }),
  })
  .openapi("JevCourtesy");

const Grant = z.object({
  return: z
    .string()
    .max(2048)
    .openapi({ description: "The installation's callback, `<origin>/api/app/jev/trial/callback`." }),
  state: z.string().max(100),
  codeChallenge: z.string().max(100).openapi({ description: "S256 challenge of the installation's verifier." }),
});

const Granted = z
  .object({
    redirect: z
      .string()
      .openapi({ description: "Where the browser goes now: the installation's callback, with a ticket." }),
    trial: Trial,
  })
  .openapi("JevCourtesyGranted");

const notServed = "404 where this server doesn't run the Jev relay (`JEV_RELAY_SERVE` with a Jev key of its own).";

/**
 * The consent page's side of Jev's courtesy week (docs/adr/doug-0105-jev-courtesy-relay.md), on DougBot's own site: a
 * signed-in DougBot account reads its week and starts it for the installation that sent it here.
 */
export function jevRelayAppRoutes(deps: AppDeps) {
  const { db, config } = deps;
  const app = createAppRouter(deps);
  app.use("/jev-relay/*", requireSession(deps.auth));

  const serving = async () => {
    const jev = deps.extras?.jevKey;
    if (config.JEV_RELAY_SERVE !== "on" || !jev || !(await jev.view()).source) throw new NotFoundError();
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/jev-relay/trial",
      tags,
      summary: "This account's courtesy week of Jev",
      description: notServed,
      security,
      responses: { 200: json(TrialOfMe), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      await serving();
      const user = c.get("user");
      return c.json({ trial: await jevTrialOf(db, { userId: user.id, email: user.email }), days: JEV_TRIAL_DAYS }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev-relay/grant",
      tags,
      summary: "Start this account's courtesy week of Jev for an installation, or hand it the one running",
      description: `${notServed} Once per DougBot account and address: 409 \`jev_trial_ended\` after its 7 days, 409 \`email_not_verified\` before the address is confirmed. The installation that redeems the ticket becomes the only one calling with the week.`,
      security,
      request: { body: body(Grant) },
      responses: {
        200: json(Granted),
        ...errors,
        409: errorResponse(
          "The week is over (`jev_trial_ended`), or the address isn't confirmed (`email_not_verified`)",
        ),
      },
    }),
    async (c) => {
      await serving();
      const user = c.get("user");
      const input = c.req.valid("json");
      const [row] = await db
        .select({ emailVerified: schema.users.emailVerified })
        .from(schema.users)
        .where(eq(schema.users.id, user.id));
      try {
        const granted = await grantJevTrial(db, {
          userId: user.id,
          email: user.email,
          emailVerified: row?.emailVerified === true,
          returnUrl: input.return,
          state: input.state,
          challenge: input.codeChallenge,
        });
        return c.json(granted, 200);
      } catch (error) {
        if (error instanceof ConflictError) return apiError(c, 409, error.code, error.message, error.params);
        if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
        throw error;
      }
    },
  );

  return app;
}
