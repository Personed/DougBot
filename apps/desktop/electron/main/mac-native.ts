/**
 * The few macOS calls Electron has no API for, through `koffi` (loaded on first use, and never off a Mac): reading the
 * camera notch geometry (`NSScreen`, read-only), a light tap of the trackpad, the permissions the agents need
 * (CoreGraphics' Screen Recording, Accessibility), the system's version, and the short Bonjour browse that raises the
 * Local Network prompt. Window placement, stacking, and Window-menu exclusion use Electron's own `BrowserWindow` APIs
 * directly; non-activating panel guards (`_setPreventsActivation:`, `AXFloatingWindow`, `setCanHide:`) mirror the lab's
 * panel helper with strict `respondsToSelector:` checks. Anywhere else every function answers what a system with
 * nothing to ask answers (yes, nothing, null). A call that fails is logged to stderr and answers the same, so a missing
 * symbol never takes the app down.
 *
 * ARM64 and x64 differ for one thing here: an Objective-C method that returns a struct larger than 16 bytes
 * (`NSEdgeInsets`, `CGRect`: four doubles each) is `objc_msgSend` on arm64, where it comes back in registers, and
 * `objc_msgSend_stret` on x64, where it comes back through a pointer. koffi follows each platform's own ABI for the
 * prototype it is given, so the one thing chosen by hand is which symbol.
 */
import { createRequire } from "node:module";
import { isMac } from "./paths";
import { sleep } from "./process";

type Koffi = typeof import("koffi");

const requireModule = createRequire(import.meta.url);

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The first screen with a camera housing, and the notch in it, in points. */
export interface Notch {
  /** The whole screen, in AppKit's coordinates (origin at the bottom left of the main screen). */
  screen: Rect;
  /** The screen's top edge in Electron's DIP coordinates (origin at the top left of the primary screen). */
  top: number;
  width: number;
  height: number;
}

const log = (what: string, error: unknown) => {
  process.stderr.write(`TALOS: ${what}: ${error instanceof Error ? error.message : String(error)}\n`);
};

interface Runtime {
  koffi: Koffi;
  pointerOf(handle: Buffer): unknown;
  sel(name: string): unknown;
  cls(name: string): unknown;
  /** `(receiver, selector) → pointer` */
  ptr(receiver: unknown, selector: unknown): unknown;
  ptrOfIndex(receiver: unknown, selector: unknown, index: number): unknown;
  count(receiver: unknown, selector: unknown): number;
  bool(receiver: unknown, selector: unknown): boolean;
  setBool(receiver: unknown, selector: unknown, value: boolean): void;
  cString(cls: unknown, selector: unknown, value: string): unknown;
  setPtr(receiver: unknown, selector: unknown, value: unknown): void;
  respondsTo(receiver: unknown, selector: unknown): boolean;
  longLong(receiver: unknown, selector: unknown): number;
  edgeInsets(receiver: unknown, selector: unknown): { top: number; left: number; bottom: number; right: number };
  rect(receiver: unknown, selector: unknown): Rect;
  haptic(performer: unknown, selector: unknown): void;
}

interface StructTypes {
  CGRect: unknown;
  NSEdgeInsets: unknown;
}

let cachedTypes: StructTypes | null = null;
let runtime: Runtime | null = null;
let cachedCgPreflight: (() => boolean) | null = null;
let cachedCgRequest: (() => boolean) | null = null;
let cachedAxTrusted: (() => boolean) | null = null;

function structTypes(koffi: Koffi): StructTypes {
  if (cachedTypes) return cachedTypes;
  const CGPoint = koffi.struct("CGPoint", { x: "double", y: "double" });
  const CGSize = koffi.struct("CGSize", { width: "double", height: "double" });
  const CGRect = koffi.struct("CGRect", { origin: CGPoint, size: CGSize });
  const NSEdgeInsets = koffi.struct("NSEdgeInsets", {
    top: "double",
    left: "double",
    bottom: "double",
    right: "double",
  });
  cachedTypes = { CGRect, NSEdgeInsets };
  return cachedTypes;
}

