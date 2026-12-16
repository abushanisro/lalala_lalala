"""
A cylindrical face shorter along its axis than the engine can tell geometry apart by is not a hole, a bore or a diameter.

Found on a real slit liner (2026-12-15): two full cylindrical bands 0.0025 and 0.0076 mm tall, left between flat rings by the STEP
export, were each recognised as a "blind hole" 654 and 681 mm across. Their length had been rounded up to 0.1 mm (the collector's
floor for a length), and a 0.03 mm "wall" measured behind one was a critical DFM finding on a part whose wall is 13 mm.

A cylinder face whose axial span is below SLIVER_MM (0.02 mm, the height at which the engine counts a neighbour as rising above a
floor) is no cylinder feature. The same threshold keeps a sliver floor from being a pocket (test_sliver_floor_not_a_pocket.py).
"""
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt

from machining.machining_feature_recognizer import MachiningFeatureRecognizer
from shared.machining_geometry import SLIVER_MM


def _hole(shape, radius, top_z, depth):
    tool = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(30.0, 25.0, top_z - depth), gp_Dir(0, 0, 1)), radius, depth).Shape()
    return BRepAlgoAPI_Cut(shape, tool).Shape()


def _diameters(f):
    """A hole's diameters: a simple hole's one, a stepped hole's bore and counterbore (or countersink)."""
    return [v for k, v in f.params.items() if k.endswith("diameter_mm") and isinstance(v, (int, float))]


def _holes(part):
    """Every hole diameter the recogniser reads, a stepped hole's steps included."""
    tree = MachiningFeatureRecognizer().recognize(part, "milled")
    return sorted(round(d, 3) for f in tree.features if f.type in ("SimpleHole", "MultiStepHole") for d in _diameters(f))


def test_a_sliver_band_at_a_hole_mouth_is_not_a_second_hole():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _hole(block, 10.0, 40.0, 20.0)          # a real hole, 20 across, 20 deep
    part = _hole(part, 10.5, 40.0, 0.005)          # a 0.005 mm step at its mouth: a band 21 across, 0.005 tall

    assert _holes(part) == [20.0], f"only the real hole is a hole -- got {_holes(part)}"


def test_a_shallow_but_real_counterbore_is_still_read():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _hole(block, 10.0, 40.0, 20.0)
    part = _hole(part, 12.0, 40.0, 0.5)            # 0.5 mm deep: a real spot face

    assert 24.0 in _holes(part) and 20.0 in _holes(part), f"a 0.5 mm counterbore is real -- got {_holes(part)}"


def test_the_threshold_is_the_floor_rise_tolerance():
    from machining.recessed_floor import _RISE_TOL_MM
    assert SLIVER_MM == _RISE_TOL_MM == 0.02
