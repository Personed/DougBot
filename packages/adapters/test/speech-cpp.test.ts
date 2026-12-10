import { expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSpeechEngine, createWhisperCppEngine, silentWav } from "../src/speech";

test("whisper.cpp runs one subprocess on a WAV recording and reads its text file", async () => {
  const calls: { command: string; args: string[] }[] = [];
  const engine = createWhisperCppEngine(
    { binaryPath: "/bin/whisper-cli", modelPath: "/app/data/ggml-tiny.bin", threads: 1 },
    {
      run: async ({ command, args }) => {
        calls.push({ command, args });
        return { code: 0, stdout: " olá do stdout ", stderr: "" };
      },
    },
  );
  expect(engine).not.toBeNull();
  const out = await engine?.file({ audio: silentWav(), contentType: "audio/wav", language: "pt", terms: ["DougBot"] });
  expect(out?.text).toBe("olá do stdout");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.command).toBe("/bin/whisper-cli");
  expect(calls[0]?.args).toContain("/app/data/ggml-tiny.bin");
  expect(calls[0]?.args.slice(calls[0].args.indexOf("-l") + 1, calls[0].args.indexOf("-l") + 2)).toEqual(["auto"]);
  expect(calls[0]?.args).toContain("--prompt");
  expect(calls[0]?.args).toContain("DougBot");
});

test("whisper.cpp's real subprocess wiring reads the transcript file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "whispercpp-test-"));
  try {
    const binary = join(dir, "whisper-cli");
    await writeFile(
      binary,
      `#!/bin/sh
out=
while [ $# -gt 0 ]; do
  if [ "$1" = -of ]; then shift; out=$1; fi
  shift
done
printf ' texto real\n' >"$out.txt"
`,
    );
    await chmod(binary, 0o755);
    const engine = createWhisperCppEngine({ binaryPath: binary, modelPath: join(dir, "ggml-tiny.bin") });
    const out = await engine?.file({ audio: silentWav(), contentType: "audio/wav", language: null, terms: [] });
    expect(out?.text).toBe("texto real");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("whisper.cpp converts a WAV that is not mono 16 kHz PCM", async () => {
  const commands: string[] = [];
  const audio = silentWav();
  new DataView(audio.buffer).setUint32(24, 44_100, true);
  const engine = createWhisperCppEngine(
    { binaryPath: "whisper-cli", modelPath: "ggml-base.bin" },
    {
      run: async ({ command }) => {
        commands.push(command);
        return { code: 0, stdout: "convertido", stderr: "" };
      },
    },
  );
  await engine?.file({ audio, contentType: "audio/wav", language: null, terms: [] });
  expect(commands).toEqual(["ffmpeg", "whisper-cli"]);
});

test("whisper.cpp never uses one file as ffmpeg's input and output", async () => {
  const ffmpegArgs: string[][] = [];
  const audio = silentWav();
  new DataView(audio.buffer).setUint32(24, 44_100, true);
  const engine = createWhisperCppEngine(
    { binaryPath: "whisper-cli", modelPath: "ggml-base.bin" },
    {
      run: async ({ command, args }) => {
        if (command === "ffmpeg") ffmpegArgs.push(args);
        return { code: 0, stdout: "convertido", stderr: "" };
      },
    },
  );
  await engine?.file({ audio, contentType: "audio/wav", language: null, terms: [] });
  const input = ffmpegArgs[0]?.[ffmpegArgs[0].indexOf("-i") + 1];
  const output = ffmpegArgs[0]?.at(-1);
  expect(input).toEndWith("input.wav");
  expect(output).toEndWith("voice.wav");
  expect(input).not.toBe(output);
});

test("whisper.cpp reads FLAC as FLAC instead of MP4", async () => {
  const ffmpegArgs: string[][] = [];
  const engine = createWhisperCppEngine(
    { binaryPath: "whisper-cli", modelPath: "ggml-base.bin" },
    {
      run: async ({ command, args }) => {
        if (command === "ffmpeg") ffmpegArgs.push(args);
        return { code: 0, stdout: "convertido", stderr: "" };
      },
    },
  );
  await engine?.file({ audio: new Uint8Array([1, 2]), contentType: "audio/flac", language: null, terms: [] });
  expect(ffmpegArgs[0]?.slice(ffmpegArgs[0].indexOf("-f") + 1, ffmpegArgs[0].indexOf("-f") + 2)).toEqual(["flac"]);
});

test("whisper.cpp converts other audio through ffmpeg first, with only the declared local format", async () => {
  const commands: string[] = [];
  const ffmpegArgs: string[][] = [];
  const engine = createWhisperCppEngine(
    { binaryPath: "whisper-cli", modelPath: "ggml-base.bin" },
    {
      run: async ({ command, args }) => {
        commands.push(command);
        if (command === "ffmpeg") ffmpegArgs.push(args);
        return command === "ffmpeg"
          ? { code: 1, stdout: "", stderr: "bad audio" }
          : { code: 0, stdout: "", stderr: "" };
      },
    },
  );
  await expect(
    engine?.file({ audio: new Uint8Array([1, 2]), contentType: "audio/ogg", language: null, terms: [] }),
  ).rejects.toThrow(/ffmpeg could not prepare/);
  expect(commands).toEqual(["ffmpeg"]);
  expect(ffmpegArgs[0]).toContain("-protocol_whitelist");
  expect(ffmpegArgs[0]).toContain("file");
  expect(ffmpegArgs[0]?.slice(ffmpegArgs[0].indexOf("-f") + 1, ffmpegArgs[0].indexOf("-f") + 2)).toEqual(["ogg"]);
});

test("whisper.cpp is absent unless binary and model are configured", () => {
  expect(createWhisperCppEngine({})).toBeNull();
  expect(createWhisperCppEngine({ binaryPath: "whisper-cli" })).toBeNull();
  expect(createWhisperCppEngine({ modelPath: "ggml-tiny.bin" })).toBeNull();
  expect(createSpeechEngine("whispercpp", { apiKey: "not-a-provider-key" })).toBeNull();
});
