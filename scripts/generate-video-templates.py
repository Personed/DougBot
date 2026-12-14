#!/usr/bin/env python3
"""
The moving previews of the editing styles an agent offers (`packages/engine/src/video-templates.ts`): one 5 s animated
WebP per style in `apps/web/public/video-templates/`, each showing the technique the style is known for.

Two modes:
- Real-footage mode (`--source <video.mp4>`): takes a talking-head clip, optional Cycles RGBA hero renders (`--hero-3d`),
  optional UI capture (`--ui-screen`), and optional ONNX foreground matte model (`--matte-model`) to compose all 8 craft
  styles from real video and encode lightweight animated WebP previews.
- Fallback mode (no `--source`): deterministic pure-Python preview frames on system fonts.

Needs Pillow, numpy and ffmpeg (with libwebp), plus opencv-python-headless and onnxruntime when `--source` is used.

    python3 scripts/generate-video-templates.py [--source take.mp4] [--only <id>] [--keep-frames]
"""

from __future__ import annotations

import argparse
import math
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "apps" / "web" / "public" / "video-templates"

FPS = 15
SECONDS = 5
FRAMES = FPS * SECONDS
SS = 2  # drawn at twice the size, then scaled down: smooth edges without a blur
VERTICAL = (270, 480)
WIDE = (440, 248)

# ---------------------------------------------------------------------------------------------------------------- fonts

FONT_CANDIDATES = {
    "sans": [
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/Library/Fonts/Arial Bold.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
    ],
    "regular": [
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/Library/Fonts/Arial.ttf",
        "C:/Windows/Fonts/arial.ttf",
    ],
    "serif": [
        "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
        "/Library/Fonts/Georgia Bold.ttf",
        "C:/Windows/Fonts/georgiab.ttf",
    ],
    "serif-italic": [
        "/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
        "C:/Windows/Fonts/georgiaz.ttf",
    ],
    "mono": [
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
        "C:/Windows/Fonts/consolab.ttf",
    ],
}
_fonts: dict[tuple[str, int], ImageFont.FreeTypeFont] = {}


def font(kind: str, size: float) -> ImageFont.FreeTypeFont:
    px = max(6, round(size * SS))
    key = (kind, px)
    if key not in _fonts:
        for path in FONT_CANDIDATES[kind]:
            if Path(path).exists():
                _fonts[key] = ImageFont.truetype(path, px)
                break
        else:
            _fonts[key] = ImageFont.load_default(size=px)
    return _fonts[key]


# --------------------------------------------------------------------------------------------------------------- easing


def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if x < lo else hi if x > hi else x


def span(t: float, a: float, b: float) -> float:
    """Where t stands between a and b, 0 to 1."""
    return clamp((t - a) / (b - a))


def ease_in_out(x: float) -> float:
    """After Effects' Easy Ease, close enough: a cubic in and out."""
    x = clamp(x)
    return 4 * x * x * x if x < 0.5 else 1 - (-2 * x + 2) ** 3 / 2


def ease_out(x: float) -> float:
    x = clamp(x)
    return 1 - (1 - x) ** 3


def ease_out_back(x: float) -> float:
    x = clamp(x)
    c1, c3 = 1.70158, 2.70158
    return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2


def lerp(a: float, b: float, x: float) -> float:
    return a + (b - a) * x


def mix(c1: tuple, c2: tuple, x: float) -> tuple:
    return tuple(round(lerp(a, b, x)) for a, b in zip(c1, c2))


# ------------------------------------------------------------------------------------------------------------- drawing


def comp(base: Image.Image, top: Image.Image, xy: tuple[int, int] = (0, 0)) -> None:
    """Lays an RGBA picture over `base` by its alpha, whether the base is a frame (RGB) or a layer (RGBA)."""
    if top.mode != "RGBA":
        base.paste(top, xy)
    elif base.mode == "RGBA":
        base.alpha_composite(top, xy)
    else:
        base.paste(top, xy, top)


@dataclass
class Frame:
    """
    One frame drawn at SS times its size, in the frame's own units (x, y as at 1x). A frame is RGB, so a translucent
    shape blends with what is under it; a layer is RGBA, laid over a frame by its alpha.
    """

    w: int
    h: int
    img: Image.Image

    @classmethod
    def new(cls, size: tuple[int, int], color=(0, 0, 0)) -> "Frame":
        w, h = size
        return cls(w, h, Image.new("RGB", (w * SS, h * SS), color))

    @property
    def draw(self) -> ImageDraw.ImageDraw:
        return ImageDraw.Draw(self.img, "RGBA")

    def layer(self) -> "Frame":
        return Frame(self.w, self.h, Image.new("RGBA", self.img.size, (0, 0, 0, 0)))

    def paste(self, other: "Frame", opacity: float = 1.0) -> None:
        src = other.img
        if opacity < 1:
            a = np.asarray(src).copy()
            a[..., 3] = (a[..., 3].astype(np.float32) * opacity).astype(np.uint8)
            src = Image.fromarray(a, "RGBA")
        comp(self.img, src)

    def final(self) -> Image.Image:
        return self.img.convert("RGB").resize((self.w, self.h), Image.LANCZOS)


def S(v: float) -> int:
    return round(v * SS)


def box(x0, y0, x1, y1):
    return [S(x0), S(y0), S(x1), S(y1)]


def rrect(f: Frame, xy, r, fill=None, outline=None, width=1.0):
    f.draw.rounded_rectangle(box(*xy), radius=S(r), fill=fill, outline=outline, width=max(1, S(width)))


def ellipse(f: Frame, xy, fill=None, outline=None, width=1.0):
    f.draw.ellipse(box(*xy), fill=fill, outline=outline, width=max(1, S(width)))


def line(f: Frame, pts, fill, width=1.0):
    f.draw.line([(S(x), S(y)) for x, y in pts], fill=fill, width=max(1, S(width)), joint="curve")


def poly(f: Frame, pts, fill=None, outline=None):
    f.draw.polygon([(S(x), S(y)) for x, y in pts], fill=fill, outline=outline)


def text(f: Frame, xy, s: str, kind: str, size: float, fill, anchor="la"):
    f.draw.text((S(xy[0]), S(xy[1])), s, font=font(kind, size), fill=fill, anchor=anchor)


def text_w(s: str, kind: str, size: float) -> float:
    return font(kind, size).getlength(s) / SS


def vgradient(size: tuple[int, int], top: tuple, bottom: tuple) -> Image.Image:
    w, h = size
    t = np.linspace(0, 1, h * SS, dtype=np.float32)[:, None, None]
    a = np.array(top, np.float32)[None, None, :]
    b = np.array(bottom, np.float32)[None, None, :]
    rows = (a + (b - a) * t).astype(np.uint8)
    arr = np.broadcast_to(rows, (h * SS, w * SS, 3))
    return Image.fromarray(np.ascontiguousarray(arr), "RGB")


def radial(size: tuple[int, int], center, radius: float, color: tuple, strength: float = 1.0) -> Image.Image:
    """A soft glow as an RGBA layer, alpha falling off from the centre."""
    w, h = size
    yy, xx = np.mgrid[0 : h * SS, 0 : w * SS].astype(np.float32)
    d = np.sqrt((xx - center[0] * SS) ** 2 + (yy - center[1] * SS) ** 2) / (radius * SS)
    a = np.clip(1 - d, 0, 1) ** 2 * 255 * strength
    out = np.zeros((h * SS, w * SS, 4), np.uint8)
    out[..., :3] = color
    out[..., 3] = a.astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def motion_blur(img: Image.Image, dx: float, dy: float, steps: int = 6) -> Image.Image:
    """Smears an RGBA layer along (dx, dy) in frame units: the shutter left open while it moved."""
    if abs(dx) < 0.3 and abs(dy) < 0.3:
        return img
    src = np.asarray(img).astype(np.float32)
    acc = np.zeros_like(src)
    for i in range(steps):
        k = i / (steps - 1) - 0.5
        ox, oy = round(dx * k * SS), round(dy * k * SS)
        acc += np.roll(np.roll(src, oy, axis=0), ox, axis=1)
    return Image.fromarray((acc / steps).astype(np.uint8), img.mode)


def zoom(img: Image.Image, scale: float, cx: float, cy: float) -> Image.Image:
    """The virtual camera: a crop of `1/scale` of the picture around (cx, cy), in frame units, scaled back up."""
    W, H = img.size
    cw, ch = W / scale, H / scale
    x0 = clamp(cx * SS - cw / 2, 0, W - cw)
    y0 = clamp(cy * SS - ch / 2, 0, H - ch)
    return img.resize((W, H), Image.BICUBIC, box=(x0, y0, x0 + cw, y0 + ch))


