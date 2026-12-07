"""Create the branded bitmaps used by the Windows WiX installer."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
SOURCE_LOGO = ROOT / "src" / "mascot-ui.png"
OUTPUT_DIR = ROOT / "src-tauri" / "installer"
BACKGROUND = (255, 255, 255)
FOREGROUND = (24, 32, 27)
FONT_PATH = Path("C:/Windows/Fonts/ARLRDBD.TTF")


def font(size: int) -> ImageFont.FreeTypeFont:
    if FONT_PATH.is_file():
        return ImageFont.truetype(str(FONT_PATH), size)
    return ImageFont.truetype("arialbd.ttf", size)


def logo_fitted(size: int) -> Image.Image:
    logo = Image.open(SOURCE_LOGO).convert("RGBA")
    alpha_box = logo.getchannel("A").getbbox()
    if alpha_box:
        logo = logo.crop(alpha_box)
    logo.thumbnail((size, size), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(logo, ((size - logo.width) // 2, (size - logo.height) // 2))
    return canvas


def save_banner() -> None:
    image = Image.new("RGB", (493, 58), BACKGROUND)
    draw = ImageDraw.Draw(image)
    mark = logo_fitted(32)
    image.paste(mark, (449, 13), mark)
    draw.text((333, 18), "Intelli-Link", font=font(16), fill=FOREGROUND)
    image.save(OUTPUT_DIR / "banner.bmp", format="BMP")


def save_dialog() -> None:
    image = Image.new("RGB", (493, 312), (245, 247, 244))
    mark = logo_fitted(72)
    image.paste(mark, (24, 28), mark)
    image.save(OUTPUT_DIR / "dialog.bmp", format="BMP")


OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
save_banner()
save_dialog()
print("Created WiX branding bitmaps: 493x58 banner, 493x312 dialog")
