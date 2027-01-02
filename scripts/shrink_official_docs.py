# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["fonttools", "numpy", "pikepdf", "pypdfium2"]
# ///
"""Shrink the PDFs of the Acts and the Rules in official-docs/, with nothing lost.

    uv run scripts/shrink_official_docs.py

The department's site builds these files page by page, and every page carries its own copy of
the watermark, the logo and a few letters of each font. This stores each of them once. A file
is replaced only when every page of the small copy has the text of the original and looks the
same; the pages are drawn from both files and compared.
"""

from __future__ import annotations

import collections
import hashlib
import io
import re
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy
import pikepdf
import pypdfium2
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._g_l_y_f import Glyph
from pikepdf import Array, Dictionary, Name, Stream

DOCS = Path(__file__).resolve().parents[1] / "official-docs"
LARGE = 20_000_000  # bytes; smaller files carry next to no copies
WORTH_SHARING = 2_000  # bytes of drawing
ANYWHERE = [-100_000, -100_000, 100_000, 100_000]
# Operators that need the page: numbered tags, text, pictures, colour spaces.
NEEDS_PAGE = re.compile(
    rb"(?:^| )(?:BDC|BMC|BI|BT|CS|DP|Do|MP|SCN|Tf|cs|scn|sh)$|>>BDC$"
)
SAME_SHADE = 1  # of 255: how a rounded corner of the logo may differ
WORKERS = 8


