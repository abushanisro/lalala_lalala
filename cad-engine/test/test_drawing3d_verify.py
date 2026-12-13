"""Stage 4 of the drawing-to-solid reconstruction: the solid measured against its sheet.

A right solid must come out `verified`, and a solid that is wrong in any way the sheet can show (a size a micron off, a
hole moved, missing or added, a rounded edge no orthographic view shows, a printed mass it does not weigh) must stay at
`needs_review`. The sheets are written by the tests in the engine's sheet_v2 form (see test_drawing3d_build.py), drawn
a little off their printed sizes as a real sheet's scale leaves them.
"""
import copy
import math
import os
import re
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))

from drawing3d.build import build  # noqa: E402
from drawing3d.verify import Frame, _compare, _project, _ViewLines, printed_mass, verify  # noqa: E402
from test_drawing3d_build import _dim, _line, _plate, _rect, _shaft, _sheet, _token, _view  # noqa: E402


def _roles(interp, **roles):
    interp["views"] = [{"view": v, "role": r, "sectionOf": None, "labelToken": None} for v, r in roles.items()]
    return interp


def _plate_sheet():
    sheet, interp = _plate()
    return sheet, _roles(interp, v1="front", v2="right")


def _exact_plate(k=5.0):
    """The plate drawn exactly at k:1 (k points a millimetre), as a CAD program draws it: front view at (100, 100), the
    right view beside it, every printed size dimensioned. The line tolerance is then 1/k mm on the part."""
    def rect(start, x, y, w, h, view):
        return _rect(start, x, y, x + w * k, y + h * k, view)

    fx, fy, sx = 100.0, 100.0, 100.0 + 40 * k + 40
    segs = rect(1, fx, fy, 40, 20, "v1") + rect(5, sx, fy, 5, 20, "v2")
    segs.append({"id": "s9", "kind": "circle", "style": "visible", "view": "v1", "cx": fx + 10 * k, "cy": fy + 8 * k, "r": 3 * k})
    segs += [_line(10, sx, fy + 5 * k, sx + 5 * k, fy + 5 * k, "v2", "hidden"), _line(11, sx, fy + 11 * k, sx + 5 * k, fy + 11 * k, "v2", "hidden")]
    tokens = [_token(1, 40), _token(2, 20), _token(3, 6, "diameter", "Ø6 THRU"), _token(4, 10), _token(5, 8), _token(6, 5)]

    def dim(i, t, view, x0, y0, x1, y1):
        d = _dim(i, t, view, x0, y0, x1, y1)
        d["mmPerPt"] = 1 / k
        return d

    dims = [dim(1, 1, "v1", fx, fy - 20, fx + 40 * k, fy - 20), dim(2, 2, "v1", fx - 20, fy, fx - 20, fy + 20 * k),
            dim(4, 4, "v1", fx, fy + 20 * k + 20, fx + 10 * k, fy + 20 * k + 20), dim(5, 5, "v1", fx + 40 * k + 15, fy, fx + 40 * k + 15, fy + 8 * k),
            dim(6, 6, "v2", sx, fy - 20, sx + 5 * k, fy - 20)]
    views = [_view(1, [fx, fy, fx + 40 * k, fy + 20 * k], 1 / k), _view(2, [sx, fy, sx + 5 * k, fy + 20 * k], 1 / k)]
    sheet = _sheet(views, segs, tokens, dims, [{"token": "t3", "x": fx + 12 * k, "y": fy + 6 * k, "target": "s9"}])
    hole = {"kind": "hole", "view": "v1", "sizeTokens": ["t3"], "placeTokens": ["t4", "t5"], "countToken": None,
            "onAxis": False, "through": True, "stated": "Ø6 THRU", "unsure": False}
    from test_drawing3d_build import _interpretation
    return sheet, _roles(_interpretation("extrude", "v1", ["t1", "t2", "t6"], [hole]), v1="front", v2="right")


