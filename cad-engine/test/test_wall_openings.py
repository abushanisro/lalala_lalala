"""
A cut through the wall of a turned part is a slot (machining/wall_openings.py): a slit that splits a ring, a window, a notch in the rim,
a slot with rounded ends. Such a cut has no floor, so the recess detector did not see it: its flat walls belonged to no feature, the part
was costed as if the cut were not there, and the rounded ends of a slot were read as drilled cross holes.

Each cut states its own length (along its middle line), its width (the gap between its walls) and its depth (the thickness of the wall
it goes through), and whether it splits the ring (slit), breaks out of one end (open) or neither (closed). Built on OCC solids with known
sizes: a ring along Z, Ø60 outside, Ø48 bore (a wall 6 thick), 20 long.
"""
import pytest

pytest.importorskip("OCC")

import machined_parts as P  # noqa: E402
from machining.machining_feature_recognizer import MachiningFeatureRecognizer  # noqa: E402

OD, BORE, LENGTH = 60.0, 48.0, 20.0
WALL = (OD - BORE) / 2.0


def _ring():
    return P.cut(P.cylinder((0, 0, 0), (0, 0, 1), OD, LENGTH), P.cylinder((0, 0, -1), (0, 0, 1), BORE, LENGTH + 2.0))


def _through_wall(y0, width, z0, height):
    """A block that goes through the wall on the +X side: `width` across (along Y from y0), `height` along the axis from z0."""
    return P.box((15, y0, z0), (25, width, height))


# The analysis meshes the model before it reads the features (shared/part_analysis.py), and a meshed face's box is the mesh's, a little
# wider than the face. Every case runs on the solid as modelled and on the same solid meshed: what is recognised must not change.
_MESHED = {"on": False}


@pytest.fixture(params=[False, True], ids=["as modelled", "meshed"], autouse=True)
def _as_modelled_and_meshed(request):
    _MESHED["on"] = request.param
    yield
    _MESHED["on"] = False


def _meshed(shape):
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh

    BRepMesh_IncrementalMesh(shape, 0.1, False, 0.5, True)
    return shape


def _recognise(shape):
    return MachiningFeatureRecognizer().recognize(_meshed(shape) if _MESHED["on"] else shape, "mill_turn")


def _wall_slots(tree):
    return [f for f in tree.features if f.type == "Slot" and f.variant == "radial" and (f.params or {}).get("through_wall")]


def _sizes(feature):
    p = feature.params
    return (p["length_mm"], p["width_mm"], p["depth_mm"], p["opening"])


def test_a_slit_that_splits_the_ring_is_one_slot_as_wide_as_the_cut_and_as_long_as_the_ring():
    tree = _recognise(P.cut(_ring(), _through_wall(-1.0, 2.0, -1.0, LENGTH + 2.0)))
    slots = _wall_slots(tree)
    assert len(slots) == 1
    length, width, depth, opening = _sizes(slots[0])
    assert (length, width, opening) == (pytest.approx(LENGTH, abs=0.01), pytest.approx(2.0, abs=0.01), "slit")
    assert depth == pytest.approx(WALL, abs=0.01)
    # Its two walls, which share no edge, are one feature; they were in none.
    assert len(slots[0].face_ids) == 2
    unclaimed = {f["face_id"] for f in tree.coverage["unclaimed_faces"]}
    assert not unclaimed & set(slots[0].face_ids)


def test_a_window_is_closed_and_as_long_as_its_longer_side():
    # 8 across, 6 along the axis, in the middle of the ring's height.
    tree = _recognise(P.cut(_ring(), _through_wall(-4.0, 8.0, 7.0, 6.0)))
    slots = _wall_slots(tree)
    assert len(slots) == 1
    length, width, depth, opening = _sizes(slots[0])
    assert opening == "closed"
    assert width == pytest.approx(6.0, abs=0.01)
    # The walls across the window are measured as chords of the wall they cut: 8 across, within the bow of a 6 mm wall.
    assert length == pytest.approx(8.0, abs=0.2)
    assert depth == pytest.approx(WALL, abs=0.01)
    assert len(slots[0].face_ids) == 4


