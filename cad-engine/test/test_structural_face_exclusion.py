from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.gp import gp_Pnt

from machining.machining_feature_recognizer import MachiningFeatureRecognizer


def test_plain_box_yields_zero_features_not_two_fabricated_pockets():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    tree = MachiningFeatureRecognizer().recognize(box, "milled")

    pocket_like = [f for f in tree.features if f.type in ("PocketV2", "Slot", "Keyway")]
    assert pocket_like == [], (
        f"a plain box has no real pocket/slot/keyway -- got {[(f.type, f.params) for f in pocket_like]}"
    )


def test_plain_cylinder_yields_no_fabricated_keyway_on_its_own_end_faces():
    cyl = BRepPrimAPI_MakeCylinder(15.0, 40.0).Shape()
    tree = MachiningFeatureRecognizer().recognize(cyl, "turned")

    pocket_like = [f for f in tree.features if f.type in ("Keyway", "Slot")]
    assert pocket_like == [], (
        f"a plain round bar has no real keyway/radial_slot -- got {[(f.type, f.params) for f in pocket_like]}"
    )


def test_real_pocket_recessed_from_the_boundary_is_still_correctly_detected():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    tool = BRepPrimAPI_MakeBox(gp_Pnt(20.0, 17.5, 12.0), 20.0, 15.0, 8.0).Shape()
    part = BRepAlgoAPI_Cut(box, tool).Shape()

    tree = MachiningFeatureRecognizer().recognize(part, "milled")
    pockets = [f for f in tree.features if f.type == "PocketV2"]

    assert len(pockets) == 1, (
        f"exactly one real pocket floor was cut, and the part's own top/bottom "
        f"faces must not reappear as extra pockets -- got {[(f.type, f.params) for f in tree.features]}"
    )
    p = pockets[0]
    assert sorted([p.params["length_mm"], p.params["width_mm"]]) == [15.0, 20.0]
    assert p.params["centroid"][2] == 12.0
