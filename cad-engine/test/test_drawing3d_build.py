"""Stage 3 of the drawing-to-solid reconstruction: coordinates solved from printed dimensions, and the body built from them.

The sheets here are written by the tests in the engine's sheet_v3 form. Their lines are drawn a little off the printed
sizes on purpose (as a sheet's scale and rounding leave them): a body that comes out at the printed sizes exactly shows
that every size came from a printed value and none from the drawing.
"""
import math
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from drawing3d.build import NotBuilt, build, write_step  # noqa: E402
from drawing3d.solve import Axis  # noqa: E402

EXACT = 1e-6


# ---------------------------------------------------------------------------------------------------------------------
# The solver
# ---------------------------------------------------------------------------------------------------------------------

def test_dimensions_tie_grid_lines_exactly_and_a_group_no_dimension_reaches_is_placed_by_scale():
    axis = Axis([100.0, 100.1, 140.3, 150.0, 200.0], mm_per_pt=1.0)
    assert len(axis.lines) == 4                                   # 100 and 100.1 are one grid line
    left, right, far = axis.node(100.05), axis.node(140.3), axis.node(200.0)
    assert axis.relate(left, right, 40.0, "t1")
    assert axis.relate(right, axis.node(150.0), 10.0, "t2")
    got = axis.solve()
    assert got[axis.index(right)].mm - got[axis.index(left)].mm == pytest.approx(40.0, abs=EXACT)
    assert got[axis.index(right)].tokens == ["t1", "t2"] and not got[axis.index(right)].from_scale
    assert got[axis.index(far)].from_scale and got[axis.index(far)].mm == pytest.approx(200.0)


def test_a_dimension_that_disagrees_with_the_others_is_a_conflict_not_an_average():
    axis = Axis([0.0, 10.0, 30.0], mm_per_pt=1.0)
    a, b, c = (axis.node(p) for p in (0.0, 10.0, 30.0))
    assert axis.relate(a, b, 10.0, "t1") and axis.relate(b, c, 20.0, "t2")
    assert not axis.relate(a, c, 30.5, "t3")
    assert axis.conflicts == ["t3 says 30.5 mm where the other dimensions give 30 mm"]
    assert axis.solve()[axis.index(c)].mm - axis.solve()[axis.index(a)].mm == pytest.approx(30.0, abs=EXACT)


def test_a_radius_axis_measures_from_its_origin():
    axis = Axis([10.2, 6.1], mm_per_pt=1.0, origin_pt=0.0)
    outer, inner = axis.node(10.2), axis.node(6.1)
    axis.anchor(outer, 10.0, "t1")
    axis.relate(outer, inner, -4.0, "t2")
    got = axis.solve()
    assert got[axis.index(outer)].mm == pytest.approx(10.0, abs=EXACT)
    assert got[axis.index(inner)].mm == pytest.approx(6.0, abs=EXACT)


# ---------------------------------------------------------------------------------------------------------------------
# Sheets written by the tests
# ---------------------------------------------------------------------------------------------------------------------

def _line(i, x0, y0, x1, y1, view, style="visible"):
    return {"id": f"s{i}", "kind": "line", "style": style, "view": view, "x0": x0, "y0": y0, "x1": x1, "y1": y1}


def _rect(start, x0, y0, x1, y1, view):
    return [_line(start, x0, y0, x1, y0, view), _line(start + 1, x1, y0, x1, y1, view),
            _line(start + 2, x1, y1, x0, y1, view), _line(start + 3, x0, y1, x0, y0, view)]


def _token(i, value, kind="linear", text=None):
    return {"id": f"t{i}", "text": text or f"{value:g}", "box": [0, 0, 1, 1], "kind": kind, "value": value}


