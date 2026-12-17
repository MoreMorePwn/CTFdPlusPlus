#!/usr/bin/env python3
"""Build the scoreboard miner sprites from the NCW sticker art.

    python3 tools/build_mine_sprites.py

Writes static/img/mine/miner-explorer.webp (the explorer from the crown sticker,
crown swapped for a hard hat with a lamp) and miner-dog.webp (the dog hauling the
loot bag). Needs Pillow. Re-run only when the source stickers change.
"""

import os

from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
IMG = os.path.normpath(os.path.join(HERE, os.pardir, "static", "img"))
OUT = os.path.join(IMG, "mine")
HEIGHT = 220  # px; shown at about 56px, so this covers 3x screens


def outline(layer, width, colour):
    """Sticker-style rim: the layer's alpha grown by `width` px, filled with `colour`."""
    alpha = layer.split()[3].filter(ImageFilter.MaxFilter(width * 2 + 1))
    rim = Image.new("RGBA", layer.size, colour)
    rim.putalpha(alpha)
    return rim


def hard_hat(size):
    """A yellow hard hat with a head lamp, drawn 4x and scaled down for clean edges."""
    w, h = size
    s = 4
    hat = Image.new("RGBA", (w * s, h * s), (0, 0, 0, 0))
    d = ImageDraw.Draw(hat)
    ink = (24, 16, 11, 255)
    lw = max(4, int(w * s * 0.028))
    # dome
    d.pieslice(
        [w * s * 0.14, h * s * 0.10, w * s * 0.86, h * s * 1.42],
        180,
        360,
        fill=(255, 196, 46, 255),
        outline=ink,
        width=lw,
    )
    # highlight band
    d.pieslice(
        [w * s * 0.24, h * s * 0.20, w * s * 0.60, h * s * 1.20],
        190,
        262,
        fill=(255, 228, 130, 255),
    )
    # ridge
    d.rounded_rectangle(
        [w * s * 0.455, h * s * 0.06, w * s * 0.545, h * s * 0.76],
        radius=w * s * 0.04,
        fill=(240, 160, 30, 255),
        outline=ink,
        width=lw,
    )
    # brim
    d.rounded_rectangle(
        [w * s * 0.03, h * s * 0.70, w * s * 0.97, h * s * 0.90],
        radius=h * s * 0.10,
        fill=(245, 170, 34, 255),
        outline=ink,
        width=lw,
    )
    # lamp
    cx, cy, r = w * s * 0.50, h * s * 0.50, w * s * 0.105
    d.ellipse(
        [cx - r * 1.35, cy - r * 1.35, cx + r * 1.35, cy + r * 1.35],
        fill=(70, 60, 56, 255),
        outline=ink,
        width=lw,
    )
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 250, 214, 255))
    d.ellipse(
        [cx - r * 0.55, cy - r * 0.7, cx + r * 0.05, cy - r * 0.1],
        fill=(255, 255, 255, 255),
    )
    hat = hat.resize((w, h), Image.LANCZOS)
    rim = outline(hat, max(2, w // 40), (255, 255, 255, 255))
    rim.alpha_composite(hat)
    return rim


def fit(im):
    im = im.crop(im.getbbox())
    w = round(im.width * HEIGHT / im.height)
    return im.resize((w, HEIGHT), Image.LANCZOS)


def explorer():
    src = Image.open(os.path.join(IMG, "stickers", "crown.webp")).convert("RGBA")
    # Drop the crown and its sparkles: everything above the hairline, plus the
    # right-hand sparkle that hangs lower than the crown.
    px = src.load()
    for y in range(0, 150):
        for x in range(src.width):
            if y < 112 or (x > 218 and y < 148):
                px[x, y] = (0, 0, 0, 0)
    body = src.crop((0, 60, src.width, src.height))  # keep headroom for the hat
    hat = hard_hat((196, 96))
    body.alpha_composite(hat, (62, 8))
    return fit(body)


def dog():
    return fit(Image.open(os.path.join(IMG, "stickers", "money.webp")).convert("RGBA"))


def main():
    os.makedirs(OUT, exist_ok=True)
    for name, im in (("miner-explorer", explorer()), ("miner-dog", dog())):
        path = os.path.join(OUT, name + ".webp")
        im.save(path, "WEBP", quality=88, method=6)
        print(path, im.size, os.path.getsize(path), "bytes")


if __name__ == "__main__":
    main()
