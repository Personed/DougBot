/**
 * The program's first lines. Before anything of the app loads: its name and where it keeps its data (the folder it has
 * always used, so a server list, a window's place and a setup in progress carry over); every page sandboxed
 * (`app.enableSandbox()`, which only works before the app is ready); the scheme of the app's own pages made privileged
 * (also only before it is ready); how the window draws (Linux's Compatibility mode, read once, before Chromium starts);
 * and only one copy of it runs. Then the app proper (`index.ts`) is loaded, so none of it runs in a second copy that is
 * about to quit.
 *
 * Nothing here awaits the app being ready: `await app.whenReady()` at the top level of an ES module never returns (the
 * module's load must finish for the app to become ready); the entry uses `app.whenReady().then(…)`.
 */
import { app, crashReporter, protocol } from "electron";
import { choose } from "./graphics";
import { APP_ID, appDataDir } from "./paths";
import { privilegedScheme } from "./protocol";

app.setName("TALOS");
app.setPath("userData", appDataDir());
crashReporter.start({ submitURL: "", uploadToServer: false, compress: false });
// Windows groups the taskbar button and shows toasts under this name: the identifier of the package (`appId`).
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme: privilegedScheme.scheme, privileges: { ...privilegedScheme.privileges } },
]);
// Before any thread starts: Chromium reads how to draw once.
app.commandLine.appendSwitch("disable-features", "FedCm");
choose();

if (!app.requestSingleInstanceLock()) {
  // A second launch hands its arguments (a link, a flag) to the running app (`second-instance`) and goes.
  app.exit(0);
} else {
  await import("./index");
}
