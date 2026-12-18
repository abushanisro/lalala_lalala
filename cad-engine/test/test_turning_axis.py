import math

import pytest

pytest.importorskip("OCC")

from shared.machining_geometry import dominant_cylinder_axis, turned_diameter_count, turned_envelope, turning_axis, turning_line_point  # noqa: E402
from shared.part_family import MILL_TURN, MILLED, TURNED_FAMILIES  # noqa: E402

import machined_parts as P  # noqa: E402


@pytest.fixture
def analysed(tmp_path):
    def run(shape):
        from shared.memory_optimizer import AdvancedCADMemoryOptimizer
        optimizer = AdvancedCADMemoryOptimizer(cache_dir=str(tmp_path))
        return optimizer.analyze_and_optimize(shape).geometry_features.manufacturing_features["manufacturing_intelligence"]
    return run


def test_a_shafts_turned_diameters_decide_its_axis_not_its_more_numerous_cross_hole_faces():
    shaft = P.stepped_shaft_with_cross_holes_and_keyway()
    assert dominant_cylinder_axis(shaft) == (1.0, 0.0, 0.0)
    assert turned_diameter_count(shaft) == 2
    line = turning_axis(shaft)
    assert sorted(round(2 * c["radius"], 3) for c in line["diameters"]) == sorted(P.SHAFT_DIAMETERS)
    assert line["largest_radius_mm"] == pytest.approx(10.0)
    assert line["point"][1] == pytest.approx(0.0, abs=1e-9) and line["point"][2] == pytest.approx(0.0, abs=1e-9)


def test_the_shaft_lies_within_its_largest_turned_diameter():
    env = turned_envelope(P.stepped_shaft_with_cross_holes_and_keyway())
    assert env["largest_turned_od_mm"] == pytest.approx(20.0)
    assert env["swing_diameter_mm"] == pytest.approx(20.0, abs=1e-6)
    assert env["within"] is True


def test_the_shaft_is_a_mill_turn_part_with_its_diameters_found(analysed):
    shaft = P.stepped_shaft_with_cross_holes_and_keyway()
    mi = analysed(shaft)
    assert mi["detected_family"] == MILL_TURN
    assert mi["classification_signals"]["turned_od_count"] == 2
    assert mi["classification_signals"]["largest_turned_od_mm"] == pytest.approx(20.0)
    assert any("within its largest turned outer diameter" in r for r in mi["classification_reason"])

    from machining.machining_feature_recognizer import MachiningFeatureRecognizer
    tree = MachiningFeatureRecognizer().recognize(shaft, mi["detected_family"])
    diameters = sorted(f.params["diameter_mm"] for f in tree.features if f.type == "Ring" and f.variant == "outer_diameter")
    assert diameters == sorted(P.SHAFT_DIAMETERS)
    bores = [f for f in tree.features if f.type == "SimpleHole" and f.variant in ("through", "threaded") and f.params.get("distance_from_axis_mm") == 0.0]
    assert [f.params["diameter_mm"] for f in bores] == [P.SHAFT_BORE]
    assert len([f for f in tree.features if f.type == "SimpleHole" and f.variant == "cross"]) >= len(P.SHAFT_CROSS_HOLES_X)


def test_a_part_reaching_past_its_turned_diameter_is_not_within_it(analysed):
    part = P.fuse(P.box((-30, -30, 0), (60, 60, 10)), P.cylinder((0, 0, 10), (0, 0, 1), 20.0, 10.0))
    env = turned_envelope(part)
    assert env["largest_turned_od_mm"] == pytest.approx(20.0)
    assert env["swing_diameter_mm"] == pytest.approx(2 * math.hypot(30, 30), abs=1e-3)
    assert env["within"] is False
    assert analysed(part)["detected_family"] == MILLED


def test_holes_decide_the_axis_only_when_the_part_has_no_outer_cylinder():
    block = P.cut(P.box((0, -20, -20), (40, 40, 40)), P.cylinder((-1, 0, 0), (1, 0, 0), 20.0, 42.0))
    for y in (-15.0, 15.0):
        block = P.cut(block, P.cylinder((5, y, -21), (0, 0, 1), 4.0, 42.0))
    block = P.cut(block, P.cylinder((35, 15, -21), (0, 0, 1), 4.0, 42.0))
    assert dominant_cylinder_axis(block) == (1.0, 0.0, 0.0)
    assert turned_diameter_count(block) == 0
    with_pin = P.fuse(block, P.cylinder((20, 20, 0), (0, 1, 0), 6.0, 5.0))
    assert dominant_cylinder_axis(with_pin) == (0.0, 1.0, 0.0)


