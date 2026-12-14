const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const APP = resolve(__dirname, "..");
const PACKAGE = "app.talos";

function firebaseResources(file, packageName = PACKAGE) {
  if (!file || file === "PLACEHOLDER") {
    throw new Error("Set GOOGLE_SERVICES_JSON to the Firebase Android client file (google-services.json).");
  }
  let config;
  try {
    config = JSON.parse(readFileSync(resolve(APP, file), "utf8"));
  } catch {
    throw new Error("GOOGLE_SERVICES_JSON must point to a readable, valid JSON file.");
  }
  const client = Array.isArray(config?.client)
    ? config.client.find((entry) => entry?.client_info?.android_client_info?.package_name === packageName)
    : undefined;
  if (!client) throw new Error(`google-services.json has no Android client for ${packageName}.`);

  const project = config.project_info;
  const sender = project?.project_number;
  const appId = client.client_info.mobilesdk_app_id;
  const apiKey = Array.isArray(client.api_key)
    ? client.api_key.find((entry) => entry?.current_key != null)?.current_key
    : null;
  if (
    typeof sender !== "string" ||
    !/^\d+$/.test(sender) ||
    typeof project.project_id !== "string" ||
    !/^\S+$/.test(project.project_id) ||
    project.project_id === "PLACEHOLDER"
  ) {
    throw new Error("Invalid Firebase project_number or project_id in google-services.json.");
  }
  if (typeof appId !== "string" || !/^1:\d+:android:[\da-f]+$/i.test(appId) || appId.split(":")[1] !== sender) {
    throw new Error(`Invalid Firebase mobilesdk_app_id for ${packageName}.`);
  }
  if (typeof apiKey !== "string" || !/^A[\w-]{38}$/.test(apiKey)) {
    throw new Error(`Invalid Firebase API key for ${packageName}.`);
  }
  return {
    google_app_id: appId,
    gcm_defaultSenderId: sender,
    google_api_key: apiKey,
    project_id: project.project_id,
    ...(project.storage_bucket ? { google_storage_bucket: project.storage_bucket } : {}),
  };
}

function androidFirebase(packageName, env = process.env) {
  if (env.EAS_BUILD_PLATFORM === "ios") return {};
  const file = env.GOOGLE_SERVICES_JSON;
  const required = env.EAS_BUILD_PLATFORM === "android" && ["apk", "production"].includes(env.EAS_BUILD_PROFILE);
  if (required && packageName !== PACKAGE) throw new Error(`Official Android releases must use ${PACKAGE}.`);
  if (!required && !file) return {};
  try {
    firebaseResources(file, packageName);
  } catch (error) {
    if (required) throw error;
    console.warn(`${error.message} Building without Android push.`);
    return {};
  }
  return { googleServicesFile: file };
}

function dumpResources(artifact, aapt2) {
  const result = spawnSync(aapt2, ["dump", "resources", artifact], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("aapt2 could not read the Android release resources.");
  return result.stdout;
}

function artifactResources(artifact, aapt2) {
  if (artifact.endsWith(".apk")) return dumpResources(artifact, aapt2);
  if (!artifact.endsWith(".aab")) throw new Error("Expected a release APK or AAB.");
  const cwd = mkdtempSync(join(tmpdir(), "firebase-resources-"));
  try {
    const jar = (...args) => execFileSync("jar", args, { cwd, stdio: "ignore" });
    jar("xf", resolve(artifact), "base/resources.pb", "base/manifest/AndroidManifest.xml");
    jar("cMf", "base.apk", "-C", "base", "resources.pb", "-C", "base/manifest", "AndroidManifest.xml");
    return dumpResources(join(cwd, "base.apk"), aapt2);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

function verifyFirebaseResources(dump, expected) {
  const table = dump.split(/^Package name=/m).find((part) => part.startsWith(`${PACKAGE} id=`));
  if (!table) throw new Error(`Missing resource table for ${PACKAGE}.`);
  const strings = new Map();
  for (const match of table.matchAll(/^ +resource 0x[\da-f]+ string\/(\w+).*\r?\n +\(\) "([^"\r\n]*)"/gim)) {
    strings.set(match[1], match[2]);
  }
  for (const [name, value] of Object.entries(expected)) {
    if (strings.get(name) !== value) throw new Error(`Missing or incorrect Firebase resource: string/${name}.`);
  }
}

module.exports = { androidFirebase, firebaseResources, verifyFirebaseResources };

if (require.main === module) {
  const expected = firebaseResources(process.env.GOOGLE_SERVICES_JSON);
  const [, , artifact, aapt2 = "aapt2"] = process.argv;
  if (artifact) {
    verifyFirebaseResources(artifactResources(artifact, aapt2), expected);
    console.log(`Verified Firebase resources in the ${PACKAGE} release.`);
  }
}
