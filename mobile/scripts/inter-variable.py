"""
Makes mobile/assets/fonts/InterVariable.ttf, the face the phone draws the new design's weights
from (src/components/weight.ts), out of the same Inter the web app draws.

The web app loads @fontsource-variable/inter's "wght" files: Google Fonts' Inter (version 4.001)
with its optical-size axis held at 14 and its weight axis kept whole. This does the same to Google
Fonts' file, at the commit below, so the phone and the web draw one Inter:

1. Download Google Fonts' Inter[opsz,wght].ttf and check it is the file this was made from.
2. Hold the optical-size axis at 14, as the web's file does (fontTools varLib.instancer). The
   weight axis stays whole, 100 to 900, so every weight in tokens/src/redesign.ts's WEIGHTS is
   drawn exactly with `fontVariationSettings` (React Native 0.88 and later, iOS and Android).
3. Name it "Inter Variable" (PostScript "InterVariable"), as Inter's own variable release does.
   Google's file is named "Inter-Regular", the same as the static Inter_400Regular the app also
   loads, and iOS registers only one font of a name.

Run it again only to move to another Inter, and keep the licence beside the font (OFL.txt):

    python3 -m venv /tmp/inter-venv
    /tmp/inter-venv/bin/pip install fonttools==4.69.1
    /tmp/inter-venv/bin/python mobile/scripts/inter-variable.py

mobile/tests/redesign-weights.test.ts checks the result: the axis, the name, every weight.
"""

import hashlib
import io
import pathlib
import urllib.request

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

COMMIT = "e1d6480102fed30739fead0faee463101f892c8f"
SOURCE = f"https://raw.githubusercontent.com/google/fonts/{COMMIT}/ofl/inter/Inter%5Bopsz,wght%5D.ttf"
SOURCE_SHA256 = "29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031"
LICENCE = f"https://raw.githubusercontent.com/google/fonts/{COMMIT}/ofl/inter/OFL.txt"

FAMILY = "Inter Variable"
POSTSCRIPT = "InterVariable"

FONTS = pathlib.Path(__file__).resolve().parent.parent / "assets" / "fonts"


def download(url: str) -> bytes:
    with urllib.request.urlopen(url) as response:
        return response.read()


def main() -> None:
    source = download(SOURCE)
    digest = hashlib.sha256(source).hexdigest()
    if digest != SOURCE_SHA256:
        raise SystemExit(f"Google Fonts' Inter is not the expected file: sha256 {digest}")

    font = TTFont(io.BytesIO(source))
    # The web's file holds the optical size at 14, its default; the weight axis stays whole.
    font = instancer.instantiateVariableFont(font, {"opsz": 14})

    names = font["name"]
    for record in list(names.names):
        if record.nameID in (1, 3, 4, 6, 16, 25):
            names.removeNames(nameID=record.nameID)
    names.setName(FAMILY, 1, 3, 1, 0x409)
    names.setName(f"{POSTSCRIPT};Regular", 3, 3, 1, 0x409)
    names.setName(f"{FAMILY} Regular", 4, 3, 1, 0x409)
    names.setName(POSTSCRIPT, 6, 3, 1, 0x409)
    names.setName(FAMILY, 16, 3, 1, 0x409)
    names.setName(POSTSCRIPT, 25, 3, 1, 0x409)

    FONTS.mkdir(parents=True, exist_ok=True)
    font.save(FONTS / "InterVariable.ttf")
    (FONTS / "OFL.txt").write_bytes(download(LICENCE))


if __name__ == "__main__":
    main()