def test_an_axis_off_the_model_axes_is_returned_as_it_is():
    s = 1.0 / math.sqrt(2.0)
    shaft = P.cylinder((0, 0, 0), (1, -1, 0), 10.0, 40.0)
    assert dominant_cylinder_axis(shaft) == pytest.approx((s, -s, 0.0), abs=1e-9)
    assert turned_diameter_count(shaft) == 1
    assert dominant_cylinder_axis(P.cylinder((0, 0, 0), (-1, 1, 0), 10.0, 40.0)) == pytest.approx((s, -s, 0.0), abs=1e-9)


def _stepped_shaft():
    return P.fuse(P.cylinder((0, 0, 0), (1, 0, 0), 16.0, 40.0), P.cylinder((40, 0, 0), (1, 0, 0), 24.0, 20.0))


def _ring_diameters(shape, family):
    from machining.machining_feature_recognizer import MachiningFeatureRecognizer
    tree = MachiningFeatureRecognizer().recognize(shape, family)
    return sorted(f.params["diameter_mm"] for f in tree.features if f.type == "Ring" and f.variant == "outer_diameter")


@pytest.mark.parametrize("build, diameters", [
    (_stepped_shaft, [16.0, 24.0]),
    (lambda: P.cylinder((0, 0, 0), (1, 0, 0), 30.0, 80.0), [30.0]),
    (P.bushing, [30.0]),
], ids=["stepped shaft", "cylinder", "bushing"])
def test_a_plain_turned_part_is_turned_with_its_diameters_once_the_analysis_has_meshed_it(analysed, build, diameters):
    shape = build()
    mi = analysed(shape)
    assert mi["detected_family"] in TURNED_FAMILIES
    assert mi["classification_signals"]["turned_od_count"] == len(diameters)
    assert mi["classification_signals"]["largest_turned_od_mm"] == pytest.approx(max(diameters))
    assert _ring_diameters(shape, mi["detected_family"]) == diameters


def test_the_meshed_bushing_keeps_its_bore_on_the_axis(analysed):
    from machining.machining_feature_recognizer import MachiningFeatureRecognizer
    shape = P.bushing()
    family = analysed(shape)["detected_family"]
    (bore,) = [f for f in MachiningFeatureRecognizer().recognize(shape, family).features if f.type == "SimpleHole"]
    assert (bore.variant, bore.params["diameter_mm"]) == ("through", 18.0)
    assert bore.params["distance_from_axis_mm"] == 0.0


def test_the_turning_line_is_the_shafts_own_axis():
    point = turning_line_point(_stepped_shaft(), (1.0, 0.0, 0.0))
    assert point[1] == pytest.approx(0.0, abs=1e-9) and point[2] == pytest.approx(0.0, abs=1e-9)


def test_a_shaft_with_a_flat_along_its_whole_length_keeps_its_turned_diameters():
    shaft = P.cut(_stepped_shaft(), P.box((-1, -20, 6), (62, 40, 20)))
    line = turning_axis(shaft)
    assert sorted(round(2 * c["radius"], 3) for c in line["diameters"]) == [16.0, 24.0]
    assert line["point"][1] == pytest.approx(0.0, abs=1e-9) and line["point"][2] == pytest.approx(0.0, abs=1e-9)
    assert _ring_diameters(shaft, "mill_turn") == [16.0, 24.0]


def test_a_stepped_shaft_lying_askew_in_the_model_keeps_its_diameters_and_its_cross_holes_distance():
    from machining.machining_feature_recognizer import MachiningFeatureRecognizer
    shaft = P.cut(_stepped_shaft(), P.cylinder((20, -50, 3), (0, 1, 0), 3.0, 100.0))
    askew = P.rotated(P.rotated(shaft, (0, 0, 1), 33.0), (1, 0, 0), 57.0)
    assert turned_diameter_count(askew) == 2
    tree = MachiningFeatureRecognizer().recognize(askew, "mill_turn")
    assert sorted(f.params["diameter_mm"] for f in tree.features if f.type == "Ring") == [16.0, 24.0]
    (cross,) = [f for f in tree.features if f.type == "SimpleHole" and f.variant == "cross"]
    assert cross.params["distance_from_axis_mm"] == pytest.approx(3.0, abs=1e-6)


def test_a_boss_beside_the_middle_of_a_block_is_not_a_turned_diameter():
    part = P.fuse(P.box((0, 0, 0), (80, 50, 30)), P.cylinder((15, 12, 30), (0, 0, 1), 10.0, 8.0))
    assert turning_line_point(part, (0.0, 0.0, 1.0)) is None
    assert turned_diameter_count(part) == 0


def test_a_hub_on_the_middle_of_a_plate_is_a_turned_diameter_on_its_own_axis():
    point = turning_line_point(P.plate_with_hub(), (0.0, 0.0, 1.0))
    assert point[0] == pytest.approx(0.0, abs=1e-9) and point[1] == pytest.approx(0.0, abs=1e-9)
    assert turned_diameter_count(P.plate_with_hub()) == 1
