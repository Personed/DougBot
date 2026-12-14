import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../eas.json";
import { firebaseResources, verifyFirebaseResources } from "../scripts/android-firebase";

const app = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "firebase-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const project = { project_number: "123456", project_id: "demo-test", storage_bucket: "test.invalid" };
const client = {
  client_info: { android_client_info: { package_name: "app.talos" }, mobilesdk_app_id: "1:123456:android:abc" },
  api_key: [{ current_key: `A${"0".repeat(38)}` }],
};
const other = { client_info: { android_client_info: { package_name: "app.talos.preview" } } };
function fixture(name: string, contents: unknown) {
  const file = join(dir, name);
  writeFileSync(file, typeof contents === "string" ? contents : JSON.stringify(contents));
  return file;
}
const valid = fixture("valid.json", { project_info: project, client: [other, client] });
const wrong = fixture("wrong.json", { project_info: project, client: [other] });

function androidConfig(profile: string, platform: string, file = "", variant = "production") {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      "-e",
      'console.log(JSON.stringify(require("./app.config.ts").default({config:{}}).android))',
    ],
    cwd: app,
    env: { EAS_BUILD_PROFILE: profile, EAS_BUILD_PLATFORM: platform, APP_VARIANT: variant, GOOGLE_SERVICES_JSON: file },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

describe("Android Firebase config", () => {
  for (const profile of ["apk", "production"] as const) {
    test(`${profile}: only the matching Firebase Android client can ship`, () => {
      expect(build[profile].env.APP_VARIANT).toBe("production");
      expect(build[profile].environment).toBe("production");
      expect(androidConfig(profile, "android", valid)).toMatchObject({
        package: "app.talos",
        googleServicesFile: valid,
      });
      for (const missing of ["", "PLACEHOLDER", join(dir, "missing.json")]) {
        expect(() => androidConfig(profile, "android", missing)).toThrow("GOOGLE_SERVICES_JSON");
      }
      expect(() => androidConfig(profile, "android", wrong)).toThrow("no Android client for app.talos");
      expect(() => androidConfig(profile, "android", wrong, "preview")).toThrow("must use app.talos");
    });
  }

  test("iOS, local builds, development and previews do not require production credentials", () => {
    expect(androidConfig("production", "ios", wrong).googleServicesFile).toBeUndefined();
    expect(androidConfig("", "").googleServicesFile).toBeUndefined();
    expect(androidConfig("", "", valid).googleServicesFile).toBe(valid);
    for (const profile of ["development", "preview"]) {
      expect(androidConfig(profile, "android", "", profile).googleServicesFile).toBeUndefined();
      expect(androidConfig(profile, "android", valid, profile).googleServicesFile).toBeUndefined();
    }
  });

  test("invalid JSON, incomplete config or a different sender fails without printing file contents", () => {
    const invalid = fixture("invalid.json", "not-json-DO-NOT-LOG");
    expect(() => firebaseResources(invalid)).toThrow(
      /^GOOGLE_SERVICES_JSON must point to a readable, valid JSON file\.$/,
    );
    expect(() => firebaseResources(fixture("empty.json", { client: [client] }))).toThrow("project_number");
    const placeholder = { client: [client], project_info: { ...project, project_id: "PLACEHOLDER" } };
    expect(() => firebaseResources(fixture("placeholder.json", placeholder))).toThrow("project_id");
    const badKey = { ...client, api_key: [{ current_key: "PLACEHOLDER" }] };
    expect(() => firebaseResources(fixture("key.json", { client: [badKey], project_info: project }))).toThrow(
      "API key",
    );
    const mismatch = { client: [client], project_info: { ...project, project_number: "654321" } };
    expect(() => firebaseResources(fixture("sender.json", mismatch))).toThrow("mobilesdk_app_id");
  });

  test("the production prebuild check exits nonzero without the right client", () => {
    const check = (file: string) =>
      Bun.spawnSync({
        cmd: [process.execPath, "scripts/android-firebase.js"],
        cwd: app,
        env: { GOOGLE_SERVICES_JSON: file },
      }).exitCode;
    expect(check(valid)).toBe(0);
    expect(check("")).not.toBe(0);
    expect(check(wrong)).not.toBe(0);
  });
});

describe("Android release artifacts", () => {
  const expected = {
    google_app_id: client.client_info.mobilesdk_app_id,
    gcm_defaultSenderId: project.project_number,
    google_api_key: client.api_key[0].current_key,
    project_id: project.project_id,
    google_storage_bucket: project.storage_bucket,
  };
  const table = `Package name=app.talos id=7f\n${Object.entries(expected)
    .map(([name, value], index) => `    resource 0x7f01000${index} string/${name}\n      () "${value}"`)
    .join("\n")}`;

  test("checks default strings against the matching client in binary and protobuf resource tables", () => {
    expect(firebaseResources(valid)).toEqual(expected);
    verifyFirebaseResources(`Binary APK\n${table}`, expected);
    verifyFirebaseResources(`Proto APK\n${table.replaceAll(/"$/gm, '" src=values.xml:1')}`, expected);
    expect(() => verifyFirebaseResources(table.replace("app.talos ", "app.talos.preview "), expected)).toThrow(
      "resource table",
    );
    for (const [name, value] of Object.entries(expected)) {
      expect(() => verifyFirebaseResources(table.replace(`string/${name}`, "string/other"), expected)).toThrow(name);
      expect(() => verifyFirebaseResources(table.replace(`"${value}"`, '"other"'), expected)).toThrow(name);
    }
  });

  test("Firebase Storage is optional for messaging", () => {
    const noBucket = { project_info: { ...project, storage_bucket: undefined }, client: [client] };
    const resources = firebaseResources(fixture("no-bucket.json", noBucket));
    expect(resources).not.toHaveProperty("google_storage_bucket");
    verifyFirebaseResources(table.replace("google_storage_bucket", "other"), resources);
  });

  test("both EAS archives go through the checked release tasks", () => {
    expect(build.apk.android.gradleCommand).toBe(":app:assembleReleaseWithFirebase");
    expect(build.production.android.gradleCommand).toBe(":app:bundleReleaseWithFirebase");
    expect(build.apk.android.applicationArchivePath).toEndWith("/apk/release/app-release.apk");
    expect(build.production.android.applicationArchivePath).toEndWith("/bundle/release/app-release.aab");
  });

  test.if(existsSync(join(app, "../../.github")))("Play checks the client and uploads only the verified AAB", () => {
    const workflow = readFileSync(join(app, "../../.github/workflows/android.yml"), "utf8");
    expect(workflow).toContain("run: node apps/mobile/scripts/android-firebase.js");
    expect(workflow).toContain(`task=${build.production.android.gradleCommand}`);
    expect(workflow).toContain(`releaseFiles: apps/mobile/${build.production.android.applicationArchivePath}`);
  });
});
