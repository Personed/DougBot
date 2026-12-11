import { describe, expect, test } from "bun:test";
import { googleThroughRelay, providersOf, socialProvidersOn } from "../src/ui/auth/providers-on";

describe("the providers a phone signs in with", () => {
  const on = { google: true, github: true, apple: false };

  test("Android offers what the server has configured, Apple first", () => {
    expect(socialProvidersOn(on, "android")).toEqual(["google", "github"]);
    expect(socialProvidersOn({ ...on, apple: true }, "android")).toEqual(["apple", "google", "github"]);
  });

  test("only the ones an account is linked to, when asked", () => {
    expect(socialProvidersOn(on, "android", ["github"])).toEqual(["github"]);
    expect(socialProvidersOn(on, "android", ["apple"])).toEqual([]);
  });

  test("iOS offers what the server has configured too: a Google account signs in on the iPhone", () => {
    expect(socialProvidersOn(on, "ios")).toEqual(["google", "github"]);
    expect(socialProvidersOn({ google: true, github: true, apple: true }, "ios", ["google"])).toEqual(["google"]);
  });

  test("none before the server's answer", () => {
    expect(socialProvidersOn(undefined, "android")).toEqual([]);
  });
});

describe("Google through TALOS's relay (doug-0061, addendum 2026-12-07)", () => {
  test("a server with no Google client of its own offers Google through the relay", () => {
    const config = { socialProviders: { google: false, github: false }, googleRelay: true };
    expect(googleThroughRelay(config)).toBe(true);
    expect(socialProvidersOn(providersOf(config), "ios")).toEqual(["google"]);
  });

  test("its own Google client goes first, and with the relay off there is no Google", () => {
    const own = { socialProviders: { google: true, github: false }, googleRelay: false };
    expect(googleThroughRelay(own)).toBe(false);
    expect(socialProvidersOn(providersOf(own), "android")).toEqual(["google"]);
    const off = { socialProviders: { google: false, github: false }, googleRelay: false };
    expect(socialProvidersOn(providersOf(off), "android")).toEqual([]);
    expect(providersOf(undefined)).toBeUndefined();
  });
});
