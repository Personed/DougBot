import { expect, test } from "bun:test";
import { loadConfig, testConfig } from "@talos/config";
import { schema } from "@talos/db";
import { createTestDatabase } from "@talos/db/testing";
import { verifyPassword } from "better-auth/crypto";
import { firstOwnerSetupUrl, seedInitialAdmin } from "../src/bootstrap-admin";
import { createLogger } from "../src/logger";
import { fallbackOwnerClaimToken } from "../src/owner-claim";
import { browser, createTestServer } from "./harness";

test("TALOS_ADMIN_EMAIL and TALOS_ADMIN_PASSWORD go together", () => {
  const bare = {
    NODE_ENV: "test",
    DATABASE_URL: "sqlite:////tmp/talos-test-config.db",
    TALOS_SECRET: "test-secret-".padEnd(48, "x"),
    PUBLIC_URL: "http://localhost:3000",
  };
  expect(() => loadConfig({ ...bare, TALOS_ADMIN_EMAIL: "admin@example.com" })).toThrow(/go together/);
  expect(() => loadConfig({ ...bare, TALOS_ADMIN_PASSWORD: "correct horse" })).toThrow(/go together/);
});

test("the environment admin is seeded only into an empty database, with a working credential", async () => {
  const { db, close } = await createTestDatabase();
  try {
    const config = testConfig({ TALOS_ADMIN_EMAIL: "Admin@Example.com", TALOS_ADMIN_PASSWORD: "correct horse" });
    const log = createLogger("error");
    expect(await seedInitialAdmin(db, config, log)).toBe(true);

    const [user] = await db.select().from(schema.users);
    expect(user).toMatchObject({ name: "Administrator", email: "admin@example.com" });
    const [account] = await db.select().from(schema.accounts);
    expect(account).toMatchObject({ providerId: "credential", userId: user?.id });
    expect(await verifyPassword({ hash: account?.password ?? "", password: "correct horse" })).toBe(true);
    expect(await verifyPassword({ hash: account?.password ?? "", password: "wrong horse" })).toBe(false);

    expect(await seedInitialAdmin(db, config, log)).toBe(false);
    expect(await db.select().from(schema.users)).toHaveLength(1);
  } finally {
    await close();
  }
});

test("the logged first-owner setup link carries the token derived from the installation secret", () => {
  const config = testConfig({ PUBLIC_URL: "https://talos.example.com" });
  const url = new URL(firstOwnerSetupUrl(config));
  expect(`${url.origin}${url.pathname}`).toBe("https://talos.example.com/owner");
  expect(url.hash).toBe(`#claim=${fallbackOwnerClaimToken(config)}`);
  expect(url.hash).not.toContain(config.AGENTES_SECRET);
});

test("server boot seeds TALOS_ADMIN_* before sign-in is served", async () => {
  const t = await createTestServer({
    env: { TALOS_ADMIN_EMAIL: "admin@example.com", TALOS_ADMIN_PASSWORD: "correct horse battery" },
  });
  try {
    expect(await t.db.select().from(schema.users)).toHaveLength(1);
    const session = browser(t);
    const signIn = await session("/api/auth/sign-in/email", {
      json: { email: "admin@example.com", password: "correct horse battery" },
    });
    expect(signIn.status).toBe(200);
    expect((await session("/api/app/me")).status).toBe(200);
  } finally {
    t.close();
  }
});
