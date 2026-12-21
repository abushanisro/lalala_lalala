from __future__ import annotations

import base64
import math

import pytest

pytest.importorskip("pypdfium2")

from drawing3d.flat_pattern import FLAT_VERSION, flat_patterns  # noqa: E402
from drawing3d.sheet import MM_PER_POINT  # noqa: E402
from test_drawing3d_sheet import H, THICK, THIN, W, _across, _box, _circle, _frame, _head, _stroke, _text  # noqa: E402
from test_pdf_text import _pdf  # noqa: E402

PT = 1.0 / MM_PER_POINT
K = 0.5522847498


def _slot(x0, x1, cy, r, width):
    right = _arc_ops(x1, cy, r, 90.0, -90.0)
    left = _arc_ops(x0, cy, r, -90.0, -270.0)
    return (f"{width} w [] 0 d {x0:.3f} {H - (cy - r):.3f} m {x1:.3f} {H - (cy - r):.3f} l " + right
            + f"{x0:.3f} {H - (cy + r):.3f} l " + left + "S\n")


def _arc_ops(cx, cy, r, from_deg, to_deg):
    ops, steps = "", int(abs(to_deg - from_deg) // 90)
    sign = 1.0 if to_deg > from_deg else -1.0
    for i in range(steps):
        a0 = math.radians(from_deg + sign * 90.0 * i)
        a1 = math.radians(from_deg + sign * 90.0 * (i + 1))
        p0 = (cx + r * math.cos(a0), cy - r * math.sin(a0))
        p3 = (cx + r * math.cos(a1), cy - r * math.sin(a1))
        t0 = (-math.sin(a0) * sign, -math.cos(a0) * sign)
        t1 = (-math.sin(a1) * sign, -math.cos(a1) * sign)
        c1 = (p0[0] + K * r * t0[0], p0[1] + K * r * t0[1])
        c2 = (p3[0] - K * r * t1[0], p3[1] - K * r * t1[1])
        ops += f"{c1[0]:.3f} {H - c1[1]:.3f} {c2[0]:.3f} {H - c2[1]:.3f} {p3[0]:.3f} {H - p3[1]:.3f} c "
    return ops


X0, Y0, LENGTH, WIDTH = 150.0, 180.0, 160.0, 80.0
HOLE_R, SLOT_R, SLOT_LEN = 7.25, 5.5, 9.0


def _flat_page(title="BRACKET_FLAT1 (PART)", with_sizes=True):
    x1, y1 = X0 + LENGTH * PT, Y0 + WIDTH * PT
    content = _frame() + _text(570, 530, title)
    content += _box(X0, Y0, x1, y1, THICK)
    content += _circle(X0 + 140 * PT, Y0 + 20 * PT, HOLE_R * PT, THICK)
    content += _circle(X0 + 140 * PT, Y0 + 60 * PT, HOLE_R * PT, THICK)
    sx = X0 + 60 * PT
    content += _slot(sx, sx + SLOT_LEN * PT, Y0 + 40 * PT, SLOT_R * PT, THICK)
    if with_sizes:
        content += _stroke([(X0, Y0 - 4), (X0, Y0 - 30)], THIN) + _stroke([(x1, Y0 - 4), (x1, Y0 - 30)], THIN)
        content += _across(X0, x1, Y0 - 25, "(160)")
        content += _stroke([(X0 - 4, Y0), (X0 - 40, Y0)], THIN) + _stroke([(X0 - 4, y1), (X0 - 40, y1)], THIN)
        content += _stroke([(X0 - 35, Y0), (X0 - 35, y1)], THIN) + _head((X0 - 35, Y0), (0, -1)) + _head((X0 - 35, y1), (0, 1))
        content += _text(X0 - 38, (Y0 + y1) / 2 + 6, "80", angle=90)
    return _pdf(content, W, H)


def test_flat_page_gives_the_exact_blank_its_holes_and_a_dxf():
    found = flat_patterns(_flat_page())
    assert found["version"] == FLAT_VERSION
    flat = found["flat"]
    assert flat is not None and flat["flatTitled"]
    assert flat["lengthMm"] == pytest.approx(LENGTH, abs=0.05)
    assert flat["widthMm"] == pytest.approx(WIDTH, abs=0.05)
    assert flat["pierceCount"] == 3
    slot_area = SLOT_LEN * 2 * SLOT_R + math.pi * SLOT_R ** 2
    holes_area = 2 * math.pi * HOLE_R ** 2 + slot_area
    assert flat["areaMm2"] == pytest.approx(LENGTH * WIDTH, rel=1e-3)
    assert flat["netAreaMm2"] == pytest.approx(LENGTH * WIDTH - holes_area, rel=2e-3)
    perimeters = 2 * (LENGTH + WIDTH) + 2 * 2 * math.pi * HOLE_R + 2 * SLOT_LEN + 2 * math.pi * SLOT_R
    assert flat["cutLengthMm"] == pytest.approx(perimeters, rel=2e-3)
    circles = [h for h in flat["holes"] if h["kind"] == "circle"]
    assert sorted(round(h["diameterMm"], 1) for h in circles) == [14.5, 14.5]
    assert {c["text"] for c in flat["sizeChecks"]} == {"(160)", "80"}
    dxf = flat["dxf"]
    assert dxf.startswith("0\nSECTION") and dxf.rstrip().endswith("EOF")
    assert dxf.count("\nCIRCLE\n") == 2 and dxf.count("\nARC\n") >= 2 and dxf.count("\nLINE\n") >= 6


def test_outline_points_start_at_the_origin_with_y_up():
    flat = flat_patterns(_flat_page())["flat"]
    xs = [p[0] for p in flat["outline"]]
    ys = [p[1] for p in flat["outline"]]
    assert min(xs) == pytest.approx(0.0, abs=1e-3) and min(ys) == pytest.approx(0.0, abs=1e-3)
    assert max(xs) == pytest.approx(LENGTH, abs=0.05) and max(ys) == pytest.approx(WIDTH, abs=0.05)
    hole = next(h for h in flat["holes"] if h["kind"] == "circle" and h["y"] > 40)
    assert hole["x"] == pytest.approx(140.0, abs=0.05) and hole["y"] == pytest.approx(60.0, abs=0.05)


def test_a_view_not_titled_flat_is_a_candidate_only():
    found = flat_patterns(_flat_page(title="BRACKET (PART)"))
    assert found["flat"] is None
    assert len(found["candidates"]) == 1
    assert found["candidates"][0]["lengthMm"] == pytest.approx(LENGTH, abs=0.05)


def test_a_view_with_no_scale_is_not_measured():
    found = flat_patterns(_flat_page(with_sizes=False))
    assert found["flat"] is None and found["candidates"] == []


def test_not_a_pdf_is_refused():
    with pytest.raises(ValueError):
        flat_patterns(b"not a pdf")


def test_the_route_returns_the_flat_pattern():
    import main
    from fastapi.testclient import TestClient

    auth = {"X-API-Key": main._CAD_API_KEY}
    with TestClient(main.app) as client:
        ok = client.post("/drawing/flat-pattern", json={"pdfBase64": base64.b64encode(_flat_page()).decode()}, headers=auth)
        assert ok.status_code == 200 and ok.json()["flat"]["pierceCount"] == 3
        assert client.post("/drawing/flat-pattern", json={"pdfBase64": base64.b64encode(b"no pdf").decode()}, headers=auth).status_code == 422
        assert client.post("/drawing/flat-pattern", json={"pdfBase64": "***"}, headers=auth).status_code == 422
        assert client.post("/drawing/flat-pattern", json={"pdfBase64": ""}).status_code in (401, 403)
