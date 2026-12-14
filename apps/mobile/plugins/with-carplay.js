/**
 * Expo config plugin: the app in CarPlay (docs/adr/doug-0130-carplay-voice.md). Off unless `TALOS_CARPLAY=1` when the
 * config is read (app.config.ts leaves the plugin out, so a build without it is the build of before: no entitlement,
 * no scene, no Swift). On, Apple must have given the team the entitlement, or a device build can't be signed.
 * The Swift goes in the app's own target: a pod would be there in every build.
 */
const fs = require("node:fs");
const path = require("node:path");
const {
  IOSConfig,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

const ENTITLEMENT = "com.apple.developer.carplay-voice-based-conversation";
const ROLE = "CPTemplateApplicationSceneSessionRoleApplication";
const SOURCES = ["plugins/carplay/DougCarScene.swift", "plugins/carplay/DougCar.m"];
/** The Doug's frames on the voice screen (scripts/carplay-faces.ts). */
const FACES = "plugins/carplay/doug";
/** The one line the native side says by itself, by language. */
const WORDS = "plugins/carplay/words.json";

/** The Info.plist with the car's scene beside the phone's, which stays as it was. */
function withCarScene(plist) {
  const manifest = plist.UIApplicationSceneManifest ?? {};
  const scenes = manifest.UISceneConfigurations ?? {};
  return {
    ...plist,
    UIApplicationSceneManifest: {
      ...manifest,
      UISceneConfigurations: {
        ...scenes,
        [ROLE]: [
          {
            UISceneClassName: "CPTemplateApplicationScene",
            UISceneConfigurationName: "TALOS CarPlay",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).DougCarSceneDelegate",
          },
        ],
      },
    },
  };
}

function withCarPlay(config) {
  config = withEntitlementsPlist(config, (c) => {
    c.modResults[ENTITLEMENT] = true;
    return c;
  });
  config = withInfoPlist(config, (c) => {
    c.modResults = withCarScene(c.modResults);
    return c;
  });
  config = withDangerousMod(config, [
    "ios",
    async (c) => {
      const { projectRoot, platformProjectRoot, projectName } = c.modRequest;
      for (const file of [...SOURCES, ...faces(projectRoot)])
        fs.copyFileSync(path.join(projectRoot, file), path.join(platformProjectRoot, projectName, path.basename(file)));
      return c;
    },
  ]);
  return withXcodeProject(config, async (c) => {
    const project = c.modResults;
    const { projectName, projectRoot, platformProjectRoot } = c.modRequest;
    for (const file of SOURCES)
      IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: `${projectName}/${path.basename(file)}`,
        groupName: projectName,
        project,
        verbose: false,
      });
    for (const file of faces(projectRoot))
      IOSConfig.XcodeUtils.addResourceFileToGroup({
        filepath: `${projectName}/${path.basename(file)}`,
        groupName: projectName,
        project,
        isBuildFile: true,
        verbose: false,
      });
    const words = JSON.parse(fs.readFileSync(path.join(projectRoot, WORDS), "utf8"));
    await IOSConfig.Locales.writeStringsFile({
      localesMap: words,
      supportingDirectory: path.join(platformProjectRoot, projectName, "Supporting"),
      fileName: "DougCar.strings",
      projectName,
      project,
    });
    for (const language of Object.keys(words)) project.addKnownRegion(language);
    return c;
  });
}

/** The frames' files, as paths from the app's folder. */
function faces(projectRoot) {
  return fs
    .readdirSync(path.join(projectRoot, FACES))
    .filter((f) => f.endsWith(".png"))
    .sort()
    .map((f) => `${FACES}/${f}`);
}

module.exports = withCarPlay;
Object.assign(module.exports, { withCarScene, faces, ENTITLEMENT, ROLE, SOURCES, WORDS, FACES });
