"""The drawing-to-solid builder on what a profile view alone does not give: circles written as runs of short strokes
(round_chains.py) and the holes and seats an extruded body shows only in its edge views (edge_cuts.py).

The sheet is a split collar written for these tests: Ø60 / Ø40, 10 deep, a 2 wide slot at the top, and across the slot a
screw hole 25 above the centre at mid depth: Ø3 in the left wall, Ø4 in the right one, each with an R3 seat cut in from
the outside up to 6 from the centre. Its circles are written as chords with their ends at a tenth of a point.
"""
import math
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from drawing3d.build import build  # noqa: E402
from drawing3d.round_chains import merge_round_chains  # noqa: E402
from test_drawing3d_build import _dim, _interpretation, _line, _rect, _sheet, _token, _view, _volume  # noqa: E402

pytest.importorskip("OCC.Core.BRepPrimAPI")

CX, CY = 300.0, 300.0


def _chords(start, r, a0, a1, n, view="v4"):
    """A circle about the collar's centre from angle a0 to a1 (degrees, sheet frame) as n chords, ends to 0.1 pt."""
    points = [(round(CX + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), 1),
               round(CY + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)), 1)) for i in range(n + 1)]
    return [_line(start + i, *a, *b, view) for i, (a, b) in enumerate(zip(points, points[1:]))]


def _hole_feature(view, token, stated, through=True):
    return {"kind": "hole", "view": view, "sizeTokens": [token], "placeTokens": [], "countToken": None, "onAxis": False,
            "through": through, "stated": stated, "unsure": False}


