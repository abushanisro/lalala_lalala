"""Stage 3b and 3c of the drawing-to-solid reconstruction: a turned part whose profile view is a section through holes
and bosses off its axis (section_profile.py), and those features built where the view along the axis draws them
(patterns.py).

The sheet here is written by the tests in the engine's sheet_v3 form: a tray seen along its axis (v1) and in section
(v2). Its lines are drawn a little off the printed sizes on purpose, as a sheet's scale and rounding leave them: a
solid that comes out at the printed sizes exactly shows that every size and place came from a printed value.
"""
import math
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from drawing3d.build import NotBuilt, build  # noqa: E402
from drawing3d.patterns import _squares  # noqa: E402
from drawing3d.section_profile import _axis  # noqa: E402

# The tray: 100 across and 8 high at its rim, its floor 4 thick inside a 90 recess, a 20 bore through the floor, bosses
# 3 square standing 6 on the floor (10 high over all). Holes of 6 on a pitch of 12 across and 15 up, bosses on the same
# 12 across and 5 either side of the hole rows, and one hole of 5 placed by two dimensions from the centre.
CX, CY = 100.0, 200.0            # the centre in the view along the axis (sheet points; 1 mm a point)
AXIS, BOTTOM = 200.0, 300.0      # the section: its axis up the sheet at y = 200, its bottom face at x = 300
HOLES = [(1, 2), (-1, -2), (3, 0), (-3, 0), (0, 1), (0, -1), (2, 1), (-2, 1), (2, -1), (-2, -1)]
BOSSES = [(k, j, o) for k, j in ((2, 0), (-2, 0), (1, 1), (-1, 1), (1, -1), (-1, -1), (0, 2), (0, -2)) for o in (5.0, -5.0)]
OFF = 0.08                       # how far off its printed place each thing is drawn (points)


def _line(i, x0, y0, x1, y1, view):
    return {"id": f"s{i}", "kind": "line", "style": "visible", "view": view, "x0": x0, "y0": y0, "x1": x1, "y1": y1}


def _circle(i, cx, cy, r, view):
    return {"id": f"s{i}", "kind": "circle", "style": "visible", "view": view, "cx": cx, "cy": cy, "r": r}


def _token(i, value, kind="linear", text=None, at=(0.0, 0.0), count=None):
    t = {"id": f"t{i}", "text": text or f"{value:g}", "box": [at[0] - 2, at[1] - 2, at[0] + 2, at[1] + 2], "kind": kind, "value": value}
    if count is not None:
        t["count"] = count
    return t