def _box_with_hole(size=(40.0, 20.0, 5.0), holes=((10.0, 8.0, 3.0),)):
    """The plate as the builder makes it (its front face at z = 0, its top edge at y = 0, the body toward -z and -y),
    with holes (x from the left, depth below the top, radius) cut through."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    w, h, t = size
    shape = BRepPrimAPI_MakeBox(gp_Pnt(0, -h, -t), w, h, t).Shape()
    for x, y, r in holes:
        shape = BRepAlgoAPI_Cut(shape, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, -y, -t - 1), gp_Dir(0, 0, 1)), r, t + 2).Shape()).Shape()
    return shape


# ---------------------------------------------------------------------------------------------------------------------
# A right solid
# ---------------------------------------------------------------------------------------------------------------------

def test_an_exact_drawing_at_five_to_one_verifies_the_right_solid():
    sheet, interp = _exact_plate()
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "verified", verdict.mismatches
    v2 = next(v for v in verdict.views if v["view"] == "v2")
    assert v2["sheetLines"] == 6 and v2["explained"] == 6           # the hole's hidden walls too


def test_the_built_plate_is_verified_against_its_sheet():
    sheet, interp = _plate_sheet()
    body = build(sheet, interp)
    verdict = verify(body.shape, sheet, interp, body.coordinates)
    assert verdict.status == "verified", verdict.mismatches
    assert {s["token"]: s["measured"] for s in verdict.sizes} == {"t1": 40.0, "t2": 20.0, "t6": 5.0, "t4": 10.0, "t5": 8.0, "t3": 6.0}
    assert all(v["unexplained"] == [] and v["undrawn"] == [] for v in verdict.views if v["checked"])


def test_the_same_solid_turned_and_moved_anywhere_is_verified():
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
    from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec

    sheet, interp = _plate_sheet()
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), math.pi / 2)
    move = gp_Trsf()
    move.SetTranslation(gp_Vec(123.0, -45.0, 6.5))
    shape = BRepBuilderAPI_Transform(BRepBuilderAPI_Transform(_box_with_hole(), turn, True).Shape(), move, True).Shape()
    assert verify(shape, sheet, interp).status == "verified"


def test_a_turned_shaft_needs_one_view():
    sheet, interp = _shaft()
    _roles(interp, v1="front")
    body = build(sheet, interp)
    # As a drawing shows it, the step from Ø20 to Ø12 is one line across the whole Ø20 (the build test draws its outline).
    sheet["segments"].append(_line(10, 130.3, 193.9, 130.3, 206.1, "v1"))
    verdict = verify(body.shape, sheet, interp, body.coordinates)
    assert verdict.status == "verified", verdict.mismatches


def test_an_extruded_body_needs_a_second_view_for_its_depth():
    sheet, interp = _plate_sheet()
    sheet["views"] = sheet["views"][:1]
    sheet["segments"] = [s for s in sheet["segments"] if s["view"] == "v1"]
    sheet["dimensions"] = [d for d in sheet["dimensions"] if d["view"] == "v1"]
    interp["views"] = interp["views"][:1]
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "needs_review"
    assert any("depth is not confirmed" in m for m in verdict.mismatches)


# ---------------------------------------------------------------------------------------------------------------------
# A wrong solid
# ---------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("shape_args, what", [
    ({"holes": ((10.001, 8.0, 3.0),)}, "t4"),                   # the hole one micron off its place
    ({"size": (40.0, 20.0, 5.0005)}, "t6"),                     # half a micron too thick
    ({"holes": ((10.0, 8.0, 3.25),)}, "t3"),                    # a Ø6.5 hole where Ø6 is printed
    ({"size": (40.0, 20.0, 5.0), "holes": ()}, "s9"),           # the hole missing
    ({"holes": ((10.0, 8.0, 3.0), (30.0, 10.0, 2.0))}, "undrawn"),   # a hole the sheet does not draw
    ({"holes": ((20.0, 8.0, 3.0),)}, "s9"),                     # the hole in the middle (a plate turned over is the same plate)
])
def test_a_solid_the_sheet_does_not_show_is_not_verified(shape_args, what):
    sheet, interp = _plate_sheet()
    verdict = verify(_box_with_hole(**shape_args), sheet, interp)
    assert verdict.status == "needs_review"
    text = " ".join(verdict.mismatches)
    views = {v["view"]: v for v in verdict.views}
    if what == "undrawn":
        assert views["v1"]["undrawn"]
    elif what.startswith("s"):
        assert what in views["v1"]["unexplained"] or "t3" in text
    else:
        assert any(s["token"] == what and not s["ok"] for s in verdict.sizes), text


def test_a_coordinate_placed_by_the_scale_keeps_the_solid_at_review():
    sheet, interp = _plate()
    _roles(interp, v1="front", v2="right")
    sheet2, interp2 = _plate(with_hole_place=False)
    _roles(interp2, v1="front", v2="right")
    body = build(sheet2, interp2)
    verdict = verify(body.shape, sheet2, interp2, body.coordinates)
    assert verdict.status == "needs_review"
    assert any("placed by the drawing's scale" in m for m in verdict.mismatches)


@pytest.mark.parametrize("role, why", [("section", "the section view v3: no cutting line on the sheet for it"),
                                       ("detail", "the detail view v3 is not checked against the solid")])
def test_a_section_with_no_cutting_line_or_a_detail_view_is_not_taken_as_checked(role, why):
    sheet, interp = _plate_sheet()
    sheet["views"].append(_view(3, [300, 100, 320, 120]))
    sheet["segments"] += _rect(20, 300, 100, 320, 120, "v3")
    interp["views"].append({"view": "v3", "role": role, "sectionOf": "v1", "labelToken": None})
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "needs_review"
    assert why in verdict.mismatches


# ---------------------------------------------------------------------------------------------------------------------
# Section views: the solid cut where the sheet's cutting line runs
# ---------------------------------------------------------------------------------------------------------------------

def _sectioned(sight=(-1.0, 0.0), label="SECTION A-A", role="section"):
    """The 5:1 plate with a second hole, Ø4 at 30 from the left and 12 below the top, and its side view drawn as
    SECTION A-A: the front view cut square across 20 from the left, between the holes, and seen along the arrows. Seen
    leftward (the arrows' way, sight -x), the cut keeps the Ø6 hole's half: its walls lie behind the cut face, dashed,
    and the Ø4 hole is gone (a plain side view would show both holes' walls)."""
    sheet, interp = _exact_plate()
    k, fx, fy = 5.0, 100.0, 100.0
    sheet["segments"].append({"id": "s12", "kind": "circle", "style": "visible", "view": "v1", "cx": fx + 30 * k, "cy": fy + 12 * k, "r": 2 * k})
    sheet["tokens"] += [{"id": "t7", "text": label, "box": [0, 0, 1, 1], "kind": "note"},
                        {"id": "t8", "text": "A", "box": [0, 0, 1, 1], "kind": "note"},
                        {"id": "t9", "text": "A", "box": [0, 0, 1, 1], "kind": "note"}]
    sheet["sections"] = [{"id": "x1", "letter": "A", "view": "v1", "x0": fx + 20 * k, "y0": fy + 20 * k + 10,
                          "x1": fx + 20 * k, "y1": fy - 10, "sight": list(sight), "tokens": ["t8", "t9"]}]
    interp["views"] = [{"view": "v1", "role": "front", "sectionOf": None, "labelToken": None},
                       {"view": "v2", "role": role, "sectionOf": "v1" if role == "section" else None,
                        "labelToken": "t7" if role == "section" else None}]
    return sheet, interp


def _two_holes():
    return _box_with_hole(holes=((10.0, 8.0, 3.0), (30.0, 12.0, 2.0)))


def test_a_section_view_is_the_solid_cut_where_its_line_runs_seen_along_its_arrows():
    sheet, interp = _sectioned()
    verdict = verify(_two_holes(), sheet, interp)
    assert verdict.status == "verified", verdict.mismatches
    v2 = next(v for v in verdict.views if v["view"] == "v2")
    assert v2["cut"] == {"line": "x1", "letter": "A", "of": "v1", "toward": [1, 0, 0], "at": 20.0, "drawnAt": 20.0, "onFeature": True}
    assert v2["explained"] == v2["sheetLines"] == 6 and v2["undrawn"] == []
    assert next(s for s in verdict.sizes if s["token"] == "t6")["measured"] == 5.0     # a size on the section measures


def test_a_section_seen_the_other_way_is_not_the_drawing():
    sheet, interp = _sectioned(sight=(1.0, 0.0))
    verdict = verify(_two_holes(), sheet, interp)
    assert verdict.status == "needs_review"
    assert any(m.startswith("the section view v2: ") and "not on the cut solid" in m for m in verdict.mismatches), verdict.mismatches


def test_a_pocket_only_the_section_shows_is_not_verified():
    """A pocket in the back face, across the cutting line: the front and side views would show it only dashed (a
    hidden edge need not be drawn), but cut through, its walls are edges seen: the section must draw them."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
    from OCC.Core.gp import gp_Pnt

    sheet, interp = _sectioned()
    pocket = BRepPrimAPI_MakeBox(gp_Pnt(18.0, -4.0, -5.0), 4.0, 2.0, 2.0).Shape()
    verdict = verify(BRepAlgoAPI_Cut(_two_holes(), pocket).Shape(), sheet, interp)
    assert verdict.status == "needs_review"
    v2 = next(v for v in verdict.views if v["view"] == "v2")
    assert v2["undrawn"], v2
    assert all(v["undrawn"] == [] for v in verdict.views if v["view"] != "v2")


@pytest.mark.parametrize("label, why", [
    ("SECTION B-B", "the section view v2: no cutting line on the sheet for it"),
    ("SECTION A-B", "the section view v2: no cutting line on the sheet for it"),
])
def test_a_section_is_the_cutting_line_its_label_names(label, why):
    sheet, interp = _sectioned(label=label)
    interp["views"][1]["sectionOf"] = "v4"                     # nor is it found by a view the sheet does not cut
    verdict = verify(_two_holes(), sheet, interp)
    assert verdict.status == "needs_review"
    assert why in verdict.mismatches


def test_a_section_named_in_another_view_than_its_line_is_not_checked():
    sheet, interp = _sectioned()
    interp["views"][1]["sectionOf"] = "v2"
    verdict = verify(_two_holes(), sheet, interp)
    assert "the section view v2: its cutting line A-A is drawn in the view v1, not in v2" in verdict.mismatches


def test_a_cutting_line_whose_section_is_not_checked_keeps_the_solid_at_review():
    sheet, interp = _sectioned(role="right")
    verdict = verify(_two_holes(), sheet, interp)
    assert verdict.status == "needs_review"
    assert verdict.mismatches == ["the sheet cuts the view v1 at A-A, and no section view of it is checked"]


def test_a_section_drawn_as_a_picture_is_named_so():
    """A program may place a shaded section as an image with no lines: nothing in a picture is read."""
    sheet, interp = _sectioned(role="right")
    label = next(t for t in sheet["tokens"] if t["id"] == "t7")
    label["box"] = [420.0, 230.0, 480.0, 240.0]
    sheet["pictures"] = [[400.0, 120.0, 500.0, 220.0]]
    verdict = verify(_two_holes(), sheet, interp)
    assert verdict.mismatches == ["the sheet cuts the view v1 at A-A, and its section view is drawn as a picture, not as lines: it cannot be checked"]
    sheet["pictures"] = [[100.0, 100.0, 400.0, 220.0]]               # a picture under the views' lines is a shading
    assert verify(_two_holes(), sheet, interp).mismatches == ["the sheet cuts the view v1 at A-A, and no section view of it is checked"]


def test_a_section_is_drawn_through_the_feature_its_line_is_drawn_on():
    """A line drawn a little off a hole's axis cuts the hole on its axis: a bore cut off it would measure narrower."""
    sheet, interp = _sectioned()
    sheet["sections"][0]["x0"] = sheet["sections"][0]["x1"] = 100.0 + 30 * 5.0 + 0.4      # 0.08 mm off the Ø4 axis
    sheet["sections"][0]["sight"] = [1.0, 0.0]
    verdict = verify(_two_holes(), sheet, interp)
    v2 = next(v for v in verdict.views if v["view"] == "v2")
    assert v2["cut"]["at"] == 30.0 and v2["cut"]["onFeature"] and v2["cut"]["toward"] == [-1, 0, 0]


@pytest.mark.parametrize("kind, text", [("angle", "45°"), ("thread", "M6")])
def test_a_size_that_is_not_measured_keeps_the_solid_at_review(kind, text):
    sheet, interp = _plate_sheet()
    sheet["tokens"].append({"id": "t9", "text": text, "box": [0, 0, 1, 1], "kind": kind, "value": 45.0 if kind == "angle" else 6.0})
    sheet["leaders"].append({"token": "t9", "x": 112, "y": 106, "target": "s9"})
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "needs_review"
    assert any(s["token"] == "t9" and not s["ok"] for s in verdict.sizes)


@pytest.mark.parametrize("token", [
    {"text": "M6", "kind": "thread", "thread": "M6"},               # a thread prints no value; this one not its pitch
    {"text": "DP 4", "kind": "depth", "value": 4.0},
])
def test_a_size_with_no_measure_yet_is_never_skipped(token):
    sheet, interp = _plate_sheet()
    sheet["tokens"].append({"id": "t9", "box": [0, 0, 1, 1], **token})
    sheet["leaders"].append({"token": "t9", "x": 112, "y": 106, "target": "s9"})
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "needs_review"
    assert any(s["token"] == "t9" and not s["ok"] for s in verdict.sizes)


def test_a_geometric_tolerance_sizes_nothing():
    sheet, interp = _plate_sheet()
    sheet["tokens"].append({"id": "t9", "text": "0.05", "box": [0, 0, 1, 1], "kind": "geometric", "value": 0.05})
    sheet["leaders"].append({"token": "t9", "x": 100, "y": 104, "target": "s1"})
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "verified", verdict.mismatches
    assert all(s["token"] != "t9" for s in verdict.sizes)


# ---------------------------------------------------------------------------------------------------------------------
# Thread callouts: the hole the callout names
# ---------------------------------------------------------------------------------------------------------------------

def _tapped(text, drill=2.5):
    """The 5:1 plate's hole tapped: drawn at its drill (radius `drill`, as the solid models it), called out `text`."""
    sheet, interp = _exact_plate()
    k = 5.0
    for seg in sheet["segments"]:
        if seg["id"] == "s9":
            seg["r"] = drill * k
        if seg["id"] in ("s10", "s11"):                      # the hole's walls seen from the side
            seg["y0"] = seg["y1"] = 100.0 + (8.0 + (drill if seg["id"] == "s11" else -drill)) * k
    token = next(t for t in sheet["tokens"] if t["id"] == "t3")
    token.clear()
    count = re.match(r"(\d+)\s*[xX]\s", text)                     # as the sheet reader counts "2X"
    token.update({"id": "t3", "text": text, "box": [0, 0, 1, 1], "kind": "thread", "thread": text,
                  "count": int(count.group(1)) if count else None})
    interp["features"][0]["sizeTokens"] = []
    return sheet, interp


def _thread_row(verdict):
    return next(s for s in verdict.sizes if s["token"] == "t3")


def test_a_tapped_hole_modelled_at_its_drill_is_the_thread_it_is_called():
    sheet, interp = _tapped("M6x1 - 6H THRU")
    verdict = verify(_box_with_hole(holes=((10.0, 8.0, 2.5),)), sheet, interp)
    assert verdict.status == "verified", verdict.mismatches
    assert _thread_row(verdict)["measured"] == 5.0


@pytest.mark.parametrize("holes, text, why", [
    (((10.0, 8.0, 2.25),), "M6x1 THRU", "no hole from Ø4.917 to Ø6"),      # Ø4.5: below the thread's minor diameter
    (((10.0, 8.0, 2.5),), "2X M6x1 THRU", "2 printed, 1 such holes"),
    (((10.0, 8.0, 2.5),), "M8x1.25 THRU", "no hole from Ø6.647 to Ø8"),
])
def test_a_hole_that_is_not_the_called_thread_is_not_verified(holes, text, why):
    sheet, interp = _tapped(text)
    verdict = verify(_box_with_hole(holes=holes), sheet, interp)
    assert verdict.status == "needs_review"
    assert why in _thread_row(verdict)["why"], _thread_row(verdict)


def _blind(depth, r=2.5):
    """The plate with a blind hole from its front face, `depth` deep at full radius, a 118-degree drill point below."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    tip = r / math.tan(math.radians(59))
    drill = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(10, -8, -depth), gp_Dir(0, 0, 1)), r, depth + 1).Shape()
    drill = BRepAlgoAPI_Fuse(drill, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(10, -8, -depth - tip), gp_Dir(0, 0, 1)), 0.0, r, tip).Shape()).Shape()
    return BRepAlgoAPI_Cut(_box_with_hole(holes=()), drill).Shape()


def test_a_blind_hole_is_neither_thru_nor_shorter_than_its_thread():
    sheet, interp = _tapped("M6x1 THRU")
    assert "not open along its axis" in _thread_row(verify(_blind(3.0), sheet, interp))["why"]
    sheet, interp = _tapped("M6x1 - 6H ↧4")
    assert "shorter than the thread's 4" in _thread_row(verify(_blind(3.0), sheet, interp))["why"]
    sheet, interp = _tapped("M6x1 - 6H ↧3")
    assert _thread_row(verify(_blind(3.0), sheet, interp))["ok"]


def test_a_hole_through_a_wall_into_a_cavity_is_through():
    """A hole through a box's top wall into its closed cavity: the cavity's floor on the hole's axis is another wall."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt
    from drawing3d.verify import _bores

    box = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(40, 40, 30).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(5, 5, 5), 30, 30, 20).Shape()).Shape()
    box = BRepAlgoAPI_Cut(box, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20, 20, 24), gp_Dir(0, 0, 1)), 1.65, 7).Shape()).Shape()
    (hole,) = _bores(box)
    assert hole.through and hole.length == pytest.approx(5.0, abs=1e-9) and hole.radius == pytest.approx(1.65)


