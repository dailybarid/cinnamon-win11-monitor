#!/usr/bin/env python3
"""Generate the project's visual identity from one geometry definition.

Run from this directory:  python3 build_assets.py

Produces (SVG = editable source, PNG = what gets published):
  logo.svg / logo.png        512x512 square mark
  header.svg / header.png    1600x400 README banner (2x export, downscaled)
  social.svg / social.png    1280x640 social preview card
  icon-96.png                Cinnamon applet icon (also copied to ../../icon.png)
  ladder.png                 size ladder used to verify the mark at 40 px

Rasterising goes through headless Chrome because Inkscape/rsvg are not
installed here; PIL measures text so nothing is laid out on a guess.
"""
import math
import os
import subprocess
import sys
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
FONT_B = "/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf"
FONT_R = "/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf"
FONT_M = "/usr/share/fonts/truetype/ubuntu/UbuntuMono-R.ttf"

# the applet's own tile palette, so branding agrees with what it draws
TEAL = "#70D4D9"
VIOLET = "#A68CFA"
AMBER = "#F5A624"
BLUE = "#4FA3FF"

BG_DARK = "#0B0D12"
INK = "#F2F5F8"
DIM = "#98A2AE"


def measure(text, font_path, size, weight=None):
    f = ImageFont.truetype(font_path, size)
    box = f.getbbox(text)
    return box[2] - box[0]


def defs():
    return f"""
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1B2028"/><stop offset="1" stop-color="#0A0C11"/>
    </linearGradient>
    <linearGradient id="cpu" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#9BECEF"/><stop offset="1" stop-color="#4FB6BC"/>
    </linearGradient>
    <linearGradient id="mem" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#C4B2FF"/><stop offset="1" stop-color="#8A6BE8"/>
    </linearGradient>
    <linearGradient id="gpu0" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFC46B"/><stop offset="1" stop-color="#E08D0C"/>
    </linearGradient>
    <linearGradient id="gpu1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8CC4FF"/><stop offset="1" stop-color="#2F83E0"/>
    </linearGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.10"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0.02"/>
    </linearGradient>
  </defs>"""


def mark(size, x=0, y=0, ids=""):
    """The mark: four metric bars rising out of a panel strip. No text.

    Bars are 56/512 wide and the strip is 80/512 tall, so the geometry still
    resolves into 'bars on a bar' at a 40 px render.
    """
    bars = [(84, 152, "cpu"), (180, 214, "mem"), (276, 116, "gpu0"), (372, 244, "gpu1")]
    out = [f'<g transform="translate({x},{y}) scale({size/512.0})">']
    out.append('<rect width="512" height="512" rx="116" fill="url(#bg)"/>')
    out.append('<rect x="1" y="1" width="510" height="510" rx="115" fill="none" '
               'stroke="#ffffff" stroke-opacity="0.10" stroke-width="2"/>')
    out.append('<rect x="60" y="352" width="392" height="80" rx="40" fill="#05070A" '
               'stroke="#ffffff" stroke-opacity="0.09" stroke-width="2"/>')
    out.append('<rect x="60" y="352" width="392" height="40" rx="20" fill="url(#glass)"/>')
    for bx, h, key in bars:
        out.append(f'<rect x="{bx}" y="{356-h}" width="56" height="{h+4}" rx="28" fill="url(#{key})"/>')
    out.append('</g>')
    return "".join(out)


def chip(x, y, label, size=21, pad=18, height=40, fill="#151A21", stroke="#ffffff1f", color="#C9D2DC"):
    w = measure(label, FONT_R, size) + pad * 2
    s = (f'<rect x="{x}" y="{y}" width="{w}" height="{height}" rx="{height/2}" fill="{fill}" '
         f'stroke="{stroke}" stroke-width="1"/>'
         f'<text x="{x + w/2}" y="{y + height/2 + size*0.36}" font-family="Ubuntu" font-size="{size}" '
         f'fill="{color}" text-anchor="middle">{label}</text>')
    return s, w


def logo_svg():
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">'
            f'{defs()}{mark(512)}</svg>\n')


def header_svg():
    W, H = 1600, 400
    # sparkline: the same shape language the tiles draw, kept very low contrast
    pts = []
    for i in range(0, 61):
        xx = 1180 + i * 6
        yy = 250 - 46 * (0.45 + 0.42 * math.sin(i / 6.0) * math.cos(i / 13.0))
        pts.append(f"{xx:.1f},{yy:.1f}")
    spark = " ".join(pts)
    title = "win11-monitor"
    tag = "Pulsar-style CPU, memory and dual-GPU graphs in your Cinnamon panel"
    tsize = 78
    tx = 336
    tw = measure(title, FONT_B, tsize)
    chips = ["Cinnamon 6.x", "Dual GPU", "Pure Cairo", "GPL-3.0"]
    cy = 268
    cx = tx
    chip_svg = []
    for c in chips:
        s, w = chip(cx, cy, c)
        chip_svg.append(s)
        cx += w + 12
    right = cx - 12
    assert right < W - 60, f"chip row overflows: {right}"
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
{defs()}
  <rect width="{W}" height="{H}" fill="{BG_DARK}"/>
  <g opacity="0.55">
    <circle cx="180" cy="60" r="360" fill="#70D4D9" opacity="0.07"/>
    <circle cx="1450" cy="420" r="300" fill="#4FA3FF" opacity="0.06"/>
  </g>
  <polyline points="{spark}" fill="none" stroke="{TEAL}" stroke-opacity="0.22" stroke-width="3"/>
  <polyline points="{spark}" fill="none" stroke="{TEAL}" stroke-opacity="0.06" stroke-width="14"/>
{mark(200, 100, 100)}
  <text x="{tx}" y="212" font-family="Ubuntu" font-size="{tsize}" font-weight="bold" fill="{INK}">{title}</text>
  <text x="{tx+2}" y="252" font-family="Ubuntu" font-size="27" fill="{DIM}">{tag}</text>
  {''.join(chip_svg)}
