#!/usr/bin/env python3
"""Regenerate checked-in brand assets. Requires Pillow and the installed Tauri CLI.

Normal development/builds use the checked-in files and do not run this script.
"""
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, __version__ as pillow_version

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
    source = json.loads((ROOT / "assets/brand/source.json").read_text())
    for row in source["files"]:
        if hashlib.sha256((SOURCE / row["file"]).read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError(f"Original artwork changed: {row['file']}")
    icon = square(artwork("QuickFile-icon.png"), 1024, 0.86)
    save(icon, "assets/brand/app-icon.png")
    save(icon.resize((64, 64), Image.Resampling.LANCZOS), "src/assets/brand/mark-64.png")
    save(icon.resize((192, 192), Image.Resampling.LANCZOS), "src/assets/brand/mark-192.png")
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
        subprocess.run(["npx", "--no-install", "tauri", "icon", str(ROOT / "assets/brand/app-icon.png"),
            "--output", str(staged)], cwd=ROOT, check=True)
        for name in ["32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico"]:
            if not (staged / name).is_file():
                raise ValueError(f"Missing generated native icon: {name}")
        destination = ROOT / "src-tauri/icons"
        shutil.rmtree(destination)
        shutil.copytree(staged, destination)
    print(f"Brand assets generated with Pillow {pillow_version}; originals verified.")


if __name__ == "__main__":
    main()
