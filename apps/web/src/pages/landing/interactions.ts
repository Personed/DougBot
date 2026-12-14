import { element } from "./element";
import type { watchDoug } from "./gaze";

type Hints = Navigator & { deviceMemory?: number; connection?: { saveData?: boolean; effectiveType?: string } };

function showImage(image: HTMLImageElement, source: string) {
  image.src =
    image.hasAttribute("data-small") && window.innerWidth <= 720
      ? source.replace("/landing/", "/landing/small/")
      : source;
  image.removeAttribute("data-src");
}

function observePage(page: HTMLElement, watch: typeof watchDoug, enter?: () => void) {
  const { connection, deviceMemory, hardwareConcurrency } = navigator as Hints;
  const constrained =
    (deviceMemory && deviceMemory <= 2) ||
    (hardwareConcurrency && hardwareConcurrency <= 2) ||
    (deviceMemory && deviceMemory <= 4 && hardwareConcurrency <= 4) ||
    (connection && (connection.saveData || /2g|3g/.test(connection.effectiveType || "")));
  const preference =
    typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: no-preference)") : null;
  const motion = !constrained && preference && preference.matches;
  page.style.setProperty("--lp-sheet", constrained ? "var(--lp-compact)" : "var(--lp-cast)");
  page.classList.toggle("lp-lite", !!constrained);
  page.classList.toggle("lp-motion", !!motion);
  const show = (image: HTMLImageElement) => {
    if (!image.dataset.src) return;
    if (enter) enter();
    enter = undefined;
    showImage(image, image.dataset.src);
  };
  const observer =
    typeof IntersectionObserver !== "undefined" &&
    new IntersectionObserver((entries, current) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        current.unobserve(entry.target);
        show(entry.target as HTMLImageElement);
      }
    });
  for (const image of page.querySelectorAll<HTMLImageElement>("img[data-src]")) {
    if (observer) observer.observe(image);
    else show(image);
  }
  const brand = page.querySelector(".lp-brand-mark");
  const brandObserver =
    brand && !constrained && typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(([entry]) => brand.toggleAttribute("data-visible", Boolean(entry?.isIntersecting)))
      : null;
  if (brand && brandObserver) brandObserver.observe(brand);
  const hero = element(page, ".cl-hero");
  if (motion && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    watch(hero, preference);
  }
  return () => {
    if (observer) observer.disconnect();
    brandObserver?.disconnect();
    hero.onpointermove = hero.onpointerleave = null;
  };
}

