const SURFACE_PARAM = "surface";
const SURFACE_KEY = "doug.surface";

let surface: boolean | null = null;

/** The panel's origin: the frame's parent, only when it is an extension page. */
export function extensionOrigin(): string | null {
  const ancestors = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  const parent = ancestors && ancestors.length > 0 ? ancestors[0] : null;
  return parent?.startsWith("chrome-extension://") ? parent : null;
}

/** True inside the extension's side panel: `?surface=extension` once, kept for the frame's life. */
export function inExtension(): boolean {
  if (surface !== null) return surface;
  surface = false;
  if (typeof window === "undefined" || window.parent === window) return surface;
  try {
    if (new URLSearchParams(window.location.search).get(SURFACE_PARAM) === "extension") {
      window.sessionStorage.setItem(SURFACE_KEY, "extension");
    }
    surface = window.sessionStorage.getItem(SURFACE_KEY) === "extension" && extensionOrigin() !== null;
  } catch {
    surface = new URLSearchParams(window.location.search).get(SURFACE_PARAM) === "extension";
  }
  return surface;
}
