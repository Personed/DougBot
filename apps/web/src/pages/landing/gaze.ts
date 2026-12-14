import { element } from "./element";

function greet(control: HTMLElement, preference: MediaQueryList) {
  const face = element(control, ".lp-face");
  const bot = control.dataset.pick || control.dataset.member;
  if (!face.animate || !bot || bot === "doug") return;
  let playing: Animation | undefined;
  let hovered = false;
  const strip = new Image();
  const play = () => {
    if (!hovered || !preference.matches || !face.isConnected) return;
    const image = `url(${strip.src})`;
    playing = face.animate(
      {
        backgroundImage: [image, image],
        backgroundSize: ["900% 100%", "900% 100%"],
        backgroundPosition: ["0% 0", "100% 0"],
      },
      { duration: 440, easing: "steps(8)", iterations: 2, direction: "alternate" },
    );
  };
  strip.onload = play;
  const start = () => {
    if (hovered || !preference.matches) return;
    hovered = true;
    if (!strip.src) strip.src = `/landing/${bot}-turn.webp`;
    else if (strip.naturalWidth) play();
  };
  control.onpointermove = (event) => {
    if (event.pointerType === "mouse") start();
  };
  control.onpointerleave = () => {
    hovered = false;
    playing?.cancel();
  };
  if (control.matches(":hover")) start();
}

export function watchDoug(hero: HTMLElement, preference: MediaQueryList, initial?: PointerEvent) {
  const portrait = element(hero, ".lp-portrait");
  const face = element(portrait, ".lp-doug");
  const eyes = element<SVGGElement>(face, ".lp-gaze");
  const cast = hero.querySelectorAll<HTMLElement>("[data-pick]");
  const depths = [1.4, -1.5, 2.8, 2.8, -1.5, 1.4];
  for (const control of hero.closest(".lp")?.querySelectorAll<HTMLElement>("[data-pick], [data-member]") ?? []) {
    greet(control, preference);
  }
  const rest = -3;
  const strip = new Image();
  let ready = false;
  let yaw = rest;
  let pitch = 0;
  let tracking = false;
  const pose = () => {
    if (ready) face.style.backgroundPosition = `${((yaw + 6) * 100) / 12}% 0`;
    const offset = (yaw - rest) * (ready ? 1.25 : 0);
    eyes.style.transform = tracking ? `translate(${offset + yaw * 0.36}px,${pitch}px)` : "";
    portrait.style.transform = tracking
      ? `perspective(900px) rotateX(${-pitch * 4}deg) rotate(${yaw}deg) translateY(${pitch * 1.5}px)`
      : "";
    cast.forEach((bot, index) => {
      const depth = depths[index] ?? 1;
      bot.style.transform = tracking
        ? `translate(${yaw * depth}px,${pitch * depth * 1.6}px) rotate(calc(var(--angle) + ${yaw * depth}deg))`
        : "";
    });
  };
  strip.onload = () => {
    if (!hero.isConnected || !preference.matches) return;
    ready = true;
    face.style.backgroundImage = `url(${strip.src})`;
    face.style.backgroundSize = "1300% 100%";
    pose();
  };
  const follow = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || !preference.matches) return;
    if (!strip.src) strip.src = "/landing/doug-turn.webp";
    const box = portrait.getBoundingClientRect();
    const across = Math.round(6 * Math.tanh((event.clientX - box.left - box.width / 2) / 290));
    const down = Math.round(3 * Math.tanh((event.clientY - box.top - box.height / 2) / 180));
    if (tracking && yaw === across && pitch === down) return;
    tracking = true;
    yaw = across;
    pitch = down;
    pose();
  };
  hero.onpointermove = follow;
  if (initial && hero.matches(":hover")) follow(initial);
  hero.onpointerleave = () => {
    tracking = false;
    yaw = rest;
    pitch = 0;
    pose();
  };
}
