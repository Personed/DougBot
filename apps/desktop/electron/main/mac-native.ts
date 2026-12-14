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
let cachedCgKeyState: ((source: number, keyCode: number) => boolean) | null = null;

/** macOS virtual key code for Right Option (`kVK_RightOption = 0x3D = 61`). */
export const MAC_KEY_RIGHT_OPTION = 61;
const CG_EVENT_SOURCE_COMBINED = 0;

/**
 * Returns whether Right Option (`⌥` on the right side of the keyboard) is currently held down anywhere on macOS.
 * Uses `CGEventSourceKeyState` (read-only, zero event tap, works globally across all apps). False off macOS.
 */
export function rightOptionPressed(): boolean {
  if (!isMac()) return false;
  try {
    if (!cachedCgKeyState) {
      const koffi = requireModule("koffi") as Koffi;
      const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
      cachedCgKeyState = cg.func("bool CGEventSourceKeyState(int stateID, uint16_t key)") as (
        source: number,
        keyCode: number,
      ) => boolean;
    }
    return Boolean(cachedCgKeyState(CG_EVENT_SOURCE_COMBINED, MAC_KEY_RIGHT_OPTION));
  } catch {
    return false;
  }
}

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
    haptic: (performer, sel) => sendHaptic(performer, sel, 1, 1),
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

/** A light tap of the trackpad (NSHapticFeedbackPatternAlignment, now); nothing where there's no Force Touch trackpad. */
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

// ───────────────────────────── accessibility hit-testing ─────────────────────────────

export interface NativeScreenElement {
  app: string;
  bundleId?: string;
  windowTitle?: string;
  role?: string;
  label?: string;
  text?: string;
  selection?: string;
  surroundingText?: string;
  rect: Rect;
}

interface AxRuntime {
  systemWide: unknown;
  createApplication: (pid: number) => unknown;
  copyElementAtPosition: (app: unknown, x: number, y: number, out: unknown[]) => number;
  copyAttributeValue: (el: unknown, attr: unknown, out: unknown[]) => number;
  getPid: (el: unknown, out: number[]) => number;
  valueGetPoint: (val: unknown, type: number, out: { x: number; y: number }) => boolean;
  valueGetSize: (val: unknown, type: number, out: { width: number; height: number }) => boolean;
  cfStringCreate: (alloc: unknown, str: string, encoding: number) => unknown;
  cfStringGetCString: (str: unknown, buf: Buffer, bufSize: number, encoding: number) => boolean;
  cfGetTypeId: (ref: unknown) => number;
  cfStringTypeId: number;
  cfRelease: (ref: unknown) => void;
  cgWindowList: (option: number, relativeTo: number) => unknown;
  cfArrayCount: (arr: unknown) => number;
  cfArrayAt: (arr: unknown, idx: number) => unknown;
  cfDictGet: (dict: unknown, key: unknown) => unknown;
  cfNumberInt: (num: unknown, type: number, out: number[]) => boolean;
  cgRectFromDict: (
    dict: unknown,
    out: { origin: { x: number; y: number }; size: { width: number; height: number } },
  ) => boolean;
  nsStringUtf8: (nsStr: unknown) => string | null;
  runningApp: (pid: number) => { name: string; bundleId?: string } | null;
  attrs: Record<string, unknown>;
}

const UTF8_ENCODING = 0x08000100;
const AX_VALUE_CGPOINT = 1;
const AX_VALUE_CGSIZE = 2;
const CF_NUMBER_SINT32 = 3;
const CG_WINDOW_LIST_ON_SCREEN_NO_DESKTOP = (1 << 0) | (1 << 4);

let axRuntime: AxRuntime | null = null;

