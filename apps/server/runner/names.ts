/**
 * The runner's names. A Linux computer the installer sets up now gets TALOS's (`install-script.ts`, `NAMES`): its
 * file is `talos-runner.mjs`, its home `~/.talos-runner`, its command and service `talos-runner`. Every other
 * runner keeps the names it was installed under (system mode, a Mac, Windows, the desktop app and every computer
 * already connected), since its service, home and launcher have them and an update replaces only its file. The
 * runner knows which by the name of the file it runs from, which an update keeps.
 */
import path from "node:path";

export const TALOS_BUNDLE = "talos-runner.mjs";

/** Whether this runner runs under TALOS's names: its file is `TALOS_BUNDLE`. */
export const talosNames = (argv1: string | undefined = process.argv[1]) => path.basename(argv1 ?? "") === TALOS_BUNDLE;

const TALOS = talosNames();

/** The command, the service's unit and the logs' name. */
export const RUNNER_COMMAND = TALOS ? "talos-runner" : "agentes-runner";
/** The home's folder in a user's home directory, also where its per-user tools and locks live. */
export const RUNNER_DIR = TALOS ? ".talos-runner" : ".agentes-runner";
/** The file the server serves it as, and that an update writes over. */
export const RUNNER_BUNDLE = TALOS ? TALOS_BUNDLE : "agentes-runner.mjs";