@pytest.mark.parametrize("text, expected", [
    ("3X M4x0.7 THRU", (4.0, 0.7, True, None)),
    ("2X M4x0.7 6.00", (4.0, 0.7, False, 6.0)),
    ("M3x0.5 - 6H", (3.0, 0.5, False, None)),                      # a class is no length
    ("1/4-20 UNC", (6.35, 1.27, False, None)),
    ("#10-32 UNF-2B ↧8", (4.826, 25.4 / 32, False, 8.0)),           # ASME B1.1: #10 is 0.190 in
])
def test_a_thread_callout_reads_its_sizes(text, expected):
    from drawing3d.verify import _thread_call

    call = _thread_call(text)
    assert (call.major, call.pitch, call.through, call.length) == pytest.approx(expected)
    assert call.minor == pytest.approx(call.major - 1.082532 * call.pitch, abs=1e-6)


def test_a_coarse_thread_without_its_pitch_is_not_measured():
    from drawing3d.verify import _thread_call

    assert _thread_call("M6") is None
    sheet, interp = _tapped("M6 THRU")
    assert "no pitch printed" in _thread_row(verify(_box_with_hole(holes=((10.0, 8.0, 2.5),)), sheet, interp))["why"]


def test_a_check_that_cannot_run_fails_closed():
    sheet, interp = _plate_sheet()
    del sheet["segments"]
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "needs_review" and verdict.reason == "the solid could not be checked against the sheet"


