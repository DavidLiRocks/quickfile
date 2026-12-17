#!/usr/bin/env python3
"""Regenerate checked-in brand assets. Requires Pillow and the installed Tauri CLI.

Normal development/builds use the checked-in files and do not run this script.
"""
import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, __version__ as pillow_version

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets/brand/originals"
ALPHA_CUTOFF = 8


def artwork(name):
    image = Image.open(SOURCE / name).convert("RGBA")
    alpha = image.getchannel("A")
    # The supplied PNGs contain near-transparent pixels far outside the artwork.
    # Trim that noise before centering, retaining the visible gradients/shadows.
    image.putalpha(alpha.point(lambda value: 0 if value <= ALPHA_CUTOFF else value))
    bounds = image.getchannel("A").getbbox()
    if not bounds:
        raise ValueError(f"Empty artwork: {name}")
    return image.crop(bounds)


def square(image, size, fill):
    image = image.copy()
    image.thumbnail((round(size * fill), round(size * fill)), Image.Resampling.LANCZOS)
    result = Image.new("RGBA", (size, size))
    result.alpha_composite(image, ((size - image.width) // 2, (size - image.height) // 2))
    return result


def macos_tile_mask(size):
    # A slightly squared curve blends the corners into the straight edges.
    # Draw at 4x for a smooth alpha edge before the CLI generates smaller sizes.
    side = size * 4
    radius = round(side * 0.30)
    mask = Image.new("L", (side, side))
    draw = ImageDraw.Draw(mask)
    for y in range(radius):
        t = (radius - y - 0.5) / radius
        inset = round(radius * (1 - (1 - t**2.4)**(1 / 2.4)))
        for row in (y, side - 1 - y):
            draw.line((inset, row, side - 1 - inset, row), fill=255)
    draw.rectangle((0, radius, side - 1, side - 1 - radius), fill=255)
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def macos_icon(image):
    # Keep the rounded silhouette even when the Dock displays the raw ICNS.
    size = 824
    background = Image.open(ROOT / "assets/brand/icon-background.png").convert("RGBA")
    tile = background.resize((size, size), Image.Resampling.BICUBIC)
    mark = square(image, size, 0.75)
    shadow = Image.new("RGBA", mark.size, (22, 83, 166))
    alpha = mark.getchannel("A").filter(ImageFilter.GaussianBlur(12))
    shadow.putalpha(alpha.point(lambda value: round(value * 0.03)))
    tile.alpha_composite(shadow, (0, 6))
    tile.alpha_composite(mark)
    tile.putalpha(macos_tile_mask(size))
    icon = Image.new("RGBA", (1024, 1024))
    inset = (icon.width - size) // 2
    icon.alpha_composite(tile, (inset, inset))
    return icon


def generate_icons(master, output):
    subprocess.run(["npx", "--no-install", "tauri", "icon", str(master),
        "--output", str(output)], cwd=ROOT, check=True)


def generate_icns(document, destination):
    # Only the ICNS uses a background. Keep Tauri's other outputs isolated.
    with tempfile.TemporaryDirectory(prefix="quickfile-macos-icon-") as directory:
        master = Path(directory) / "macos.png"
        macos_icon(document).save(master)
        output = Path(directory) / "icons"
        generate_icons(master, output)
        # Check the encoded 1024 px image before replacing the checked-in ICNS.
        # The system preview can round an opaque square and conceal a regression.
        with Image.open(output / "icon.icns") as icon:
            alpha = icon.getchannel("A")
            if alpha.getbbox() != (100, 100, 924, 924) or alpha.getpixel((128, 128)) != 0:
                raise ValueError("Expected a rounded macOS icon with transparent margins")
        shutil.copyfile(output / "icon.icns", destination / "icon.icns")


def save(image, relative):
    target = ROOT / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    image.save(target, optimize=True)


def white_card(name, width, padding=24):
    image = artwork(name)
    height = round(image.height * (width - 2 * padding) / image.width)
    image = image.resize((width - 2 * padding, height), Image.Resampling.LANCZOS)
    result = Image.new("RGB", (width, height + 2 * padding), "white")
    result.paste(image, (padding, padding), image)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--macos-only", action="store_true", help="Regenerate only icon.icns")
    args = parser.parse_args()
    source = json.loads((ROOT / "assets/brand/source.json").read_text())
    for row in source["files"]:
        if hashlib.sha256((SOURCE / row["file"]).read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError(f"Original artwork changed: {row['file']}")
    document = artwork("QuickFile-icon.png")
    destination = ROOT / "src-tauri/icons"
    if args.macos_only:
        generate_icns(document, destination)
        return
    mark = square(document, 1024, 0.86)
    save(mark, "assets/brand/app-icon.png")
    save(mark.resize((64, 64), Image.Resampling.LANCZOS), "src/assets/brand/mark-64.png")
    save(mark.resize((192, 192), Image.Resampling.LANCZOS), "src/assets/brand/mark-192.png")
    favicon = artwork("QuickFile-favicon.png")
    for size, name in [(32, "favicon-32.png"), (180, "apple-touch-icon.png")]:
        save(square(favicon, size, 0.94), f"public/{name}")
    square(favicon, 256, 0.94).save(ROOT / "public/favicon.ico", format="ICO",
        sizes=[(size, size) for size in [16, 32, 48, 64, 128, 256]])
    banner = Image.open(SOURCE / "QuickFile-banner.png").convert("RGB")
    banner.thumbnail((1448, 483), Image.Resampling.LANCZOS)
    save(banner, "docs/assets/brand/banner.png")
    save(white_card("QuickFile-logo.png", 1000), "docs/assets/brand/logo.png")
    save(white_card("QuickFile-wordmark.png", 1000), "docs/assets/brand/wordmark.png")
    with tempfile.TemporaryDirectory(prefix="quickfile-brand-icons-") as directory:
        staged = Path(directory) / "icons"
        generate_icons(ROOT / "assets/brand/app-icon.png", staged)
        generate_icns(document, staged)
        for name in ["32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico"]:
            if not (staged / name).is_file():
                raise ValueError(f"Missing generated native icon: {name}")
        shutil.rmtree(destination)
        shutil.copytree(staged, destination)
    print(f"Brand assets generated with Pillow {pillow_version}; originals verified.")


if __name__ == "__main__":
    main()