function objc(): Runtime {
  if (runtime) return runtime;
  const koffi = requireModule("koffi") as Koffi;
  const lib = koffi.load("/usr/lib/libobjc.A.dylib");
  const { CGRect, NSEdgeInsets } = structTypes(koffi);
  // Structs of four doubles come back through a pointer on x64 (`_stret`), in registers on arm64.
  const structSend = process.arch === "x64" ? "objc_msgSend_stret" : "objc_msgSend";
  const send = (ret: string, args: unknown[]) => lib.func("objc_msgSend", ret as string, args as string[]);
  const sendP = send("void *", ["void *", "void *"]);
  const sendPIndex = send("void *", ["void *", "void *", "unsigned long"]);
  const sendCount = send("unsigned long", ["void *", "void *"]);
  const sendBool = send("bool", ["void *", "void *"]);
  const sendSetBool = send("void", ["void *", "void *", "bool"]);
  const sendCString = send("void *", ["void *", "void *", "const char *"]);
  const sendSetPtr = send("void", ["void *", "void *", "void *"]);
  const sendResponds = send("bool", ["void *", "void *", "void *"]);
  const sendLong = send("long", ["void *", "void *"]);
  const sendInsets = lib.func(structSend, NSEdgeInsets as string, ["void *", "void *"]);
  const sendRect = lib.func(structSend, CGRect as string, ["void *", "void *"]);
  const sendHaptic = send("void", ["void *", "void *", "long", "unsigned long"]);
  const selRegister = lib.func("void *sel_registerName(const char *name)");
  const getClass = lib.func("void *objc_getClass(const char *name)");
  const selectors = new Map<string, unknown>();
  const selector = (name: string) => {
    let known = selectors.get(name);
    if (!known) {
      known = selRegister(name);
      selectors.set(name, known);
    }
    return known;
  };
  const rectOf = (r: { origin: { x: number; y: number }; size: { width: number; height: number } }): Rect => ({
    x: r.origin.x,
    y: r.origin.y,
    width: r.size.width,
    height: r.size.height,
  });
  runtime = {
    koffi,
    pointerOf: (handle) => koffi.decode(handle, "void *"),
    sel: selector,
    cls: (name) => getClass(name),
    ptr: (receiver, sel) => sendP(receiver, sel),
    ptrOfIndex: (receiver, sel, index) => sendPIndex(receiver, sel, index),
    count: (receiver, sel) => Number(sendCount(receiver, sel)),
    bool: (receiver, sel) => Boolean(sendBool(receiver, sel)),
    setBool: (receiver, sel, value) => sendSetBool(receiver, sel, value),
    cString: (cls, sel, value) => sendCString(cls, sel, value),
    setPtr: (receiver, sel, value) => sendSetPtr(receiver, sel, value),
    respondsTo: (receiver, sel) => Boolean(sendResponds(receiver, selector("respondsToSelector:"), sel)),
    longLong: (receiver, sel) => Number(sendLong(receiver, sel)),
    edgeInsets: (receiver, sel) =>
      sendInsets(receiver, sel) as { top: number; left: number; bottom: number; right: number },
    rect: (receiver, sel) => rectOf(sendRect(receiver, sel) as Parameters<typeof rectOf>[0]),
    haptic: (performer, sel) => sendHaptic(performer, sel, 0, 1),
  };
  return runtime;
}

/**
 * Physical camera cutout dimensions for a notched MacBook display, clamping AppKit's menu-bar spacing
 * (`frame.width - auxLeft - auxRight`) and `safeAreaInsets.top` against the hardware 185×32 reference scaled
 * by display width (1512pt baseline on 14" MBP).
 */
export function physicalNotchSize(
  frameWidth: number,
  auxWidth: number,
  insetTop: number,
): { width: number; height: number } {
  const scale = frameWidth / 1512;
  const physicalWidth = Math.max(16, Math.round(185 * scale));
  const physicalHeight = Math.max(32, Math.round(32 * scale));
  const width =
    auxWidth > 60 && auxWidth < frameWidth / 2 ? Math.min(Math.round(auxWidth), physicalWidth) : physicalWidth;
  const height =
    Number.isFinite(insetTop) && insetTop > 0 ? Math.min(Math.round(insetTop), physicalHeight) : physicalHeight;
  return { width, height };
}

/**
 * The first screen with a camera housing: a top safe-area inset (macOS 12+). The notch's width is what's left between
 * the two menu bar areas beside it. Null on a Mac without one, or anywhere else.
 */