# ---------------------------------------------------------------------------------------------------------------------
# Where the views are drawn
# ---------------------------------------------------------------------------------------------------------------------

def test_a_view_named_right_but_drawn_below_the_front_is_laid_by_its_name():
    """CAD programs let a view be placed anywhere: its name gives its direction when its place does not."""
    sheet, interp = _plate_sheet()
    for s in sheet["segments"]:
        if s["view"] == "v2":
            # The right view moved under the front view, its outline still upright (5.2 wide, 20.2 high).
            s["x0"], s["x1"] = s["x0"] - 70, s["x1"] - 70
            s["y0"], s["y1"] = s["y0"] + 60, s["y1"] + 60
    sheet["views"][1]["box"] = [110, 160, 115.2, 180.2]
    for d in sheet["dimensions"]:
        if d["view"] == "v2":
            d["x0"], d["x1"], d["y0"], d["y1"] = d["x0"] - 70, d["x1"] - 70, d["y0"] + 60, d["y1"] + 60
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "verified", verdict.mismatches
    assert next(v for v in verdict.views if v["view"] == "v2")["direction"] == "role"


def _ring(cx, cy, r, step=0.4):
    n = max(8, int(2 * math.pi * r / step))
    a = np.linspace(0.0, 2 * math.pi, n, endpoint=False)
    return np.stack([cx + r * np.cos(a), cy + r * np.sin(a)], axis=1)


