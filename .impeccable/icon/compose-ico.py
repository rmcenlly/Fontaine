"""Composes src-tauri/icons/icon.ico from two `tauri icon` runs: the simplified drawing for
16-32 px and the full drawing for 48 px and up. Also uses the small drawing for 32x32.png.

    python .impeccable/icon/compose-ico.py <small-icons-dir>
"""
import shutil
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


small = frames(small_dir / "icon.ico")
full = frames(icons / "icon.ico")
print("small sizes:", sorted(small), "full sizes:", sorted(full))

chosen = {s: small[s] for s in (16, 24, 32) if s in small}
chosen.update({s: full[s] for s in full if s >= 48})
order = sorted(chosen)
largest = chosen[order[-1]]
largest.save(
    icons / "icon.ico",
    format="ICO",
    sizes=[(s, s) for s in order],
    append_images=[chosen[s] for s in order[:-1]],
)
shutil.copyfile(small_dir / "32x32.png", icons / "32x32.png")
print("icon.ico sizes:", order)