function ax(): AxRuntime | null {
  if (axRuntime) return axRuntime;
  if (!isMac()) return null;
  try {
    const koffi = requireModule("koffi") as Koffi;
    const appServices = koffi.load("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices");
    const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
    const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
    const axPt = koffi.struct("AXCGPoint", { x: "double", y: "double" });
    const axSz = koffi.struct("AXCGSize", { width: "double", height: "double" });
    koffi.struct("AXCGRect", { origin: axPt, size: axSz });
    const createSystemWide = appServices.func("void *AXUIElementCreateSystemWide()");
    const createApplication = appServices.func("void *AXUIElementCreateApplication(int pid)");
    const copyElementAtPosition = appServices.func(
      "int AXUIElementCopyElementAtPosition(void *application, float x, float y, _Out_ void **element)",
    );
    const copyAttributeValue = appServices.func(
      "int AXUIElementCopyAttributeValue(void *element, void *attribute, _Out_ void **value)",
    );
    const getPid = appServices.func("int AXUIElementGetPid(void *element, _Out_ int *pid)");
    const valueGetPoint = appServices.func("bool AXValueGetValue(void *value, int theType, _Out_ AXCGPoint *valuePtr)");
    const valueGetSize = appServices.func("bool AXValueGetValue(void *value, int theType, _Out_ AXCGSize *valuePtr)");
    const cfStringCreate = cf.func("void *CFStringCreateWithCString(void *alloc, const char *cStr, uint32_t encoding)");
    const cfStringGetCString = cf.func(
      "bool CFStringGetCString(void *theString, _Out_ uint8_t *buffer, long bufferSize, uint32_t encoding)",
    );
    const cfGetTypeId = cf.func("unsigned long CFGetTypeID(void *cf)");
    const cfStringGetTypeId = cf.func("unsigned long CFStringGetTypeID()");
    const cfRelease = cf.func("void CFRelease(void *cf)");
    const cfArrayCount = cf.func("long CFArrayGetCount(void *theArray)");
    const cfArrayAt = cf.func("void *CFArrayGetValueAtIndex(void *theArray, long idx)");
    const cfDictGet = cf.func("void *CFDictionaryGetValue(void *theDict, void *key)");
    const cfNumberInt = cf.func("bool CFNumberGetValue(void *number, int theType, _Out_ int *valuePtr)");
    const cgWindowList = cg.func("void *CGWindowListCopyWindowInfo(uint32_t option, uint32_t relativeToWindow)");
    const cgRectFromDict = cg.func("bool CGRectMakeWithDictionaryRepresentation(void *dict, _Out_ AXCGRect *rect)");

    const o = objc();
    const objcLib = koffi.load("/usr/lib/libobjc.A.dylib");
    const sendPid = objcLib.func("objc_msgSend", "void *", ["void *", "void *", "int"]);
    const sendUtf8 = objcLib.func("objc_msgSend", "const char *", ["void *", "void *"]);
    const nsRunningAppCls = o.cls("NSRunningApplication");
    const selRunWithPid = o.sel("runningApplicationWithProcessIdentifier:");
    const selLocalizedName = o.sel("localizedName");
    const selBundleId = o.sel("bundleIdentifier");
    const selUtf8 = o.sel("UTF8String");

    const nsStringUtf8 = (nsStr: unknown): string | null => {
      if (!nsStr) return null;
      const raw = sendUtf8(nsStr, selUtf8) as string | null;
      return typeof raw === "string" && raw.trim() ? raw.trim() : null;
    };

    const runningApp = (pid: number): { name: string; bundleId?: string } | null => {
      if (!nsRunningAppCls || pid <= 0) return null;
      const appObj = sendPid(nsRunningAppCls, selRunWithPid, pid);
      if (!appObj) return null;
      const name = nsStringUtf8(o.ptr(appObj, selLocalizedName));
      if (!name) return null;
      const bundleId = nsStringUtf8(o.ptr(appObj, selBundleId)) ?? undefined;
      return { name, ...(bundleId ? { bundleId } : {}) };
    };

    const attrNames = [
      "AXRole",
      "AXTitle",
      "AXDescription",
      "AXValue",
      "AXSelectedText",
      "AXHelp",
      "AXPosition",
      "AXSize",
      "AXWindow",
      "AXParent",
      "kCGWindowOwnerPID",
      "kCGWindowLayer",
      "kCGWindowBounds",
    ] as const;
    const attrs: Record<string, unknown> = {};
    for (const name of attrNames) {
      attrs[name] = cfStringCreate(null, name, UTF8_ENCODING);
    }

    axRuntime = {
      systemWide: createSystemWide(),
      createApplication,
      copyElementAtPosition,
      copyAttributeValue,
      getPid,
      valueGetPoint,
      valueGetSize,
      cfStringCreate,
      cfStringGetCString,
      cfGetTypeId,
      cfStringTypeId: Number(cfStringGetTypeId()),
      cfRelease,
      cgWindowList,
      cfArrayCount,
      cfArrayAt,
      cfDictGet,
      cfNumberInt,
      cgRectFromDict,
      nsStringUtf8,
      runningApp,
      attrs,
    };
    return axRuntime;
  } catch (error) {
    log("loading Accessibility runtime", error);
    return null;
  }
}

