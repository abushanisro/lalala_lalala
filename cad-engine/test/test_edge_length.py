"""
Sharp-edge length (shared/edge_length.py) on real OCC solids, with the
expected values worked out from the geometry by hand.
"""
import math

import pytest

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet
from OCC.Core.TopAbs import TopAbs_EDGE
from OCC.Core.TopExp import TopExp_Explorer
from OCC.Core.TopoDS import topods

from shared.edge_length import sharp_edge_length


def test_box_every_edge_is_sharp():
    # 12 edges: 4 each of 10, 20 and 30 mm.
    result = sharp_edge_length(BRepPrimAPI_MakeBox(10.0, 20.0, 30.0).Shape())
    assert result["sharp_edge_count"] == 12
    assert result["sharp_edge_length_mm"] == pytest.approx(4 * (10 + 20 + 30), abs=1e-3)


def test_cylinder_seam_is_not_an_edge():
    # Two circular rims (2π·5 each) are sharp; the side's seam line is not.
    result = sharp_edge_length(BRepPrimAPI_MakeCylinder(5.0, 20.0).Shape())
    assert result["sharp_edge_count"] == 2
    assert result["sharp_edge_length_mm"] == pytest.approx(2 * 2 * math.pi * 5.0, abs=1e-3)
    # The 20 mm seam is still a B-Rep edge, just not a deburr edge.
    assert result["total_edge_length_mm"] == pytest.approx(2 * 2 * math.pi * 5.0 + 20.0, abs=1e-3)


def test_fillet_removes_the_rounded_edge_and_adds_no_tangent_edges():
    box = BRepPrimAPI_MakeBox(10.0, 20.0, 30.0).Shape()
    first_edge = topods.Edge(TopExp_Explorer(box, TopAbs_EDGE).Current())
    fillet = BRepFilletAPI_MakeFillet(box)
    fillet.Add(2.0, first_edge)
    rounded = fillet.Shape()

    sharp_box = sharp_edge_length(box)
    sharp_rounded = sharp_edge_length(rounded)
    # The filleted edge is gone and the fillet meets both faces tangentially,
    # so it contributes no sharp edge of its own: one fewer sharp edge
    # along its length. The edges crossing the fillet ends stay sharp.
    assert sharp_rounded["sharp_edge_length_mm"] < sharp_box["sharp_edge_length_mm"]
    tangent_edges_excluded = sharp_rounded["total_edge_length_mm"] - sharp_rounded["sharp_edge_length_mm"]
    assert tangent_edges_excluded > 0


def test_sharp_edge_faces_lists_each_face_meeting_a_sharp_edge_once():
    from shared.edge_length import sharp_edge_faces, sharp_edge_length
    box = BRepPrimAPI_MakeBox(10, 20, 30).Shape()
    # Every edge of a box is sharp, and each of its 6 faces meets one.
    assert sharp_edge_faces(sharp_edge_length(box, detail=True)) == [0, 1, 2, 3, 4, 5]
    assert sharp_edge_faces({"edges": []}) == []


# ── The edges that carry a burr ──────────────────────────────────────────────

def _measured(shape):
    from shared.edge_length import burr_edges
    return burr_edges(sharp_edge_length(shape, detail=True, concavity=True, angle=True))


def test_a_blocks_edges_are_all_outside_edges_at_ninety_degrees():
    got = _measured(BRepPrimAPI_MakeBox(10.0, 20.0, 30.0).Shape())
    assert got["outside_edge_length_mm"] == pytest.approx(240.0, abs=1e-3)
    assert got["inside_corner_length_mm"] == 0.0
    assert got["outside_edge_length_by_angle_mm"]["90"] == pytest.approx(240.0, abs=1e-3)
    assert sum(v for k, v in got["outside_edge_length_by_angle_mm"].items() if k != "90") == 0.0


def test_a_pockets_floor_corners_are_inside_corners_and_its_mouth_is_an_outside_edge():
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.gp import gp_Pnt
    block = BRepPrimAPI_MakeBox(40.0, 40.0, 20.0).Shape()
    pocket = BRepPrimAPI_MakeBox(gp_Pnt(10.0, 10.0, 10.0), 20.0, 20.0, 10.0).Shape()
    got = _measured(BRepAlgoAPI_Cut(block, pocket).Shape())
    # Inside: the floor's four edges and the four upright corners of the pocket's walls.
    assert got["inside_corner_length_mm"] == pytest.approx(4 * 20.0 + 4 * 10.0, abs=1e-2)
    # Outside: the block's twelve edges and the pocket's mouth.
    assert got["outside_edge_length_mm"] == pytest.approx(8 * 40.0 + 4 * 20.0 + 4 * 20.0, abs=1e-2)
    assert got["outside_edge_length_mm"] + got["inside_corner_length_mm"] == pytest.approx(
        sharp_edge_length(BRepAlgoAPI_Cut(block, pocket).Shape())["sharp_edge_length_mm"], abs=1e-2)


def test_a_holes_rims_are_outside_edges():
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt
    block = BRepPrimAPI_MakeBox(40.0, 40.0, 10.0).Shape()
    hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20.0, 20.0, -1.0), gp_Dir(0.0, 0.0, 1.0)), 4.0, 12.0).Shape()
    got = _measured(BRepAlgoAPI_Cut(block, hole).Shape())
    rims = 2 * 2 * math.pi * 4.0
    assert got["inside_corner_length_mm"] == 0.0
    assert got["outside_edge_length_mm"] == pytest.approx(8 * 40.0 + 4 * 10.0 + rims, abs=1e-2)
    assert got["outside_edge_length_by_angle_mm"]["90"] == pytest.approx(8 * 40.0 + 4 * 10.0 + rims, abs=1e-2)


def test_a_blunt_edge_is_in_its_own_band():
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeHalfSpace
    from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt
    block = BRepPrimAPI_MakeBox(40.0, 40.0, 20.0).Shape()
    # A plane through the top's middle leaning 10 degrees: it cuts a shallow wedge off, leaving an edge of 170 degrees along the top.
    lean = math.radians(10.0)
    plane = gp_Pln(gp_Pnt(20.0, 0.0, 20.0), gp_Dir(math.sin(lean), 0.0, math.cos(lean)))
    above = BRepPrimAPI_MakeHalfSpace(BRepBuilderAPI_MakeFace(plane).Face(), gp_Pnt(40.0, 0.0, 60.0)).Solid()
    got = _measured(BRepAlgoAPI_Cut(block, above).Shape())
    assert got["outside_edge_length_by_angle_mm"]["180"] == pytest.approx(40.0, abs=1e-2)      # the 170 degree edge across the top
    assert got["outside_edge_length_by_angle_mm"]["unknown"] == 0.0
    assert got["outside_edge_length_by_angle_mm"]["90"] > 0 and got["outside_edge_length_by_angle_mm"]["120"] > 0


def test_an_edge_whose_angle_is_not_measured_is_still_an_outside_edge():
    from shared.edge_length import burr_edges
    got = burr_edges({"edges": [{"length_mm": 5.0, "concavity": "unknown"}, {"length_mm": 3.0, "concavity": "external", "angle_deg": 90.0},
                                {"length_mm": 2.0, "concavity": "internal"}, {"length_mm": 1.0, "concavity": "external", "angle_deg": 150.0}]})
    assert got == {"outside_edge_length_mm": 9.0, "inside_corner_length_mm": 2.0,
                   "outside_edge_length_by_angle_mm": {"30": 0.0, "60": 0.0, "90": 3.0, "120": 0.0, "150": 1.0, "180": 0.0, "unknown": 5.0}}
