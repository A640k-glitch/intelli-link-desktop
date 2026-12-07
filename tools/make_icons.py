"""Build transparent, full-bleed Intelli-Link app icons from the mascot art.

No rounded tile, no dark plate and no border: Windows draws the mascot itself
at the same visual size as any other taskbar icon.
"""

import io
import os
import struct

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src", "mascot-ui.png")
SRC_DIR = os.path.join(ROOT, "src")
ICON_DIR = os.path.join(ROOT, "src-tauri", "icons")

# Trim the transparent canvas around the mascot, then leave a hair of breathing
# room so the silhouette never touches the icon edge.
art = Image.open(SRC).convert("RGBA")
alpha_box = art.getchannel("A").getbbox()
if alpha_box:
    art = art.crop(alpha_box)

side = max(art.size)
margin = max(2, round(side * 0.012))
canvas_side = side + margin * 2
master = Image.new("RGBA", (canvas_side, canvas_side), (0, 0, 0, 0))
master.alpha_composite(
    art,
    ((canvas_side - art.width) // 2, (canvas_side - art.height) // 2),
)


def icon(size: int) -> Image.Image:
    """Render the mascot at one icon size, filling the canvas."""
    return master.resize((size, size), Image.Resampling.LANCZOS)


def png_bytes(size: int) -> bytes:
    buffer = io.BytesIO()
    icon(size).save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


# Sizes used by Windows Explorer, the taskbar, Alt-Tab and the installer.
sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512]
blobs = {size: png_bytes(size) for size in sizes}

os.makedirs(ICON_DIR, exist_ok=True)
for size, name in ((32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png"), (512, "icon.png")):
    with open(os.path.join(ICON_DIR, name), "wb") as handle:
        handle.write(blobs[size])

with open(os.path.join(SRC_DIR, "app-icon.png"), "wb") as handle:
    handle.write(blobs[512])

# Multi-resolution .ico. PNG-compressed entries are supported by Windows Vista+.
ico_sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
header_size = 6 + 16 * len(ico_sizes)
offset = header_size
entries = []
payload = []
for size in ico_sizes:
    data = blobs[size]
    entries.append(
        struct.pack(
            "<BBBBHHII",
            size if size < 256 else 0,
            size if size < 256 else 0,
            0,
            0,
            1,
            32,
            len(data),
            offset,
        )
    )
    payload.append(data)
    offset += len(data)

with open(os.path.join(ICON_DIR, "icon.ico"), "wb") as handle:
    handle.write(struct.pack("<HHH", 0, 1, len(ico_sizes)))
    for entry in entries:
        handle.write(entry)
    for data in payload:
        handle.write(data)

print("mascot master", master.size)
print("icon.ico", os.path.getsize(os.path.join(ICON_DIR, "icon.ico")), "bytes")
print("taskbar 32px", len(blobs[32]), "bytes")