function readAxString(rt: AxRuntime, el: unknown, attrName: string, maxBytes = 8192): string | undefined {
  const attr = rt.attrs[attrName];
  if (!attr) return undefined;
  const out: unknown[] = [null];
  if (rt.copyAttributeValue(el, attr, out) !== 0 || !out[0]) return undefined;
  const ref = out[0];
  try {
    if (Number(rt.cfGetTypeId(ref)) !== rt.cfStringTypeId) return undefined;
    const buf = Buffer.alloc(maxBytes);
    if (!rt.cfStringGetCString(ref, buf, maxBytes, UTF8_ENCODING)) return undefined;
    const nul = buf.indexOf(0);
    const str = buf
      .subarray(0, nul >= 0 ? nul : buf.length)
      .toString("utf8")
      .trim();
    return str || undefined;
  } finally {
    rt.cfRelease(ref);
  }
}

function readAxRect(rt: AxRuntime, el: unknown): Rect | null {
  const posOut: unknown[] = [null];
  const sizeOut: unknown[] = [null];
  if (rt.copyAttributeValue(el, rt.attrs.AXPosition, posOut) !== 0 || !posOut[0]) return null;
  try {
    if (rt.copyAttributeValue(el, rt.attrs.AXSize, sizeOut) !== 0 || !sizeOut[0]) return null;
    try {
      const pt = { x: 0, y: 0 };
      const sz = { width: 0, height: 0 };
      if (!rt.valueGetPoint(posOut[0], AX_VALUE_CGPOINT, pt)) return null;
      if (!rt.valueGetSize(sizeOut[0], AX_VALUE_CGSIZE, sz)) return null;
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || sz.width <= 0 || sz.height <= 0) return null;
      return {
        x: Math.round(pt.x),
        y: Math.round(pt.y),
        width: Math.round(sz.width),
        height: Math.round(sz.height),
      };
    } finally {
      rt.cfRelease(sizeOut[0]);
    }
  } finally {
    rt.cfRelease(posOut[0]);
  }
}

/** Finds the topmost onscreen macOS application window behind our overlay at `(x, y)` in Z-order. */
function findWindowPidAt(rt: AxRuntime, x: number, y: number, excludePid: number): number | null {
  const list = rt.cgWindowList(CG_WINDOW_LIST_ON_SCREEN_NO_DESKTOP, 0);
  if (!list) return null;
  try {
    const count = Math.min(rt.cfArrayCount(list), 256);
    const pidOut = [0];
    const layerOut = [0];
    const rectOut = { origin: { x: 0, y: 0 }, size: { width: 0, height: 0 } };
    for (let i = 0; i < count; i += 1) {
      const dict = rt.cfArrayAt(list, i);
      if (!dict) continue;
      const pidRef = rt.cfDictGet(dict, rt.attrs.kCGWindowOwnerPID);
      if (!pidRef || !rt.cfNumberInt(pidRef, CF_NUMBER_SINT32, pidOut)) continue;
      const pid = pidOut[0] ?? 0;
      if (pid <= 0 || pid === excludePid) continue;
      const layerRef = rt.cfDictGet(dict, rt.attrs.kCGWindowLayer);
      if (layerRef && rt.cfNumberInt(layerRef, CF_NUMBER_SINT32, layerOut) && (layerOut[0] ?? 0) !== 0) continue;
      const boundsRef = rt.cfDictGet(dict, rt.attrs.kCGWindowBounds);
      if (!boundsRef || !rt.cgRectFromDict(boundsRef, rectOut)) continue;
      const { origin, size } = rectOut;
      if (size.width <= 1 || size.height <= 1) continue;
      if (x >= origin.x && x <= origin.x + size.width && y >= origin.y && y <= origin.y + size.height) {
        return pid;
      }
    }
    return null;
  } finally {
    rt.cfRelease(list);
  }
}

