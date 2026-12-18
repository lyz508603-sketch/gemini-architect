#!/usr/bin/env python3
"""
Production-grade green-screen (#00FF00) chroma-key + despill + auto-crop utility
for Google Flow (Nano Banana 3) transparent game sprites & UI assets.

Features:
  - Border flood-fill background masking by default (protects green clothes/gems inside subjects)
  - Optional --global-key mode for sprites with enclosed green holes (e.g., arches, handles)
  - Smooth alpha feathering + green spill suppression (despill) to eliminate neon-green halos
  - Tight alpha bounding-box crop, centered square/aspect framing with configurable safety padding
  - Supports single file or batch directory processing, outputting WebP or PNG

Dependencies: Pillow, numpy
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import sys

import numpy as np
from PIL import Image


IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def compute_green_dominance(rgb_f: np.ndarray) -> np.ndarray:
    """Return normalized green dominance score in [0, 1] where pure #00FF00 is 1.0."""
    r = rgb_f[..., 0]
    g = rgb_f[..., 1]
    b = rgb_f[..., 2]
    max_rb = np.maximum(r, b)
    # Green excess over red/blue, weighted to ignore dark shadows/blacks
    excess = np.clip(g - max_rb, 0.0, 1.0)
    # Suppress low-brightness neutral darks from being misread as green
    brightness_gate = np.clip((g - 0.12) / 0.25, 0.0, 1.0)
    return excess * brightness_gate


def border_connected_mask(candidate: np.ndarray) -> np.ndarray:
    """BFS flood-fill from all 4 image borders over boolean candidate mask."""
    h, w = candidate.shape
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()

    # Seed from border pixels that qualify as green screen
    for x in range(w):
        if candidate[0, x] and not visited[0, x]:
            visited[0, x] = True
            q.append((0, x))
        if candidate[h - 1, x] and not visited[h - 1, x]:
            visited[h - 1, x] = True
            q.append((h - 1, x))
    for y in range(h):
        if candidate[y, 0] and not visited[y, 0]:
            visited[y, 0] = True
            q.append((y, 0))
        if candidate[y, w - 1] and not visited[y, w - 1]:
            visited[y, w - 1] = True
            q.append((y, w - 1))

    while q:
        cy, cx = q.popleft()
        if cy > 0 and candidate[cy - 1, cx] and not visited[cy - 1, cx]:
            visited[cy - 1, cx] = True
            q.append((cy - 1, cx))
        if cy + 1 < h and candidate[cy + 1, cx] and not visited[cy + 1, cx]:
            visited[cy + 1, cx] = True
            q.append((cy + 1, cx))
        if cx > 0 and candidate[cy, cx - 1] and not visited[cy, cx - 1]:
            visited[cy, cx - 1] = True
            q.append((cy, cx - 1))
        if cx + 1 < w and candidate[cy, cx + 1] and not visited[cy, cx + 1]:
            visited[cy, cx + 1] = True
            q.append((cy, cx + 1))

    return visited


def dilate_mask(mask: np.ndarray, radius: int = 2) -> np.ndarray:
    """Fast box dilation using numpy slices (zero scipy dependency)."""
    out = mask.copy()
    for _ in range(radius):
        padded = np.pad(out, 1, mode="constant", constant_values=False)
        out = (
            padded[:-2, :-2] | padded[:-2, 1:-1] | padded[:-2, 2:] |
            padded[1:-1, :-2] | padded[1:-1, 1:-1] | padded[1:-1, 2:] |
            padded[2:, :-2] | padded[2:, 1:-1] | padded[2:, 2:]
        )
    return out


