/**
 * What the store builds leave out (the App Store's guideline 3.1.3(f), Google Play's payments policy): a free app
 * beside a service paid for on the web has no purchase inside, and no call to one outside. So in a store build nobody
 * reads where the plan is paid and a tap never opens the plan's page. The same for Doug Wallet's credits: a store
 * build shows the balance alone, with no way to add credits and no call to one. Pure: where the app came from comes
 * in as `os`, the platform or `"play"` for the Android build sent to Google Play (`storeOf`); the Android APK handed
 * out by hand keeps them.
 */

/** Where this build is sold: `"play"` for the Android build made for Google Play, else the platform itself. */
export const storeOf = (os: string, playBuild: boolean) => (os === "android" && playBuild ? "play" : os);

/** A store build: the iPhone app and the Google Play build, which sell nothing and point at no payment. */
const inStore = (os: string) => os === "ios" || os === "play";

/** Whether the words say where the plan is paid, to someone who may pay it: never in a store build. */
export const saysWhereToPay = (mayPay: boolean, os: string) => mayPay && !inStore(os);

/**
 * Whether an e-mail with no account may make one here. Not on TALOS's own servers (`cloud`, as the server says):
 * TALOS is launched self-hosted, so the apps only sign in there (docs/adr/doug-0060-animations.md, addendum
 * 2026-12-05). An invitation still makes its account, on screens of its own, and so does an early-access link
 * (`byLink`) off iOS. Any other server decides for itself.
 */
export const signUpInApp = (os: string, cloud: boolean | undefined, byLink = false) =>
  cloud !== true || (byLink && os !== "ios");

/**
 * Whether credits are added from here: Doug Wallet's "Adicionar créditos" and its packs, Mídia's top-up and every "buy
 * credits" button. Never in a store build, which shows the balance alone (the owner's rule for the iPhone, 2026-12-05,
 * and for Google Play, 2026-12-07); the website adds them, the phone's browser included. What the credits already there
 * pay for is used on every phone alike.
 */
export const addsCredits = (os: string) => !inStore(os);

/** The plan's page on the website (`/org/<id>/settings/billing`), the one page a tap never opens in a store build. */
export const webPathOpens = (path: string, os: string) => !(inStore(os) && /\/settings\/billing(?:[/?#]|$)/.test(path));
