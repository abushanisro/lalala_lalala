import pytest

pytest.importorskip("OCC")

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCone  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402

from machining.machining_feature_recognizer import MachiningFeatureRecognizer  # noqa: E402

import machined_parts as P  # noqa: E402

SPIGOT, BODY, BORE, LENGTH = 12.0, 20.0, 7.0, 30.0
SHOULDER_X, CHAMFER = 3.0, 1.0
SINK = 10.0


def _cone(at, direction, d0, d1, length):
    return BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(*at), gp_Dir(*direction)), d0 / 2.0, d1 / 2.0, length).Shape()


def _shaft():
    x = (1, 0, 0)
    body = P.fuse(P.cylinder((0, 0, 0), x, SPIGOT, SHOULDER_X), _cone((SHOULDER_X, 0, 0), x, BODY - 2 * CHAMFER, BODY, CHAMFER))
    body = P.fuse(body, P.cylinder((SHOULDER_X + CHAMFER, 0, 0), x, BODY, LENGTH - SHOULDER_X - CHAMFER))
    return P.cut(body, P.cylinder((-1, 0, 0), x, BORE, LENGTH + 2.0))


def _countersunk_shaft():
    depth = (SINK - BORE) / 2.0
    return P.cut(_shaft(), _cone((-1, 0, 0), (1, 0, 0), SINK + 2.0, BORE, depth + 1.0))


def _recognize(shape, family="turned"):
    return MachiningFeatureRecognizer().recognize(shape, family)


def _edges(tree, variant):
    return [f for f in tree.features if f.type == "Edge" and f.variant == variant]


def test_the_chamfer_of_a_shoulder_on_a_bored_shaft_is_a_chamfer_of_that_diameter():
    tree = _recognize(_shaft())
    assert _edges(tree, "countersink") == []
    (chamfer,) = _edges(tree, "chamfer")
    assert chamfer.params["diameter_mm"] == pytest.approx(BODY)
    assert chamfer.params["half_angle_deg"] == pytest.approx(45.0)
    assert chamfer.params["centroid"] == pytest.approx((SHOULDER_X, 0.0, 0.0), abs=1e-6)
    assert len(chamfer.face_ids) == 1
    assert [(f.variant, f.params["diameter_mm"]) for f in tree.features if f.type == "SimpleHole"] == [("threaded", BORE)]
    assert sorted(f.params["diameter_mm"] for f in tree.features if f.type == "Ring") == [SPIGOT, BODY]


def test_a_countersink_at_the_bores_mouth_is_still_a_countersink_beside_the_shoulder_chamfer():
    tree = _recognize(_countersunk_shaft())
    (sink,) = _edges(tree, "countersink")
    assert sink.params["entry_diameter_mm"] == pytest.approx(SINK)
    assert sink.params["bore_diameter_mm"] == pytest.approx(BORE)
    assert sink.params["half_angle_deg"] == pytest.approx(45.0)
    (chamfer,) = _edges(tree, "chamfer")
    assert chamfer.params["diameter_mm"] == pytest.approx(BODY)
    assert not set(sink.face_ids) & set(chamfer.face_ids)


def test_the_shoulder_chamfer_is_a_chamfer_however_the_shaft_sits_in_the_model():
    tree = _recognize(P.rotated(P.rotated(_countersunk_shaft(), (0, 0, 1), 33.0), (1, 0, 0), 57.0))
    assert [f.params["entry_diameter_mm"] for f in _edges(tree, "countersink")] == [pytest.approx(SINK)]
    assert [f.params["diameter_mm"] for f in _edges(tree, "chamfer")] == [pytest.approx(BODY)]


def test_a_milled_block_with_a_countersunk_hole_is_read_as_before():
    z = (0, 0, -1)
    block = P.cut(P.box((0, 0, 0), (40, 40, 12)), P.cylinder((20, 20, 13), z, 6.0, 14.0))
    tree = _recognize(P.cut(block, _cone((20, 20, 13), z, 14.0, 6.0, 4.0)), "milled")
    (sink,) = _edges(tree, "countersink")
    assert sink.params == {"entry_diameter_mm": 12.0, "bore_diameter_mm": 6.0, "half_angle_deg": 45.0, "centroid": (20.0, 20.0, 13.0)}
    assert _edges(tree, "chamfer") == []
    assert [(f.variant, f.params["diameter_mm"], f.params["depth_mm"]) for f in tree.features if f.type == "SimpleHole"] == [("blind", 6.0, 9.0)]


def test_the_chamfered_rim_of_a_bored_boss_on_a_milled_block_is_a_chamfer():
    up = (0, 0, 1)
    boss = P.fuse(P.cylinder((20, 20, 12), up, 20.0, 5.0), _cone((20, 20, 17), up, 20.0, 18.0, 1.0))
    part = P.cut(P.fuse(P.box((0, 0, 0), (40, 40, 12)), boss), P.cylinder((20, 20, 19), (0, 0, -1), 6.0, 20.0))
    tree = _recognize(part, "milled")
    assert _edges(tree, "countersink") == []
    (chamfer,) = _edges(tree, "chamfer")
    assert chamfer.params["diameter_mm"] == pytest.approx(20.0)
    assert chamfer.params["half_angle_deg"] == pytest.approx(45.0)