def test_a_grid_of_holes_is_laid_on_its_own_holes_when_dimension_lines_move_the_views_middle():
    """A Ø60 disc with a 4 mm grid of Ø3 holes, drawn at 1:1 around (100, -100) with a dimension line in the outline's
    pen running 8 mm past its right side: the middle of what the view shows is one pitch off, where every hole lies on
    its neighbour's. The view is laid from its largest circle on the solid's, and the outline then fits too."""
    holes = [(x, y) for x in range(-20, 21, 4) for y in range(-20, 21, 4)]
    solid = [_ring(0, 0, 30)] + [_ring(x, y, 1.5) for x, y in holes]
    drawn = [_ring(100 + p[0], -100 + p[1], r) for p, r in [((0, 0), 30)] + [((x, y), 1.5) for x, y in holes]]
    drawn.append(np.stack([np.linspace(130, 138, 21), np.full(21, -100.0)], axis=1))
    segments = {f"s{i}": {"id": f"s{i}", "kind": "circle", "style": "visible", "view": "v1", "cx": 100 + x, "cy": 100 - y, "r": r}
                for i, (x, y, r) in enumerate([(0, 0, 30)] + [(x, y, 1.5) for x, y in holes])}
    lines = _ViewLines({"id": "v1"}, 1.0, [(f"s{i}", p) for i, p in enumerate(drawn)], [], segments=segments)
    fit = _compare(lines, solid, [], [], None, [(np.zeros(2), 30.0)] + [(np.array(h, float), 1.5) for h in holes])
    assert fit.shift == pytest.approx([100.0, -100.0], abs=0.05)
    assert fit.drawn == fit.model_edges


