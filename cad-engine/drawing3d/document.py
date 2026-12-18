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
READABLE = ("vector", "mixed")

PICTURE_SHARE = 0.02
MAX_PAGES = 200

_SHEET_OF = re.compile(r"\bSH(?:EE)?T?\b\.?\s*:?\s*(\d{1,3})\s*(?:OF|/)\s*(\d{1,3})\b", re.IGNORECASE)


def _pictures(page: pdfium.PdfPage) -> list[dict[str, float]]:
    to_shown = shown_frame(page)
    out: list[dict[str, float]] = []

    def walk(count: int, get: Callable[[int], Any], outer: tuple[float, ...], depth: int) -> None:
        for i in range(count):
            obj = get(i)
            kind = pdfium_c.FPDFPageObj_GetType(obj)
            if kind == pdfium_c.FPDF_PAGEOBJ_IMAGE:
                a, b, c, d, e, f = _then(_matrix_of(obj), outer)
                corners = [to_shown(a * x + c * y + e, b * x + d * y + f) for x, y in ((0, 0), (1, 0), (0, 1), (1, 1))]
                width, height = ctypes.c_uint(0), ctypes.c_uint(0)
                pdfium_c.FPDFImageObj_GetImagePixelSize(obj, ctypes.byref(width), ctypes.byref(height))
                out.append({
                    "x0": min(p[0] for p in corners), "y0": min(p[1] for p in corners),
                    "x1": max(p[0] for p in corners), "y1": max(p[1] for p in corners),
                    "area": abs(a * d - b * c),
                    "widthPx": float(width.value), "heightPx": float(height.value),
                })
            elif kind == pdfium_c.FPDF_PAGEOBJ_FORM and depth < _MAX_FORM_DEPTH:
                walk(pdfium_c.FPDFFormObj_CountObjects(obj), lambda j, form=obj: pdfium_c.FPDFFormObj_GetObject(form, j),
                     _then(_matrix_of(obj), outer), depth + 1)

    walk(pdfium_c.FPDFPage_CountObjects(page.raw), lambda i: pdfium_c.FPDFPage_GetObject(page.raw, i), _IDENTITY, 0)
    return out


def _on_page(picture: dict[str, float], width: float, height: float) -> float:
    across = min(picture["x1"], width) - max(picture["x0"], 0.0)
    down = min(picture["y1"], height) - max(picture["y0"], 0.0)
    return max(across, 0.0) * max(down, 0.0)


def class_of(strokes: int, text_lines: int, pictures: int) -> str:
    if strokes > 0:
        if pictures > 0:
            return "mixed"
        return "vector" if text_lines > 0 else "outlined"
    if pictures > 0:
        return "bitmap"
    return "text_only" if text_lines > 0 else "blank"


def sheet_of(texts: list[str]) -> Optional[dict[str, int]]:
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
            "pxPerMm": min(densities) if densities else None,
        },
        "pictures": counted,
    }


def classify(pdf_bytes: bytes) -> dict[str, Any]:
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
