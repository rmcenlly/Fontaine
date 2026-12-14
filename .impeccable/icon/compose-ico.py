"""Composes src-tauri/icons/icon.ico from two `tauri icon` runs: the simplified drawing for
16-40 px and the full drawing for 48 px and up. Also uses the small drawing for 32x32.png.

    npx tauri icon src-tauri/icons/source/fontaine-small.svg -o <small-icons-dir> \
      -p 16 -p 20 -p 24 -p 30 -p 32 -p 36 -p 40
    python .impeccable/icon/compose-ico.py <small-icons-dir>

The in-between sizes matter. Windows asks for 20, 30 and 40 px at 125% scaling (36 at 150%), and
the taskbar takes the icon through the Start menu shortcut at one of those sizes. Without an exact
frame it shrinks the 48 px full drawing, whose hairlines blur at taskbar size (0.2.0).
"""
import sys
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parents[2]
icons = root / "src-tauri" / "icons"
small_dir = Path(sys.argv[1])


def frames(ico_path):
    """Every size stored in an .ico, as RGBA images keyed by width."""
    ico = Image.open(ico_path)
    out = {}
    for size in sorted(ico.info["sizes"]):
        ico.size = size
        out[size[0]] = ico.copy().convert("RGBA")
        ico = Image.open(ico_path)
    return out


SMALL_SIZES = (16, 20, 24, 30, 32, 36, 40)
small = {s: Image.open(small_dir / f"{s}x{s}.png").convert("RGBA") for s in SMALL_SIZES}
full = frames(icons / "icon.ico")
print("full sizes in the current icon.ico:", sorted(full))

chosen = dict(small)
chosen.update({s: full[s] for s in full if s >= 48})
order = sorted(chosen)
largest = chosen[order[-1]]
largest.save(
    icons / "icon.ico",
    format="ICO",
    sizes=[(s, s) for s in order],
    append_images=[chosen[s] for s in order[:-1]],
)
small[32].save(icons / "32x32.png")
print("icon.ico sizes:", order)