function gesture(page: HTMLElement, target: HTMLElement, transforms: string[]) {
  if (
    !page.classList.contains("lp-motion") ||
    !target.animate ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  target.animate({ transform: transforms }, { duration: 480, easing: "cubic-bezier(.22,.8,.18,1)" });
}

function bindDoug(page: HTMLElement) {
  const meet = element<HTMLButtonElement>(page, ".lp-meet");
  const dialog = element(page, "#lp-dialog");
  const answer = element(dialog, "p");
  const welcome = answer.textContent;
  const stage = element(page, ".lp-stage");
  const preview = element(dialog, "a");
  const choices = Array.from(dialog.querySelectorAll<HTMLButtonElement>("[data-answer]"));
  const select = (choice?: HTMLButtonElement) => {
    answer.textContent = choice?.dataset.answer || welcome;
    preview.hidden = !choice;
    stage.classList.toggle("lp-happy", !!choice);
    if (choice) {
      const direction = choices.indexOf(choice) - 1;
      gesture(page, element(meet, ".lp-face"), [
        "rotate(-6deg)",
        `translate(${direction * 12}%, -14%) rotate(${direction * 18}deg) scale(1.12)`,
        "rotate(-6deg)",
      ]);
      const shot = choice.dataset.preview;
      const helpers = shot === "video" ? ".lp-rosa,.lp-sony,.lp-mark" : shot === "whatsapp" ? ".lp-junin" : null;
      if (helpers) {
        for (const face of stage.querySelectorAll<HTMLElement>(helpers)) {
          gesture(page, face, ["none", "translateY(-20%) rotate(12deg) scale(1.18)", "none"]);
        }
      }
      preview.onclick = () => {
        element<HTMLButtonElement>(page, `#shot-${shot}`).click();
      };
    }
    for (const item of choices) item.setAttribute("aria-pressed", String(item === choice));
    if (!dialog.hidden && stage.getBoundingClientRect().bottom > window.innerHeight)
      stage.scrollIntoView({ block: "center" });
  };
  function toggle() {
    const open = !!dialog.hidden;
    dialog.hidden = !open;
    stage.classList.toggle("lp-open", open);
    meet.setAttribute("aria-expanded", String(open));
    select();
    (open && choices[0] ? choices[0] : meet).focus({ preventScroll: true });
  }
  meet.onclick = element<HTMLButtonElement>(dialog, ".lp-close").onclick = toggle;
  for (const choice of choices) choice.onclick = () => select(choice);
  stage.onkeydown = (event) => {
    if (event.key === "Escape" && !dialog.hidden) toggle();
  };
}

type Install = (panel: HTMLElement, tab: HTMLButtonElement) => void;

function bindTabs(page: HTMLElement, install: Install) {
  for (const list of page.querySelectorAll<HTMLElement>(".lp-tabs")) {
    const tabs = Array.from(list.querySelectorAll("button"));
    const panel = list.nextElementSibling as HTMLElement;
    tabs.forEach((tab, index) => {
      tab.onclick = () => {
        const previous = tabs.findIndex((item) => item.tabIndex === 0);
        for (const item of tabs) {
          item.setAttribute("aria-selected", String(item === tab));
          item.tabIndex = item === tab ? 0 : -1;
        }
        panel.setAttribute("aria-labelledby", tab.id);
        const { shot, caption } = tab.dataset;
        if (shot) {
          const image = element(panel, "img");
          image.onload = () => {
            if (previous === index) return;
            const direction = previous < index ? 1 : -1;
            gesture(page, image, [
              `perspective(1200px) translateX(${direction * 9}%) rotateY(${direction * -18}deg) scale(.87)`,
              "none",
            ]);
          };
          showImage(image, shot);
          element(panel, "a").href = shot;
          image.alt = element(panel, "p").textContent = caption || "";
        } else install(panel, tab);
      };
      tab.onkeydown = (event) => {
        const keys: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: -1 };
        const next = keys[event.key];
        if (typeof next !== "number") return;
        event.preventDefault();
        const item = tabs[(next + tabs.length) % tabs.length];
        if (!item) return;
        item.focus();
        item.click();
      };
    });
  }
  const copy = element<HTMLButtonElement>(page, "[data-copied]");
  const label = element(copy, "span");
  const original = label.textContent;
  copy.onclick = async () => {
    const command = element(page, "pre");
    try {
      await navigator.clipboard.writeText(command.textContent || "");
      label.textContent = copy.dataset.copied || original;
    } catch {
      const selection = window.getSelection();
      if (selection) selection.selectAllChildren(command);
    }
  };
  copy.onblur = () => {
    label.textContent = original;
  };
}

export function bindLanding(page: HTMLElement, install: Install, watch: typeof watchDoug, enter?: () => void) {
  bindDoug(page);
  bindTabs(page, install);
  const members = page.querySelectorAll<HTMLButtonElement>("[data-member]");
  for (const link of page.querySelectorAll<HTMLAnchorElement>("[data-pick]")) {
    link.onclick = () => element<HTMLButtonElement>(page, `[data-member="${link.dataset.pick}"]`).click();
  }
  for (const member of members) {
    member.onclick = () => {
      for (const button of members) button.setAttribute("aria-pressed", String(button === member));
      for (const bio of page.querySelectorAll<HTMLElement>("[data-bio]"))
        bio.hidden = bio.dataset.bio !== member.dataset.member;
    };
  }
  const menu = element<HTMLButtonElement>(page, ".lp-menu");
  menu.onclick = () => menu.setAttribute("aria-expanded", String(menu.getAttribute("aria-expanded") !== "true"));
  element(page, "nav").onclick = () => menu.setAttribute("aria-expanded", "false");
  element(page, "header").onkeydown = (event) => {
    if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
      menu.click();
      menu.focus();
    }
  };
  return observePage(page, watch, enter);
}
