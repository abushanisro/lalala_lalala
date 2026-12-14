"""A PDF drawing as one document: every page classed, with the counts the class was decided from (`doc_v1`).

The sheet reader (sheet.py) answers one page with yes or no. A drawing is often several sheets, and they are not all the
same thing: CAD lines, a scan, a shaded picture beside real views, a page of notes. This module looks at every page and
says what each one is, and why, without reading any geometry:

  vector     drawn lines and text: the sheet reader can read it
  mixed      drawn lines and also pictures that cover a real part of the page
  bitmap     no drawn lines; the drawing is a picture (a scan or a rendered image)
  outlined   drawn lines but no text: the text was turned into outlines
  text_only  text, no drawn lines and no pictures: a page of notes
  blank      nothing

The class is decided from four counts and nothing else, so the same file always gives the same answer:
strokes (as the sheet reader counts them), text lines, the pictures of the page and the share of the page they cover.
A picture counts when it covers PICTURE_SHARE of the page or more: a logo in a title block does not make a sheet mixed.

For each picture that counts, its pixels per millimetre of paper are measured from its own pixel size and the place the
page gives it. That figure is what limits anything placed from a picture: at 12 pixels per mm one pixel is 0.08 mm of
paper, before the view's scale. Nothing here builds from a picture; the figure is kept so that a page can say so.

"SHEET n OF N" is taken from the page's own text when it is printed there. The document's key is the SHA-256 of its
bytes: the record is derived data and can be made again from the file at any time.
"""
from __future__ import annotations

import ctypes
import hashlib
import math
import re
from typing import Any, Callable, Optional

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from drawing3d.sheet import MAX_CHORDS, MM_PER_POINT, _IDENTITY, _MAX_FORM_DEPTH, _matrix_of, _read_page, _then
from shared.pdf_text import PDFIUM_LOCK, page_as_shown, page_lines, shown_frame

DOC_VERSION = "doc_v1"

CLASSES = ("vector", "mixed", "bitmap", "outlined", "text_only", "blank")
# The classes whose drawn lines the sheet reader can be given.
READABLE = ("vector", "mixed")

# A picture counts when it covers this share of the page or more.
PICTURE_SHARE = 0.02
# No drawing set is longer; a longer file is classed up to here and says so.
MAX_PAGES = 200

# "SHEET 2 OF 10", "SH 2 OF 10", "SHT. 2 OF 10", "SHEET 2/10"; on two lines of one cell as well.
_SHEET_OF = re.compile(r"\bSH(?:EE)?T?\b\.?\s*:?\s*(\d{1,3})\s*(?:OF|/)\s*(\d{1,3})\b", re.IGNORECASE)


def _pictures(page: pdfium.PdfPage) -> list[dict[str, float]]:
    """Every picture the page draws: the box it is drawn into (shown page, points), its area there and its pixels."""
    to_shown = shown_frame(page)
    out: list[dict[str, float]] = []

    def walk(count: int, get: Callable[[int], Any], outer: tuple[float, ...], depth: int) -> None:
        for i in range(count):
            obj = get(i)
            kind = pdfium_c.FPDFPageObj_GetType(obj)
            if kind == pdfium_c.FPDF_PAGEOBJ_IMAGE:
                a, b, c, d, e, f = _then(_matrix_of(obj), outer)
                # An image is drawn into the unit square its matrix places: its corners on the page.
                corners = [to_shown(a * x + c * y + e, b * x + d * y + f) for x, y in ((0, 0), (1, 0), (0, 1), (1, 1))]
                width, height = ctypes.c_uint(0), ctypes.c_uint(0)
                pdfium_c.FPDFImageObj_GetImagePixelSize(obj, ctypes.byref(width), ctypes.byref(height))
                out.append({
                    "x0": min(p[0] for p in corners), "y0": min(p[1] for p in corners),
                    "x1": max(p[0] for p in corners), "y1": max(p[1] for p in corners),
                    # The parallelogram the picture covers, whichever way it is turned.
                    "area": abs(a * d - b * c),
                    "widthPx": float(width.value), "heightPx": float(height.value),
                })
            elif kind == pdfium_c.FPDF_PAGEOBJ_FORM and depth < _MAX_FORM_DEPTH:
                walk(pdfium_c.FPDFFormObj_CountObjects(obj), lambda j, form=obj: pdfium_c.FPDFFormObj_GetObject(form, j),
                     _then(_matrix_of(obj), outer), depth + 1)

    walk(pdfium_c.FPDFPage_CountObjects(page.raw), lambda i: pdfium_c.FPDFPage_GetObject(page.raw, i), _IDENTITY, 0)
    return out


