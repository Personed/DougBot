import { describe, expect, test } from "bun:test";
import { lookUpStep } from "../src/features/auth/human-check";
import { addsCredits, saysWhereToPay, signUpInApp, storeOf, webPathOpens } from "../src/lib/store-rules";

describe("what the iPhone app leaves out for the App Store", () => {
  test("where the plan is paid is said only off iOS, and only to who may pay", () => {
    expect(saysWhereToPay(true, "android")).toBe(true);
    expect(saysWhereToPay(false, "android")).toBe(false);
    expect(saysWhereToPay(true, "ios")).toBe(false);
  });

  test("accounts are not made in the apps on TALOS's own servers, and are anywhere else", () => {
    for (const os of ["ios", "android"]) {
      expect(signUpInApp(os, true)).toBe(false);
      expect(signUpInApp(os, false)).toBe(true);
      expect(signUpInApp(os, undefined)).toBe(true);
    }
    // An early-access link was sent to its person: it opens the sign-up there, off iOS.
    expect(signUpInApp("android", true, true)).toBe(true);
    expect(signUpInApp("ios", true, true)).toBe(false);
  });

  test("a new e-mail reads as sign-up closed where the phone makes no account", () => {
    const fresh = { account: false, password: false, providers: [], canSignUp: true } as never;
    expect(lookUpStep(fresh, false)).toBe("name");
    expect(lookUpStep(fresh, false, false)).toBe("closed");
    // An account that exists signs in as always.
    const known = { account: true, password: true, providers: [], canSignUp: false } as never;
    expect(lookUpStep(known, false, false)).toBe("password");
  });

  test("credits are added on the website, never in the iPhone app, which shows the balance alone", () => {
    expect(addsCredits("ios")).toBe(false);
    expect(addsCredits("android")).toBe(true);
    expect(addsCredits("web")).toBe(true);
  });

  test("only the plan's page stays closed on iOS", () => {
    expect(webPathOpens("/org/o1/settings/billing", "ios")).toBe(false);
    expect(webPathOpens("/org/o1/settings/billing?paid=1", "ios")).toBe(false);
    expect(webPathOpens("/org/o1/settings/billing", "android")).toBe(true);
    expect(webPathOpens("/org/o1/settings/roles", "ios")).toBe(true);
  });

  test("the Google Play build sells nothing either; the APK handed out by hand and the web keep it", () => {
    expect(storeOf("android", true)).toBe("play");
    expect(storeOf("android", false)).toBe("android");
    // Only Android has a Play build: the flag means nothing elsewhere.
    expect(storeOf("ios", true)).toBe("ios");
    expect(addsCredits("play")).toBe(false);
    expect(saysWhereToPay(true, "play")).toBe(false);
    expect(webPathOpens("/org/o1/settings/billing", "play")).toBe(false);
    expect(webPathOpens("/org/o1/settings/roles", "play")).toBe(true);
    expect(addsCredits(storeOf("android", false))).toBe(true);
  });
});
