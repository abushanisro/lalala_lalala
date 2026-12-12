"""
A cut through a step inside the bore of a turned part is a slot (machining/internal_step_cuts.py): the gap between two lugs, the curved
slit that frees a finger from the wall, the inside of a lug cut back. Such a cut has no floor, so the recess detector did not see it:
the flat ends of the lugs belonged to no feature, the inner wall of a slit was read as a turned outside diameter, its other wall as a
blind hole, and the rounds at its ends as small drilled holes.

Each cut states its own length (round the turn), its width (across the step) and its depth (the length of the step it goes through),
and whether material closes both its ends. Built on OCC solids with known sizes: a ring along Z, Ø60 outside, Ø48 bore, 20 long, with
a step inside it from Z 8 to Z 12 whose own bore is Ø40.
"""
import math

import pytest

pytest.importorskip("OCC")

import machined_parts as P  # noqa: E402
from machining.machining_feature_recognizer import MachiningFeatureRecognizer  # noqa: E402

OD, BORE, LENGTH = 60.0, 48.0, 20.0
STEP_BORE, STEP_FROM, STEP_LENGTH = 40.0, 8.0, 4.0
R_BORE, R_STEP = BORE / 2.0, STEP_BORE / 2.0


def _ring():
    return P.cut(P.cylinder((0, 0, 0), (0, 0, 1), OD, LENGTH), P.cylinder((0, 0, -1), (0, 0, 1), BORE, LENGTH + 2.0))


def _step():
    """The step alone: a ring that fills the bore from Z 8 to Z 12, its own bore Ø40."""
    return P.cut(P.cylinder((0, 0, STEP_FROM), (0, 0, 1), BORE, STEP_LENGTH),
                 P.cylinder((0, 0, STEP_FROM - 1.0), (0, 0, 1), STEP_BORE, STEP_LENGTH + 2.0))


def _through_step(half_width, degrees=0.0):
    """A block that goes through the step on the +X side, `half_width` each side of the X axis, turned `degrees` about Z."""
    block = P.box((0, -half_width, STEP_FROM - 1.0), (R_BORE + 5.0, 2.0 * half_width, STEP_LENGTH + 2.0))
    return P.rotated(block, (0, 0, 1), degrees) if degrees else block


def _quarter_tube(inner_diameter, outer_diameter):
    """A tube through the step, the quarter of it between +X and +Y."""
    tube = P.cut(P.cylinder((0, 0, STEP_FROM - 1.0), (0, 0, 1), outer_diameter, STEP_LENGTH + 2.0),
                 P.cylinder((0, 0, STEP_FROM - 2.0), (0, 0, 1), inner_diameter, STEP_LENGTH + 4.0))
    tube = P.cut(tube, P.box((-40, -40, 0), (40, 80, LENGTH)))    # nothing at -X
    return P.cut(tube, P.box((-40, -40, 0), (80, 40, LENGTH)))    # nothing at -Y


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


def _step_slots(tree):
    return [f for f in tree.features if f.id.startswith("step_slot_")]


def _sizes(feature):
    p = feature.params
    return (p["length_mm"], p["width_mm"], p["depth_mm"], p["opening"])


def _diameters(tree, ftype, variant=None):
    return sorted(f.params.get("diameter_mm") for f in tree.features
                  if f.type == ftype and (variant is None or f.variant == variant) and f.params.get("diameter_mm"))


def _unclaimed(tree):
    return {f["face_id"] for f in tree.coverage["unclaimed_faces"]}


def test_a_gap_through_a_step_is_one_slot_as_long_as_the_arc_between_the_lugs_and_as_wide_as_the_step():
    # 6 across, cut through the step out to the bore.
    tree = _recognise(P.fuse(_ring(), P.cut(_step(), _through_step(3.0))))
    slots = _step_slots(tree)
    assert len(slots) == 1
    length, width, depth, opening = _sizes(slots[0])
    # Its two sides are flat and parallel: it is as long as they are apart.
    assert length == pytest.approx(6.0, abs=0.01)
    assert (width, depth, opening) == (pytest.approx(R_BORE - R_STEP, abs=0.01), pytest.approx(STEP_LENGTH, abs=0.01), "open")
    assert (slots[0].type, slots[0].variant, slots[0].params["through_wall"]) == ("Slot", "radial", True)
    # It gives onto the bore: the cutter stands there, and is not held to the cut's width (how far it cuts out from the step).
    assert slots[0].params["open_to_bore"] is True
    # Its two flat sides are its faces; they were in no feature.
    assert len(slots[0].face_ids) == 2
    assert not _unclaimed(tree) & set(slots[0].face_ids)
    # What is left of the step's bore is still a bore of its diameter.
    assert STEP_BORE in _diameters(tree, "SimpleHole")


def test_three_lugs_leave_three_gaps_of_one_size_and_no_holes_on_a_pitch_circle():
    step = _step()
    for degrees in (0.0, 120.0, 240.0):
        step = P.cut(step, _through_step(8.0, degrees))
    tree = _recognise(P.fuse(_ring(), step))
    slots = _step_slots(tree)
    assert len(slots) == 3
    for slot in slots:
        length, width, depth, opening = _sizes(slot)
        assert length == pytest.approx(16.0, abs=0.01)
        assert (width, depth, opening) == (pytest.approx(R_BORE - R_STEP, abs=0.01), pytest.approx(STEP_LENGTH, abs=0.01), "open")
        assert len(slot.face_ids) == 2
    assert len({i for slot in slots for i in slot.face_ids}) == 6
    # The three lugs' insides are one bore, not three holes round a circle.
    assert _diameters(tree, "SimpleHole").count(STEP_BORE) == 1
    assert not [f for f in tree.features if f.variant == "pcd_pattern"]


