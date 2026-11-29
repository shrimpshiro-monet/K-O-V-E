#!/usr/bin/env python3
"""Generate magazine-collage image assets (white pages, polaroids, red newsprint)
from the Curry reference stills. Outputs PNGs consumable by the project JSON."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageEnhance

ROOT = Path(__file__).resolve().parents[1]
STILLS = Path("/private/var/folders/xg/79c6mh7n3jl31j6s_j41yl6r0000gp/T/opencode/curry-stills")
OUT = ROOT / "evaluation-files/wow-reviews/curry-hero-montage/mag-assets"
OUT.mkdir(parents=True, exist_ok=True)

W, H = 1024, 576

# --- white magazine page with faint rule lines + shadow -------------------
page = Image.new("RGB", (W, H), (239, 236, 229))
d = ImageDraw.Draw(page)
for y in range(40, H, 64):
    d.line([(0, y), (W, y)], fill=(222, 218, 209), width=1)
page.save(OUT / "mag-page.png")

# --- cream page variant ---------------------------------------------------
page2 = Image.new("RGB", (W, H), (247, 244, 236))
d = ImageDraw.Draw(page2)
for x in range(0, W, 96):
    d.line([(x, 0), (x, H)], fill=(232, 228, 218), width=1)
page2.save(OUT / "mag-page2.png")

# --- polaroids from best Curry stills -------------------------------------
SOURCES = [
    ("curry-close", STILLS / "clips-40.png"),
    ("curry-ball", STILLS / "clips-50.png"),
    ("curry-shoot", STILLS / "ign-360.png"),
    ("curry-walk", STILLS / "ign-80.png"),
    ("curry-stand", STILLS / "clips-20.png"),
    ("curry-reeact", STILLS / "ign-5.png"),
]
PW, PH = 330, 390      # card size
PAD = 22               # white border
for name, path in SOURCES:
    src = Image.open(path).convert("RGB")
    # high-contrast desaturated look inside the photo
    src = ImageEnhance.Color(src).enhance(0.25)
    src = ImageEnhance.Contrast(src).enhance(1.6)
    iw, ih = PW - 2 * PAD, PH - 3 * PAD
    photo = src.resize((iw, ih))
    card = Image.new("RGB", (PW, PH), (250, 248, 242))
    card.paste(photo, (PAD, PAD))
    # soft drop shadow on white background so edges read over footage
    canvas = Image.new("RGB", (PW + 24, PH + 24), (250, 248, 242))
    shadow = Image.new("RGB", (PW, PH), (40, 40, 40))
    canvas.paste(shadow, (24 + 4, 24 + 6))
    canvas = canvas.filter(ImageFilter.GaussianBlur(2))
    canvas.paste(card, (12, 12))
    canvas.save(OUT / f"polaroid-{name}.png")

# --- dark red "newsprint" card -------------------------------------------
red = Image.new("RGB", (W, H), (78, 18, 20))
d = ImageDraw.Draw(red)
for y in range(0, H, 8):
    d.line([(0, y), (W, y)], fill=(88, 24, 26), width=1)
red.save(OUT / "mag-red.png")

print("wrote assets:")
for f in sorted(OUT.glob("*.png")):
    print(" ", f.name)
