from __future__ import annotations

import base64
import math
import struct
import zlib
from typing import Any

import numpy as np
import pypdfium2 as pdfium

from drawing3d.document import MAX_PAGES, _page
from drawing3d.sheet import MM_PER_POINT
from shared.pdf_text import PDFIUM_LOCK, page_as_shown

PIC_VERSION = "pic_v1"

VECTOR_PX_PER_MM = 12.0
MAX_PX_PER_MM = 16.0
MIN_PX_PER_MM = 3.0
OVERLAP_MM = 20.0
MAX_GRID = 40


def plan(
    width_mm: float, height_mm: float, px_per_mm: float, *, max_edge_px: int, max_pixels: int, max_tiles: int,
    overlap_mm: float = OVERLAP_MM,
) -> dict[str, Any]:
    if not (width_mm > 0 and height_mm > 0 and px_per_mm > 0):
        raise ValueError("the sheet has no size")
    if max_edge_px < 256 or max_pixels < 256 * 256 or max_tiles < 1:
        raise ValueError("the picture limits are too small to show a sheet")

    def fits(w_mm: float, h_mm: float, res: float) -> bool:
        w, h = math.ceil(w_mm * res), math.ceil(h_mm * res)
        return max(w, h) <= max_edge_px and w * h <= max_pixels

    def grid(res: float) -> tuple[int, int] | None:
        best: tuple[int, int] | None = None
        best_key: tuple[float, float] | None = None
        for cols in range(1, MAX_GRID + 1):
            for rows in range(1, MAX_GRID + 1):
                w = (width_mm + (cols - 1) * overlap_mm) / cols
                h = (height_mm + (rows - 1) * overlap_mm) / rows
                if not fits(w, h, res):
                    continue
                key = (cols * rows, abs(math.log(w / h)))
                if best_key is None or key < best_key:
                    best, best_key = (cols, rows), key
                break
        return best

    overview = min(px_per_mm, max_edge_px / max(width_mm, height_mm), math.sqrt(max_pixels / (width_mm * height_mm)))
    while not fits(width_mm, height_mm, overview):
        overview *= 0.999

    res = min(px_per_mm, MAX_PX_PER_MM)
    cells = grid(res)
    while cells is None or cells[0] * cells[1] > max_tiles:
        res *= 0.95
        if res < MIN_PX_PER_MM:
            raise ValueError("the sheet is too large to show in the pictures allowed")
        cells = grid(res)
    cols, rows = cells
    if cols * rows == 1:
        return {"overviewPxPerMm": round(overview, 4), "tilePxPerMm": round(overview, 4), "cols": 1, "rows": 1, "tiles": []}

    w = (width_mm + (cols - 1) * overlap_mm) / cols
    h = (height_mm + (rows - 1) * overlap_mm) / rows
    tiles = []
    for row in range(rows):
        for col in range(cols):
            x0, y0 = col * (w - overlap_mm), row * (h - overlap_mm)
            tiles.append({"row": row + 1, "col": col + 1, "box": [round(x0, 3), round(y0, 3), round(min(x0 + w, width_mm), 3), round(min(y0 + h, height_mm), 3)]})
    return {"overviewPxPerMm": round(overview, 4), "tilePxPerMm": round(res, 4), "cols": cols, "rows": rows, "tiles": tiles}


def png(grey: np.ndarray) -> bytes:
    if grey.ndim != 2 or grey.dtype != np.uint8 or grey.size == 0:
        raise ValueError("a grey picture is a non-empty 2D array of bytes")
    height, width = grey.shape
    rows = np.empty((height, width + 1), np.uint8)
    rows[:, 0] = 2
    rows[0, 1:] = grey[0]
    rows[1:, 1:] = grey[1:] - grey[:-1]

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    head = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(rows.tobytes(), 6)) + chunk(b"IEND", b"")


def _render(page: pdfium.PdfPage, box_mm: tuple[float, float, float, float], px_per_mm: float, size_mm: tuple[float, float]) -> dict[str, Any]:
    x0, y0, x1, y1 = box_mm
    width_mm, height_mm = size_mm
    crop = (x0 / MM_PER_POINT, (height_mm - y1) / MM_PER_POINT, (width_mm - x1) / MM_PER_POINT, y0 / MM_PER_POINT)
    bitmap = page.render(scale=px_per_mm * MM_PER_POINT, crop=tuple(max(0.0, c) for c in crop), grayscale=True)
    try:
        grey = np.ascontiguousarray(bitmap.to_numpy())
    finally:
        bitmap.close()
    if grey.ndim == 3:
        grey = grey[:, :, 0]
    data = png(grey.astype(np.uint8, copy=False))
    return {"widthPx": int(grey.shape[1]), "heightPx": int(grey.shape[0]), "bytes": len(data), "png": base64.b64encode(data).decode("ascii")}


def sheet_pictures(pdf_bytes: bytes, page_number: int, *, max_edge_px: int, max_pixels: int, max_tiles: int) -> dict[str, Any]:
    with PDFIUM_LOCK:
        try:
            doc = pdfium.PdfDocument(pdf_bytes)
        except pdfium.PdfiumError as exc:
            raise ValueError("the file is not a PDF that can be read") from exc
        try:
            if not 1 <= page_number <= min(len(doc), MAX_PAGES):
                raise ValueError(f"the file has no page {page_number}")
            page = page_as_shown(doc, page_number - 1)
            try:
                seen = _page(page, page_number)
                if seen["class"] == "blank":
                    raise ValueError(f"page {page_number} is blank")
                size = (seen["widthMm"], seen["heightMm"])
                scanned = max((p["pxPerMm"] for p in seen["pictures"]), default=0.0)
                sharpness = scanned if seen["class"] == "bitmap" and scanned > 0 else max(VECTOR_PX_PER_MM, scanned)
                made = plan(size[0], size[1], sharpness, max_edge_px=max_edge_px, max_pixels=max_pixels, max_tiles=max_tiles)
                overview = _render(page, (0.0, 0.0, size[0], size[1]), made["overviewPxPerMm"], size)
                tiles = [{**tile, **_render(page, tuple(tile["box"]), made["tilePxPerMm"], size)} for tile in made["tiles"]]
            finally:
                page.close()
        finally:
            doc.close()
    return {
        "version": PIC_VERSION, "page": page_number, "class": seen["class"], "widthMm": size[0], "heightMm": size[1], "sheet": seen["sheet"],
        "sheetPxPerMm": round(sharpness, 3), "overviewPxPerMm": made["overviewPxPerMm"], "tilePxPerMm": made["tilePxPerMm"],
        "cols": made["cols"], "rows": made["rows"], "overlapMm": OVERLAP_MM, "overview": overview, "tiles": tiles,
    }