def _collar(walls="lugs", seats=True, through=True, right=True, chamfer=False, seen_along=None):
    """The collar's sheet and interpretation. `walls`: where the profile view draws the screw hole's walls: "lugs" (each
    hole in its own wall, 25 above the centre), "below" (the left view's hole alone, right across the body 25 below the
    centre: the end views drawn the other way round) or None (not drawn). `chamfer`: the right end view draws a 2 x 45°
    chamfer of the bore on its lower face. `seen_along`: the profile is a section cut on the view above it, seen that way."""
    out = math.degrees(math.atan2(-math.sqrt(30 ** 2 - 1), 1))          # the slot's right corner on Ø60
    bore = math.degrees(math.atan2(-math.sqrt(20 ** 2 - 1), 1))
    segs = _chords(1, 30, out, -180 - out + 360, 72) + _chords(101, 20, bore, -180 - bore + 360, 48)
    segs += [_line(201, 301, 270.0, 301, 280.0, "v4"), _line(202, 299, 270.0, 299, 280.0, "v4")]
    if walls == "lugs":
        segs += [_line(203, 294, 273.5, 299, 273.5, "v4"), _line(204, 294, 276.5, 299, 276.5, "v4")]
        if right:
            segs += [_line(205, 301, 273, 306, 273, "v4"), _line(206, 301, 277, 306, 277, "v4")]
    elif walls == "below":
        half = math.sqrt(30 ** 2 - 25 ** 2)
        segs += [_line(203, 300 - half, 323.5, 300 + half, 323.5, "v4", "hidden"), _line(204, 300 - half, 326.5, 300 + half, 326.5, "v4", "hidden")]

    # The view above the profile: the slot, and the two seats' end lines 12 apart about the centre.
    segs += _rect(300, 270, 150, 330, 160, "v2") + [_line(304, 299, 150, 299, 160, "v2"), _line(305, 301, 150, 301, 160, "v2"),
                                                    _line(306, 294, 152, 294, 158, "v2"), _line(307, 306, 152, 306, 158, "v2"),
                                                    _line(308, 300, 145, 300, 165, "v2", "centre")]
    # The end view on its left: the Ø3 hole 25 from the centre line, 5 below the top, and its seat.
    segs += _rect(400, 100, 150, 160, 160, "v1") + [_line(404, 130, 145, 130, 165, "v1", "centre"),
                                                    {"id": "s405", "kind": "circle", "style": "visible", "view": "v1", "cx": 155, "cy": 155, "r": 1.5}]
    if seats:
        segs += [{"id": "s406", "kind": "arc", "style": "visible", "view": "v1", "x0": 155, "y0": 158, "x1": 155, "y1": 152,
                  "cx": 155, "cy": 155, "r": 3, "a0": 90.0, "a1": 270.0},
                 _line(407, 155, 152, 159.4, 152, "v1"), _line(408, 155, 158, 159.4, 158, "v1"), _line(409, 159.4, 152, 159.4, 158, "v1")]
    # The end view on its right: the Ø4 hole, mirrored.
    segs += _rect(500, 440, 150, 500, 160, "v3") + [_line(504, 470, 145, 470, 165, "v3", "centre")]
    if right:
        segs.append({"id": "s505", "kind": "circle", "style": "visible", "view": "v3", "cx": 445, "cy": 155, "r": 2.0})
        if seats:
            segs += [{"id": "s506", "kind": "arc", "style": "visible", "view": "v3", "x0": 445, "y0": 152, "x1": 445, "y1": 158,
                      "cx": 445, "cy": 155, "r": 3, "a0": -90.0, "a1": 90.0},
                     _line(507, 445, 152, 440.6, 152, "v3"), _line(508, 445, 158, 440.6, 158, "v3"), _line(509, 440.6, 152, 440.6, 158, "v3")]

    if chamfer:
        segs.append(_line(510, 490, 158, 492, 160, "v3"))
    tokens = [_token(1, 60, text="60"), _token(2, 40, "diameter", "Ø40"), _token(3, 2), _token(4, 10), _token(5, 25), _token(6, 5),
              _token(7, 3, "diameter", "Ø3 THRU"), _token(8, 3, "radius", "R3"), _token(9, 25), _token(10, 5),
              _token(11, 4, "diameter", "Ø4 THRU"), _token(12, 3, "radius", "R3"), _token(13, 12)]
    dims = [_dim(3, 3, "v4", 299, 260, 301, 260), _dim(4, 4, "v2", 340, 150, 340, 160), _dim(13, 13, "v2", 294, 140, 306, 140),
            _dim(5, 5, "v1", 130, 140, 155, 140), _dim(6, 6, "v1", 170, 150, 170, 155),
            _dim(9, 9, "v3", 470, 140, 445, 140), _dim(10, 10, "v3", 430, 150, 430, 155)]
    leaders = [{"token": "t1", "x": 0, "y": 0, "target": "s20"}, {"token": "t2", "x": 0, "y": 0, "target": "s120"},
               {"token": "t7", "x": 0, "y": 0, "target": "s405"}, {"token": "t8", "x": 0, "y": 0, "target": "s406"},
               {"token": "t11", "x": 0, "y": 0, "target": "s505"}, {"token": "t12", "x": 0, "y": 0, "target": "s506"}]
    views = [_view(1, [100, 150, 160, 160]), _view(2, [270, 150, 330, 160]), _view(3, [440, 150, 500, 160]), _view(4, [270, 270, 330, 330])]
    features = [_hole_feature("v1", "t7", "Ø3 THRU", through)] + ([_hole_feature("v3", "t11", "Ø4 THRU", through)] if right else [])
    if chamfer:
        tokens.append({"id": "t14", "text": "2 X 45°", "box": [0, 0, 1, 1], "kind": "angle", "value": 45.0, "count": 2})
        leaders.append({"token": "t14", "x": 0, "y": 0, "target": "s510"})
        features.append({"kind": "chamfer", "view": "v3", "sizeTokens": ["t14"], "placeTokens": [], "countToken": None, "onAxis": False,
                         "through": False, "stated": "2 X 45°", "unsure": True})
    sheet = _sheet(views, segs, tokens, dims, leaders)
    sheet["projection"] = None
    interp = _interpretation("extrude", "v4", ["t1", "t2", "t4"], features)
    if seen_along is not None:
        sheet["sections"] = [{"id": "x1", "letter": "A", "view": "v2", "x0": 260, "y0": 155, "x1": 340, "y1": 155, "sight": seen_along, "tokens": []}]
        interp["views"] = [{"role": "section", "view": "v4", "sectionOf": "v2", "labelToken": None}]
    return sheet, interp


def _cylinders(shape):
    """The body's cylindrical faces as (radius, a point of the axis, its direction), each once."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.GeomAbs import GeomAbs_Cylinder
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods

    found = set()
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        surface = BRepAdaptor_Surface(topods.Face(faces.Current()))
        if surface.GetType() == GeomAbs_Cylinder:
            c = surface.Cylinder()
            at, way = c.Axis().Location(), c.Axis().Direction()
            found.add((round(c.Radius(), 6), (round(at.X(), 6), round(at.Y(), 6), round(at.Z(), 6)),
                       (abs(round(way.X(), 6)), abs(round(way.Y(), 6)), abs(round(way.Z(), 6)))))
        faces.Next()
    return found


def _faces(shape):
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer

    n, faces = 0, TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        n, _ = n + 1, faces.Next()
    return n


def _expected_volume(holes=((-1, 1.5), (1, 2.0)), chamfer=False):
    """The collar built from primitives about its own centre: the ring, less the slot, the seats and the holes (and a
    2 x 45° chamfer of the bore on one face: the volume is the same on either)."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

    def cut(a, b):
        return BRepAlgoAPI_Cut(a, b).Shape()

    body = cut(BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -10), gp_Dir(0, 0, 1)), 30, 10).Shape(),
               BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -11), gp_Dir(0, 0, 1)), 20, 12).Shape())
    body = cut(body, BRepPrimAPI_MakeBox(gp_Pnt(-1, 0, -11), gp_Pnt(1, 40, 1)).Shape())
    if chamfer:
        body = cut(body, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(0, 0, -2), gp_Dir(0, 0, 1)), 20, 23, 3).Shape())
    for side, radius in holes:
        body = cut(body, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(side * 6, 25, -5), gp_Dir(side, 0, 0)), 3, 40).Shape())
        body = cut(body, BRepPrimAPI_MakeBox(gp_Pnt(min(side * 6, side * 46), 25, -8), gp_Pnt(max(side * 6, side * 46), 70, -2)).Shape())
        body = cut(body, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(side * 0.5, 25, -5), gp_Dir(side, 0, 0)), radius, 6).Shape())
    return _volume(body)