def test_frames_beside_each_other_in_third_and_first_angle():
    front = Frame((1, 0, 0), (0, 1, 0))
    assert front.d == (0, 0, 1)
    assert front.beside("right", "third").d == (1, 0, 0)          # the right side, seen from the right
    assert front.beside("right", "first").d == (-1, 0, 0)         # first angle draws the left side there
    assert front.beside("above", "third").d == (0, 1, 0)
    assert front.beside("below", "first").d == (0, 1, 0)


# ---------------------------------------------------------------------------------------------------------------------
# The isometric view and the printed mass
# ---------------------------------------------------------------------------------------------------------------------

def _with_isometric(sheet, interp, shape, start=50, k=5.0):
    """An isometric view drawn at k:1 from the solid itself (its seen edges as short lines), far from the other views."""
    d = np.array([1.0, 1.0, 1.0]) / math.sqrt(3)
    r0 = np.cross(d, (0.0, 0.0, 1.0))
    r0 /= np.linalg.norm(r0)
    proj = _project(shape, d.tolist(), r0.tolist(), 0.5)
    segs = []
    n = start
    for pts in proj.visible:
        for a, b in zip(pts[:-1], pts[1:]):
            n += 1
            segs.append(_line(n, 700 + k * a[0], 600 - k * a[1], 700 + k * b[0], 600 - k * b[1], "v9"))
    xs = [v for s in segs for v in (s["x0"], s["x1"])]
    ys = [v for s in segs for v in (s["y0"], s["y1"])]
    sheet["views"].append(_view(9, [min(xs), min(ys), max(xs), max(ys)], 1 / k))
    sheet["segments"] += segs
    interp["views"].append({"view": "v9", "role": "isometric", "sectionOf": None, "labelToken": None})