</svg>
"""


def social_svg():
    W, H = 1280, 640
    title = "win11-monitor"
    tag = "CPU, memory and dual-GPU graphs for the Cinnamon panel"
    sub = "Cairo-drawn tiles \u2022 hover detail \u2022 no per-second nvidia-smi forks"
    tsize = 68
    tx = 340
    tw = measure(title, FONT_B, tsize)
    chips = ["Cinnamon 6.x", "Dual GPU", "GPL-3.0"]
    cx = tx
    cy = 452
    chip_svg = []
    for c in chips:
        s, w = chip(cx, cy, c, size=20, height=38)
        chip_svg.append(s)
        cx += w + 12
    assert cx - 12 < W - 80, f"chip row overflows: {cx}"
    assert tx + tw < W - 80, f"wordmark overflows: {tx+tw}"
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
{defs()}
  <rect width="{W}" height="{H}" fill="{BG_DARK}"/>
  <circle cx="200" cy="90" r="300" fill="#70D4D9" opacity="0.07"/>
  <circle cx="1150" cy="600" r="260" fill="#A68CFA" opacity="0.06"/>
{mark(196, 92, 92)}
  <text x="{tx}" y="256" font-family="Ubuntu" font-size="{tsize}" font-weight="bold" fill="{INK}">{title}</text>
  <text x="{tx+2}" y="306" font-family="Ubuntu" font-size="27" fill="{DIM}">{tag}</text>
  <text x="{tx+2}" y="352" font-family="Ubuntu" font-size="22" fill="#7B8695">{sub}</text>
  {''.join(chip_svg)}
</svg>
"""


def render(svg_path, png_path, width, height, dsf=2):
    """Rasterise with headless Chrome at dsf x, then downscale to the true size."""
    html = os.path.join(HERE, "_render.html")
    rel = os.path.basename(svg_path)
    with open(html, "w") as f:
        f.write(f'<!doctype html><meta charset="utf-8"><style>html,body{{margin:0;padding:0;'
                f'background:transparent;overflow:hidden}}img{{display:block}}</style>'
                f'<img src="{rel}" width="{width}" height="{height}">')
    big = os.path.join(HERE, "_big.png")
    cmd = ["google-chrome", "--headless=new", "--disable-gpu", "--hide-scrollbars",
           "--no-first-run", "--disable-extensions", "--disable-dev-shm-usage",
           f"--force-device-scale-factor={dsf}", f"--window-size={width},{height}",
           f"--screenshot={big}", "file://" + html]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    im = Image.open(big).convert("RGBA")
    if im.size != (width, height):
        im = im.resize((width, height), Image.LANCZOS)
    im.save(png_path)
    for p in (html, big):
        os.unlink(p)
    return im.size


def ladder():
    """The mark at the sizes it is actually seen: 40 px is the repo-list size."""
    sizes = [40, 56, 80, 128, 256]
    sources = {}
    for s in sizes:
        svg = os.path.join(HERE, f"_l{s}.svg")
        with open(svg, "w") as f:
            f.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{s}" height="{s}" '
                    f'viewBox="0 0 512 512">{defs()}{mark(512)}</svg>')
        png = os.path.join(HERE, f"_l{s}.png")
        render(svg, png, s, s)
        sources[s] = Image.open(png).convert("RGBA")
        os.unlink(svg)
        os.unlink(png)
    pad = 24
    total_w = sum(sizes) + pad * (len(sizes) + 1)
    total_h = max(sizes) * 2 + pad * 3
    canvas = Image.new("RGBA", (total_w, total_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(canvas)
    d.rectangle([0, 0, total_w, total_h // 2], fill=(246, 247, 249, 255))
    d.rectangle([0, total_h // 2, total_w, total_h], fill=(24, 26, 32, 255))
    x = pad
    for s in sizes:
        canvas.alpha_composite(sources[s], (x, pad + (max(sizes) - s) // 2))
        canvas.alpha_composite(sources[s], (x, total_h // 2 + pad + (max(sizes) - s) // 2))
        x += s + pad
    canvas.save(os.path.join(HERE, "ladder.png"))
    return canvas.size


def main():
    out = {}
    svg = os.path.join(HERE, "logo.svg")
    open(svg, "w").write(logo_svg())
    out["logo.png"] = render(svg, os.path.join(HERE, "logo.png"), 512, 512)

    svg = os.path.join(HERE, "header.svg")
    open(svg, "w").write(header_svg())
    out["header.png"] = render(svg, os.path.join(HERE, "header.png"), 1600, 400)

    svg = os.path.join(HERE, "social.svg")
    open(svg, "w").write(social_svg())
    out["social.png"] = render(svg, os.path.join(HERE, "social.png"), 1280, 640)

    # applet icon, from the same geometry
    big = Image.open(os.path.join(HERE, "logo.png")).convert("RGBA")
    icon = big.resize((96, 96), Image.LANCZOS)
    icon.save(os.path.join(HERE, "icon-96.png"))
    icon.save(os.path.join(HERE, "..", "..", "icon.png"))
    out["icon-96.png"] = icon.size

    out["ladder.png"] = ladder()
    for k, v in out.items():
        print(f"{k:14s} {v[0]}x{v[1]}")


if __name__ == "__main__":
    sys.exit(main())