def test_chords_of_one_circle_are_read_as_that_circle_at_its_printed_size():
    sheet, _ = _collar()
    tokens = {t["id"]: t for t in sheet["tokens"]}
    notes = []
    strokes = merge_round_chains([s for s in sheet["segments"] if s["view"] == "v4" and s["style"] == "visible"], sheet, tokens, 1.0, notes)
    arcs = [s for s in strokes if s.get("round")]
    assert sorted(round(s["r"], 1) for s in arcs) == [20.0, 30.0]
    assert {tuple(s["printed"]) for s in arcs} == {(30.0, "t1"), (20.0, "t2")}       # the bare 60 is the Ø60: twice the drawn radius
    assert all(math.hypot(s["cx"] - CX, s["cy"] - CY) < 0.05 for s in arcs)
    assert arcs[0]["cx"] == arcs[1]["cx"] and arcs[0]["cy"] == arcs[1]["cy"]         # drawn about one centre: one centre
    assert sum(len(s["members"]) for s in arcs) == 120 and len(notes) == 2


def test_a_line_that_leaves_an_arc_is_not_taken_into_its_circle():
    # An arc and the two lines that leave it (a U): three strokes, no circle. And a square's four sides.
    u = [{"id": "s1", "kind": "arc", "style": "visible", "view": "v1", "x0": 10, "y0": 13, "x1": 10, "y1": 7, "cx": 10, "cy": 10, "r": 3,
          "a0": 90.0, "a1": 270.0}, _line(2, 10, 7, 16, 7, "v1"), _line(3, 10, 13, 16, 13, "v1"), _line(4, 16, 7, 16, 13, "v1")]
    square = _rect(10, 30, 30, 40, 40, "v1")
    assert merge_round_chains(u + square, {"leaders": []}, {}, 1.0) == u + square


def test_the_collar_is_built_with_its_circles_its_screw_holes_and_their_seats():
    sheet, interp = _collar()
    body = build(sheet, interp)
    assert body.status == "needs_review", body.reason
    cylinders = _cylinders(body.shape)
    along_z = sorted(r for r, _, way in cylinders if way == (0, 0, 1))
    assert along_z == [20.0, 30.0]                                 # the printed Ø40 and Ø60, each one cylinder
    (_, centre, _), = [c for c in cylinders if c[0] == 30.0]
    across = sorted((r, round(at[1] - centre[1], 6), at[2]) for r, at, way in cylinders if way == (1, 0, 0))
    # Ø3 and Ø4 on one line 25 above the centre at mid depth, and an R3 seat about each.
    assert across == [(1.5, 25.0, -5.0), (2.0, 25.0, -5.0), (3.0, 25.0, -5.0), (3.0, 25.0, -5.0)], across
    assert _volume(body.shape) == pytest.approx(_expected_volume(), abs=1e-3)
    assert _faces(body.shape) < 40                                 # cylinders and planes, not a flat for every chord
    flags = " | ".join(body.flags)
    assert "72 strokes of the view lie on one circle: built as that circle, R30 printed (t1)" in flags
    assert 'The seat R3 (t8) about the hole "Ø3 THRU" is cut as a U open to the outside of the body' in flags
    assert "at its printed size (t13)" in flags                    # the seats end 12 apart about the centre, as printed
    assert 'The hole "Ø4 THRU" (Ø4, t11), seen in v3, is cut along X through the 1 wall the profile view draws it in' in flags