def sha(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def spelled(obj) -> str:
    """An object with everything it refers to written out, to tell copies by."""
    if isinstance(obj, Stream):
        keys = [
            (k, v) for k, v in sorted(obj.items()) if k not in ("/Length", "/Filter")
        ]
        inner = ",".join(f"{k}:{spelled(v)}" for k, v in keys)
        return f"<{sha(obj.read_bytes()).hex()},{inner}>"
    if isinstance(obj, Dictionary):
        return "{" + ",".join(f"{k}:{spelled(v)}" for k, v in sorted(obj.items())) + "}"
    if isinstance(obj, Array):
        return "[" + ",".join(map(spelled, obj)) + "]"
    return str(obj)


def drawings(lines: list[bytes]) -> list[tuple[int, int]]:
    """First and last line of each q ... Q that stands on its own, outermost first."""
    found, opened = [], []
    for i, line in enumerate(lines):
        if line == b"q":
            opened.append(i)
        elif line == b"Q" and opened:
            first = opened.pop()
            inside = lines[first : i + 1]
            if sum(map(len, inside)) >= WORTH_SHARING and not any(
                map(NEEDS_PAGE.search, inside)
            ):
                found.append((first, i))
    return sorted(found)


def share_drawings(pdf: pikepdf.Pdf) -> None:
    """Store the watermark and the logo once for all pages."""
    forms: dict[str, Stream] = {}
    pages = []
    count = collections.Counter()
    for page in pdf.pages:
        page.contents_coalesce()
        resources = page.obj.Resources
        placed = resources.get("/XObject", {})
        for name, form in list(placed.items()):
            placed[name] = forms.setdefault(spelled(form), form)
        lines = page.obj.Contents.read_bytes().split(b"\n")
        own = []
        for first, last in drawings(lines):
            inside = lines[first : last + 1]
            states = {
                line.split()[0].decode() for line in inside if line.endswith(b" gs")
            }
            needs = Dictionary(
                ExtGState=Dictionary({s: resources.ExtGState[s] for s in states})
            )
            # The end of a tag that began outside the drawing stays on the page.
            ends = inside.count(b"EMC")
            body = b"\n".join(line for line in inside if line != b"EMC")
            key = sha(body + spelled(needs).encode())
            count[key] += 1
            own.append((first, last, body, needs, ends, key))
        pages.append((page, lines, own))

    shared: dict[bytes, Stream] = {}
    for page, lines, own in pages:
        done = -1
        for first, last, body, needs, ends, key in own:
            if first <= done or count[key] < 2:
                continue
            if key not in shared:
                shared[key] = pdf.make_stream(
                    body,
                    Type=Name.XObject,
                    Subtype=Name.Form,
                    BBox=ANYWHERE,
                    Resources=needs,
                )
            name = page.add_resource(shared[key], Name.XObject)
            drawn = [f"{name} Do".encode()] + [b"EMC"] * ends
            lines[first : last + 1] = drawn + [None] * (last + 1 - first - len(drawn))
            done = last
        page.obj.Contents = pdf.make_stream(
            b"\n".join(x for x in lines if x is not None)
        )


def share_fonts(pdf: pikepdf.Pdf) -> None:
    """One file per typeface. The pieces on the pages keep the numbers that the letters have
    in the full font, so the pieces of one typeface can be laid on top of each other."""
    faces = collections.defaultdict(list)
    for obj in pdf.objects:
        if isinstance(obj, Dictionary) and "/DescendantFonts" in obj:
            part = obj.DescendantFonts[0]
            if "/FontFile2" in part.FontDescriptor:
                faces[str(part.BaseFont).split("+")[-1]].append(part.FontDescriptor)
    for face, places in faces.items():
        pieces = {}
        for place in places:
            data = place.FontFile2.read_bytes()
            pieces.setdefault(sha(data), data)
        fonts = [
            TTFont(io.BytesIO(data), recalcBBoxes=False) for data in pieces.values()
        ]
        whole = max(fonts, key=lambda font: font["maxp"].numGlyphs)
        names = whole.getGlyphOrder()
        outlines: dict[int, bytes] = {}
        for font in fonts:
            raw, starts = font.reader["glyf"], font["loca"]
            for i, name in enumerate(font.getGlyphOrder()):
                outline = raw[starts[i] : starts[i + 1]]
                if not outline:
                    continue
                if outlines.setdefault(i, outline) != outline:
                    raise ValueError(f"{face}: letter {i} has two shapes")
                whole["glyf"].glyphs[names[i]] = Glyph(outline)
                whole["hmtx"][names[i]] = font["hmtx"][name]
        out = io.BytesIO()
        whole.save(out)
        stream = pdf.make_stream(out.getvalue(), Length1=len(out.getvalue()))
        for place in places:
            place.FontFile2 = stream


def first_difference(job: tuple[Path, Path, int, int]) -> str | None:
    old, new = pypdfium2.PdfDocument(job[0]), pypdfium2.PdfDocument(job[1])
    for i in range(job[2], job[3]):
        pages = old[i], new[i]
        texts = [page.get_textpage().get_text_range() for page in pages]
        if texts[0] != texts[1]:
            return f"the text of page {i + 1} differs"
        drawn = [page.render().to_numpy().astype(numpy.int16) for page in pages]
        if (
            drawn[0].shape != drawn[1].shape
            or abs(drawn[0] - drawn[1]).max() > SAME_SHADE
        ):
            return f"page {i + 1} looks different"
    return None


def shrink(path: Path, workers: ProcessPoolExecutor) -> bool:
    small = path.with_suffix(".small")
    with pikepdf.open(path) as pdf:
        count = len(pdf.pages)
        share_drawings(pdf)
        share_fonts(pdf)
        pdf.save(
            small,
            object_stream_mode=pikepdf.ObjectStreamMode.generate,
            recompress_flate=True,
        )
    jobs = [(path, small, i, min(i + 20, count)) for i in range(0, count, 20)]
    wrong = next(filter(None, workers.map(first_difference, jobs)), None)
    sizes = " to ".join(f"{file.stat().st_size / 1e6:.1f} MB" for file in (path, small))
    if wrong or small.stat().st_size >= path.stat().st_size:
        small.unlink()
        print(f"left alone  {path.name}: {wrong or 'it would not get smaller'}")
        return not wrong
    small.replace(path)
    print(
        f"shrunk      {path.name}: {sizes}, the same text and look on all {count} pages"
    )
    return True


if __name__ == "__main__":
    pikepdf.settings.set_flate_compression_level(9)
    large = [path for path in sorted(DOCS.glob("*.pdf")) if path.stat().st_size > LARGE]
    if not large:
        print(f"nothing to shrink: no PDF over {LARGE // 1_000_000} MB in {DOCS}")
    with ProcessPoolExecutor(WORKERS) as pool:
        results = [shrink(path, pool) for path in large]
    raise SystemExit(not all(results))
