# doug-0076: Measuring a connected Mac and recommending a level

Status: accepted, 2026-11-27. This instance's own.

## Context

When someone asks for heavy work on a Mac (exporting a Reel, transcribing, running a local model), neither the person
nor the agent knows what the machine handles: how long it takes, how many heavy jobs fit at once, whether a local
model fits in the free memory. People found out from the error, with the machine frozen or idle.

A measuring kit already existed outside TALOS, as a coding-agent skill: Python scripts (standard library only) that
measure the processor, GPU, memory, disk, video export, network and the local AI models installed, then recommend one
of four levels per kind of work, with each task's estimated time, its range and where the number comes from. On a real
job it predicted a 44.7 s Reel's export at 6.6 s (6.2 to 7.0) and it took 6.35 s. As a skill it was tied to one
machine and one tool: each person installed it, its result sat in a local file no TALOS agent read, the measurement
aged and nobody measured again.

## Decision

**The runner measures, with the same scripts.** They live in `apps/server/runner/calibrate/` as they were tested
(`scripts/`, `dados/`, `modelo/`, the method and its sources in `docs/`), left out of the formatter so they stay byte
for byte. The runner embeds them as text (`calibrate.ts`), writes them once per version under its home and runs
`python3 -I scripts/calibrar.py analisar --area <area> --modo <length> --quieto` as the person it runs as, with the
measurements kept in `<home>/calibrate/data` (the scripts read the last one again to compare power modes). A request
names an area and a length from fixed lists (`CALIBRATION_AREAS`, `CALIBRATION_MODES`), never a command. macOS's
`/usr/bin/python3` is used only when Apple's command line tools are there (`xcode-select -p`): calling the stub opens
the system's install window, so without them the measurement ends `tools_missing` and the card says the one command to
run. Root in system mode answers `unsupported`.

**protocol 72, `machine.calibrate`** (`start`, `status`, `cancel`, `apply`), the pattern of `cli.install`: one
measurement at a time that outlives its request; `start` carries the server's id for it (`calibrationId`, since the
frame's own `id` is the request's), and every answer names it, so the server never takes one measurement's end for
another's. The recommendation comes back as the scripts wrote it, under 768 KB (the published sources' list goes first).

**The server keeps each measurement** in `machine_calibrations` (made by `EXTRA_COLUMNS`, kept on a workspace reset as
a fact about the computer) and follows it with the `machine.calibration` job every 10 s, for at most 25 minutes. The
latest row that ended well is the computer's profile. Everything read from it is checked and cut
(`calibrationView` in `packages/engine/src/machine-calibration.ts`): it comes from the person's computer.

**A level is applied to the runner, never to the Mac's settings.** "Aplicar" sets the runner's own two limits, heavy
jobs at once (`maxConcurrentTasks`, the level's `trabalhos_paralelos`) and agents at once (`brainMaxProcesses`, its
`agentes_claude`), within the bounds the app's Preferences take (1 to 20, 1 to 10), through the runner's `configSet`.
The limits from before the first level are kept and carried to every later measurement until "Desfazer" puts them back.
What a level asks of the system (power mode with `sudo pmset`, the GPU memory limit), of other programs (Ollama's
variables) or an install stays a suggestion, as the scripts already wrote it: nothing here runs `sudo`, closes a
program or installs anything.

**Who does what.** Measuring, choosing the kind of work, applying and undoing are the person's who connected the Mac,
like its programs and switches (`machine.not_owner` for anyone else, the workspace's own computer refused); anyone in
the workspace reads the result. Only a Mac on protocol 72 is offered it (`machine.calibrate_mac_only`,
`machine.calibrate_outdated`).

**The agents read it.** An agent whose computer was measured gets "# What <computer> handles" in its context
(`calibrationText`): the level in use (or the recommended one), heavy jobs and agents at once, the local model that
fits, and each task's estimated time with its range and origin inside an external block (the words come from the
computer). Before a long job it tells the person the expected time and says when the job differs from what the
estimate holds for (a transcription's is for continuous audio, not dozens of short clips).

**A measurement that aged says so.** Older than a week, or taken on battery, the card and the agents' line say to
measure again before trusting the times or applying a level.

**The card** (`apps/web/src/components/computer/CalibrationCard.tsx`, on a Mac's page under its access cards): the
kind of work and the length, Medir and Parar; then the machine and the date, the four levels with the recommended one
marked and its reasons, the level's limits and model, each task's time, range and origin, Aplicar, Desfazer, Medir de
novo, and the measured parts and findings behind "Ver detalhes". The scripts' own sentences (reasons, findings, task
names) are in Portuguese, as they write them.

## Not yet

- Comparing before and after a change, which the scripts already do (`calibrar.py comparar`).
- Keeping each long job's predicted and actual time, and warning and correcting the estimate when the actual one falls
  outside the range.
- The offer when a Mac is connected, a notice when the power source changed since the measurement, the phone's card,
  and other systems (the scripts measure macOS only, tested on one MacBook Pro M5 Pro with 24 GB).