def _on_page(picture: dict[str, float], width: float, height: float) -> float:
    """The area of the picture's box that lies on the page (points squared)."""
    across = min(picture["x1"], width) - max(picture["x0"], 0.0)
    down = min(picture["y1"], height) - max(picture["y0"], 0.0)
    return max(across, 0.0) * max(down, 0.0)


def class_of(strokes: int, text_lines: int, pictures: int) -> str:
    """The page's class from its counts: `pictures` are the pictures that count (PICTURE_SHARE of the page or more)."""
    if strokes > 0:
        if pictures > 0:
            return "mixed"
        return "vector" if text_lines > 0 else "outlined"
    if pictures > 0:
        return "bitmap"
    return "text_only" if text_lines > 0 else "blank"


def sheet_of(texts: list[str]) -> Optional[dict[str, int]]:
    """"SHEET n OF N" as the page prints it; None when it prints none, or prints two that differ."""
    found = set()
    for text in texts:
        for match in _SHEET_OF.finditer(text):
            n, of = int(match.group(1)), int(match.group(2))
            if 1 <= n <= of:
                found.add((n, of))
    if len(found) != 1:
        return None
    n, of = next(iter(found))
    return {"n": n, "of": of}


def _page(page: pdfium.PdfPage, number: int) -> dict[str, Any]:
    lines = [line for line in page_lines(page) if line.text.strip()]
    strokes, _, _ = _read_page(page)
    shown_at = shown_frame(page)
    left, bottom, right, top = page.get_bbox()
    a, b = shown_at(left, bottom), shown_at(right, top)
    width, height = abs(b[0] - a[0]), abs(b[1] - a[1])
    area = width * height

    counted = []
    for picture in _pictures(page):
        on_page = _on_page(picture, width, height)
        if area <= 0 or on_page / area < PICTURE_SHARE or picture["area"] <= 0:
            continue
        pixels = picture["widthPx"] * picture["heightPx"]
        counted.append({
            "box": [round(picture[k], 3) for k in ("x0", "y0", "x1", "y1")],
            "share": round(on_page / area, 4),
            "widthPx": int(picture["widthPx"]), "heightPx": int(picture["heightPx"]),
            # Pixels along one millimetre of paper: the root of pixels per square millimetre, so a turned picture reads the same.
            "pxPerMm": round(math.sqrt(pixels / picture["area"]) / MM_PER_POINT, 3) if pixels > 0 else None,
        })
    share = min(sum(p["share"] for p in counted), 1.0)
    densities = [p["pxPerMm"] for p in counted if p["pxPerMm"]]
    chords = sum(len(s.points) - 1 for s in strokes)
    kind = class_of(len(strokes), len(lines), len(counted))
    return {
        "page": number,
        "class": kind,
        "readable": kind in READABLE and chords <= MAX_CHORDS,
        "widthMm": round(width * MM_PER_POINT, 2),
        "heightMm": round(height * MM_PER_POINT, 2),
        "sheet": sheet_of([line.text for line in lines] + [" ".join(line.text for line in lines)]),
        "why": {
            "strokes": len(strokes),
            "chords": chords,
            "textLines": len(lines),
            "pictures": len(counted),
            "pictureShare": round(share, 4),
            # The coarsest picture that counts: what limits anything read from the page's pictures.
            "pxPerMm": min(densities) if densities else None,
        },
        "pictures": counted,
    }


def classify(pdf_bytes: bytes) -> dict[str, Any]:
    """Every page of a PDF classed (see the module's words). Raises ValueError for a file that is no PDF."""
    # PDFium is not thread-safe (PDFIUM_LOCK): the whole document is looked at inside one hold of the lock.
    with PDFIUM_LOCK:
        try:
            doc = pdfium.PdfDocument(pdf_bytes)
        except pdfium.PdfiumError as exc:
            raise ValueError("the file is not a PDF that can be read") from exc
        try:
            count = len(doc)
            pages = []
            for index in range(min(count, MAX_PAGES)):
                page = page_as_shown(doc, index)
                try:
                    pages.append(_page(page, index + 1))
                finally:
                    page.close()
        finally:
            doc.close()

    classes = {name: sum(1 for p in pages if p["class"] == name) for name in CLASSES}
    return {
        "version": DOC_VERSION,
        "sha256": hashlib.sha256(pdf_bytes).hexdigest(),
        "pageCount": count,
        "classed": len(pages),
        "classes": {name: n for name, n in classes.items() if n},
        "pages": pages,
    }
