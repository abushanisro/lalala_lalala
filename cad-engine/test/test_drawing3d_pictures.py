"""drawing3d/pictures.py: a sheet as pictures a reader takes whole, an overview and tiles at the sheet's own sharpness.

The plan is checked as arithmetic on paper sizes. The pictures are checked by writing a page by hand, rendering it and
reading the PNG back with the standard library: a thick line drawn at a known place must be dark at that place.
"""
from __future__ import annotations

import base64
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from drawing3d.pictures import MAX_PX_PER_MM, OVERLAP_MM, PIC_VERSION, VECTOR_PX_PER_MM, plan, png, sheet_pictures  # noqa: E402
from drawing3d.sheet import MM_PER_POINT  # noqa: E402
from test_drawing3d_document import BIG, TITLE, _pages  # noqa: E402
from test_drawing3d_sheet import H, W, _stroke  # noqa: E402

# What a vision reader takes: 2576 pixels on the longest edge, 4784 patches of 28 x 28 pixels.
LIMITS = dict(max_edge_px=2576, max_pixels=4784 * 28 * 28, max_tiles=12)
A4, A3, A0 = (297.0, 210.0), (420.0, 297.0), (1189.0, 841.0)


def _read_png(data: bytes) -> np.ndarray:
    """A grey PNG written with the Up filter, read back to its pixels."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    at, chunks = 8, {}
    while at < len(data):
        size, tag = struct.unpack(">I4s", data[at:at + 8])
        body = data[at + 8:at + 8 + size]
        assert struct.unpack(">I", data[at + 8 + size:at + 12 + size])[0] == zlib.crc32(tag + body) & 0xFFFFFFFF
        chunks[tag] = body
        at += 12 + size
    width, height, depth, colour = struct.unpack(">IIBB", chunks[b"IHDR"][:10])
    assert (depth, colour) == (8, 0)
    rows = np.frombuffer(zlib.decompress(chunks[b"IDAT"]), np.uint8).reshape(height, width + 1)
    assert set(rows[:, 0].tolist()) == {2}
    return np.cumsum(rows[:, 1:].astype(np.uint64), axis=0).astype(np.uint8)   # each row is the row above plus its difference


# ── the plan ────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_an_a3_scan_at_12_pixels_per_mm_is_six_tiles_at_that_sharpness_and_an_overview_at_about_five():
    made = plan(*A3, 11.8, **LIMITS)
    assert (made["cols"], made["rows"], len(made["tiles"])) == (3, 2, 6)
    assert made["tilePxPerMm"] == 11.8
    assert 5.4 < made["overviewPxPerMm"] < 5.5


def test_every_tile_is_inside_the_limits_and_the_tiles_cover_the_sheet_with_the_shared_strip():
    for size, sharp in ((A3, 11.8), (A4, 12.0), (A0, 12.0), ((210.0, 297.0), 16.0)):
        made = plan(*size, sharp, **LIMITS)
        res, boxes = made["tilePxPerMm"], [t["box"] for t in made["tiles"]]
        assert 1 < len(boxes) <= LIMITS["max_tiles"]
        for x0, y0, x1, y1 in boxes:
            w, h = (x1 - x0) * res, (y1 - y0) * res
            assert max(w, h) <= LIMITS["max_edge_px"] + 1 and w * h <= LIMITS["max_pixels"] * 1.001
        assert min(b[0] for b in boxes) == 0 and min(b[1] for b in boxes) == 0
        assert max(b[2] for b in boxes) == pytest.approx(size[0], abs=0.01) and max(b[3] for b in boxes) == pytest.approx(size[1], abs=0.01)
        first_row = sorted((b for b in boxes if b[1] == 0), key=lambda b: b[0])
        for left, right in zip(first_row, first_row[1:]):
            assert left[2] - right[0] == pytest.approx(OVERLAP_MM, abs=0.01)   # a callout cut by one edge is whole in the next tile


def test_a_sheet_that_one_picture_shows_at_its_own_sharpness_has_no_tiles():
    made = plan(*A4, 5.0, **LIMITS)
    assert made["tiles"] == [] and (made["cols"], made["rows"]) == (1, 1)
    assert made["overviewPxPerMm"] == made["tilePxPerMm"] == 5.0   # never sharper than the sheet


def test_a_sheet_too_large_for_the_tiles_allowed_is_rendered_less_sharp_and_says_at_what_sharpness():
    made = plan(*A0, 12.0, **LIMITS)
    assert len(made["tiles"]) <= 12
    assert 5.0 < made["tilePxPerMm"] < 12.0
    assert plan(*A0, 12.0, **{**LIMITS, "max_tiles": 40})["tilePxPerMm"] > made["tilePxPerMm"]


def test_nothing_is_rendered_sharper_than_a_drawing_is_read_at():
    assert plan(*A4, 47.0, **LIMITS)["tilePxPerMm"] == MAX_PX_PER_MM


def test_a_sheet_with_no_size_limits_too_small_or_a_sheet_no_plan_fits_is_refused():
    with pytest.raises(ValueError, match="no size"):
        plan(0, 210, 12, **LIMITS)
    with pytest.raises(ValueError, match="too small"):
        plan(*A4, 12, max_edge_px=100, max_pixels=10_000, max_tiles=1)
    with pytest.raises(ValueError, match="too large"):
        plan(20_000, 20_000, 12, max_edge_px=256, max_pixels=65_536, max_tiles=1)


def test_the_plan_is_the_same_every_time():
    assert plan(*A3, 11.8, **LIMITS) == plan(*A3, 11.8, **LIMITS)


# ── the PNG ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_grey_picture_written_as_png_reads_back_pixel_for_pixel():
    rng = np.random.default_rng(7)
    grey = rng.integers(0, 256, size=(37, 53), dtype=np.uint8)
    assert np.array_equal(_read_png(png(grey)), grey)
    flat = np.full((400, 600), 255, np.uint8)
    assert len(png(flat)) < 2_000   # a blank sheet is a small file


def test_what_is_not_a_grey_picture_is_refused():
    with pytest.raises(ValueError):
        png(np.zeros((4, 4, 3), np.uint8))
    with pytest.raises(ValueError):
        png(np.zeros((0, 4), np.uint8))


# ── a page as pictures ──────────────────────────────────────────────────────────────────────────────────────────────────

# A thick line across the page a third of the way down, from 100 to 700 points.
LINE = _stroke([(100, 200), (700, 200)], 6)


def test_a_page_of_drawn_lines_is_rendered_at_print_sharpness_with_the_line_where_it_was_drawn():
    made = sheet_pictures(_pages(TITLE + LINE), 1, **LIMITS)
    assert made["version"] == PIC_VERSION and made["class"] == "vector"
    assert made["sheetPxPerMm"] == made["tilePxPerMm"] == VECTOR_PX_PER_MM
    assert (made["widthMm"], made["heightMm"]) == (pytest.approx(W * MM_PER_POINT, abs=0.01), pytest.approx(H * MM_PER_POINT, abs=0.01))
    overview = _read_png(base64.b64decode(made["overview"]["png"]))
    assert overview.shape == (made["overview"]["heightPx"], made["overview"]["widthPx"])
    scale = made["overviewPxPerMm"] * MM_PER_POINT
    assert overview[round(200 * scale), round(400 * scale)] < 80      # on the line
    assert overview[round(100 * scale), round(400 * scale)] > 240     # above it: paper
    assert overview[round(200 * scale), round(50 * scale)] > 240      # left of where it starts


def test_each_tile_is_its_own_box_of_the_page():
    made = sheet_pictures(_pages(TITLE + LINE), 1, **LIMITS)
    assert len(made["tiles"]) == made["cols"] * made["rows"] > 1
    res = made["tilePxPerMm"]
    for tile in made["tiles"]:
        x0, y0, x1, y1 = tile["box"]
        pixels = _read_png(base64.b64decode(tile["png"]))
        assert pixels.shape == (tile["heightPx"], tile["widthPx"])
        assert tile["widthPx"] == pytest.approx((x1 - x0) * res, abs=2) and tile["heightPx"] == pytest.approx((y1 - y0) * res, abs=2)
        # The line is at 200 points down, from 100 to 700 points across: dark in the tile exactly where the tile's box holds it.
        line_y, mid_x = 200 * MM_PER_POINT, (max(x0, 100 * MM_PER_POINT) + min(x1, 700 * MM_PER_POINT)) / 2
        if y0 < line_y < y1 and x0 < mid_x < x1:
            assert pixels[round((line_y - y0) * res), round((mid_x - x0) * res)] < 80


def test_a_scan_is_rendered_at_the_sharpness_of_its_picture_and_no_sharper():
    made = sheet_pictures(_pages(TITLE + BIG), 1, **LIMITS)
    assert made["class"] == "bitmap"
    assert made["sheetPxPerMm"] == pytest.approx(80 / (400 * MM_PER_POINT), abs=0.01)   # 80 pixels drawn across 400 points
    assert made["tiles"] == [] and made["tilePxPerMm"] == made["overviewPxPerMm"] == pytest.approx(made["sheetPxPerMm"], abs=0.001)


def test_the_page_asked_for_is_the_page_rendered():
    pdf = _pages(TITLE, TITLE + LINE)
    scale = lambda made: made["overviewPxPerMm"] * MM_PER_POINT   # noqa: E731
    first, second = sheet_pictures(pdf, 1, **LIMITS), sheet_pictures(pdf, 2, **LIMITS)
    assert (first["page"], second["page"]) == (1, 2)
    assert _read_png(base64.b64decode(first["overview"]["png"]))[round(200 * scale(first)), round(400 * scale(first))] > 240
    assert _read_png(base64.b64decode(second["overview"]["png"]))[round(200 * scale(second)), round(400 * scale(second))] < 80


def test_a_file_that_is_no_pdf_a_page_it_does_not_have_and_a_blank_page_are_refused():
    with pytest.raises(ValueError, match="not a PDF"):
        sheet_pictures(b"no pdf", 1, **LIMITS)
    with pytest.raises(ValueError, match="no page 3"):
        sheet_pictures(_pages(TITLE, TITLE), 3, **LIMITS)
    with pytest.raises(ValueError, match="no page 0"):
        sheet_pictures(_pages(TITLE), 0, **LIMITS)
    with pytest.raises(ValueError, match="page 2 is blank"):
        sheet_pictures(_pages(TITLE, ""), 2, **LIMITS)


def test_the_same_page_gives_the_same_pictures():
    pdf = _pages(TITLE + LINE)
    assert sheet_pictures(pdf, 1, **LIMITS) == sheet_pictures(pdf, 1, **LIMITS)


def test_the_route_answers_the_pictures_and_refuses_what_is_no_page():
    import main
    from fastapi.testclient import TestClient

    auth = {"X-API-Key": main._CAD_API_KEY}
    body = {"pdfBase64": base64.b64encode(_pages(TITLE + LINE)).decode(), "page": 1, "maxEdgePx": 2576, "maxPixels": 3_750_656, "maxTiles": 12}
    with TestClient(main.app) as client:
        ok = client.post("/drawing/pictures", json=body, headers=auth)
        assert ok.status_code == 200 and ok.json()["version"] == PIC_VERSION and len(ok.json()["tiles"]) > 1
        assert client.post("/drawing/pictures", json={**body, "page": 4}, headers=auth).status_code == 422
        assert client.post("/drawing/pictures", json={**body, "page": 0}, headers=auth).status_code == 422
        assert client.post("/drawing/pictures", json={**body, "pdfBase64": "***"}, headers=auth).status_code == 422
        assert client.post("/drawing/pictures", json={**body, "maxTiles": 0}, headers=auth).status_code == 422
        assert client.post("/drawing/pictures", json=body).status_code in (401, 403)
