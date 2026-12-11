import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { prefersReducedMotion } from "../sky/engine";

/**
 * Glyphs for the mobile bottom tab bar, matching the iPhone app's places
 * (`apps/mobile/src/ui/tabGlyphs.ts` and iOS SF Symbols: bubble.left.and.bubble.right,
 * house, checkmark.circle, bell, play.rectangle, square.grid.2x2). The bar holds four since
 * 4 December 2026: what waits on the person (`decisions`, `bell`) is the top bar's bell.
 */
export type MobilePlaceGlyph = "chat" | "portal" | "decisions" | "bell" | "review" | "tools";

export interface MobileTabItem {
  id: string;
  label: string;
  glyph: MobilePlaceGlyph;
  href: string;
  active: boolean;
  /** Numeric badge text ("1".."99+"), omitted at 0. */
  badge?: string;
  /** Accessible badge phrase combined with label (e.g. "3 esperando você"). */
  badgeLabel?: string;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
}

export interface MobileTabLinkRenderProps {
  className: string;
  "data-place": string;
  "aria-current": "page" | undefined;
  "aria-label": string | undefined;
  tabIndex: number | undefined;
  onClick: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
  children: ReactNode;
}

export interface MobileTabBarProps {
  items: readonly MobileTabItem[];
  /** Accessible navigation landmark label (e.g. "Lugares"). */
  label: string;
  /** Hides the bar cleanly without unmounting (e.g. while an on-screen keyboard is open). */
  hidden?: boolean;
  className?: string;
  /** Custom link renderer (e.g. TanStack Router `<Link>`); defaults to a plain `<a>`. */
  renderLink?: (item: MobileTabItem, props: MobileTabLinkRenderProps) => ReactNode;
}

/**
 * SF-style place glyph on a 24×24 viewBox: crisp outline when inactive, filled when active,
 * mirroring iOS `UITabBar` / `NativeTabs` `.fill` variants.
 */
export function MobilePlaceIcon({
  glyph,
  active,
  size = 20,
}: {
  glyph: MobilePlaceGlyph;
  active: boolean;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {glyph === "chat" &&
        (active ? (
          <>
            <path
              d="M4.2 6.5A2.5 2.5 0 0 1 6.7 4h8.6a2.5 2.5 0 0 1 2.5 2.5v5.6a2.5 2.5 0 0 1-2.5 2.5H9.4l-3.4 2.7a.5.5 0 0 1-.8-.4v-2.3h-.5a2.5 2.5 0 0 1-2.5-2.5V6.5Z"
              fill="currentColor"
              stroke="none"
            />
            <path
              d="M18.6 9.8h.7a2.2 2.2 0 0 1 2.2 2.2v4.3a2.2 2.2 0 0 1-2.2 2.2h-.3v1.8a.45.45 0 0 1-.73.35L15.6 18.5h-4.1a2.1 2.1 0 0 1-1.9-1.2"
              fill="currentColor"
              stroke="none"
              opacity={0.72}
            />
          </>
        ) : (
          <>
            <path d="M5.5 4.5h9a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9.2l-3.2 2.6v-2.6h-.5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2Z" />
            <path d="M16.5 9.5h2a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-.5v2.2l-2.8-2.2h-4.7a2 2 0 0 1-1.9-1.4" />
          </>
        ))}
      {glyph === "portal" &&
        (active ? (
          <>
            <path d="M3.5 10.6 12 3.6l8.5 7" strokeWidth={1.9} />
            <path
              d="M5.6 9.3 12 4.1l6.4 5.2v8.2A1.8 1.8 0 0 1 16.6 19.3H7.4a1.8 1.8 0 0 1-1.8-1.8V9.3ZM10.1 19.3v-5h3.8v5Z"
              fill="currentColor"
              fillRule="evenodd"
              stroke="none"
            />
          </>
        ) : (
          <>
            <path d="M3.5 10.6 12 3.8l8.5 6.8" />
            <path d="M5.8 9.2v8.3a1.7 1.7 0 0 0 1.7 1.7h2.7v-4.8h3.6v4.8h2.7a1.7 1.7 0 0 0 1.7-1.7V9.2" />
          </>
        ))}
      {glyph === "bell" &&
        (active ? (
          <>
            <path
              d="M6 16V11a6 6 0 0 1 12 0v5l1.6 2.1a.6.6 0 0 1-.48.96H4.88a.6.6 0 0 1-.48-.96L6 16Z"
              fill="currentColor"
              stroke="none"
            />
            <path d="M9.8 20.5a2.3 2.3 0 0 0 4.4 0" strokeWidth={1.9} />
          </>
        ) : (
          <>
            <path d="M6.2 16V11a5.8 5.8 0 0 1 11.6 0v5l1.5 2H4.7l1.5-2Z" />
            <path d="M9.8 20.5a2.3 2.3 0 0 0 4.4 0" />
          </>
        ))}
      {glyph === "decisions" &&
        (active ? (
          <path
            d="M12 2.8a9.2 9.2 0 1 0 0 18.4 9.2 9.2 0 0 0 0-18.4Zm4.3 7.1-5 5.4a.9.9 0 0 1-1.32.02l-2.3-2.3a.9.9 0 1 1 1.28-1.28l1.64 1.64 4.38-4.73a.9.9 0 1 1 1.32 1.25Z"
            fill="currentColor"
            fillRule="evenodd"
            stroke="none"
          />
        ) : (
          <>
            <circle cx="12" cy="12" r="8.8" />
            <path d="m8.4 12.2 2.5 2.6 4.8-5.2" />
          </>
        ))}
      {glyph === "review" &&
        (active ? (
          <path
            d="M6.2 5h11.6A2.8 2.8 0 0 1 20.6 7.8v8.4a2.8 2.8 0 0 1-2.8 2.8H6.2a2.8 2.8 0 0 1-2.8-2.8V7.8A2.8 2.8 0 0 1 6.2 5Zm4 4.1v5.8l5-2.9-5-2.9Z"
            fill="currentColor"
            fillRule="evenodd"
            stroke="none"
          />
        ) : (
          <>
            <rect x="3.5" y="5.2" width="17" height="13.6" rx="2.8" />
            <path d="m10.2 9.3 4.6 2.7-4.6 2.7V9.3Z" />
          </>
        ))}
      {glyph === "tools" &&
        (active ? (
          <>
            <rect x="3.8" y="3.8" width="7.2" height="7.2" rx="2" fill="currentColor" stroke="none" />
            <rect x="13" y="3.8" width="7.2" height="7.2" rx="2" fill="currentColor" stroke="none" />
            <rect x="3.8" y="13" width="7.2" height="7.2" rx="2" fill="currentColor" stroke="none" />
            <rect x="13" y="13" width="7.2" height="7.2" rx="2" fill="currentColor" stroke="none" />
          </>
        ) : (
          <>
            <rect x="4" y="4" width="6.8" height="6.8" rx="1.9" />
            <rect x="13.2" y="4" width="6.8" height="6.8" rx="1.9" />
            <rect x="4" y="13.2" width="6.8" height="6.8" rx="1.9" />
            <rect x="13.2" y="13.2" width="6.8" height="6.8" rx="1.9" />
          </>
        ))}
    </svg>
  );
}