def chroma_key_image(
    img: Image.Image,
    threshold: float = 0.24,
    softness: float = 0.16,
    despill: float = 0.85,
    global_key: bool = False,
    pad_ratio: float = 0.08,
    target_size: int | None = None,
    max_size: int | None = None,
    square: bool = True,
) -> Image.Image:
    rgba = img.convert("RGBA")
    arr = np.asarray(rgba, dtype=np.float32) / 255.0
    rgb = arr[..., :3].copy()
    orig_alpha = arr[..., 3]

    g_dom = compute_green_dominance(rgb)
    low = max(0.02, threshold - softness)
    high = min(0.98, threshold + softness * 0.5)

    if global_key:
        bg_region = g_dom > low
        edge_region = bg_region
    else:
        bg_core = border_connected_mask(g_dom > low)
        # Dilate 2px to smoothly feather anti-aliased boundary pixels touching the green backdrop
        edge_region = dilate_mask(bg_core, radius=2)
        bg_region = edge_region

    # Compute smooth alpha ramp on background & boundary pixels only
    ramp = np.clip((g_dom - low) / max(1e-4, high - low), 0.0, 1.0)
    new_alpha = np.where(bg_region, orig_alpha * (1.0 - ramp), orig_alpha)
    # Clean near-zero alpha dust
    new_alpha = np.where(new_alpha < 0.03, 0.0, new_alpha)

    # Despill: neutralize green cast on semi-transparent fringe & adjacent halo pixels
    if despill > 0.0:
        fringe = dilate_mask(bg_region, radius=2) & (new_alpha > 0.0)
        r = rgb[..., 0]
        g = rgb[..., 1]
        b = rgb[..., 2]
        neutral_limit = np.maximum(r, b) * 0.85 + 0.15 * (0.5 * (r + b))
        spill = np.maximum(0.0, g - neutral_limit)
        g_clean = np.where(fringe, g - spill * despill, g)
        rgb[..., 1] = np.clip(g_clean, 0.0, 1.0)

    out_arr = np.empty_like(arr)
    out_arr[..., :3] = rgb
    out_arr[..., 3] = new_alpha
    result = Image.fromarray(np.clip(out_arr * 255.0, 0, 255).astype(np.uint8), mode="RGBA")

    # Tight crop around visible alpha
    alpha_mask = result.getchannel("A")
    bbox = alpha_mask.getbbox()
    if bbox:
        result = result.crop(bbox)

    w, h = result.size
    if square:
        side = max(1, int(round(max(w, h) * (1.0 + 2.0 * pad_ratio))))
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(result, ((side - w) // 2, (side - h) // 2), result)
        result = canvas
    elif pad_ratio > 0:
        pw = int(round(w * pad_ratio))
        ph = int(round(h * pad_ratio))
        canvas = Image.new("RGBA", (w + 2 * pw, h + 2 * ph), (0, 0, 0, 0))
        canvas.paste(result, (pw, ph), result)
        result = canvas

    if target_size:
        result = result.resize((target_size, target_size), Image.Resampling.LANCZOS)
    elif max_size and max(result.size) > max_size:
        scale = max_size / max(result.size)
        nw = max(1, int(round(result.width * scale)))
        nh = max(1, int(round(result.height * scale)))
        result = result.resize((nw, nh), Image.Resampling.LANCZOS)

    return result


def save_output(img: Image.Image, out_path: Path, fmt: str, quality: int, lossless: bool) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "webp":
        img.save(out_path, format="WEBP", quality=quality, lossless=lossless, method=6)
    else:
        img.save(out_path, format="PNG", optimize=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Green-screen (#00FF00) chroma-key, despill, and auto-crop for Google Flow sprites."
    )
    parser.add_argument("--input", "-i", required=True, help="Input image file or directory")
    parser.add_argument("--output", "-o", required=True, help="Output file or directory")
    parser.add_argument("--format", "-f", default="webp", choices=["webp", "png"], help="Output format (default: webp)")
    parser.add_argument("--size", type=int, default=None, help="Force exact square output size in px (e.g. 512)")
    parser.add_argument("--max-size", type=int, default=None, help="Downscale longest edge to at most N px")
    parser.add_argument("--no-square", action="store_true", help="Keep cropped aspect ratio instead of square framing")
    parser.add_argument("--pad", type=float, default=0.08, help="Safety transparent padding ratio (default: 0.08)")
    parser.add_argument("--threshold", type=float, default=0.24, help="Green dominance threshold (default: 0.24)")
    parser.add_argument("--softness", type=float, default=0.16, help="Alpha feathering softness (default: 0.16)")
    parser.add_argument("--despill", type=float, default=0.85, help="Green halo despill strength 0..1 (default: 0.85)")
    parser.add_argument("--global-key", action="store_true", help="Key all green pixels including enclosed holes")
    parser.add_argument("--quality", type=int, default=92, help="WebP quality (default: 92)")
    parser.add_argument("--lossless", action="store_true", help="Use lossless WebP compression")

    args = parser.parse_args(argv)
    in_path = Path(args.input)
    out_path = Path(args.output)

    if not in_path.exists():
        print(f"ERROR: input not found: {in_path}", file=sys.stderr)
        return 2

    if in_path.is_file():
        files = [in_path]
        is_batch = out_path.is_dir() or out_path.suffix.lower() not in {".webp", ".png"}
    else:
        files = sorted(p for p in in_path.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
        is_batch = True

    if not files:
        print(f"ERROR: no images found in {in_path}", file=sys.stderr)
        return 2

    for src in files:
        with Image.open(src) as im:
            keyed = chroma_key_image(
                im,
                threshold=args.threshold,
                softness=args.softness,
                despill=args.despill,
                global_key=args.global_key,
                pad_ratio=args.pad,
                target_size=args.size,
                max_size=args.max_size,
                square=not args.no_square,
            )
        dst = (out_path / f"{src.stem}.{args.format}") if is_batch else out_path
        save_output(keyed, dst, args.format, args.quality, args.lossless)
        print(f"[Keyed] {src.name} -> {dst} ({keyed.width}x{keyed.height})")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
