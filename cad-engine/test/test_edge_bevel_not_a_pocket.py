import math

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakePrism  # noqa: E402
from OCC.Core.gp import gp_Pnt, gp_Vec  # noqa: E402

from machining.machining_feature_recognizer import (  # noqa: E402
    MachiningFeatureRecognizer, _part_bounding_box, build_machining_feature_graph_v2,
)
from shared.machining_geometry import EDGE_BAND_MAX_MM, strip_width_mm  # noqa: E402

BLOCK = (60.0, 50.0, 20.0)


def _bevel_cut(x0, x1, run_y, rise_z):
    polygon = BRepBuilderAPI_MakePolygon(gp_Pnt(x0, -1.0, -1.0), gp_Pnt(x0, run_y, 0.0), gp_Pnt(x0, 0.0, rise_z), True)
    wedge = BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(polygon.Wire()).Face(), gp_Vec(x1 - x0, 0.0, 0.0)).Shape()
    return BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(*BLOCK).Shape(), wedge).Shape()


def _floors(shape):
    tree = MachiningFeatureRecognizer().recognize(shape, "milled").to_dict()
    b = _part_bounding_box(shape)
    centre = ((b["xmin"] + b["xmax"]) / 2, (b["ymin"] + b["ymax"]) / 2, (b["zmin"] + b["zmax"]) / 2)
    graph = build_machining_feature_graph_v2(tree, centre, [], 0)
    return [o for f in graph["features"] if f["feature_type"] in ("PocketV2", "Slot", "Keyway") for o in f["occurrences"]]


def test_the_strip_width_of_a_band_is_its_narrow_side():
    assert strip_width_mm(20.0 * 4.62, 2 * (20.0 + 4.62)) == pytest.approx(4.62, abs=1e-6)


def test_a_30_degree_bevel_on_an_edge_ending_against_the_part_is_not_a_pocket_floor():
    run = 4.0
    part = _bevel_cut(20.0, 40.0, run, run * math.tan(math.radians(30.0)))
    assert _floors(part) == [], "a bevel narrower than an edge band is made by a chamfer mill from a square side, so it gives the part no tilted setup"


def test_a_wide_tilted_floor_ending_against_the_part_stays_a_pocket_with_its_own_tilt():
    run = 12.0
    rise = run * math.tan(math.radians(30.0))
    assert run / math.cos(math.radians(30.0)) > EDGE_BAND_MAX_MM
    part = _bevel_cut(20.0, 40.0, run, rise)
    floors = _floors(part)
    assert len(floors) == 1, f"a {run / math.cos(math.radians(30.0)):.1f} mm wide tilted face is a surface of its own -- got {floors}"