def _dim(i, token, view, x0, y0, x1, y1, agrees=True):
    return {"id": f"d{i}", "token": f"t{token}", "kind": "linear", "view": view, "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "span": math.hypot(x1 - x0, y1 - y0), "mmPerPt": 1.0, "agrees": agrees}


def _view(i, box, mm=1.0):
    return {"id": f"v{i}", "box": box, "scale": {"mmPerPt": mm, "from": "dimensions", "dimensions": 1, "agree": 1}}


def _millimetres():
    """The unit record of a sheet that states millimetres, as the reader writes it (drawing3d/units.py)."""
    from drawing3d.units import resolve
    return resolve([{"unit": "mm", "token": None, "text": "ALL DIMENSIONS ARE IN MM"}], [], None)


def _sheet(views, segments, tokens, dimensions, leaders=()):
    return {"version": "sheet_v3", "status": "ok", "pages": 1, "page": {"index": 0, "width": 842, "height": 595},
            "scale": None, "projection": "third", "units": _millimetres(), "views": views, "tables": [], "segments": segments,
            "tokens": tokens, "dimensions": dimensions, "leaders": list(leaders), "notes": []}


def _interpretation(kind, view, sizes, features=()):
    return {"interpreter": "d3i_1", "sheetVersion": "sheet_v3", "isPartDrawing": True, "views": [],
            "form": {"kind": kind, "view": view, "sizeTokens": sizes, "reason": ""}, "features": list(features),
            "datums": [], "questions": [], "review": []}


def _plate(with_hole_place=True):
    """A plate 40 x 20, 5 thick, with a Ø6 hole 10 from its left edge and 8 below its top. The front view (v1) is drawn
    40.3 x 20.2 and the hole 10.1 / 8.05 in: off its printed sizes. The side view (v2) is drawn 5.2 wide."""
    segs = _rect(1, 100, 100, 140.3, 120.2, "v1") + _rect(5, 180, 100, 185.2, 120.2, "v2")
    segs.append({"id": "s9", "kind": "circle", "style": "visible", "view": "v1", "cx": 110.1, "cy": 108.05, "r": 3.05})
    tokens = [_token(1, 40), _token(2, 20), _token(3, 6, "diameter", "Ø6 THRU"), _token(4, 10), _token(5, 8), _token(6, 5)]
    dims = [_dim(1, 1, "v1", 100, 90, 140.3, 90), _dim(2, 2, "v1", 90, 100, 90, 120.2), _dim(6, 6, "v2", 180, 90, 185.2, 90)]
    if with_hole_place:
        dims += [_dim(4, 4, "v1", 100, 130, 110.1, 130), _dim(5, 5, "v1", 150, 100, 150, 108.05)]
    sheet = _sheet([_view(1, [100, 100, 140.3, 120.2]), _view(2, [180, 100, 185.2, 120.2])], segs, tokens, dims,
                   [{"token": "t3", "x": 112, "y": 106, "target": "s9"}])
    hole = {"kind": "hole", "view": "v1", "sizeTokens": ["t3"], "placeTokens": ["t4", "t5"], "countToken": None,
            "onAxis": False, "through": True, "stated": "Ø6 THRU", "unsure": False}
    return sheet, _interpretation("extrude", "v1", ["t1", "t2", "t6"], [hole])


def _volume(shape):
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GProp import GProp_GProps

    props = GProp_GProps()
    brepgprop.VolumeProperties(shape, props, 1e-9)
    return props.Mass()


def _extent(shape):
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib

    box = Bnd_Box()
    brepbndlib.AddOptimal(shape, box, False, False)
    x0, y0, z0, x1, y1, z1 = box.Get()
    return x1 - x0, y1 - y0, z1 - z0


# ---------------------------------------------------------------------------------------------------------------------
# The body
# ---------------------------------------------------------------------------------------------------------------------

def test_a_plate_is_built_at_its_printed_sizes_not_its_drawn_ones():
    sheet, interp = _plate()
    body = build(sheet, interp)
    assert body.status == "needs_review" and body.kind == "extrude", body.reason
    assert _volume(body.shape) == pytest.approx(40 * 20 * 5 - math.pi * 3 ** 2 * 5, abs=1e-6)
    assert _extent(body.shape) == pytest.approx((40, 20, 5), abs=1e-6)
    assert not any("scale" in f for f in body.flags), body.flags
    assert all(not c["fromScale"] for c in body.coordinates)
    assert {"t1", "t4"} <= {t for c in body.coordinates if c["axis"] == "x" for t in c["tokens"]}


def test_a_hole_no_dimension_places_is_built_but_flagged_as_placed_by_scale():
    sheet, interp = _plate(with_hole_place=False)
    body = build(sheet, interp)
    assert body.status == "needs_review"
    assert any("placed by the drawing's scale" in f for f in body.flags)
    assert any(c["fromScale"] for c in body.coordinates)
    assert _volume(body.shape) == pytest.approx(40 * 20 * 5 - math.pi * 3 ** 2 * 5, abs=1e-6)   # its size is still printed


def test_a_circle_with_no_printed_size_is_not_cut():
    sheet, interp = _plate()
    sheet["leaders"] = []
    interp["features"] = []
    body = build(sheet, interp)
    assert _volume(body.shape) == pytest.approx(40 * 20 * 5, abs=1e-6)
    assert any("is not cut" in f for f in body.flags)


def test_a_depth_no_dimension_gives_is_taken_from_the_scale_and_flagged():
    sheet, interp = _plate()
    sheet["dimensions"] = [d for d in sheet["dimensions"] if d["view"] != "v2"]
    body = build(sheet, interp)
    assert body.status == "needs_review"
    assert any("depth lines are placed by the drawing's scale" in f for f in body.flags), body.flags
    assert _extent(body.shape)[2] == pytest.approx(5.2, abs=1e-6)     # the drawn depth, never passed off as printed


def _plate_with_edge_views(third_box):
    """The plate with its edge view below its front view (v2, no dimension on it) and a second edge view in that row (v3),
    on which the thickness 5 is printed, as a ring's thickness is printed on the edge view that has room for it."""
    sheet, interp = _plate()
    x0, y0, x1, y1 = third_box
    sheet["views"] = [_view(1, [100, 100, 140.3, 120.2]), _view(2, [100, 140, 140.3, 145.2]), _view(3, third_box)]
    sheet["segments"] = [g for g in sheet["segments"] if g["view"] == "v1"] + _rect(5, 100, 140, 140.3, 145.2, "v2") + _rect(20, x0, y0, x1, y1, "v3")
    sheet["dimensions"] = [d for d in sheet["dimensions"] if d["view"] == "v1"] + [_dim(6, 6, "v3", x1 + 10, y0, x1 + 10, y1)]
    return sheet, interp


def test_the_depth_printed_on_another_edge_view_of_the_same_row_is_the_bodys_depth():
    sheet, interp = _plate_with_edge_views([180, 140, 200.2, 145.2])
    body = build(sheet, interp)
    assert _extent(body.shape) == pytest.approx((40, 20, 5), abs=1e-6)       # the printed 5, not the drawn 5.2
    assert not any("depth" in f and "scale" in f for f in body.flags), body.flags


def test_a_view_drawn_over_another_extent_does_not_lend_its_dimension_as_the_depth():
    # The third view stands in the same row but is 9.9 tall where the edge view is 5.2: its 5 is some other size.
    sheet, interp = _plate_with_edge_views([180, 140, 200.2, 149.9])
    sheet["tokens"][5]["value"] = 9.9
    with pytest.raises(NotBuilt, match="depth is not printed"):
        build(sheet, interp)


def _shaft(hollow=False):
    """A shaft turned about a horizontal axis at y = 200: Ø20 for 30, then Ø12 for 30 (drawn 20.4, 12.2, 30.3, 60.5).
    Hollow: a tube Ø30 / Ø20, 40 long, drawn as a full section of two regions."""
    if hollow:
        segs = _rect(1, 100, 184.8, 140.6, 189.9, "v1") + _rect(5, 100, 210.1, 140.6, 215.2, "v1")
        segs.append(_line(9, 90, 200, 150, 200, "v1", "centre"))
        tokens = [_token(1, 30, "diameter", "Ø30"), _token(2, 20, "diameter", "Ø20"), _token(3, 40)]
        dims = [_dim(1, 1, "v1", 95, 184.8, 95, 215.2), _dim(2, 2, "v1", 120, 189.9, 120, 210.1), _dim(3, 3, "v1", 100, 230, 140.6, 230)]
        return _sheet([_view(1, [100, 184.8, 140.6, 215.2])], segs, tokens, dims), _interpretation("revolve", "v1", ["t1", "t2", "t3"])
    top, step, bottom = 189.8, 193.9, 210.2
    segs = [
        _line(1, 100, top, 130.3, top, "v1"), _line(2, 130.3, top, 130.3, step, "v1"), _line(3, 130.3, step, 160.5, step, "v1"),
        _line(4, 160.5, step, 160.5, 206.1, "v1"), _line(5, 160.5, 206.1, 130.3, 206.1, "v1"), _line(6, 130.3, 206.1, 130.3, bottom, "v1"),
        _line(7, 130.3, bottom, 100, bottom, "v1"), _line(8, 100, bottom, 100, top, "v1"), _line(9, 90, 200, 170, 200, "v1", "centre"),
    ]
    tokens = [_token(1, 20, "diameter", "Ø20"), _token(2, 12, "diameter", "Ø12"), _token(3, 30), _token(4, 60)]
    dims = [_dim(1, 1, "v1", 95, top, 95, bottom), _dim(2, 2, "v1", 165, step, 165, 206.1),
            _dim(3, 3, "v1", 100, 225, 130.3, 225), _dim(4, 4, "v1", 100, 235, 160.5, 235)]
    return _sheet([_view(1, [100, top, 160.5, bottom])], segs, tokens, dims), _interpretation("revolve", "v1", ["t1", "t2", "t3", "t4"])


def test_a_stepped_shaft_is_turned_at_its_printed_diameters_and_lengths():
    sheet, interp = _shaft()
    body = build(sheet, interp)
    assert body.status == "needs_review" and body.kind == "revolve", body.reason
    assert _volume(body.shape) == pytest.approx(math.pi * (10 ** 2 * 30 + 6 ** 2 * 30), abs=1e-6)
    assert _extent(body.shape) == pytest.approx((60, 20, 20), abs=1e-6)
    assert not any("scale" in f for f in body.flags), body.flags


def test_a_tube_drawn_as_a_full_section_is_turned_once():
    sheet, interp = _shaft(hollow=True)
    body = build(sheet, interp)
    assert body.status == "needs_review", body.reason
    assert _volume(body.shape) == pytest.approx(math.pi * (15 ** 2 - 10 ** 2) * 40, abs=1e-6)


def test_a_bore_on_the_axis_is_cut_at_its_printed_diameter():
    sheet, interp = _shaft()
    sheet["tokens"].append(_token(5, 8, "diameter", "Ø8 THRU"))
    interp["features"] = [{"kind": "bore", "view": "v1", "sizeTokens": ["t5"], "placeTokens": [], "countToken": None,
                           "onAxis": True, "through": True, "stated": "Ø8 THRU", "unsure": False}]
    body = build(sheet, interp)
    assert _volume(body.shape) == pytest.approx(math.pi * (10 ** 2 * 30 + 6 ** 2 * 30 - 4 ** 2 * 60), abs=1e-6)


def test_conflicting_diameters_are_flagged():
    sheet, interp = _shaft()
    sheet["tokens"].append(_token(5, 20.5, "diameter", "Ø20.5"))
    sheet["dimensions"].append(_dim(5, 5, "v1", 97, 189.8, 97, 210.2))
    body = build(sheet, interp)
    assert any("Conflicting dimensions (radius)" in f for f in body.flags)


@pytest.mark.parametrize("form, why", [({"kind": "unknown", "view": "v1", "sizeTokens": []}, "neither"),
                                       ({"kind": "extrude", "view": "v9", "sizeTokens": []}, "no view")])
def test_a_body_with_no_form_or_view_is_not_built(form, why):
    sheet, interp = _plate()
    interp["form"] = form
    with pytest.raises(NotBuilt, match=why):
        build(sheet, interp)


def test_the_body_is_written_as_step():
    sheet, interp = _plate()
    data = write_step(build(sheet, interp).shape, "plate")
    assert data.startswith(b"ISO-10303-21") and b"AUTOMOTIVE_DESIGN" in data.upper() or b"AP214" in data.upper()


def test_the_route_answers_the_body_as_step_with_its_evidence():
    from drawing3d.build_api import BuildRequest, drawing_build
    import base64

    sheet, interp = _plate()
    got = drawing_build(BuildRequest(sheet=sheet, interpretation=interp, name="plate"))
    assert got["status"] == "needs_review" and got["kind"] == "extrude"
    assert base64.b64decode(got["stepBase64"]).startswith(b"ISO-10303-21")
    assert got["measured"]["valid"] is True
    interp["form"]["kind"] = "unknown"
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as refused:
        drawing_build(BuildRequest(sheet=sheet, interpretation=interp))
    assert refused.value.status_code == 422 and "neither" in refused.value.detail
