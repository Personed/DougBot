import { expect, test } from "bun:test";
import { passwordLinkCommand, passwordLinkCommands } from "../src/lib/text";

test("the command that makes a new-password link on the server, safe to paste for any address", () => {
  expect(passwordLinkCommand(" ana@example.com ")).toBe("docker compose run --rm talos password-link ana@example.com");
  expect(passwordLinkCommand("o'neil@example.com")).toBe(
    "docker compose run --rm talos password-link 'o'\\''neil@example.com'",
  );
  expect(passwordLinkCommand("a;rm@x.com")).toBe("docker compose run --rm talos password-link 'a;rm@x.com'");
  expect(passwordLinkCommand("")).toBe("docker compose run --rm talos password-link <email>");
});

test("under the service the server says it runs as; under both names it has had where it doesn't say", () => {
  expect(passwordLinkCommands("ana@example.com", "agentes")).toEqual([
    "docker compose run --rm agentes password-link ana@example.com",
  ]);
  expect(passwordLinkCommands("ana@example.com", "talos")).toEqual([
    "docker compose run --rm talos password-link ana@example.com",
  ]);
  for (const unknown of [null, undefined])
    expect(passwordLinkCommands("ana@example.com", unknown)).toEqual([
      "docker compose run --rm talos password-link ana@example.com",
      "docker compose run --rm agentes password-link ana@example.com",
    ]);
});