def _rounded_plate():
    """The plate with the top edge of its back face rounded R2: the front and right views of the plate's sheet cannot
    show it apart from a sharp edge to within their line tolerance (seen edge on from the front, a rounded corner of the
    right view's outline that only a sheet at a finer scale would show)."""
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
    from OCC.Core.TopAbs import TopAbs_EDGE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    shape = _box_with_hole()
    fillet = BRepFilletAPI_MakeFillet(shape)
    explorer = TopExp_Explorer(shape, TopAbs_EDGE)
    while explorer.More():
        edge = topods.Edge(explorer.Current())
        explorer.Next()
        c = BRepAdaptor_Curve(edge)
        a, b = c.Value(c.FirstParameter()), c.Value(c.LastParameter())
        # The edge along x at the top of the back face (y = 0, z = -5).
        if abs(a.Y()) < 1e-9 and abs(b.Y()) < 1e-9 and abs(a.Z() + 5) < 1e-9 and abs(b.Z() + 5) < 1e-9:
            fillet.Add(2.0, edge)
    return fillet.Shape()


def test_the_isometric_view_catches_a_rounded_edge_no_other_view_shows():
    sheet, interp = _plate_sheet()               # 1:1: the right view's tolerance (1 mm) cannot tell an R2 round
    _with_isometric(sheet, interp, _box_with_hole())
    assert verify(_box_with_hole(), sheet, interp).status == "verified"
    verdict = verify(_rounded_plate(), sheet, interp)
    assert verdict.status == "needs_review"
    assert any("isometric view v9" in m for m in verdict.mismatches)


def _with_mass(sheet, grams):
    sheet["tokens"] += [{"id": "t40", "text": "MASS:", "box": [700, 500, 730, 510], "kind": "note", "inTable": True},
                        {"id": "t41", "text": f"{grams} g", "box": [700, 515, 740, 525], "kind": "note", "inTable": True}]


def test_the_printed_mass_is_read_from_the_title_block():
    sheet, _ = _plate_sheet()
    _with_mass(sheet, "11.6")
    assert printed_mass(sheet) == pytest.approx(11.6)
    sheet["tokens"].append({"id": "t42", "text": "WEIGHT 2.5 kg", "box": [100, 500, 160, 510], "kind": "note", "inTable": True})
    assert printed_mass(sheet) is None          # two masses printed: neither is taken