def speaker(f: Frame, cx: float, base: float, scale: float, body=(28, 30, 36), rim=(255, 196, 120), rim_side=1):
    """A person from the chest up, facing the camera: shoulders, neck and head, with a rim of light on one side."""
    s = scale
    head_w, head_h = 46 * s, 58 * s
    head_cy = base - 118 * s
    shoulders = [
        (cx - 92 * s, base + 4),
        (cx - 84 * s, base - 46 * s),
        (cx - 50 * s, base - 72 * s),
        (cx - 14 * s, base - 80 * s),
        (cx + 14 * s, base - 80 * s),
        (cx + 50 * s, base - 72 * s),
        (cx + 84 * s, base - 46 * s),
        (cx + 92 * s, base + 4),
    ]
    rim_layer = f.layer()
    poly(rim_layer, [(x + 2.4 * s * rim_side, y) for x, y in shoulders], fill=(*rim, 255))
    ellipse(
        rim_layer,
        (cx - head_w / 2 + 2.4 * s * rim_side, head_cy - head_h / 2, cx + head_w / 2 + 2.4 * s * rim_side, head_cy + head_h / 2),
        fill=(*rim, 255),
    )
    rim_layer.img = rim_layer.img.filter(ImageFilter.GaussianBlur(S(1.2 * s)))
    f.paste(rim_layer)
    poly(f, shoulders, fill=(*body, 255))
    rrect(f, (cx - 11 * s, head_cy + 14 * s, cx + 11 * s, base - 70 * s), 6 * s, fill=(*mix(body, (0, 0, 0), 0.15), 255))
    ellipse(f, (cx - head_w / 2, head_cy - head_h / 2, cx + head_w / 2, head_cy + head_h / 2), fill=(*mix(body, (60, 50, 46), 0.5), 255))


def corner_ticks(f: Frame, inset: float, length: float, color=(255, 255, 255, 170), width=1.4):
    w, h = f.w, f.h
    for x, y, dx, dy in ((inset, inset, 1, 1), (w - inset, inset, -1, 1), (inset, h - inset, 1, -1), (w - inset, h - inset, -1, -1)):
        line(f, [(x, y + dy * length), (x, y), (x + dx * length, y)], color, width)


def pill_label(f: Frame, x, y, s: str, size=8.5, fg=(255, 255, 255, 235), bg=(10, 10, 10, 170), kind="mono", anchor="l"):
    w = text_w(s, kind, size)
    pad = 4
    hgt = size + 6
    x0 = x if anchor == "l" else x - w - pad * 2 if anchor == "r" else x - w / 2 - pad
    rrect(f, (x0, y, x0 + w + pad * 2, y + hgt), hgt / 2, fill=bg)
    text(f, (x0 + pad, y + hgt / 2), s, kind, size, fg, anchor="lm")


def timecode(t: float) -> str:
    sec = int(t)
    fr = int((t - sec) * 30)
    return f"00:00:{sec:02d}:{fr:02d}"


# --------------------------------------------------------------------------------------------------------- the scenes

GOLD = (236, 196, 118)
LIME = (196, 240, 90)
GREEN = (74, 222, 128)
WHITE = (250, 250, 247)
INK = (14, 14, 16)


