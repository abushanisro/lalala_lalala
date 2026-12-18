from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

from machining.machining_feature_recognizer import MachiningFeatureRecognizer
from shared.machining_geometry import SLIVER_MM


def _hole(shape, radius, top_z, depth):
    tool = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(30.0, 25.0, top_z - depth), gp_Dir(0, 0, 1)), radius, depth).Shape()
    return BRepAlgoAPI_Cut(shape, tool).Shape()


def _diameters(f):
    return [v for k, v in f.params.items() if k.endswith("diameter_mm") and isinstance(v, (int, float))]


def _holes(part):
    tree = MachiningFeatureRecognizer().recognize(part, "milled")
    return sorted(round(d, 3) for f in tree.features if f.type in ("SimpleHole", "MultiStepHole") for d in _diameters(f))


def test_a_sliver_band_at_a_hole_mouth_is_not_a_second_hole():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _hole(block, 10.0, 40.0, 20.0)
    part = _hole(part, 10.5, 40.0, 0.005)

    assert _holes(part) == [20.0], f"only the real hole is a hole -- got {_holes(part)}"


def test_a_shallow_but_real_counterbore_is_still_read():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _hole(block, 10.0, 40.0, 20.0)
    part = _hole(part, 12.0, 40.0, 0.5)

    assert 24.0 in _holes(part) and 20.0 in _holes(part), f"a 0.5 mm counterbore is real -- got {_holes(part)}"


def test_the_threshold_is_the_floor_rise_tolerance():
    from machining.recessed_floor import _RISE_TOL_MM
    assert SLIVER_MM == _RISE_TOL_MM == 0.02