/**
 * Floating iOS Liquid Glass bottom tab bar for phone browsers: translucent capsule above the
 * bottom safe area, specular top rim, sliding brand-lime active pill, SF-like icon and label
 * proportions, haptic-like press scale, and graceful fallbacks. Zero JS scroll listeners.
 */
export function MobileTabBar({ items, label, hidden = false, className, renderLink }: MobileTabBarProps) {
  const activeIndex = items.findIndex((item) => item.active);
  const prevActiveRef = useRef(activeIndex);
  const glideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [gliding, setGliding] = useState(false);

  useEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = activeIndex;
    if (prev >= 0 && activeIndex >= 0 && prev !== activeIndex && !prefersReducedMotion()) {
      setGliding(true);
      if (glideTimerRef.current) clearTimeout(glideTimerRef.current);
      glideTimerRef.current = setTimeout(() => {
        glideTimerRef.current = null;
        setGliding(false);
      }, 380);
    }
  }, [activeIndex]);

  useEffect(
    () => () => {
      if (glideTimerRef.current) clearTimeout(glideTimerRef.current);
    },
    [],
  );

  const capsuleStyle = {
    "--tab-count": items.length,
    "--tab-index": activeIndex >= 0 ? activeIndex : 0,
  } as CSSProperties;

  return (
    <nav
      className={cx("vd-tabbar", "ac-tabbar", className)}
      aria-label={label}
      data-hidden={hidden ? "true" : undefined}
      aria-hidden={hidden || undefined}
    >
      <div className="ac-tabbar__capsule" style={capsuleStyle}>
        <span
          className="ac-tabbar__indicator"
          aria-hidden="true"
          data-active={activeIndex >= 0 ? "true" : "false"}
          data-gliding={gliding ? "true" : undefined}
          onTransitionEnd={(e) => {
            if (e.propertyName === "transform") setGliding(false);
          }}
        />
        {items.map((item) => {
          const linkProps: MobileTabLinkRenderProps = {
            className: "ac-tabbar__item places__item",
            "data-place": item.id,
            "aria-current": item.active ? "page" : undefined,
            "aria-label": item.badgeLabel ? `${item.label}, ${item.badgeLabel}` : undefined,
            tabIndex: hidden ? -1 : undefined,
            onClick: item.onClick,
            children: (
              <>
                <span className="ac-tabbar__icon" aria-hidden="true">
                  <MobilePlaceIcon glyph={item.glyph} active={item.active} />
                  {item.badge ? <span className="ac-tabbar__badge places__count">{item.badge}</span> : null}
                </span>
                <span className="ac-tabbar__label places__label">{item.label}</span>
              </>
            ),
          };
          if (renderLink) return renderLink(item, linkProps);
          return (
            <a key={item.id} href={item.href} {...linkProps}>
              {linkProps.children}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
