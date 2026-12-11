/**
 * Where the phone apps are listed for everyone: the iPhone app on the App Store (public since 6 December 2026). Null
 * while a store doesn't list it: a link to an app still in testing opens "not found" for whoever taps it.
 */
export const PHONE_STORES: { appStore: string | null; googlePlay: string | null } = {
  appStore: "https://apps.apple.com/us/app/talos/id6834280635",
  googlePlay: null,
};
