"""
A recessed floor narrower than the engine can tell geometry apart by is not a pocket.

Found on a real machined housing (2026-12-15): two planar faces of 0.011 x 0.006 mm, left between blends by the STEP export, at the
bottom of 25 mm walls, were each recognised as a PocketV2 of depth 25 mm and width ~0.006 mm, with no material removed. The DFM rules
then measured them as pockets: three CRITICAL findings (a 6250 : 1 reach, a 0 mm wide slot, a sharp inside corner) on faces no cutter
ever makes.

A floor whose narrow side is below recessed_floor._RISE_TOL_MM (0.02 mm: the height at which the engine itself counts a neighbour as
rising above a floor) is not a floor. The smallest standard milling cutter is 0.25 mm, so no machinable pocket is near it; a pocket
that is really narrow is still recognised, and the DFM rules still say it is too narrow for a cutter.
"""
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.gp import gp_Pnt

from machining.machining_feature_recognizer import MachiningFeatureRecognizer


def _cut(shape, corner, dx, dy, dz):
    return BRepAlgoAPI_Cut(shape, BRepPrimAPI_MakeBox(gp_Pnt(*corner), dx, dy, dz).Shape()).Shape()


def _recesses(part):
    tree = MachiningFeatureRecognizer().recognize(part, "milled")
    return [f for f in tree.features if f.type in ("PocketV2", "Slot", "Keyway")]


def test_a_sliver_floor_is_not_a_pocket_and_a_real_pocket_beside_it_stays():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _cut(block, (10.0, 10.0, 28.0), 20.0, 15.0, 12.0)          # a real pocket, 20 x 15, 12 deep
    part = _cut(part, (45.0, 30.0, 15.0), 0.011, 0.006, 25.0)         # a sliver recess, 0.011 x 0.006, 25 deep

    found = _recesses(part)
    assert [sorted([f.params["length_mm"], f.params["width_mm"]]) for f in found] == [[15.0, 20.0]], (
        f"only the real pocket is a pocket -- got {[(f.type, f.params.get('width_mm'), f.params.get('depth_mm')) for f in found]}"
    )


def test_a_narrow_but_machinable_slot_is_still_recognised():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _cut(block, (10.0, 20.0, 35.0), 30.0, 0.3, 5.0)             # 0.3 mm wide: a real micro slot, too narrow for most cutters

    found = _recesses(part)
    assert len(found) == 1 and abs(found[0].params["width_mm"] - 0.3) < 1e-6, (
        f"a 0.3 mm slot is a real feature -- got {[(f.type, f.params.get('width_mm')) for f in found]}"
    )
