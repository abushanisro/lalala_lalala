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
    part = _cut(block, (10.0, 10.0, 28.0), 20.0, 15.0, 12.0)
    part = _cut(part, (45.0, 30.0, 15.0), 0.011, 0.006, 25.0)

    found = _recesses(part)
    assert [sorted([f.params["length_mm"], f.params["width_mm"]]) for f in found] == [[15.0, 20.0]], (
        f"only the real pocket is a pocket -- got {[(f.type, f.params.get('width_mm'), f.params.get('depth_mm')) for f in found]}"
    )


def test_a_narrow_but_machinable_slot_is_still_recognised():
    block = BRepPrimAPI_MakeBox(60.0, 50.0, 40.0).Shape()
    part = _cut(block, (10.0, 20.0, 35.0), 30.0, 0.3, 5.0)

    found = _recesses(part)
    assert len(found) == 1 and abs(found[0].params["width_mm"] - 0.3) < 1e-6, (
        f"a 0.3 mm slot is a real feature -- got {[(f.type, f.params.get('width_mm')) for f in found]}"
    )