function readElementSnapshot(rt: AxRuntime, el: unknown, pid: number): NativeScreenElement | null {
  const appInfo = rt.runningApp(pid);
  if (!appInfo) return null;

  // Walk up to 3 parents if the leaf element has no readable text (e.g. an icon inside a Calendar event or Slack row).
  let current = el;
  const ownedParents: unknown[] = [];
  try {
    let rect = readAxRect(rt, current);
    let role = readAxString(rt, current, "AXRole", 128);
    let title = readAxString(rt, current, "AXTitle", 1024);
    let description = readAxString(rt, current, "AXDescription", 2048);
    let value = readAxString(rt, current, "AXValue", 8192);
    let selection = readAxString(rt, current, "AXSelectedText", 4096);
    let help = readAxString(rt, current, "AXHelp", 1024);

    for (let depth = 0; depth < 3 && !title && !description && !value && !selection && !help; depth += 1) {
      const parentOut: unknown[] = [null];
      if (rt.copyAttributeValue(current, rt.attrs.AXParent, parentOut) !== 0 || !parentOut[0]) break;
      const parent = parentOut[0];
      ownedParents.push(parent);
      const pRect = readAxRect(rt, parent);
      if (!pRect || pRect.width > 960 || pRect.height > 480) break;
      current = parent;
      rect = pRect;
      role = readAxString(rt, current, "AXRole", 128);
      title = readAxString(rt, current, "AXTitle", 1024);
      description = readAxString(rt, current, "AXDescription", 2048);
      value = readAxString(rt, current, "AXValue", 8192);
      selection = readAxString(rt, current, "AXSelectedText", 4096);
      help = readAxString(rt, current, "AXHelp", 1024);
    }

    if (!rect) return null;

    let windowTitle: string | undefined;
    const winOut: unknown[] = [null];
    if (rt.copyAttributeValue(current, rt.attrs.AXWindow, winOut) === 0 && winOut[0]) {
      try {
        windowTitle = readAxString(rt, winOut[0], "AXTitle", 512);
      } finally {
        rt.cfRelease(winOut[0]);
      }
    }

    let surroundingText: string | undefined;
    const parentOut: unknown[] = [null];
    if (rt.copyAttributeValue(current, rt.attrs.AXParent, parentOut) === 0 && parentOut[0]) {
      try {
        const pVal =
          readAxString(rt, parentOut[0], "AXValue", 4096) ??
          readAxString(rt, parentOut[0], "AXTitle", 1024) ??
          readAxString(rt, parentOut[0], "AXDescription", 1024);
        if (pVal && pVal !== value && pVal !== title) surroundingText = pVal;
      } finally {
        rt.cfRelease(parentOut[0]);
      }
    }

    const label = title || description || help;
    const text = value || description || title;
    return {
      app: appInfo.name,
      ...(appInfo.bundleId ? { bundleId: appInfo.bundleId } : {}),
      ...(windowTitle ? { windowTitle } : {}),
      ...(role ? { role } : {}),
      ...(label ? { label } : {}),
      ...(text ? { text } : {}),
      ...(selection ? { selection } : {}),
      ...(surroundingText ? { surroundingText } : {}),
      rect,
    };
  } finally {
    for (const p of ownedParents) rt.cfRelease(p);
  }
}

/**
 * macOS native Accessibility hit-test at global screen point `(x, y)`: returns the hovered UI element's
 * owning app, window title, role, text/label/selection, surrounding context, and screen bounding box.
 * If the system-wide hit-test touches our own overlay (`excludePid`), falls back to Z-order window lookup
 * (`CGWindowListCopyWindowInfo`) + `AXUIElementCreateApplication(targetPid)` so it always reaches the app behind.
 */
export function elementAtPoint(x: number, y: number, excludePid: number): NativeScreenElement | null {
  if (!isMac() || !accessibilityTrusted()) return null;
  const rt = ax();
  if (!rt?.systemWide) return null;
  const out: unknown[] = [null];
  try {
    if (rt.copyElementAtPosition(rt.systemWide, x, y, out) === 0 && out[0]) {
      const el = out[0];
      try {
        const pidOut = [0];
        if (rt.getPid(el, pidOut) === 0) {
          const pid = pidOut[0] ?? 0;
          if (pid > 0 && pid !== excludePid) {
            return readElementSnapshot(rt, el, pid);
          }
        }
      } finally {
        rt.cfRelease(el);
      }
    }
    const behindPid = findWindowPidAt(rt, x, y, excludePid);
    if (!behindPid) return null;
    const appEl = rt.createApplication(behindPid);
    if (!appEl) return null;
    try {
      const appHit: unknown[] = [null];
      if (rt.copyElementAtPosition(appEl, x, y, appHit) !== 0 || !appHit[0]) return null;
      try {
        return readElementSnapshot(rt, appHit[0], behindPid);
      } finally {
        rt.cfRelease(appHit[0]);
      }
    } finally {
      rt.cfRelease(appEl);
    }
  } catch (error) {
    log("hit-testing Accessibility element", error);
    return null;
  }
}