export function findNotch(): Notch | null {
  if (!isMac()) return null;
  try {
    const o = objc();
    const nsScreen = o.cls("NSScreen");
    if (!nsScreen) return null;
    const screens = o.ptr(nsScreen, o.sel("screens"));
    if (!screens) return null;
    const count = o.count(screens, o.sel("count"));
    if (!Number.isInteger(count) || count <= 0 || count > 64) return null;
    const primaryScreen = o.ptrOfIndex(screens, o.sel("objectAtIndex:"), 0);
    const primary =
      primaryScreen && o.respondsTo(primaryScreen, o.sel("frame")) ? o.rect(primaryScreen, o.sel("frame")) : null;
    for (let i = 0; i < count; i += 1) {
      const screen = o.ptrOfIndex(screens, o.sel("objectAtIndex:"), i);
      if (
        !screen ||
        !o.respondsTo(screen, o.sel("safeAreaInsets")) ||
        !o.respondsTo(screen, o.sel("frame")) ||
        !o.respondsTo(screen, o.sel("auxiliaryTopLeftArea")) ||
        !o.respondsTo(screen, o.sel("auxiliaryTopRightArea"))
      ) {
        continue;
      }
      const insets = o.edgeInsets(screen, o.sel("safeAreaInsets"));
      if (!Number.isFinite(insets.top) || insets.top <= 0) continue;
      const frame = o.rect(screen, o.sel("frame"));
      const left = o.rect(screen, o.sel("auxiliaryTopLeftArea"));
      const right = o.rect(screen, o.sel("auxiliaryTopRightArea"));
      if (!Number.isFinite(frame.width) || !Number.isFinite(frame.height)) continue;
      const top = primary && Number.isFinite(primary.height) ? primary.height - (frame.y + frame.height) : 0;
      const size = physicalNotchSize(frame.width, frame.width - left.width - right.width, insets.top);
      return {
        screen: frame,
        top,
        width: size.width,
        height: size.height,
      };
    }
  } catch (error) {
    log("reading the notch", error);
  }
  return null;
}

/** Prevents clicking on an NSPanel handle from activating TALOS (`_setPreventsActivation:`). */
export function preventPanelActivation(nativeHandle: Buffer): void {
  if (!isMac()) return;
  try {
    const o = objc();
    const nsWindow = o.ptr(o.pointerOf(nativeHandle), o.sel("window"));
    const sel = o.sel("_setPreventsActivation:");
    if (!nsWindow || !o.respondsTo(nsWindow, sel)) return;
    o.setBool(nsWindow, sel, true);
  } catch (error) {
    log("preventing panel activation", error);
  }
}

/** Marks the panel handle with `AXFloatingWindow` so Stage Manager and window switchers skip it. */
export function hidePanelFromWindowSwitchers(nativeHandle: Buffer): void {
  if (!isMac()) return;
  try {
    const o = objc();
    const nsWindow = o.ptr(o.pointerOf(nativeHandle), o.sel("window"));
    const sel = o.sel("setAccessibilitySubrole:");
    if (!nsWindow || !o.respondsTo(nsWindow, sel)) return;
    const subrole = o.cString(o.cls("NSString"), o.sel("stringWithUTF8String:"), "AXFloatingWindow");
    if (!subrole) return;
    o.setPtr(nsWindow, sel, subrole);
  } catch (error) {
    log("hiding panel from window switchers", error);
  }
}

/** Keeps the panel visible on screen even when the user hides TALOS (`Cmd+H`, `setCanHide:false`). */
export function keepPanelThroughAppHide(nativeHandle: Buffer): void {
  if (!isMac()) return;
  try {
    const o = objc();
    const nsWindow = o.ptr(o.pointerOf(nativeHandle), o.sel("window"));
    const sel = o.sel("setCanHide:");
    if (!nsWindow || !o.respondsTo(nsWindow, sel)) return;
    o.setBool(nsWindow, sel, false);
  } catch (error) {
    log("keeping panel through app hide", error);
  }
}

/** A light tap of the trackpad (NSHapticFeedbackPatternGeneric, now); nothing where there's no Force Touch trackpad. */
export function haptic(): void {
  if (!isMac()) return;
  try {
    const o = objc();
    const manager = o.cls("NSHapticFeedbackManager");
    if (!manager) return;
    const performer = o.ptr(manager, o.sel("defaultPerformer"));
    if (performer && o.respondsTo(performer, o.sel("performFeedbackPattern:performanceTime:"))) {
      o.haptic(performer, o.sel("performFeedbackPattern:performanceTime:"));
    }
  } catch (error) {
    log("the haptic tap", error);
  }
}