def test_a_curved_slit_that_frees_a_finger_is_a_slot_and_its_walls_are_no_diameter_and_no_hole():
    # A gap 6 across at +X, and from it a slit 1 wide (Ø44 to Ø46) round to +Y, where a flat ends it.
    step = P.cut(P.cut(_step(), _through_step(3.0)), _quarter_tube(44.0, 46.0))
    tree = _recognise(P.fuse(_ring(), step))
    slits = [s for s in _step_slots(tree) if s.params["width_mm"] == pytest.approx(1.0, abs=0.01)]
    assert len(slits) == 1
    length, _width, depth, opening = _sizes(slits[0])
    # Along the middle of the slit (Ø45), from where the gap's side meets its inner wall round to +Y.
    assert length == pytest.approx((math.pi / 2.0 - math.asin(3.0 / 22.0)) * 22.5, abs=0.01)
    # One end gives onto the gap; material closes the other.
    assert (depth, opening) == (pytest.approx(STEP_LENGTH, abs=0.01), "open")
    # It lies between two walls, which hold the cutter to its width; the gap it starts from gives onto the bore.
    assert slits[0].params["open_to_bore"] is False
    assert [s.params["open_to_bore"] for s in _step_slots(tree) if s is not slits[0]] == [True]
    # Its two walls and the flat that ends it are its faces.
    assert len(slits[0].face_ids) == 3
    # Its inner wall is not a turned diameter, and its outer wall is not a hole.
    assert 44.0 not in _diameters(tree, "Ring", "outer_diameter")
    assert 46.0 not in _diameters(tree, "SimpleHole")
    # The gap is still there, as long as its sides are apart, with the end of the finger and the end of the rib behind it among
    # its faces. The flat that ends the slit is not the floor of a keyway.
    gaps = [s for s in _step_slots(tree) if s.params["width_mm"] == pytest.approx(R_BORE - R_STEP, abs=0.01)]
    assert len(gaps) == 1 and len(gaps[0].face_ids) == 3
    assert gaps[0].params["length_mm"] == pytest.approx(6.0, abs=0.01)
    assert not [f for f in tree.features if f.type == "Keyway"]
    assert tree.coverage["multiply_claimed_faces"] == []
    assert not _unclaimed(tree) & {i for s in _step_slots(tree) for i in s.face_ids}


def test_a_slit_closed_by_a_round_at_each_end_is_closed_and_its_rounds_are_not_drilled():
    # A slit 1 wide round a quarter of an unbroken step, a Ø1 round at each end.
    tool = _quarter_tube(44.0, 46.0)
    for at in ((22.5, 0.0), (0.0, 22.5)):
        tool = P.fuse(tool, P.cylinder((at[0], at[1], STEP_FROM - 1.0), (0, 0, 1), 1.0, STEP_LENGTH + 2.0))
    tree = _recognise(P.fuse(_ring(), P.cut(_step(), tool)))
    slots = _step_slots(tree)
    assert len(slots) == 1
    length, width, depth, opening = _sizes(slots[0])
    # A quarter turn along its middle, and half its width more at each end.
    assert length == pytest.approx(math.pi / 2.0 * 22.5 + 1.0, abs=0.01)
    assert (width, depth, opening) == (pytest.approx(1.0, abs=0.01), pytest.approx(STEP_LENGTH, abs=0.01), "closed")
    # The rounds are the slit's faces, with its two walls: none of them is a Ø1 hole.
    assert 1.0 not in _diameters(tree, "SimpleHole")
    assert 44.0 not in _diameters(tree, "Ring", "outer_diameter")
    assert not _unclaimed(tree) & set(slots[0].face_ids)
    # The step is unbroken: its own bore goes all the way round and is a bore as before.
    assert STEP_BORE in _diameters(tree, "SimpleHole")


def test_the_inside_of_a_lug_cut_back_is_a_slot_as_long_as_its_arc_and_as_wide_as_it_is_cut_back():
    # A gap at +X, and the inside of the step cut back from Ø40 to Ø42 round the quarter between +Y and -X.
    back = P.rotated(_quarter_tube(38.0, 42.0), (0, 0, 1), 90.0)
    tree = _recognise(P.fuse(_ring(), P.cut(P.cut(_step(), _through_step(3.0)), back)))
    backs = [s for s in _step_slots(tree) if s.params["width_mm"] == pytest.approx(1.0, abs=0.01)]
    assert len(backs) == 1
    length, _width, depth, opening = _sizes(backs[0])
    assert length == pytest.approx(math.pi / 2.0 * 21.0, abs=0.01)
    assert (depth, opening) == (pytest.approx(STEP_LENGTH, abs=0.01), "open")
    # Its own face and the two small flats that step back up to Ø40.
    assert len(backs[0].face_ids) == 3
    # It is not a hole of its own diameter.
    assert 42.0 not in _diameters(tree, "SimpleHole")
    assert len(_step_slots(tree)) == 2   # with the gap


@pytest.mark.parametrize("build", [
    lambda: P.fuse(_ring(), _step()),   # a step that goes all the way round
    _ring,
    P.stepped_bushing,
    P.shaft_with_d_bore,                # a bore closed by a flat stands in no larger bore
    P.spindle,
])
def test_a_part_with_no_step_cut_through_reports_none(build):
    assert _step_slots(_recognise(build())) == []