def edit_falando_premium(i: int) -> Image.Image:
    """Speaker with an Easy Ease punch-in, rising lettering with directional blur, a waveform with green cut marks."""
    t = i / FPS
    size = VERTICAL
    scene = Frame.new(size)
    scene.img = vgradient(size, (44, 36, 32), (14, 12, 14))
    comp(scene.img, radial(size, (200, 120), 170, (255, 170, 90), 0.22))
    comp(scene.img, radial(size, (60, 300), 120, (90, 110, 160), 0.14))
    # a soft window light behind
    rrect(scene, (170, 60, 250, 210), 6, fill=(255, 220, 170, 26))
    speaker(scene, 135, 470, 1.55, body=(30, 31, 38), rim=GOLD, rim_side=1)

    # the virtual camera: Easy Ease 1.0 -> 1.18, then a dry cut to a new framing that eases again
    if t < 2.6:
        z = lerp(1.0, 1.18, ease_in_out(span(t, 0.2, 2.4)))
        cx, cy = 135, lerp(240, 250, ease_in_out(span(t, 0.2, 2.4)))
        prev = lerp(1.0, 1.18, ease_in_out(span(t - 1 / FPS, 0.2, 2.4)))
    else:
        z = lerp(1.24, 1.08, ease_in_out(span(t, 2.6, 4.6)))
        cx, cy = lerp(150, 140, ease_in_out(span(t, 2.6, 4.6))), 236
        prev = lerp(1.24, 1.08, ease_in_out(span(t - 1 / FPS, 2.6, 4.6)))
    cam = zoom(scene.img, z, cx, cy)
    # motion blur of the camera move itself: a light radial smear while the zoom is fast
    speed = abs(z - prev) * FPS
    if speed > 0.12:
        cam = Image.blend(cam, zoom(cam, 1 + speed * 0.015, 135, 240), 0.3)
    f = Frame(size[0], size[1], cam)

    # lettering: each word rises from below, blurred along its path while it moves
    words = [("O SEGREDO", 0.3, 92, "sans", 25, WHITE), ("é o", 1.0, 124, "serif-italic", 22, GOLD), ("RITMO", 1.5, 162, "sans", 40, WHITE)]
    if t >= 2.6:
        words = [("CORTE", 2.75, 96, "sans", 34, WHITE), ("no tempo", 3.25, 132, "serif-italic", 24, GOLD), ("CERTO", 3.7, 172, "sans", 40, WHITE)]
    for s, start, y, kind, sz, color in words:
        p = span(t, start, start + 0.45)
        if p <= 0:
            continue
        e = ease_out(p)
        dy = (1 - e) * 26
        alpha = int(255 * clamp(p * 1.6))
        lay = f.layer()
        # a soft shadow keeps it legible over the picture
        text(lay, (136, y + dy + 1.5), s, kind, sz, (0, 0, 0, alpha // 2), anchor="mm")
        text(lay, (135, y + dy), s, kind, sz, (*color, alpha), anchor="mm")
        velocity = (ease_out(span(t, start, start + 0.45)) - ease_out(span(t - 1 / FPS, start, start + 0.45))) * 26
        lay.img = motion_blur(lay.img, 0, velocity * 1.4, steps=7)
        f.paste(lay)

    # safe zone ticks
    corner_ticks(f, 12, 14)
    # the waveform strip with a playhead and the cuts the edit made on it (each one past 80 ms of silence)
    rrect(f, (14, 404, 256, 458), 10, fill=(8, 8, 10, 190), outline=(255, 255, 255, 40), width=1)
    n = 60
    for k in range(n):
        x = 22 + k * (226 / n)
        env = 0.25 + 0.75 * abs(math.sin(k * 0.37) * math.cos(k * 0.11 + 0.7))
        if 18 <= k <= 20 or 39 <= k <= 41:
            env = 0.06  # the silences the cuts fall in
        amp = env * (0.55 + 0.45 * abs(math.sin(k * 1.7 + (i // 2) * 0.8)))
        hgt = 3 + amp * 15
        played = x < 22 + 226 * (t / SECONDS)
        color = (*(GOLD if played else (140, 140, 150)), 235)
        line(f, [(x, 431 - hgt / 2), (x, 431 + hgt / 2)], color, 1.6)
    for k in (19, 40):
        x = 22 + k * (226 / n)
        line(f, [(x, 412), (x, 450)], (*GREEN, 255), 1.4)
        pill_label(f, x, 404 - 13, "≥80ms", 6.5, fg=(10, 30, 10, 255), bg=(*GREEN, 235), anchor="c")
    ph = 22 + 226 * (t / SECONDS)
    line(f, [(ph, 408), (ph, 454)], (255, 255, 255, 255), 1.2)
    text(f, (20, 444), "WAVEFORM", "mono", 6, (255, 255, 255, 120))
    pill_label(f, 14, 14, f"ZOOM {z:.2f}x", 7, anchor="l")
    return f.final()


def corte_live_viral(i: int) -> Image.Image:
    """A podcast set cut on the beat: wide and 1.40x close-ups, word by word captions, a running timecode."""
    t = i / FPS
    size = VERTICAL
    scene = Frame.new(size)
    scene.img = vgradient(size, (22, 20, 34), (10, 10, 16))
    comp(scene.img, radial(size, (60, 150), 150, (120, 60, 220), 0.45))
    comp(scene.img, radial(size, (230, 210), 150, (240, 60, 120), 0.35))
    # neon sign and shelves
    rrect(scene, (28, 52, 112, 80), 14, outline=(255, 90, 170, 200), width=2.2)
    text(scene, (70, 66), "ON AIR", "sans", 12, (255, 140, 200, 230), anchor="mm")
    for k in range(4):
        rrect(scene, (168 + k * 20, 100 - (k % 2) * 8, 182 + k * 20, 128), 2, fill=(60 + k * 30, 50, 90, 200))
    rrect(scene, (150, 128, 262, 132), 1, fill=(80, 70, 110, 220))
    speaker(scene, 135, 470, 1.45, body=(34, 30, 48), rim=(255, 110, 190), rim_side=-1)
    # the microphone on its arm
    line(scene, [(40, 300), (82, 336), (104, 356)], (40, 40, 46, 255), 5)
    rrect(scene, (92, 338, 122, 392), 14, fill=(26, 26, 30, 255), outline=(90, 90, 100, 255), width=1.4)

    cuts = [0.0, 1.25, 2.5, 3.75]
    shot = max(k for k, c in enumerate(cuts) if t >= c)
    close = shot % 2 == 1
    z = 1.40 if close else 1.0
    z *= 1 + 0.03 * ease_out(span(t, cuts[shot], cuts[shot] + 1.25))  # a slow push inside each shot
    cam = zoom(scene.img, z, 135, 250 if close else 240)
    f = Frame(size[0], size[1], cam)
    # the cut's pulse: a flash and a punch that settles
    since = t - cuts[shot]
    if shot > 0 and since < 0.15:
        flash = f.layer()
        rrect(flash, (0, 0, 270, 480), 0, fill=(255, 255, 255, int(110 * (1 - since / 0.15))))
        f.paste(flash)

    # the hook over the head, the word being said lit up
    lines = [["ISSO", "MUDOU", "TUDO"], ["NINGUÉM", "TE", "CONTA"], ["O", "PRIMEIRO", "PASSO"], ["É", "AGORA", "OU", "NUNCA"]]
    words = lines[shot]
    per = 1.25 / len(words)
    active = min(len(words) - 1, int(since / per))
    y = 168
    gap = 10
    fs = 22.0
    while sum(text_w(w, "sans", fs) for w in words) + gap * (len(words) - 1) > 228:
        fs -= 1
    sizes = [text_w(w, "sans", fs) for w in words]
    total = sum(sizes) + gap * (len(words) - 1)
    x = 135 - total / 2
    pop = ease_out_back(span(since, 0, 0.18))
    for k, w in enumerate(words):
        wd = sizes[k]
        if k == active:
            rrect(f, (x - 4, y - fs * 0.68, x + wd + 4, y + fs * 0.68), 6, fill=(250, 220, 40, 255))
            text(f, (x + wd / 2, y + 1), w, "sans", fs * (0.9 + 0.1 * pop), (16, 16, 16, 255), anchor="mm")
        else:
            text(f, (x + wd / 2 + 1.5, y + 2.5), w, "sans", fs, (0, 0, 0, 160), anchor="mm")
            text(f, (x + wd / 2, y + 1), w, "sans", fs, (*WHITE, 255), anchor="mm")
        x += wd + gap
    # timecode, recording dot and the zoom's delta
    rrect(f, (12, 12, 112, 32), 10, fill=(8, 8, 10, 190))
    if int(t * 2) % 2 == 0:
        ellipse(f, (19, 18, 27, 26), fill=(255, 64, 64, 255))
    text(f, (33, 22), f"00:0{int(t)}", "mono", 10, (*WHITE, 255), anchor="lm")
    text(f, (70, 22), f"/ 00:05", "mono", 8, (255, 255, 255, 150), anchor="lm")
    pulse = 1 - span(since, 0, 0.5)
    label = "1.40x" if close else "1.00x"
    bg = mix((20, 20, 24), (250, 220, 40), pulse if close else 0)
    rrect(f, (204, 12, 258, 32), 10, fill=(*bg, 220))
    text(f, (231, 22), label, "mono", 10, (16, 16, 16, 255) if close and pulse > 0.5 else (*WHITE, 255), anchor="mm")
    # cut marks on a strip at the foot
    rrect(f, (14, 446, 256, 462), 8, fill=(8, 8, 10, 180))
    for c in cuts[1:]:
        x = 18 + 234 * c / SECONDS
        line(f, [(x, 448), (x, 460)], (250, 220, 40, 255), 1.6)
    line(f, [(18 + 234 * t / SECONDS, 444), (18 + 234 * t / SECONDS, 464)], (*WHITE, 255), 1.4)
    return f.final()


def project(x, y, z, cx, cy, fov=320):
    k = fov / (fov + z)
    return cx + x * k, cy + y * k


_room_cache: dict[tuple[int, int], Image.Image] = {}


def studio_room(size: tuple[int, int]) -> Image.Image:
    """The dark studio with its floor grid: far away, so the camera's swing hardly moves it (drawn once)."""
    if size not in _room_cache:
        f = Frame.new(size)
        f.img = vgradient(size, (10, 12, 20), (4, 4, 8))
        comp(f.img, radial(size, (135, 170), 190, (70, 110, 255), 0.32))
        horizon = 290
        for k in range(-10, 11):
            x0 = 135 + k * 34
            line(f, [(135 + (x0 - 135) * 0.18, horizon), (x0 + (x0 - 135) * 2.2, 480)], (90, 120, 255, 70), 1)
        for k in range(9):
            y = horizon + (480 - horizon) * ((k / 8) ** 1.8)
            line(f, [(0, y), (270, y)], (90, 120, 255, int(30 + 50 * k / 8)), 1)
        _room_cache[size] = f.img
    return _room_cache[size].copy()


def edicao_3d_cinema(i: int) -> Image.Image:
    """A dark studio grid, a glass card turning in 3D behind the speaker, the camera orbiting with parallax."""
    t = i / FPS
    size = VERTICAL
    orbit = math.sin(t / SECONDS * math.tau) * 0.5 + (t / SECONDS - 0.5) * 0.6  # a slow swing of the camera
    f = Frame(size[0], size[1], studio_room(size))

    # the glass card: a rectangle turning around its vertical axis, seen in perspective
    angle = t / SECONDS * math.tau * 0.9 + 0.4
    hw, hh = 70, 92
    ccx, ccy = 135 - orbit * 25, 170 + math.sin(t * 2.2) * 6
    corners = []
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        x, y = sx * hw, sy * hh
        xr = x * math.cos(angle)
        zr = x * math.sin(angle) + 40
        corners.append(project(xr, y, zr, ccx, ccy))
    facing = abs(math.cos(angle))
    glass = f.layer()
    poly(glass, corners, fill=(150, 190, 255, int(40 + 60 * facing)))
    line(glass, corners + [corners[0]], (210, 230, 255, int(120 + 100 * facing)), 1.6)
    # a highlight sweeping across the glass as it turns
    sweep = (math.sin(angle * 1.3) + 1) / 2
    a, b, c, d = corners
    p0 = (lerp(a[0], b[0], sweep), lerp(a[1], b[1], sweep))
    p1 = (lerp(d[0], c[0], clamp(sweep - 0.25)), lerp(d[1], c[1], clamp(sweep - 0.25)))
    line(glass, [p0, p1], (255, 255, 255, 170), 5)
    glass.img = glass.img.filter(ImageFilter.GaussianBlur(S(0.6)))
    f.paste(glass)
    # a chrome sphere orbiting the card
    oa = t / SECONDS * math.tau * 1.4
    ox, oz = math.cos(oa) * 105, math.sin(oa) * 60
    sx, sy = project(ox, -40 + math.sin(oa) * 12, oz, ccx, ccy)
    r = 13 * 320 / (320 + oz)
    sphere = f.layer()
    ellipse(sphere, (sx - r, sy - r, sx + r, sy + r), fill=(170, 180, 205, 255))
    ellipse(sphere, (sx - r * 0.5, sy - r * 0.7, sx + r * 0.1, sy - r * 0.1), fill=(255, 255, 255, 230))
    ellipse(sphere, (sx - r * 0.2, sy + r * 0.2, sx + r * 0.9, sy + r * 0.95), fill=(70, 80, 110, 160))
    blur_dx = -math.sin(oa) * 9
    sphere.img = motion_blur(sphere.img, blur_dx, 0, steps=6)
    if oz > 0:  # behind the card and the speaker: drawn now, seen through the glass
        f.paste(sphere, 0.55)
    speaker(f, 135 + round(orbit * 6), 478, 1.5, body=(18, 20, 30), rim=(120, 170, 255), rim_side=-1)
    if oz <= 0:
        f.paste(sphere)

    # kinetic word lockup over the scene
    p1 = ease_out(span(t, 0.4, 1.0))
    p2 = ease_out(span(t, 0.9, 1.5))
    out = ease_in_out(span(t, 4.3, 4.9))
    lock = f.layer()
    text(lock, (135, 60 - (1 - p1) * 14 - out * 10), "PREMIUM", "sans", 34, (*WHITE, int(255 * p1 * (1 - out))), anchor="mm")
    text(lock, (135, 92 + (1 - p2) * 14), "em três dimensões", "serif-italic", 16, (160, 195, 255, int(255 * p2 * (1 - out))), anchor="mm")
    lock.img = motion_blur(lock.img, 0, (1 - p1) * 10, steps=5)
    f.paste(lock)
    corner_ticks(f, 12, 12, (255, 255, 255, 110))
    pill_label(f, 258, 14, "CAM 3D", 7, anchor="r")
    pill_label(f, 12, 452, "GPU", 7, fg=(10, 10, 10, 255), bg=(160, 195, 255, 230), anchor="l")
    return f.final()


def tela_dividida_motion(i: int) -> Image.Image:
    """Motion graphics on top, the speaker below with the head crossing the seam, captions at the chin."""
    t = i / FPS
    size = VERTICAL
    f = Frame.new(size)
    seam = 220
    # top half: a chart building itself
    top = Frame(270, seam, vgradient((270, seam), (246, 244, 236), (232, 228, 216)))
    text(top, (16, 22), "CRESCIMENTO", "mono", 8, (80, 80, 80, 255), anchor="lm")
    val = int(248 * ease_out(span(t, 0.2, 2.4)))
    text(top, (16, 50), f"+{val}%", "sans", 30, (20, 20, 20, 255), anchor="lm")
    bars = [0.25, 0.38, 0.33, 0.52, 0.61, 0.78, 0.95]
    for k, b in enumerate(bars):
        g = ease_out_back(span(t, 0.3 + k * 0.16, 0.9 + k * 0.16))
        x = 18 + k * 34
        hgt = b * 110 * g
        color = (30, 30, 30, 255) if k < len(bars) - 1 else (*LIME, 255)
        rrect(top, (x, seam - 16 - hgt, x + 24, seam - 16), 4, fill=color)
    # a line over the bars, drawn left to right
    pts = [(30 + k * 34, seam - 16 - b * 110 - 12) for k, b in enumerate(bars)]
    reach = ease_in_out(span(t, 1.4, 3.0)) * (len(pts) - 1)
    shown = [pts[0]]
    for k in range(1, len(pts)):
        if reach >= k:
            shown.append(pts[k])
        elif reach > k - 1:
            q = reach - (k - 1)
            shown.append((lerp(pts[k - 1][0], pts[k][0], q), lerp(pts[k - 1][1], pts[k][1], q)))
            break
    if len(shown) > 1:
        line(top, shown, (230, 70, 50, 255), 2.2)
        hx, hy = shown[-1]
        ellipse(top, (hx - 3.5, hy - 3.5, hx + 3.5, hy + 3.5), fill=(230, 70, 50, 255))
    comp(f.img, top.img, (0, 0))

    # bottom half: the speaker, whose head comes up over the seam (a cut-out on top of the graphic)
    bottom = Frame(270, 480, vgradient((270, 480), (40, 44, 52), (16, 18, 22)))
    comp(bottom.img, radial((270, 480), (200, 300), 150, (255, 180, 110), 0.3))
    sway = math.sin(t * 2.4) * 2
    body = Frame(270, 480, Image.new("RGBA", (270 * SS, 480 * SS), (0, 0, 0, 0)))
    speaker(body, 135 + sway, 486, 1.75, body=(34, 36, 44), rim=(255, 200, 140), rim_side=1)
    lower = bottom.img.crop((0, seam * SS, 270 * SS, 480 * SS))
    f.img.paste(lower, (0, seam * SS))
    # the person: the whole figure, so the head is drawn above the seam over the chart
    comp(f.img, body.img)
    line(f, [(0, seam), (270, seam)], (255, 255, 255, 230), 1.6)

    # captions at chin level, one phrase at a time, the spoken word lit
    phrases = [["Os", "números", "mostram"], ["o", "que", "funciona"], ["de", "verdade"]]
    k = min(len(phrases) - 1, int(t / (SECONDS / len(phrases))))
    words = phrases[k]
    local = t - k * (SECONDS / len(phrases))
    active = min(len(words) - 1, int(local / (SECONDS / len(phrases) / len(words))))
    sizes = [text_w(w, "sans", 19) for w in words]
    gap = 6
    x = 135 - (sum(sizes) + gap * (len(words) - 1)) / 2
    y = 378
    for j, w in enumerate(words):
        color = LIME if j == active else WHITE
        text(f, (x + 1, y + 2), w, "sans", 19, (0, 0, 0, 170), anchor="lm")
        text(f, (x, y), w, "sans", 19, (*color, 255), anchor="lm")
        x += sizes[j] + gap
    corner_ticks(f, 10, 10, (255, 255, 255, 120))
    return f.final()


def motion_kinetic_type(i: int) -> Image.Image:
    """16:9 stage switching light and dark on whip cuts, typed kinetic words with a cursor, a speed-ramp HUD."""
    t = i / FPS
    size = WIDE
    cuts = [1.7, 3.4]
    stage = sum(1 for c in cuts if t >= c)
    dark = stage % 2 == 0
    bg = (12, 12, 14) if dark else (244, 242, 236)
    fg = WHITE if dark else INK
    f = Frame.new(size, bg)
    if dark:
        comp(f.img, radial(size, (220, 110), 200, (196, 240, 90), 0.18))
    phrases = ["menos é", "mais rápido", "e marcante"]
    big = ["MAIS", "RITMO", "AGORA"]
    start = [0.0, 1.7, 3.4][stage]
    local = t - start
    small = phrases[stage]
    typed = small[: int(clamp(local / 0.7) * len(small) + 0.001)]
    text(f, (40, 78), typed, "regular", 17, (*fg, 230), anchor="ls")
    if int(t * 4) % 2 == 0 or local < 0.7:
        cx = 40 + text_w(typed, "regular", 17) + 2
        rrect(f, (cx, 63, cx + 2.4, 82), 1, fill=(*LIME, 255) if dark else (20, 20, 20, 255))
    lay = f.layer()
    p = ease_out_back(span(local, 0.55, 0.95))
    word = big[stage]
    sz = 64 * (0.82 + 0.18 * p)
    # glow under the word on the dark stage
    if dark and p > 0:
        glow = f.layer()
        text(glow, (40, 140), word, "sans", sz, (*LIME, int(150 * clamp(p))), anchor="lm")
        glow.img = glow.img.filter(ImageFilter.GaussianBlur(S(6)))
        f.paste(glow)
    text(lay, (40 - (1 - clamp(p)) * 30, 140), word, "sans", sz, (*(LIME if dark else INK), int(255 * clamp(p * 1.5))), anchor="lm")
    vel = (1 - clamp(p)) * 40
    lay.img = motion_blur(lay.img, vel, 0, steps=7)
    f.paste(lay)

    # whip: a hard horizontal smear around each cut
    for c in cuts:
        d = t - c
        if -0.14 <= d < 0.14:
            amount = 1 - abs(d) / 0.14
            f.img = motion_blur(f.img, 120 * amount, 0, steps=9)
            streak = f.layer()
            for k in range(6):
                y = 30 + k * 34
                line(streak, [(0, y), (440, y)], (*(WHITE if dark else INK), int(60 * amount)), 2)
            f.paste(streak)

    # the speed-ramp HUD: speed over time, 1.0x -> 4.0x -> 0.5x, and where the clip is now
    hx0, hy0, hx1, hy1 = 250, 178, 426, 236
    rrect(f, (hx0, hy0, hx1, hy1), 8, fill=(*((24, 24, 28) if dark else (230, 228, 220)), 235), outline=(*fg, 50), width=1)

    def speed(u: float) -> float:
        if u < 0.35:
            return lerp(1.0, 4.0, ease_in_out(u / 0.35))
        if u < 0.6:
            return 4.0
        return lerp(4.0, 0.5, ease_in_out((u - 0.6) / 0.4))

    def gy(v: float) -> float:
        return hy1 - 10 - (v - 0.5) / 3.5 * (hy1 - hy0 - 22)

    pts = [(hx0 + 10 + k / 40 * (hx1 - hx0 - 20), gy(speed(k / 40))) for k in range(41)]
    line(f, pts, (*fg, 90), 1.4)
    u = (t % SECONDS) / SECONDS
    upto = [pt for k, pt in enumerate(pts) if k / 40 <= u]
    if len(upto) > 1:
        line(f, upto, (*(LIME if dark else (40, 120, 40)), 255), 2)
    dx, dy = hx0 + 10 + u * (hx1 - hx0 - 20), gy(speed(u))
    ellipse(f, (dx - 3, dy - 3, dx + 3, dy + 3), fill=(*(LIME if dark else (40, 120, 40)), 255))
    text(f, (hx0 + 8, hy0 + 9), "SPEED RAMP", "mono", 6.5, (*fg, 150), anchor="lm")
    text(f, (hx1 - 8, hy0 + 9), f"{speed(u):.1f}x", "mono", 8, (*fg, 255), anchor="rm")
    text(f, (hx0 + 12, gy(1.0) - 7), "1.0x", "mono", 6, (*fg, 130), anchor="lm")
    text(f, (hx0 + 10 + 0.47 * (hx1 - hx0 - 20), gy(4.0) + 8), "4.0x", "mono", 6, (*fg, 130), anchor="mm")
    text(f, (hx1 - 12, gy(0.5) - 7), "0.5x", "mono", 6, (*fg, 130), anchor="rm")
    return f.final()


_paper_cache: dict[tuple[int, int], Image.Image] = {}


def paper(size: tuple[int, int]) -> Image.Image:
    """Warm paper with fibres, the same on every frame (a GIF keeps what doesn't change)."""
    if size not in _paper_cache:
        w, h = size
        rng = np.random.default_rng(7)
        base = np.ones((h * SS, w * SS, 3), np.float32) * np.array([236, 226, 205], np.float32)
        noise = rng.normal(0, 1, (h * SS // 4, w * SS // 4)).astype(np.float32)
        noise = np.asarray(
            Image.fromarray(((noise * 18) + 128).clip(0, 255).astype(np.uint8)).resize((w * SS, h * SS), Image.BICUBIC),
            np.float32,
        )
        base += (noise[..., None] - 128) * 0.35
        yy, xx = np.mgrid[0 : h * SS, 0 : w * SS].astype(np.float32)
        vig = 1 - 0.18 * (((xx / (w * SS) - 0.5) ** 2 + (yy / (h * SS) - 0.5) ** 2) * 2)
        base *= vig[..., None]
        _paper_cache[size] = Image.fromarray(base.clip(0, 255).astype(np.uint8), "RGB")
    return _paper_cache[size].copy()


def editorial_papel(i: int) -> Image.Image:
    """Paper, a cut-out photo drifting in parallax, a red marker circling the headline and drawing an arrow."""
    t = i / FPS
    size = VERTICAL
    f = Frame(270, 480, paper(size))
    drift = ease_in_out(t / SECONDS)
    # tape and a second scrap behind, moving slower (parallax)
    scrap = f.layer()
    poly(scrap, [(150 - drift * 6, 250), (262 - drift * 6, 236), (268 - drift * 6, 330), (158 - drift * 6, 344)], fill=(214, 200, 172, 255))
    for k in range(5):
        line(scrap, [(160 - drift * 6, 262 + k * 14), (252 - drift * 6, 250 + k * 14)], (120, 110, 90, 120), 1)
    f.paste(scrap)
    # the photo: a cut-out with a white border and a shadow, rotated, moving faster than the paper
    ph = Frame(140, 170, Image.new("RGBA", (140 * SS, 170 * SS), (0, 0, 0, 0)))
    rrect(ph, (0, 0, 140, 170), 2, fill=(252, 250, 244, 255))
    inner = Frame(124, 128, vgradient((124, 128), (150, 175, 190), (90, 100, 110)))
    speaker(inner, 62, 140, 0.72, body=(40, 36, 34), rim=(255, 230, 190), rim_side=1)
    comp(ph.img, inner.img, (S(8), S(8)))
    text(ph, (70, 154), "ARQUIVO 1998", "mono", 7, (60, 60, 60, 255), anchor="mm")
    angle = -6 + drift * 4
    rot = ph.img.rotate(angle, resample=Image.BICUBIC, expand=True)
    shadow = Image.new("RGBA", rot.size, (0, 0, 0, 0))
    shadow.putalpha(rot.getchannel("A").point(lambda a: int(a * 0.35)))
    shadow = shadow.filter(ImageFilter.GaussianBlur(S(4)))
    px, py = 30 + drift * 18, 196 - drift * 10
    comp(f.img, shadow, (S(px + 4), S(py + 6)))
    comp(f.img, rot, (S(px), S(py)))
    # tape over the photo's corner
    poly(f, [(px + 40, py - 6), (px + 96, py - 14), (px + 100, py + 6), (px + 44, py + 14)], fill=(250, 240, 200, 170))

    # the headline in a serif, set in place
    head_in = ease_out(span(t, 0.1, 0.7))
    text(f, (24, 70 + (1 - head_in) * 8), "A história", "serif", 30, (24, 22, 20, int(255 * head_in)))
    text(f, (24, 104 + (1 - head_in) * 8), "por trás", "serif", 30, (24, 22, 20, int(255 * head_in)))
    text(f, (24, 52), "EDIÇÃO Nº 12", "mono", 7.5, (150, 40, 30, int(255 * head_in)))
    # the marker: a hand drawn ellipse around "história", drawn stroke by stroke, then an arrow to the photo
    red = (214, 38, 30, 235)
    prog = ease_in_out(span(t, 1.0, 2.2))
    if prog > 0:
        pts = []
        steps = int(60 * prog) + 1
        for k in range(steps):
            a = -2.6 + k / 60 * (math.tau + 0.5)
            wob = 1 + 0.04 * math.sin(a * 3)
            pts.append((86 + math.cos(a) * 64 * wob, 90 + math.sin(a) * 22 * wob))
        if len(pts) > 1:
            line(f, pts, red, 2.6)
    arrow = ease_in_out(span(t, 2.3, 3.1))
    if arrow > 0:
        a0, a1 = (160, 112), (118, 204)
        ctrl = (190, 160)
        pts = []
        for k in range(int(30 * arrow) + 1):
            q = k / 30
            x = (1 - q) ** 2 * a0[0] + 2 * (1 - q) * q * ctrl[0] + q * q * a1[0]
            y = (1 - q) ** 2 * a0[1] + 2 * (1 - q) * q * ctrl[1] + q * q * a1[1]
            pts.append((x, y))
        if len(pts) > 1:
            line(f, pts, red, 2.4)
        if arrow >= 1:
            line(f, [(126, 196), (118, 204), (130, 207)], red, 2.4)
    note = ease_out(span(t, 3.2, 3.8))
    if note > 0:
        text(f, (196, 140), "aqui!", "serif-italic", 16 * (0.8 + 0.2 * note), (214, 38, 30, int(255 * note)), anchor="mm")
    # a caption block at the foot, typed like a column
    cap = ease_out(span(t, 3.4, 4.2))
    rrect(f, (24, 402, 24 + 222 * cap, 406), 1, fill=(24, 22, 20, 255))
    text(f, (24, 416), "Recortes, textura e ritmo", "regular", 11, (40, 36, 32, int(255 * cap)))
    text(f, (24, 432), "de revista em cada cena.", "regular", 11, (40, 36, 32, int(255 * cap)))
    return f.final()


def perspective_coeffs(src, dst):
    """Coefficients for Image.transform(PERSPECTIVE) that send each `dst` corner to its `src` corner."""
    a = []
    for (x, y), (u, v) in zip(dst, src):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y])
    b = np.array([c for p in src for c in p], np.float64)
    return np.linalg.solve(np.array(a, np.float64), b).tolist()


_ui_cache: dict[str, Image.Image] = {}


def ui_card() -> Image.Image:
    """A product's screen: a window with a sidebar, a chart and cards (drawn once)."""
    if "ui" not in _ui_cache:
        w, h = 300, 190
        f = Frame(w, h, Image.new("RGBA", (w * SS, h * SS), (0, 0, 0, 0)))
        rrect(f, (0, 0, w, h), 12, fill=(22, 24, 30, 255), outline=(255, 255, 255, 40), width=1)
        for k, c in enumerate(((255, 95, 86), (255, 189, 46), (39, 201, 63))):
            ellipse(f, (10 + k * 11, 8, 17 + k * 11, 15), fill=(*c, 255))
        rrect(f, (0, 24, 62, h), 0, fill=(28, 30, 38, 255))
        for k in range(5):
            rrect(f, (10, 36 + k * 18, 52 - (k % 2) * 10, 44 + k * 18), 3, fill=(255, 255, 255, 50 if k else 120))
        rrect(f, (74, 34, 290, 104), 8, fill=(32, 34, 44, 255))
        pts = [(84 + k * 18, 92 - 40 * (0.3 + 0.7 * abs(math.sin(k * 0.6)) * (k / 11))) for k in range(12)]
        line(f, pts, (*LIME, 255), 2)
        for k in range(3):
            x0 = 74 + k * 74
            rrect(f, (x0, 114, x0 + 66, 180), 8, fill=(32, 34, 44, 255))
            rrect(f, (x0 + 8, 124, x0 + 40, 130), 3, fill=(255, 255, 255, 110))
            text(f, (x0 + 8, 150), ["98%", "2.4k", "+31"][k], "sans", 15, (*WHITE, 255), anchor="lm")
        _ui_cache["ui"] = f.img
    return _ui_cache["ui"]


def promo_lancamento(i: int) -> Image.Image:
    """16:9: the product's screen in perspective pushed in, a light sweep with motion blur, a speed-ramp timeline."""
    t = i / FPS
    size = WIDE
    f = Frame.new(size, (6, 6, 8))
    comp(f.img, radial(size, (220, 110), 220, (80, 90, 160), 0.2))
    # speed ramp on the push: slow, fast through the middle, slow again, landing before the end card
    u = t / SECONDS
    m = span(t, 0.0, 3.9)
    ramp = 0.5 - 0.5 * math.cos(math.pi * m)
    ramp = lerp(m, ramp, 0.85)
    push = lerp(0.7, 1.04, ramp)
    tilt = lerp(0.34, 0.06, ramp)
    card = ui_card()
    cw, ch = card.size
    cx, cy = 220 * SS, 118 * SS
    half_w, half_h = cw / 2 * push * 0.95, ch / 2 * push * 0.95
    # the far side (right) shrinks: a turn around the vertical axis
    far = 1 - tilt
    dst = [
        (cx - half_w, cy - half_h),
        (cx + half_w * (1 - tilt * 0.3), cy - half_h * far),
        (cx + half_w * (1 - tilt * 0.3), cy + half_h * far),
        (cx - half_w, cy + half_h),
    ]
    src = [(0, 0), (cw, 0), (cw, ch), (0, ch)]
    coeffs = perspective_coeffs(src, dst)
    warped = card.transform(f.img.size, Image.PERSPECTIVE, coeffs, Image.BICUBIC)
    # its shadow
    sh = Image.new("RGBA", f.img.size, (0, 0, 0, 0))
    sh.putalpha(warped.getchannel("A").point(lambda a: int(a * 0.5)))
    sh = sh.filter(ImageFilter.GaussianBlur(S(4)))
    comp(f.img, sh, (0, S(6)))
    # motion blur of the push while it is fastest
    vel = abs(math.sin(math.pi * m)) * 10 if m < 1 else 0
    warped = motion_blur(warped, vel * 0.6, vel * 0.25, steps=5) if vel > 7 else warped
    comp(f.img, warped)
    # light sweep across, a diagonal band, smeared along its path
    sweep = f.layer()
    sx = lerp(-120, 560, span(t, 1.2, 2.6))
    poly(sweep, [(sx, 0), (sx + 46, 0), (sx - 54, 248), (sx - 100, 248)], fill=(255, 255, 255, 70))
    poly(sweep, [(sx + 14, 0), (sx + 24, 0), (sx - 76, 248), (sx - 86, 248)], fill=(255, 255, 255, 120))
    sweep.img = motion_blur(sweep.img, 40, 0, steps=6)
    mask = warped.getchannel("A")
    band = Image.new("RGBA", f.img.size, (0, 0, 0, 0))
    band.paste(sweep.img, (0, 0), mask)
    comp(f.img, band)
    text(f, (16, 14), "LANÇAMENTO", "mono", 7, (255, 255, 255, 170), anchor="lm")
    # the end card: the screen sinks under a scrim and the line comes up
    p = ease_out(span(t, 3.9, 4.4))
    if p > 0:
        scrim = f.layer()
        rrect(scrim, (0, 0, 440, 248), 0, fill=(6, 6, 8, int(170 * p)))
        f.paste(scrim)
        title = f.layer()
        text(title, (220, 104 + (1 - p) * 10), "Novo, de verdade", "sans", 26, (*WHITE, int(255 * p)), anchor="mm")
        text(title, (220, 130 + (1 - p) * 10), "disponível hoje", "serif-italic", 14, (*LIME, int(255 * p)), anchor="mm")
        title.img = motion_blur(title.img, 0, (1 - p) * 12, steps=5)
        f.paste(title)
    # the timeline with the speed ramp marked
    x0, x1, y = 24, 416, 232
    rrect(f, (x0, y - 8, x1, y + 8), 8, fill=(18, 18, 22, 230), outline=(255, 255, 255, 30), width=1)
    rrect(f, (x0 + 4, y - 4, x0 + 4 + (x1 - x0 - 8) * 0.3, y + 4), 4, fill=(90, 90, 110, 255))
    rrect(f, (x0 + 4 + (x1 - x0 - 8) * 0.3, y - 4, x0 + 4 + (x1 - x0 - 8) * 0.7, y + 4), 4, fill=(*LIME, 255))
    rrect(f, (x0 + 4 + (x1 - x0 - 8) * 0.7, y - 4, x1 - 4, y + 4), 4, fill=(90, 90, 110, 255))
    text(f, (x0 + 4 + (x1 - x0 - 8) * 0.5, y - 16), "RAMP 4x", "mono", 7, (*LIME, 255), anchor="mm")
    hx = x0 + 4 + (x1 - x0 - 8) * u
    line(f, [(hx, y - 12), (hx, y + 12)], (*WHITE, 255), 1.6)
    return f.final()


def grade(img: Image.Image, warm: bool) -> Image.Image:
    a = np.asarray(img).astype(np.float32)
    rgb = a[..., :3]
    if warm:
        # a film LUT: lifted blacks, warm mids, softer contrast
        rgb = 18 + rgb * 0.92
        rgb[..., 0] *= 1.1
        rgb[..., 1] *= 1.02
        rgb[..., 2] *= 0.82
    else:
        # flat, as the camera recorded it (log)
        lum = rgb.mean(axis=2, keepdims=True)
        rgb = 70 + (lum + (rgb - lum) * 0.55) * 0.55
    a[..., :3] = rgb.clip(0, 255)
    return Image.fromarray(a.astype(np.uint8), img.mode)


def depoimento_historia(i: int) -> Image.Image:
    """16:9 testimonial: CAM A to CAM B on a J-cut, a warm LUT wiping over the flat log, a lower third, a LUFS meter."""
    t = i / FPS
    size = WIDE
    cut = 2.5
    cam_b = t >= cut
    f = Frame.new(size)
    f.img = vgradient(size, (120, 104, 90), (60, 50, 44))
    comp(f.img, radial(size, (340, 60), 200, (255, 220, 170), 0.5))
    # a bookshelf and a plant in the room
    for k in range(6):
        rrect(f, (300 + k * 18, 70 - (k % 3) * 6, 312 + k * 18, 120), 2, fill=(*mix((90, 60, 40), (40, 70, 90), k / 5), 255))
    rrect(f, (290, 120, 420, 126), 1, fill=(70, 50, 36, 255))
    ellipse(f, (40, 60, 100, 130), fill=(60, 90, 60, 220))
    rrect(f, (58, 120, 82, 170), 4, fill=(110, 80, 60, 255))
    if cam_b:
        speaker(f, 180, 262, 1.25, body=(52, 64, 80), rim=(255, 220, 170), rim_side=1)
        img = zoom(f.img, 1.35, 190, 150)
    else:
        speaker(f, 215, 262, 0.95, body=(52, 64, 80), rim=(255, 220, 170), rim_side=-1)
        img = f.img
    # the wipe: graded on the left of the line, flat log on the right
    wipe = 440 * ease_in_out(span(t, 0.3, 4.4))
    warm = grade(img, True)
    flat = grade(img, False)
    out = flat.copy()
    out.paste(warm.crop((0, 0, S(wipe), S(248))), (0, 0))
    f.img = out
    line(f, [(wipe, 0), (wipe, 248)], (255, 255, 255, 220), 1.4)
    if 8 < wipe < 432:
        pill_label(f, wipe - 4, 10, "LUT", 6.5, anchor="r")
        pill_label(f, wipe + 4, 10, "LOG", 6.5, anchor="l")
    # camera label
    label = "CAM B" if cam_b else "CAM A"
    rrect(f, (12, 10, 62, 26), 8, fill=(10, 10, 10, 190))
    ellipse(f, (18, 15, 24, 21), fill=(255, 64, 64, 255) if int(t * 2) % 2 == 0 else (120, 30, 30, 255))
    text(f, (28, 18), label, "mono", 7.5, (*WHITE, 255), anchor="lm")
    # lower third
    p = ease_out(span(t, 0.6, 1.2)) * (1 - ease_in_out(span(t, 4.5, 4.95)))
    lx = 16 - (1 - p) * 40
    rrect(f, (lx, 150, lx + 150, 186), 6, fill=(16, 14, 12, int(215 * p)))
    rrect(f, (lx, 150, lx + 3, 186), 1, fill=(*GOLD, int(255 * p)))
    text(f, (lx + 10, 162), "Marina Alves", "sans", 11, (*WHITE, int(255 * p)), anchor="lm")
    text(f, (lx + 10, 176), "Cliente desde 2019", "regular", 8.5, (220, 210, 196, int(255 * p)), anchor="lm")
    # LUFS meter on the right
    mx, my0, my1 = 416, 40, 180
    rrect(f, (mx - 6, my0 - 4, mx + 14, my1 + 4), 6, fill=(10, 10, 10, 170))
    level = 0.62 + 0.12 * math.sin(t * 9) * math.sin(t * 2.3)
    lvl_y = my1 - (my1 - my0) * level
    rrect(f, (mx - 1, lvl_y, mx + 9, my1), 2, fill=(*GREEN, 255))
    target = my1 - (my1 - my0) * 0.68
    line(f, [(mx - 4, target), (mx + 12, target)], (*GOLD, 255), 1.4)
    text(f, (mx - 9, target), "-14", "mono", 6.5, (*GOLD, 255), anchor="rm")
    text(f, (mx + 4, my1 + 12), "LUFS", "mono", 6, (255, 255, 255, 170), anchor="mm")
    # the J-cut: B's audio starts before its picture
    x0, x1 = 16, 388
    tx = lambda s: x0 + (x1 - x0) * s / SECONDS  # noqa: E731
    yv, ya = 206, 224
    rrect(f, (x0, yv - 6, x1, ya + 8), 6, fill=(10, 10, 10, 190))
    rrect(f, (tx(0) + 2, yv - 3, tx(cut) - 1, yv + 4), 2, fill=(120, 150, 220, 255))
    rrect(f, (tx(cut) + 1, yv - 3, tx(5) - 2, yv + 4), 2, fill=(220, 150, 110, 255))
    lead = 0.6
    rrect(f, (tx(0) + 2, ya - 3, tx(cut - lead) - 1, ya + 4), 2, fill=(70, 100, 170, 255))
    rrect(f, (tx(cut - lead) + 1, ya - 3, tx(5) - 2, ya + 4), 2, fill=(170, 100, 70, 255))
    line(f, [(tx(cut - lead), ya + 6), (tx(cut - lead), yv - 4), (tx(cut), yv - 4)], (*GOLD, 255), 1.2)
    text(f, (tx(cut - lead) - 4, yv + 9), "J-CUT", "mono", 6, (*GOLD, 255), anchor="rm")
    hx = tx(t)
    line(f, [(hx, yv - 8), (hx, ya + 9)], (*WHITE, 255), 1.4)
    return f.final()


SCENES: dict[str, Callable[[int], Image.Image]] = {
    "edit-falando-premium": edit_falando_premium,
    "corte-live-viral": corte_live_viral,
    "edicao-3d-cinema": edicao_3d_cinema,
    "tela-dividida-motion": tela_dividida_motion,
    "motion-kinetic-type": motion_kinetic_type,
    "editorial-papel": editorial_papel,
    "promo-lancamento": promo_lancamento,
    "depoimento-historia": depoimento_historia,
}

# A GIF's colours: fewer where the whole picture moves keeps it small, more where gradients would band. No dither:
# a dither pattern changes on every frame and costs more than the bands it hides.
COLORS = {
    "edit-falando-premium": 56,
    "corte-live-viral": 64,
    "edicao-3d-cinema": 64,
    "tela-dividida-motion": 96,
    "motion-kinetic-type": 80,
    "editorial-papel": 64,
    "promo-lancamento": 48,
    "depoimento-historia": 96,
}


def encode_webp(frames_dir: Path, out: Path, is_wide: bool, in_fps: int = FPS) -> None:
    """Encodes a frame directory into an adaptive animated WebP strictly below 550 KB."""
    target_w, target_h = WIDE if is_wide else VERTICAL
    pattern = str(frames_dir / "f%03d.png")
    for quality in (72, 64, 56, 48, 40):
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-framerate", str(in_fps), "-i", pattern,
                "-vf", f"scale={target_w}:{target_h}:flags=lanczos",
                "-c:v", "libwebp", "-lossless", "0", "-quality", str(quality),
                "-compression_level", "6", "-loop", "0", "-preset", "picture",
                str(out),
            ],
            check=True,
        )
        if out.stat().st_size <= 550_000:
            break


def _resolve_custom_fonts(fonts_dirs: list[Path]) -> dict[str, Path]:
    wanted = {
        "satoshi_regular": ["Satoshi-Regular.otf"],
        "satoshi_bold": ["Satoshi-Bold.otf"],
        "satoshi_black": ["Satoshi-Black.otf"],
        "instrument": ["InstrumentSerif-Regular.ttf"],
        "instrument_italic": ["InstrumentSerif-Italic.ttf"],
        "inter_tight": ["InterTight.ttf"],
        "montserrat_eb": ["Montserrat-ExtraBold.ttf"],
        "dm_serif": ["DMSerifDisplay-Regular.ttf"],
        "dm_serif_italic": ["DMSerifDisplay-Italic.ttf"],
        "playfair_italic": ["PlayfairDisplay-Italic[wght].ttf"],
        "mono": ["JetBrainsMono.ttf", "DejaVuSansMono-Bold.ttf"],
    }
    resolved: dict[str, Path] = {}
    for key, names in wanted.items():
        for directory in fonts_dirs:
            if not directory.is_dir():
                continue
            for name in names:
                hit = next(directory.rglob(name), None)
                if hit is not None:
                    resolved[key] = hit
                    break
            if key in resolved:
                break
    return resolved


def _render_from_source(
    source_mp4: Path,
    ids: list[str],
    hero_3d: Path | None,
    ui_screen: Path | None,
    matte_model: Path | None,
    fonts_dirs: list[Path],
    keep_frames: bool,
) -> int:
    """Composes real-footage previews from a talking-head video and encodes lightweight animated WebPs."""
    import cv2  # type: ignore

    font_paths = _resolve_custom_fonts(fonts_dirs)

    def load_font(role: str, px: int) -> ImageFont.FreeTypeFont:
        path = font_paths.get(role)
        if path and path.exists():
            return ImageFont.truetype(str(path), max(8, round(px)))
        fallback = "mono" if role == "mono" else "serif-italic" if "italic" in role else "serif" if "serif" in role else "sans"
        return font(fallback, px / SS)

    def tracked_text(
        canvas: Image.Image,
        pos: tuple[float, float],
        value: str,
        role: str,
        px: int,
        fill: tuple[int, int, int, int],
        tracking_em: float = -0.025,
        anchor: str = "mm",
        stroke_width: int = 0,
        stroke_fill: tuple[int, int, int, int] = (0, 0, 0, 230),
        shadow_alpha: int = 0,
    ) -> None:
        fnt = load_font(role, px)
        track = px * tracking_em
        w = sum(fnt.getlength(ch) + (track if i < len(value) - 1 else 0.0) for i, ch in enumerate(value))
        asc, desc = fnt.getmetrics()
        h = asc + desc
        x0 = pos[0] - (w / 2.0 if anchor[0] == "m" else w if anchor[0] == "r" else 0.0)
        y0 = pos[1] - (h / 2.0 if anchor[1] == "m" else h if anchor[1] == "b" else 0.0)
        pad = max(12, stroke_width * 2 + 16)
        layer = Image.new("RGBA", (max(1, math.ceil(w) + pad * 2), max(1, math.ceil(h) + pad * 2)), (0, 0, 0, 0))
        dg = ImageDraw.Draw(layer)
        cx = float(pad)
        for ch in value:
            dg.text(
                (cx, pad),
                ch,
                font=fnt,
                fill=fill,
                stroke_width=stroke_width,
                stroke_fill=stroke_fill if stroke_width > 0 else None,
            )
            cx += fnt.getlength(ch) + track
        ox, oy = round(x0 - pad), round(y0 - pad)
        if shadow_alpha > 0:
            sh = Image.new("RGBA", layer.size, (8, 8, 12, 255))
            sh.putalpha(layer.split()[3].point(lambda a: int(a * shadow_alpha / 255)))
            canvas.alpha_composite(sh.filter(ImageFilter.GaussianBlur(5.0)), (ox, oy + 3))
        canvas.alpha_composite(layer, (ox, oy))

    def cinema_grade(rgb: np.ndarray) -> np.ndarray:
        a = np.clip(rgb.astype(np.float32) / 255.0, 0.0, 1.0)
        a = 0.72 * a + 0.28 * (a * a * (3.0 - 2.0 * a))
        lum = (0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2])[..., None]
        hi = np.clip((lum - 0.35) / 0.65, 0.0, 1.0)
        lo = np.clip((0.35 - lum) / 0.35, 0.0, 1.0)
        a[..., 0] += 0.045 * hi[..., 0] - 0.025 * lo[..., 0]
        a[..., 1] += 0.015 * hi[..., 0] - 0.005 * lo[..., 0]
        a[..., 2] += -0.035 * hi[..., 0] + 0.040 * lo[..., 0]
        return np.clip(a * 255.0, 0, 255)

    work_fps = 12
    n_frames = work_fps * SECONDS
    vw, vh = 540, 960
    ww, wh = 880, 496

    with tempfile.TemporaryDirectory(prefix="vt-src-") as tmp_root:
        tmp_dir = Path(tmp_root)
        src16_dir = tmp_dir / "src16"
        src16_b_dir = tmp_dir / "src16_b"
        src16_dir.mkdir()
        src16_b_dir.mkdir()
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-ss", "0.25", "-t", "5.0", "-i", str(source_mp4),
             "-vf", f"fps={work_fps},scale=1920:1080:flags=lanczos", "-frames:v", str(n_frames),
             str(src16_dir / "f%03d.png")],
            check=True,
        )
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-ss", "5.5", "-t", "2.6", "-i", str(source_mp4),
             "-vf", f"fps={work_fps},scale=1920:1080:flags=lanczos", "-frames:v", "30",
             str(src16_b_dir / "f%03d.png")],
            check=True,
        )

        # Auto-center 9:16 crop on speaker face
        clf = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
        centers = []
        for idx in (1, 20, 40):
            bgr = cv2.imread(str(src16_dir / f"f{idx:03d}.png"))
            faces = clf.detectMultiScale(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY), 1.1, 4, minSize=(80, 80))
            if len(faces) > 0:
                fx, _, fw, _ = max(faces, key=lambda r: r[2] * r[3])
                centers.append(fx + fw * 0.5)
        cx = float(np.median(centers)) if centers else 960.0
        x0 = round(max(0, min(1920 - 608, cx - 304)))

        frames_9 = [
            np.asarray(
                Image.open(src16_dir / f"f{i + 1:03d}.png").convert("RGB").crop((x0, 0, x0 + 608, 1080)).resize((vw, vh), Image.Resampling.LANCZOS),
                dtype=np.float32,
            )
            for i in range(n_frames)
        ]
        frames_16 = [
            np.asarray(Image.open(src16_dir / f"f{i + 1:03d}.png").convert("RGB").resize((ww, wh), Image.Resampling.LANCZOS), dtype=np.float32)
            for i in range(n_frames)
        ]
        frames_16_b = [
            np.asarray(Image.open(src16_b_dir / f"f{min(30, i + 1):03d}.png").convert("RGB").resize((ww, wh), Image.Resampling.LANCZOS), dtype=np.float32)
            for i in range(30)
        ]

        # Extract optional ONNX foreground mattes
        mattes = []
        if matte_model and matte_model.exists():
            import onnxruntime as ort  # type: ignore
            sess = ort.InferenceSession(str(matte_model), providers=["CPUExecutionProvider"])
            in_name = sess.get_inputs()[0].name
            is_birefnet = "birefnet" in matte_model.name.lower()
            mean = np.array([0.485, 0.456, 0.406] if is_birefnet else [0.5, 0.5, 0.5], dtype=np.float32).reshape(1, 3, 1, 1)
            std = np.array([0.229, 0.224, 0.225] if is_birefnet else [1.0, 1.0, 1.0], dtype=np.float32).reshape(1, 3, 1, 1)
            for rgb in frames_9:
                x = np.transpose(cv2.resize(rgb, (1024, 1024)) / 255.0, (2, 0, 1))[None, ...]
                out = sess.run(None, {in_name: ((x - mean) / std).astype(np.float32)})[0][0, 0]
                prob = (1.0 / (1.0 + np.exp(-np.clip(out, -30, 30)))) if is_birefnet else ((out - out.min()) / max(1e-6, out.max() - out.min()))
                mattes.append(cv2.resize(prob.astype(np.float32), (vw, vh), interpolation=cv2.INTER_CUBIC)[..., None])
        else:
            yy, xx = np.mgrid[0:vh, 0:vw].astype(np.float32)
            soft = np.clip(1.0 - np.sqrt(((xx - vw * 0.5) / 185.0) ** 2 + ((yy - vh * 0.45) / 360.0) ** 2), 0.0, 1.0)[..., None]
            mattes = [soft] * n_frames

        hero_files = sorted(hero_3d.glob("q_*.png")) if (hero_3d and hero_3d.exists()) else []
        ui_arr = None
        if ui_screen and ui_screen.exists():
            ui_im = Image.open(ui_screen).convert("RGB")
            uw, uh = ui_im.size
            ui_arr = np.asarray(ui_im.crop((int(uw * 0.14), int(uh * 0.05), uw, int(uh * 0.92))).resize((ww, wh), Image.Resampling.LANCZOS), dtype=np.float32)

        def zoom_arr(arr: np.ndarray, scale: float = 1.0, dx: float = 0.0, dy: float = 0.0) -> np.ndarray:
            h, w = arr.shape[:2]
            mat = np.float32([[scale, 0.0, (1.0 - scale) * w * 0.5 + dx], [0.0, scale, (1.0 - scale) * h * 0.5 + dy]])
            out = cv2.warpAffine(arr, mat, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101)
            return out[..., None] if arr.ndim == 3 and out.ndim == 2 else out

        for tid in ids:
            is_wide = tid in ("motion-kinetic-type", "promo-lancamento", "depoimento-historia")
            fdir = tmp_dir / f"out-{tid}"
            fdir.mkdir()
            for i in range(n_frames):
                t = i / work_fps
                if not is_wide:
                    rgb = cinema_grade(frames_9[i])
                    alpha = mattes[i]
                    if tid == "edit-falando-premium":
                        s = 1.0 + 0.065 * ease_in_out(span(t, 0.0, 4.9))
                        z = zoom_arr(rgb, s)
                        az = zoom_arr(alpha, s)
                        back = Image.fromarray(np.clip(z * 0.94, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        word = "PRECISÃO" if t < 2.42 else "PRESENÇA"
                        tracked_text(back, (vw * 0.5, 148), word, "instrument", 104, (236, 212, 162, 240), tracking_em=0.03, shadow_alpha=125)
                        comp = z * az + np.asarray(back.convert("RGB"), dtype=np.float32) * (1.0 - az)
                        im = Image.fromarray(np.clip(comp, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        tracked_text(im, (vw * 0.48, 635), "Cada corte cravado na onda", "inter_tight", 30, (246, 242, 234, 245), shadow_alpha=210)
                    elif tid == "corte-live-viral":
                        s = 1.12 if t < 1.35 else (1.28 if t < 3.1 else 1.18)
                        im = Image.fromarray(np.clip(zoom_arr(rgb, s), 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        tracked_text(im, (vw * 0.5, 642), "CORTE NO PICO", "montserrat_eb", 34, (232, 255, 71, 255), stroke_width=3)
                    elif tid == "edicao-3d-cinema":
                        lum = rgb.mean(axis=2, keepdims=True)
                        bg_navy = np.stack([lum[..., 0] * 0.28 + 6, lum[..., 0] * 0.48 + 14, lum[..., 0] * 0.92 + 34], axis=-1)
                        if i < len(hero_files):
                            hero = np.asarray(Image.open(hero_files[i]).convert("RGBA").resize((vw, vh), Image.Resampling.LANCZOS), dtype=np.float32)
                            ha = hero[..., 3:4] / 255.0
                            bg_navy = hero[..., :3] * ha + bg_navy * (1.0 - ha)
                        fg_z = zoom_arr(rgb, 1.03, dy=95.0)
                        az = zoom_arr(alpha, 1.03, dy=95.0)
                        bg_z = zoom_arr(bg_navy, 1.01, dy=40.0)
                        im = Image.fromarray(np.clip(fg_z * az + bg_z * (1.0 - az), 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        tracked_text(im, (vw * 0.5, 145), "Em profundidade real", "dm_serif_italic", 36, (244, 247, 255, 248), shadow_alpha=150)
                    elif tid == "tela-dividida-motion":
                        sp = zoom_arr(rgb, 1.04, dy=285.0)
                        sa = zoom_arr(alpha, 1.04, dy=285.0)
                        sp[: vh // 2] = np.full((vh // 2, vw, 3), (244, 239, 230), dtype=np.float32)
                        sp[: vh // 2] = sp[: vh // 2] * (1.0 - sa[: vh // 2]) + zoom_arr(rgb, 1.04, dy=285.0)[: vh // 2] * sa[: vh // 2]
                        im = Image.fromarray(np.clip(sp, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        val = round(312 * ease_out(span(t, 0.1, 2.2)))
                        tracked_text(im, (56, 168), f"+{val}%", "satoshi_black", 66, (22, 24, 30, 255), anchor="lm")
                        tracked_text(im, (vw * 0.5, 788), "Ritmo visual e presença", "satoshi_bold", 27, (246, 244, 238, 250), stroke_width=2)
                    else:  # editorial-papel
                        paper = Image.new("RGBA", (vw, vh), (242, 235, 221, 255))
                        crop_sp = Image.fromarray(rgb.astype(np.uint8), "RGB").resize((298, 344), Image.Resampling.LANCZOS)
                        card = Image.new("RGBA", (330, 420), (250, 247, 240, 255))
                        card.paste(crop_sp.convert("RGBA"), (16, 18))
                        rot = card.rotate(-3.5, expand=True, resample=Image.Resampling.BICUBIC)
                        paper.alpha_composite(rot, (round(vw * 0.52 - rot.width * 0.5), round(vh * 0.52 - rot.height * 0.5)))
                        tracked_text(paper, (62, 148), "COMO PRENDER", "dm_serif", 42, (26, 24, 22, 250), anchor="lm")
                        im = paper
                else:
                    if tid == "motion-kinetic-type":
                        bg_c = (244, 240, 231, 255) if 2.3 <= t < 4.45 else (11, 12, 16, 255)
                        fg_c = (20, 20, 24, 255) if 2.3 <= t < 4.45 else (246, 246, 248, 255)
                        im = Image.new("RGBA", (ww, wh), bg_c)
                        tracked_text(im, (ww * 0.5, wh * 0.5), "RITMO e luz" if 2.3 <= t < 4.45 else "GANHA vida.", "montserrat_eb", 64, fg_c)
                    elif tid == "promo-lancamento":
                        if 1.76 <= t < 3.72 and ui_arr is not None:
                            im = Image.fromarray(np.clip(ui_arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        else:
                            arr = cinema_grade(frames_16[i])
                            im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        tracked_text(im, (ww * 0.5, wh * 0.8), "CORTA NO RITMO", "satoshi_black", 42, (239, 232, 210, 250), shadow_alpha=200)
                    else:  # depoimento-historia
                        arr = cinema_grade(frames_16[i] if t < 2.45 else zoom_arr(frames_16_b[min(29, int((t - 2.45) * work_fps))], 1.34))
                        im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")
                        tracked_text(im, (60, wh - 92), "Lucas Mendes", "dm_serif_italic", 30, (244, 238, 224, 250), anchor="lm", shadow_alpha=150)

                im.convert("RGB").save(fdir / f"f{i:03d}.png", compress_level=1)

            out = OUT / f"{tid}.webp"
            encode_webp(fdir, out, is_wide=is_wide, in_fps=work_fps)
            if keep_frames:
                keep = OUT / f".frames-{tid}"
                shutil.rmtree(keep, ignore_errors=True)
                shutil.copytree(fdir, keep)
            print(f"{out.relative_to(ROOT)}  {out.stat().st_size / 1024:.0f} KB")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", action="append", help="make only this template (repeatable)")
    parser.add_argument("--keep-frames", action="store_true", help="keep the PNG frames next to the WebPs")
    parser.add_argument("--source", type=Path, help="talking-head video to compose all 8 styles from")
    parser.add_argument("--hero-3d", type=Path, help="folder with RGBA 3D renders (q_*.png) for edicao-3d-cinema")
    parser.add_argument("--ui-screen", type=Path, help="dark UI screenshot for promo-lancamento")
    parser.add_argument("--matte-model", type=Path, help="ONNX person segmentation model for speaker cutouts")
    parser.add_argument("--fonts-dir", type=Path, action="append", default=[], help="extra font directory (repeatable)")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        print("ffmpeg with libwebp is needed", file=sys.stderr)
        return 1
    OUT.mkdir(parents=True, exist_ok=True)
    ids = args.only or list(SCENES)
    if args.source:
        return _render_from_source(
            args.source,
            ids,
            args.hero_3d,
            args.ui_screen,
            args.matte_model,
            args.fonts_dir,
            args.keep_frames,
        )
    for tid in ids:
        scene = SCENES[tid]
        is_wide = tid in ("motion-kinetic-type", "promo-lancamento", "depoimento-historia")
        with tempfile.TemporaryDirectory(prefix=f"vt-{tid}-") as tmp:
            frames = Path(tmp)
            for i in range(FRAMES):
                scene(i).save(frames / f"f{i:03d}.png", optimize=False, compress_level=1)
            out = OUT / f"{tid}.webp"
            encode_webp(frames, out, is_wide=is_wide)
            if args.keep_frames:
                keep = OUT / f".frames-{tid}"
                shutil.rmtree(keep, ignore_errors=True)
                shutil.copytree(frames, keep)
        print(f"{out.relative_to(ROOT)}  {out.stat().st_size / 1024:.0f} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
