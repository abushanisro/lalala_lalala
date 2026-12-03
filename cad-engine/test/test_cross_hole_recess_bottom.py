"""
The flat bottom of a round recess cut across a turned part belongs to its hole (machining_feature_recognizer._own_hole_bottoms).

A spot face or a counterbore drilled across the axis has a flat bottom, square to its own axis. Where the recess breaks out of the
turned surface sideways (the seat of a screw head near the edge of a clamp ring), two flats carry its round wall on, tangent to it.
The hole was costed as the hole it is, but its bottom and those flats were owned by no feature, so they showed as faces nothing
accounts for. Built on OCC solids with known sizes: a Ø30 x 40 shaft along X.
"""
import pytest

pytest.importorskip("OCC")

import machined_parts as P  # noqa: E402
from machining.machining_feature_recognizer import MachiningFeatureRecognizer  # noqa: E402


def _shaft():
    return P.cylinder((0, 0, 0), (1, 0, 0), 30.0, 40.0)


def _one_face_per_surface(shape):
    """The shape with the faces that lie on one surface joined, as a CAD system writes them."""
    from OCC.Core.ShapeUpgrade import ShapeUpgrade_UnifySameDomain

    unify = ShapeUpgrade_UnifySameDomain(shape, True, True, True)
    unify.Build()
    return unify.Shape()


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


def _cross_holes(tree, diameter):
    return [f for f in tree.features if f.type == "SimpleHole" and f.variant == "cross" and f.params.get("diameter_mm") == pytest.approx(diameter, abs=0.01)]


def _unclaimed(tree):
    return {f["face_id"] for f in tree.coverage["unclaimed_faces"]}


def _flat_faces_facing(shape, direction):
    """The ordinals of the flat faces whose outward normal is `direction`."""
    from machining.wall_openings import _Faces

    faces = _Faces(shape)
    out = []
    for i in range(len(faces)):
        normal = faces.measure(i)["normal"]
        if normal is not None and sum(a * b for a, b in zip(normal, direction)) > 0.99:
            out.append(i)
    return out


def test_the_flat_bottom_of_a_spot_face_is_a_face_of_its_hole():
    # Ø8, cut 3 deep into the top of the shaft at its middle, along Z.
    shape = P.cut(_shaft(), P.cylinder((20, 0, 12), (0, 0, 1), 8.0, 10.0))
    tree = _recognise(shape)
    holes = _cross_holes(tree, 8.0)
    assert len(holes) == 1
    bottom = _flat_faces_facing(shape, (0, 0, 1))
    assert len(bottom) == 1
    assert bottom[0] in holes[0].face_ids
    assert bottom[0] not in _unclaimed(tree)
    assert tree.coverage["multiply_claimed_faces"] == []


def test_a_seat_that_breaks_out_sideways_gives_its_bottom_and_its_two_flats_to_the_hole():
    # A screw seat near the skin of the shaft: a Ø6 recess along Y at Z 13, from Y 2 outwards. So close to the skin, its round wall
    # goes only half way round: the other half breaks out, and two short flats carry the wall on to the skin. A Ø3 hole goes on
    # through. (Deeper in, with long flats, the same shape is a slot milled in from the side, and is read as one.)
    seat = P.fuse(P.cylinder((20, 2, 13), (0, 1, 0), 6.0, 20.0), P.box((17, 2, 13), (6, 20, 12)))
    shape = _one_face_per_surface(P.cut(P.cut(_shaft(), seat), P.cylinder((20, -20, 13), (0, 1, 0), 3.0, 40.0)))
    tree = _recognise(shape)
    bottom = _flat_faces_facing(shape, (0, 1, 0))
    sides = _flat_faces_facing(shape, (1, 0, 0)) + _flat_faces_facing(shape, (-1, 0, 0))
    assert len(bottom) == 1
    owners = [f for f in tree.features if bottom[0] in f.face_ids]
    assert len(owners) == 1 and (owners[0].type, owners[0].variant) == ("SimpleHole", "cross")
    assert owners[0].params["diameter_mm"] == pytest.approx(6.0, abs=0.01)
    # The shaft's own two ends face along X too: the seat's sides are the two the hole owns.
    seat_sides = [i for i in sides if i in owners[0].face_ids]
    assert len(seat_sides) == 2
    assert not _unclaimed(tree) & ({bottom[0]} | set(seat_sides))
    assert tree.coverage["multiply_claimed_faces"] == []


def test_the_floor_of_a_keyway_stays_the_keyways():
    tree = _recognise(P.stepped_shaft_with_cross_holes_and_keyway())
    keyways = [f for f in tree.features if f.type == "Keyway"]
    assert keyways
    crossed = {i for f in tree.features if f.type == "SimpleHole" and f.variant == "cross" for i in f.face_ids}
    assert not crossed & {i for k in keyways for i in k.face_ids}
    assert tree.coverage["multiply_claimed_faces"] == []