def _dim(i, token, view, x0, y0, x1, y1):
    return {"id": f"d{i}", "token": f"t{token}", "kind": "linear", "view": view, "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "span": math.hypot(x1 - x0, y1 - y0), "mmPerPt": 1.0, "agrees": True}


def _square(start, cx, cy, side, view):
    h = side / 2
    return [_line(start, cx - h, cy - h, cx + h, cy - h, view), _line(start + 1, cx + h, cy - h, cx + h, cy + h, view),
            _line(start + 2, cx + h, cy + h, cx - h, cy + h, view), _line(start + 3, cx - h, cy + h, cx - h, cy - h, view)]


def _tray(taper=False, printed_holes=10, place_the_single_hole=True, with_plan=True, doubled_stroke=True):
    segs = []
    n = 1

    def add(new):
        nonlocal n
        segs.extend(new)
        n += len(new)

    # The view along the axis (v1): the rim, the recess and the bore as circles about one centre, then the features.
    if with_plan:
        for r in (50.06, 45.05, 9.96):
            add([_circle(n, CX, CY, r, "v1")])
        for k, j in HOLES:
            add([_circle(n, CX + 12 * k + OFF, CY - 15 * j - OFF, 3.04, "v1")])
        add([_circle(n, CX - 30 + OFF, CY + 20 - OFF, 2.52, "v1")])
        for k, j, o in BOSSES:
            add(_square(n, CX + 12 * k - OFF, CY - (15 * j + o) + OFF, 3.02, "v1"))
            if taper:
                add(_square(n, CX + 12 * k - OFF, CY - (15 * j + o) + OFF, 1.04, "v1"))

    # The section (v2) on the upright centre line: bottom face at x = 300, rim top at 292, floor top at 296, boss tips
    # at 290. It cuts the bosses at 25 and 35 from the axis, and the holes at 15.
    def section_half(sign):
        y = lambda r: AXIS - sign * r                                        # noqa: E731
        out = [(300, y(0), 300, y(50.1)), (300, y(50.1), 292, y(50.1)), (292, y(50.1), 292, y(45.1)), (292, y(45.1), 296, y(45.1))]
        r = 45.1
        for tooth in (35.0, 25.0):
            out += [(296, y(r), 296, y(tooth + 1.5)), (296, y(tooth + 1.5), 290, y(tooth + 1.5)),
                    (290, y(tooth + 1.5), 290, y(tooth - 1.5)), (290, y(tooth - 1.5), 296, y(tooth - 1.5))]
            r = tooth - 1.5
        out += [(296, y(r), 296, y(9.95)), (296, y(9.95), 300, y(9.95))]       # down the floor to the bore's wall
        out += [(296, y(9.95), 296, y(0))]                                    # the bore's far edge, seen through it
        out += [(296, y(18), 300, y(18)), (296, y(12), 300, y(12))]           # the hole at 15 cut through
        return out

    for sign in (1, -1):
        add([_line(n + i, *xy, "v2") for i, xy in enumerate(section_half(sign))])
    if doubled_stroke:
        # An extension line drawn twice along the rim's face and on above it, in the outline's pen.
        add([_line(n, 292, AXIS - 45.1, 292, AXIS - 70, "v2"), _line(n + 1, 292, AXIS - 45.1, 292, AXIS - 70, "v2")])

    tokens = [
        _token(1, 100, "diameter", "Ø100", (320, 200)), _token(2, 90, "diameter", "Ø90", (275, 200)),
        _token(3, 20, "diameter", "Ø20", (320, 190)), _token(4, 10, at=(295, 135)), _token(5, 8, at=(296, 142)),
        _token(6, 4, at=(298, 146)),                                                              # the floor: no arrows
        _token(7, 6, "diameter", f"{printed_holes}-Ø6 THRU", (150, 150), count=printed_holes), _token(8, 5, "diameter", "Ø5 THRU", (60, 240)),
        _token(9, 3, text="16-Boss 3x3", at=(150, 160)), _token(10, 1, at=(150, 165)),
        _token(11, 12, at=(106, 262)), _token(12, 15, at=(158, 192)), _token(13, 10, at=(40, 200)),
        _token(14, 30, at=(85, 268)), _token(15, 20, at=(36, 210)),
    ]
    dims = [
        _dim(1, 4, "v2", 290, 140, 300, 140), _dim(2, 5, "v2", 292, 145, 300, 145),
        _dim(3, 11, "v1", CX, 260, CX + 12, 260),                 # the pitch across
        _dim(4, 12, "v1", 160, CY, 160, CY - 15),                 # the pitch up
        _dim(5, 13, "v1", 42, CY - 5, 42, CY + 5),                # the two rows of bosses either side of a hole row
    ]
    if place_the_single_hole:
        dims += [_dim(6, 14, "v1", CX, 270, CX - 30, 270), _dim(7, 15, "v1", 38, CY, 38, CY + 20)]
    views = [{"id": "v2", "box": [288, 148, 302, 252], "scale": {"mmPerPt": 1.0, "from": "dimensions", "dimensions": 2, "agree": 2}}]
    if with_plan:
        views.insert(0, {"id": "v1", "box": [48, 148, 152, 252], "scale": {"mmPerPt": 1.0, "from": "dimensions", "dimensions": 3, "agree": 3}})
    from test_drawing3d_build import _millimetres
    sheet = {"version": "sheet_v3", "status": "ok", "pages": 1, "page": {"index": 0, "width": 842, "height": 595},
             "scale": None, "projection": None, "units": _millimetres(), "views": views, "tables": [], "segments": segs, "tokens": tokens,
             "dimensions": dims, "leaders": [], "notes": []}

    def feature(kind, sizes, stated, count=None, on_axis=False, through=True):
        return {"kind": kind, "view": "v1", "sizeTokens": sizes, "placeTokens": [], "countToken": count, "onAxis": on_axis,
                "through": through, "stated": stated, "unsure": False}

    interpretation = {
        "interpreter": "d3i_1", "sheetVersion": "sheet_v3", "isPartDrawing": True,
        "views": [{"view": "v1", "role": "front", "sectionOf": None, "labelToken": None},
                  {"view": "v2", "role": "section", "sectionOf": "v1", "labelToken": None}],
        "form": {"kind": "revolve", "view": "v2", "sizeTokens": ["t1", "t2", "t4", "t5", "t6"], "reason": ""},
        "features": [feature("bore", ["t3"], "Ø20 bore", on_axis=True), feature("hole", ["t7"], "Ø6 holes", "t7"),
                     feature("hole", ["t8"], "Ø5 hole"), feature("other", ["t9", "t10"], "square bosses", "t9", through=False),
                     feature("other", [], "marking", through=False)],
        "datums": [], "questions": [], "review": [],
    }
    return sheet, interpretation


def _body_volume():
    """The tray without what stands on it or goes through it: the disc, less the recess, less the bore."""
    return math.pi * 50 ** 2 * 8 - math.pi * 45 ** 2 * 4 - math.pi * 10 ** 2 * 4


def _inside(shape, x, y, z) -> bool:
    from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier
    from OCC.Core.gp import gp_Pnt
    from OCC.Core.TopAbs import TopAbs_IN
    found = BRepClass3d_SolidClassifier(shape, gp_Pnt(x, y, z), 1e-7)
    return found.State() == TopAbs_IN


def test_the_tray_comes_out_at_its_printed_sizes_with_every_hole_and_boss_where_the_pitches_put_it():
    body = build(*_tray())
    expected = _body_volume() - 10 * math.pi * 3 ** 2 * 4 - math.pi * 2.5 ** 2 * 4 + 16 * 3 * 3 * 6
    assert body.kind == "revolve" and body.status == "needs_review"
    assert body.measured["volume_mm3"] == pytest.approx(expected, abs=1e-3)
    assert sorted(body.measured["box_mm"]) == pytest.approx([10.0, 100.0, 100.0], abs=1e-4)
    assert not any(c["fromScale"] for c in body.coordinates)
    across = sorted(c["mm"] for c in body.coordinates if c["axis"] == "u")
    up = sorted(c["mm"] for c in body.coordinates if c["axis"] == "v")
    assert across == pytest.approx([-36, -30, -24, -12, 0, 12, 24, 36], abs=1e-9)
    assert up == pytest.approx([-35, -30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35], abs=1e-9)
    # The floor's 4 has no arrows: it is taken by its drawn size, and said so.
    assert any(f.startswith("t6 (\"4\") places a face by its drawn size") for f in body.flags)
    assert any("marking" in f and f.startswith("Not in the solid") for f in body.flags)


def test_the_view_along_the_axis_is_seen_from_the_side_the_bosses_stand_on_so_the_solid_is_not_its_mirror_image():
    body = build(*_tray())
    xs = sorted(c["mm"] for c in body.coordinates if c["axis"] == "x")
    bottom = xs[-1]                                    # the flat face: the bosses' tips are at the other end
    # The single hole is drawn 30 left of the centre and 20 below it. Seen from the bosses' side with up as +y, the
    # view's right is the solid's +z: the hole is at y = -20, z = -30, and the floor is whole at z = +30.
    assert not _inside(body.shape, bottom - 2, -20.0, -30.0)
    assert _inside(body.shape, bottom - 2, -20.0, 30.0)
    # A boss stands at 24 right and 5 up, from the floor (4 above the bottom) to 10: there is material at 7.
    assert _inside(body.shape, bottom - 7, 5.0, 24.0)
    assert not _inside(body.shape, bottom - 7, 5.0, 18.0)


def test_a_boss_drawn_with_a_smaller_square_of_a_printed_size_inside_it_tapers_to_that_size():
    body = build(*_tray(taper=True))
    frustum = 6 / 3 * (9 + 1 + 3)
    expected = _body_volume() - 10 * math.pi * 3 ** 2 * 4 - math.pi * 2.5 ** 2 * 4 + 16 * frustum
    assert body.measured["volume_mm3"] == pytest.approx(expected, abs=1e-3)


def test_a_printed_count_that_is_not_the_number_drawn_is_said_and_the_solid_has_what_is_drawn():
    body = build(*_tray(printed_holes=12))
    assert "The sheet prints 12 6 mm holes and draws 10: the solid has the 10 drawn" in body.flags
    assert body.measured["volume_mm3"] == pytest.approx(build(*_tray()).measured["volume_mm3"], abs=1e-6)


def test_a_place_no_pitch_or_dimension_reaches_is_put_where_it_is_drawn_and_marked_from_the_scale():
    body = build(*_tray(place_the_single_hole=False))
    scaled = [c for c in body.coordinates if c["fromScale"]]
    assert [c["axis"] for c in scaled] == ["u"] and scaled[0]["mm"] == pytest.approx(-30 + OFF, abs=1e-6)
    assert any("placed by the drawing's scale" in f for f in body.flags)


def test_a_section_through_features_off_the_axis_is_not_built_without_a_view_along_the_axis():
    with pytest.raises(NotBuilt, match="no view along the axis"):
        build(*_tray(with_plan=False))


def test_a_stroke_drawn_twice_along_a_face_is_not_taken_for_the_outline():
    with_it, without = build(*_tray(doubled_stroke=True)), build(*_tray(doubled_stroke=False))
    assert with_it.measured["volume_mm3"] == pytest.approx(without.measured["volume_mm3"], abs=1e-6)


def test_the_axis_is_where_the_circles_of_the_view_along_it_have_their_corners_on_both_sides():
    # Corners of a section at 50, 45 and 10 either side of 200, and a stray stroke's end at 130.
    corners = [150.0, 155.0, 190.0, 210.0, 245.0, 250.0, 130.0]
    assert _axis(corners, [50.0, 45.0, 10.0]) == (200.0, 3)
    assert _axis([150.0, 190.0, 210.0], [50.0, 45.0]) == (None, 0)


def test_squares_are_found_by_their_four_sides_and_only_at_the_asked_size():
    lines = _square(1, 10, 10, 3.0, "v1") + _square(5, 20, 10, 1.0, "v1") + _square(9, 30, 10, 3.05, "v1")
    lines.append(_line(13, 40, 8.5, 43, 8.5, "v1"))                      # one side alone
    assert sorted(_squares(lines, 3.0)) == [(10.0, 10.0), (30.0, 10.0)]
    assert _squares(lines, 1.0) == [(20.0, 10.0)]
