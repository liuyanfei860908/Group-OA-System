"""Render one confirmed proof to ordered, bounded page images for the final DOCX."""
import json
import re
import subprocess
import time
import sys
from pathlib import Path

from PIL import Image, ImageOps

source = Path(sys.argv[1])
output = source.parent
remaining = int(sys.argv[2])
byte_budget = int(sys.argv[3])
if source.suffix == ".pdf":
    info = subprocess.check_output(["pdfinfo", source], text=True, timeout=10)
    pages = int(re.search(r"^Pages:\s+(\d+)$", info, re.M)[1])
    if not 0 < pages <= remaining:
        sys.exit(3)
    images = []
    until = time.monotonic() + 100
    for first in range(1, pages + 1, 12):
        last = min(first + 11, pages)
        prefix = "batch" + str(first)
        subprocess.run(["pdftoppm", "-f", str(first), "-l", str(last), "-scale-to", "2200",
                        "-jpeg", "-jpegopt", "quality=90", source, output / prefix],
                       check=True, timeout=max(1, until - time.monotonic()))
        batch = sorted(output.glob(prefix + "-*.jpg"), key=lambda file: int(file.stem.split("-")[1]))
        if len(batch) != last - first + 1:
            sys.exit(2)
        byte_budget -= sum(image.stat().st_size for image in batch)
        if byte_budget < 0:
            sys.exit(5)
        images.extend(batch)
else:
    if not remaining:
        sys.exit(3)
    with Image.open(source, formats=["JPEG", "PNG"]) as original:
        if original.width * original.height > 75_000_000:
            sys.exit(4)
        pic = ImageOps.exif_transpose(original)
        pic.thumbnail((2500, 2500), Image.Resampling.LANCZOS)
        rgba = pic.convert("RGBA")
        canvas = Image.new("RGB", pic.size, "white")
        canvas.paste(rgba, mask=rgba.getchannel("A"))
        name = output / "page-1.jpg"
        canvas.save(name, quality=94, subsampling=0)
    images = [name]

result = []
for file in images:
    with Image.open(file) as image:
        result.append(dict(name=file.name, width=image.width, height=image.height))
print(json.dumps(result))