// ───────────────────────────── permissions ─────────────────────────────

/**
 * Whether the app may record the screen (`ask`: the system's prompt the first time, which lists the app under Screen
 * Recording; either way it changes only once the app opens again). True anywhere else.
 */
export function screenCaptureAllowed(ask: boolean): boolean {
  if (!isMac()) return true;
  try {
    let call = ask ? cachedCgRequest : cachedCgPreflight;
    if (!call) {
      const koffi = requireModule("koffi") as Koffi;
      const lib = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
      call = lib.func(
        ask ? "bool CGRequestScreenCaptureAccess()" : "bool CGPreflightScreenCaptureAccess()",
      ) as () => boolean;
      if (ask) cachedCgRequest = call;
      else cachedCgPreflight = call;
    }
    return Boolean(call());
  } catch (error) {
    log("the Screen Recording permission", error);
    return false;
  }
}

/** Whether macOS Accessibility is granted to this app (`AXIsProcessTrusted`: native desktop input and UI tree inspection). True anywhere else. */
export function accessibilityTrusted(): boolean {
  if (!isMac()) return true;
  try {
    if (!cachedAxTrusted) {
      const koffi = requireModule("koffi") as Koffi;
      const lib = koffi.load("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices");
      cachedAxTrusted = lib.func("bool AXIsProcessTrusted()") as () => boolean;
    }
    return Boolean(cachedAxTrusted());
  } catch (error) {
    log("the Accessibility permission", error);
    return false;
  }
}

/** macOS's version (`15.1`), which says whether Local Network is a permission there (15 and later). Null elsewhere. */
export function systemVersion(): string | null {
  if (!isMac()) return null;
  const getSystemVersion = (process as { getSystemVersion?: () => string }).getSystemVersion;
  if (typeof getSystemVersion === "function") {
    try {
      const version = getSystemVersion.call(process).trim();
      if (version) return version;
    } catch {
      // Fall back to sysctlbyname when not running inside Electron.
    }
  }
  try {
    const koffi = requireModule("koffi") as Koffi;
    const lib = koffi.load("/usr/lib/libSystem.B.dylib");
    const sysctl = lib.func(
      "int sysctlbyname(const char *name, _Out_ uint8_t *oldp, _Inout_ size_t *oldlenp, void *newp, size_t newlen)",
    );
    const buffer = Buffer.alloc(32);
    const length = [buffer.length];
    if (sysctl("kern.osproductversion", buffer, length, null, 0) !== 0) return null;
    const text = buffer
      .subarray(0, Number(length[0] ?? 0))
      .toString("utf8")
      .replace(/\0+$/, "");
    return text || null;
  } catch (error) {
    log("reading the system's version", error);
    return null;
  }
}

/**
 * Local Network (macOS 15 and later) has no call that reads it either. A Bonjour browse from the app raises its prompt
 * the first time, and the grant covers adb, the app's grandchild, pairing Android phones over Wi-Fi. The browse stays
 * open two seconds and is let go; nothing processes its results.
 */
export async function browseLocalNetwork(): Promise<void> {
  if (!isMac()) return;
  try {
    const koffi = requireModule("koffi") as Koffi;
    const lib = koffi.load("/usr/lib/libSystem.B.dylib");
    const reply = koffi.proto(
      "void TALOSBrowseReply(void *sd, uint32_t flags, uint32_t interfaceIndex, int32_t error, const char *name, const char *type, const char *domain, void *context)",
    );
    const browse = lib.func(
      "int DNSServiceBrowse(_Out_ void **sd, uint32_t flags, uint32_t interfaceIndex, const char *type, const char *domain, TALOSBrowseReply *reply, void *context)",
    );
    const deallocate = lib.func("void DNSServiceRefDeallocate(void *sd)");
    const ignore = koffi.register(() => {}, koffi.pointer(reply));
    const sd: unknown[] = [null];
    try {
      const error = browse(sd, 0, 0, "_adb-tls-connect._tcp", null, ignore, null) as number;
      if (error !== 0) throw new Error(`browse failed (${error})`);
      await sleep(2000);
    } finally {
      if (sd[0]) {
        try {
          deallocate(sd[0]);
        } catch {
          // Ignore deallocation errors on cleanup.
        }
      }
      koffi.unregister(ignore);
    }
  } catch (error) {
    log("browsing Local Network", error);
  }
}
