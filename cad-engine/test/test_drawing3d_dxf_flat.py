from __future__ import annotations

import base64
import math

import pytest

from drawing3d.dxf_flat import DXF_FLAT_VERSION, dxf_flat


def _dxf(entities: list[str], insunits: int | None = 4, blocks: list[str] | None = None) -> bytes:
    rows = ["0", "SECTION", "2", "HEADER"]
    if insunits is not None:
        rows += ["9", "$INSUNITS", "70", str(insunits)]
    rows += ["0", "ENDSEC"]
    if blocks:
        rows += ["0", "SECTION", "2", "BLOCKS", *blocks, "0", "ENDSEC"]
    rows += ["0", "SECTION", "2", "ENTITIES", *entities, "0", "ENDSEC", "0", "EOF"]
    return ("\n".join(rows) + "\n").encode()


def _line(x0, y0, x1, y1, layer="0"):
    return ["0", "LINE", "8", layer, "10", str(x0), "20", str(y0), "11", str(x1), "21", str(y1)]


def _rect(w, h, x=0.0, y=0.0):
    return _line(x, y, x + w, y) + _line(x + w, y, x + w, y + h) + _line(x + w, y + h, x, y + h) + _line(x, y + h, x, y)


def _circle(cx, cy, r):
    return ["0", "CIRCLE", "8", "0", "10", str(cx), "20", str(cy), "40", str(r)]


def _lwpoly(points, closed=True):
    rows = ["0", "LWPOLYLINE", "8", "0", "90", str(len(points)), "70", "1" if closed else "0"]
    for p in points:
        rows += ["10", str(p[0]), "20", str(p[1])]
        if len(p) > 2:
            rows += ["42", str(p[2])]
    return rows


def test_a_plate_with_two_holes_and_a_bend_line():
    out = dxf_flat(_dxf(_rect(200, 80) + _circle(20, 40, 5) + _circle(180, 40, 5) + _line(100, 0, 100, 80, "BEND_UP")))
    assert out["version"] == DXF_FLAT_VERSION
    assert out["ok"] is True
    assert out["units"] == {"unit": "millimetres", "stated": True}
    assert (out["lengthMm"], out["widthMm"]) == (200.0, 80.0)
    assert out["pierceCount"] == 2
    assert out["netAreaMm2"] == pytest.approx(200 * 80 - 2 * math.pi * 25, rel=1e-3)
    assert out["cutLengthMm"] == pytest.approx(2 * 280 + 2 * math.pi * 10, rel=1e-3)
    assert out["bendLinesMm"] == [80.0]
    assert sorted(h["diameterMm"] for h in out["holes"]) == [10.0, 10.0]


def test_inches_are_converted():
    out = dxf_flat(_dxf(_rect(4, 2), insunits=1))
    assert out["units"] == {"unit": "inches", "stated": True}
    assert (out["lengthMm"], out["widthMm"]) == (101.6, 50.8)


def test_no_units_is_said():
    out = dxf_flat(_dxf(_rect(100, 50), insunits=None))
    assert out["ok"] is True
    assert out["units"] == {"unit": "not stated", "stated": False}


def test_a_rounded_slot_from_bulges():
    slot = _lwpoly([(40, 30, 0), (60, 30, 1), (60, 40, 0), (40, 40, 1)])
    out = dxf_flat(_dxf(_rect(100, 70) + slot))
    assert out["ok"] is True
    assert out["pierceCount"] == 1
    hole = out["holes"][0]
    assert hole["kind"] == "loop"
    assert hole["lengthMm"] == pytest.approx(30.0, abs=0.05)
    assert hole["widthMm"] == pytest.approx(10.0, abs=0.05)
    slot_area = 20 * 10 + math.pi * 25
    assert out["netAreaMm2"] == pytest.approx(7000 - slot_area, rel=2e-3)


def test_a_mirrored_arc_stays_on_its_ends():
    arc = ["0", "ARC", "8", "0", "10", "-50", "20", "0", "40", "50", "50", "0", "51", "180", "230", "-1"]
    out = dxf_flat(_dxf(arc + _line(0, 0, 100, 0)))
    assert out["ok"] is True
    assert out["widthMm"] == pytest.approx(50.0, abs=0.05)
    assert out["areaMm2"] == pytest.approx(math.pi * 2500 / 2, rel=2e-3)


def test_a_block_placed_once_is_read():
    block = ["0", "BLOCK", "8", "0", "2", "PART", "10", "0", "20", "0", *_rect(50, 20), "0", "ENDBLK"]
    insert = ["0", "INSERT", "8", "0", "2", "PART", "10", "10", "20", "10", "41", "2", "42", "2", "50", "90"]
    out = dxf_flat(_dxf(insert, blocks=block))
    assert out["ok"] is True
    assert (out["lengthMm"], out["widthMm"]) == (40.0, 100.0)


def test_two_blanks_side_by_side_are_not_one_blank():
    out = dxf_flat(_dxf(_rect(50, 50) + _rect(50, 50, x=100)))
    assert out["ok"] is False
    assert "2 separate outlines" in out["why"]


def test_a_drawing_sheet_with_views_is_not_a_blank():
    out = dxf_flat(_dxf(_rect(400, 300) + _rect(100, 50, 20, 20) + _circle(50, 45, 5)))
    assert out["ok"] is False
    assert "inside cut-outs" in out["why"]


def test_dashed_centre_lines_are_not_cut():
    centre = ["0", "LINE", "8", "0", "6", "CENTER", "10", "0", "20", "40", "11", "200", "21", "40"]
    out = dxf_flat(_dxf(_rect(200, 80) + centre))
    assert out["ok"] is True
    assert out["cutLengthMm"] == pytest.approx(560.0)


def test_text_is_ignored_and_unknown_entities_are_named():
    text = ["0", "TEXT", "8", "0", "10", "5", "20", "5", "40", "3", "1", "PART-1"]
    region = ["0", "REGION", "8", "0"]
    out = dxf_flat(_dxf(_rect(100, 50) + text + region))
    assert out["ok"] is True
    assert out["unread"] == ["1 region"]


def test_no_outline():
    out = dxf_flat(_dxf(_line(0, 0, 10, 0)))
    assert out["ok"] is False
    assert out["why"] == "no closed outline was found in it"


def test_not_a_dxf():
    with pytest.raises(ValueError):
        dxf_flat(b"%PDF-1.7\nhello")
    with pytest.raises(ValueError):
        dxf_flat(b"AutoCAD Binary DXF\r\n\x1a\x00")


def test_the_route_reads_a_dxf():
    import main
    from fastapi.testclient import TestClient

    auth = {"X-API-Key": main._CAD_API_KEY}
    body = base64.b64encode(_dxf(_rect(120, 60) + _circle(30, 30, 4))).decode()
    with TestClient(main.app) as client:
        ok = client.post("/drawing/dxf-flat", json={"dxfBase64": body}, headers=auth)
        assert ok.status_code == 200 and ok.json()["pierceCount"] == 1
        assert client.post("/drawing/dxf-flat", json={"dxfBase64": base64.b64encode(b"%PDF").decode()}, headers=auth).status_code == 422
        assert client.post("/drawing/dxf-flat", json={"dxfBase64": "***"}, headers=auth).status_code == 422
        assert client.post("/drawing/dxf-flat", json={"dxfBase64": ""}).status_code in (401, 403)