def test_each_hole_is_cut_only_in_the_wall_its_own_walls_are_drawn_in():
    # Ø3 is in the left wall only: were it cut through both, the right wall's Ø4 would be all that is left of the line.
    sheet, interp = _collar()
    body = build(sheet, interp)
    radii = sorted(r for r, _, way in _cylinders(body.shape) if way == (1, 0, 0))
    assert radii == [1.5, 2.0, 3.0, 3.0]
    sheet, interp = _collar(right=False)
    assert _volume(build(sheet, interp).shape) == pytest.approx(_expected_volume(holes=((-1, 1.5),)), abs=1e-3)


def test_the_side_of_an_end_views_hole_is_where_the_profile_draws_its_walls():
    # The walls are drawn 25 below the centre: the end view is drawn the other way round than third angle puts it.
    sheet, interp = _collar(walls="below", seats=False, right=False)
    body = build(sheet, interp)
    cylinders = _cylinders(body.shape)
    (_, centre, _), = [c for c in cylinders if c[0] == 30.0]
    assert [(r, round(at[1] - centre[1], 6)) for r, at, way in cylinders if way == (1, 0, 0)] == [(1.5, -25.0)]
    assert _volume(body.shape) < _expected_volume(holes=()) - 100          # through the whole chord of the body there


def test_a_hole_with_no_walls_drawn_is_cut_through_only_when_printed_thru():
    sheet, interp = _collar(walls=None, seats=False, right=False, through=False)
    body = build(sheet, interp)
    assert not [c for c in _cylinders(body.shape) if c[2] == (1, 0, 0)]
    assert any("is not printed THRU and the profile view draws no walls for it: not cut" in f for f in body.flags), body.flags

    sheet, interp = _collar(walls=None, seats=False, right=False, through=True)
    body = build(sheet, interp)
    assert [c[0] for c in _cylinders(body.shape) if c[2] == (1, 0, 0)] == [1.5]
    assert any("the profile view draws no walls for it: cut through the whole body along the view" in f for f in body.flags), body.flags


def test_a_seat_with_no_walls_to_end_at_is_not_cut():
    sheet, interp = _collar(walls=None, seats=True, right=False, through=True)
    body = build(sheet, interp)
    assert any('The seat R3 (t8) about the hole "Ø3 THRU" is not cut' in f for f in body.flags), body.flags
    assert not [c for c in _cylinders(body.shape) if c[0] == 3.0]


def _inside(shape, point):
    from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier
    from OCC.Core.gp import gp_Pnt
    from OCC.Core.TopAbs import TopAbs_IN

    return BRepClass3d_SolidClassifier(shape, gp_Pnt(*point), 1e-7).State() == TopAbs_IN


def _beside_the_bore(body, z):
    """A point half a millimetre outside the Ø40 bore, opposite the slot, at depth z: metal, unless a chamfer took it."""
    (_, centre, _), = [c for c in _cylinders(body.shape) if c[0] == 30.0]
    return _inside(body.shape, (centre[0], centre[1] - 20.5, z))


def test_a_chamfer_drawn_in_an_edge_view_is_cut_round_the_circle_its_line_ends_on():
    sheet, interp = _collar(chamfer=True)
    body = build(sheet, interp)
    assert _volume(body.shape) == pytest.approx(_expected_volume(chamfer=True), abs=1e-3)
    # The view above the profile is seen from above in third angle: its lower edge, where the line ends, is the profile's face.
    assert not _beside_the_bore(body, -0.3) and _beside_the_bore(body, -9.7)
    assert any('The chamfer "2 X 45°" (2 x 45°, t14) is cut round the Ø40 bore, on the face third-angle projection gives' in f for f in body.flags), body.flags


def test_the_sections_arrows_say_which_face_an_edge_views_side_is():
    # The profile is a section cut on the view above it and seen down the sheet: its face is that view's upper edge.
    sheet, interp = _collar(chamfer=True, seen_along=[0.0, 1.0])
    body = build(sheet, interp)
    assert _beside_the_bore(body, -0.3) and not _beside_the_bore(body, -9.7)
    assert any("on the face the section's arrows give" in f for f in body.flags), body.flags
    # Seen up the sheet: the lower edge, as third angle has it.
    sheet, interp = _collar(chamfer=True, seen_along=[0.0, -1.0])
    body = build(sheet, interp)
    assert not _beside_the_bore(body, -0.3) and _beside_the_bore(body, -9.7)


def test_a_chamfer_whose_line_ends_on_no_circle_of_the_profile_is_not_cut():
    sheet, interp = _collar(chamfer=True)
    line = next(s for s in sheet["segments"] if s["id"] == "s510")
    line.update(x0=485, x1=487)                # 15 from the centre: neither the bore nor the outside
    body = build(sheet, interp)
    assert _volume(body.shape) == pytest.approx(_expected_volume(), abs=1e-3)
    assert any('The chamfer "2 X 45°" is not cut: its line ends on no circle of the profile' in f for f in body.flags), body.flags