def test_a_solid_that_does_not_weigh_the_printed_mass_is_not_verified():
    sheet, interp = _exact_plate()
    volume = 40 * 20 * 5 - math.pi * 9 * 5                      # mm3
    _with_mass(sheet, f"{volume * 2.70 / 1000:.4f}")
    shape = _box_with_hole()
    assert verify(shape, sheet, interp, density_g_cm3=2.70).status == "verified"
    verdict = verify(shape, sheet, interp, density_g_cm3=7.85)
    assert verdict.status == "needs_review" and "prints a mass" in verdict.mismatches[0]
    assert verify(shape, sheet, interp).mass["checked"] is False     # no density: the mass is not checked


# ---------------------------------------------------------------------------------------------------------------------
# Drafting conventions
# ---------------------------------------------------------------------------------------------------------------------

def test_a_cosmetic_thread_arc_and_a_centre_mark_are_conventions_not_missing_geometry():
    sheet, interp = _exact_plate()
    # The Ø6 hole tapped M7: its major diameter drawn as a three-quarter circle; its centre mark drawn with even dashes.
    cx, cy, k = 150.0, 140.0, 5.0
    sheet["segments"] += [
        {"id": "s30", "kind": "arc", "style": "visible", "view": "v1", "cx": cx, "cy": cy, "r": 3.5 * k,
         "a0": 0.0, "a1": 270.0, "x0": cx + 3.5 * k, "y0": cy, "x1": cx, "y1": cy - 3.5 * k},
        _line(31, cx - 4 * k, cy, cx + 4 * k, cy, "v1", "hidden"),
    ]
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "verified", verdict.mismatches
    v1 = next(v for v in verdict.views if v["view"] == "v1")
    assert set(v1["conventions"]) == {"s30", "s31"}


def test_a_whole_circle_larger_than_the_hole_is_not_taken_as_a_thread():
    sheet, interp = _exact_plate()
    sheet["segments"].append({"id": "s30", "kind": "circle", "style": "visible", "view": "v1", "cx": 150.0, "cy": 140.0, "r": 17.5})
    verdict = verify(_box_with_hole(), sheet, interp)
    assert verdict.status == "needs_review"
    assert "s30" in next(v for v in verdict.views if v["view"] == "v1")["unexplained"]


# ---------------------------------------------------------------------------------------------------------------------
# The route
# ---------------------------------------------------------------------------------------------------------------------

def test_the_build_route_answers_the_verifiers_status():
    from drawing3d.build_api import BuildRequest, drawing_build

    sheet, interp = _plate_sheet()
    got = drawing_build(BuildRequest(sheet=sheet, interpretation=interp, name="plate"))
    assert got["status"] == "verified" and got["verification"]["status"] == "verified"
    sheet2, interp2 = _plate(with_hole_place=False)
    got2 = drawing_build(BuildRequest(sheet=sheet2, interpretation=_roles(interp2, v1="front", v2="right"), name="plate"))
    assert got2["status"] == "needs_review"


# ---------------------------------------------------------------------------------------------------------------------
# Real drawings (DRAWING3D_BENCH: customer PDFs and STEP models kept outside the repository)
# ---------------------------------------------------------------------------------------------------------------------

def _real_cases():
    folder = os.environ.get("DRAWING3D_BENCH")
    if not folder or not os.path.isdir(folder):
        return []
    names = sorted(f[: -len(".interp.json")] for f in os.listdir(folder) if f.endswith(".interp.json"))
    return [(folder, n) for n in names if os.path.exists(os.path.join(folder, f"{n}.sheet.json")) and os.path.exists(os.path.join(folder, f"{n}.step"))]


@pytest.mark.skipif(not _real_cases(), reason="DRAWING3D_BENCH holds no read sheets and interpretations of real drawings")
def test_no_real_drawing_builds_a_wrong_solid_that_is_verified():
    """The gate on real drawings: each case's saved sheet and interpretation built and verified; a `verified` solid must
    be the part's own STEP model (compare.py)."""
    import json

    from drawing3d.bench import read_step
    from drawing3d.build import NotBuilt
    from drawing3d.compare import compare

    wrong = []
    for folder, name in _real_cases():
        with open(os.path.join(folder, f"{name}.sheet.json")) as f:
            sheet = json.load(f)
        with open(os.path.join(folder, f"{name}.interp.json")) as f:
            interp = json.load(f)
        try:
            body = build(sheet, interp)
        except NotBuilt:
            continue
        verdict = verify(body.shape, sheet, interp, body.coordinates)
        if verdict.status == "verified" and not compare(body.shape, read_step(os.path.join(folder, f"{name}.step")), tolerance_mm=1e-3).same:
            wrong.append(name)
    assert wrong == [], f"verified but not the part: {wrong}"