def test_a_notch_in_the_rim_is_open_and_as_long_as_it_is_deep():
    # 4 wide, cut 7 down from the top end.
    tree = _recognise(P.cut(_ring(), _through_wall(-2.0, 4.0, LENGTH - 7.0, 9.0)))
    slots = _wall_slots(tree)
    assert len(slots) == 1
    length, width, _depth, opening = _sizes(slots[0])
    assert (opening, width) == ("open", pytest.approx(4.0, abs=0.01))
    assert length == pytest.approx(7.0, abs=0.05)
    assert len(slots[0].face_ids) == 3


def test_a_slot_with_rounded_ends_owns_its_ends_which_are_not_drilled_holes():
    # 4 wide along the axis from z = 6 to z = 14 between the centres of its ends: a block and a round at each end, through the wall.
    cut = P.fuse(P.fuse(_through_wall(-2.0, 4.0, 6.0, 8.0), P.cylinder((15, 0, 6), (1, 0, 0), 4.0, 25.0)), P.cylinder((15, 0, 14), (1, 0, 0), 4.0, 25.0))
    tree = _recognise(P.cut(_ring(), cut))
    slots = _wall_slots(tree)
    assert len(slots) == 1
    length, width, _depth, opening = _sizes(slots[0])
    assert (opening, width) == ("closed", pytest.approx(4.0, abs=0.01))
    # 8 between the end centres and a 2 mm radius at each end: 12 end to end.
    assert length == pytest.approx(12.0, abs=0.05)
    # No cross hole is read from the two half rounds.
    assert [f for f in tree.features if f.type == "SimpleHole" and f.variant in ("cross", "pcd_pattern")] == []


def test_a_round_hole_drilled_through_the_wall_stays_a_hole():
    tree = _recognise(P.cut(_ring(), P.cylinder((15, 0, 10), (1, 0, 0), 5.0, 25.0)))
    assert _wall_slots(tree) == []
    holes = [f for f in tree.features if f.type == "SimpleHole" and f.variant == "cross"]
    assert len(holes) == 1 and holes[0].params["diameter_mm"] == pytest.approx(5.0, abs=0.01)


def test_two_windows_opposite_each_other_are_two_slots_not_one_across_the_bore():
    ring = P.cut(_ring(), _through_wall(-4.0, 8.0, 7.0, 6.0))
    ring = P.cut(ring, P.box((-40, -4.0, 7.0), (25, 8.0, 6.0)))
    slots = _wall_slots(_recognise(ring))
    assert len(slots) == 2
    assert sorted(len(s.face_ids) for s in slots) == [4, 4]


def test_a_plain_ring_has_no_slot_and_its_ends_are_not_walls_of_one():
    tree = _recognise(_ring())
    assert _wall_slots(tree) == []
    assert tree.warnings == []


def test_a_stepped_sleeve_has_no_slot_at_its_shoulder():
    # Ø60 for 12 then Ø54 to 20, bore Ø48: the shoulder meets an outside diameter and, through nothing, no bore; the ends meet both.
    sleeve = P.fuse(P.cylinder((0, 0, 0), (0, 0, 1), OD, 12.0), P.cylinder((0, 0, 12), (0, 0, 1), 54.0, 8.0))
    sleeve = P.cut(sleeve, P.cylinder((0, 0, -1), (0, 0, 1), BORE, LENGTH + 2.0))
    assert _wall_slots(_recognise(sleeve)) == []


def test_the_feature_graph_carries_the_slots_own_size():
    from machining.machining_feature_recognizer import build_machining_feature_graph_v2

    tree = _recognise(P.cut(_ring(), _through_wall(-1.0, 2.0, -1.0, LENGTH + 2.0)))
    graph = build_machining_feature_graph_v2(tree.to_dict(), (0.0, 0.0, 0.0), [], 0)
    slots = [f for f in graph["features"] if f["feature_type"] == "Slot" and f["variant"] == "radial"]
    assert len(slots) == 1 and len(slots[0]["occurrences"]) == 1
    occ = slots[0]["occurrences"][0]
    assert occ["through_wall"] is True and occ["opening"] == "slit"
    assert (occ["length_mm"], occ["width_mm"], occ["depth_mm"]) == (pytest.approx(LENGTH, abs=0.01), pytest.approx(2.0, abs=0.01), pytest.approx(WALL, abs=0.01))
    # The metal the cut removes: its length, its width and the wall's thickness.
    assert occ["material_removed_mm3"] == pytest.approx(LENGTH * 2.0 * WALL, rel=0.01)
