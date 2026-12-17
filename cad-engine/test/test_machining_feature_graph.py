"""
Tests for machining.machining_feature_recognizer's feature_graph_v2 synthesis
(build_machining_feature_graph_v2) and the classifier helpers it depends on.

Every feature_type asserted here is a reference catalog feature type
(shared/reference_features.json, generated from
memory/machining/operations_full__operations.csv) carrying its geometric
variant -- the exact strings operation-sequencer.ts dispatches on.

Pure Python (plain dicts, no OCC): these functions take plain dicts in/out.
Real-geometry coverage lives in test_cnc_turned_milled_real_brep.py.
"""
import pytest

from machining.feature_models import MachiningFeature
from machining.machining_feature_recognizer import (
    build_machining_feature_graph_v2,
    _classify_cone,
    _detect_counterbores,
    _classify_prismatic,
    _classify_prismatic_turned,
    _extract_diam_depth,
)


def _feat(ftype, variant, params, face_ids=None):
    return {"type": ftype, "variant": variant, "params": params, "face_ids": face_ids or [1]}


def _graph(*features, bbox_center=(0, 0, 0)):
    return build_machining_feature_graph_v2(
        {"features": list(features)}, bbox_center=bbox_center, face_map_list=[], total_tris=0,
    )


# ── Vocabulary gate ──────────────────────────────────────────────────────────

def test_machining_feature_rejects_a_type_outside_the_reference_catalog():
    with pytest.raises(ValueError, match="not a reference machining feature type"):
        MachiningFeature(id="x", type="through_hole", params={}, confidence=1.0)


def test_machining_feature_rejects_a_variant_not_defined_for_its_type():
    with pytest.raises(ValueError, match="not valid for SimpleHole"):
        MachiningFeature(id="x", type="SimpleHole", variant="counterbore", params={}, confidence=1.0)


def test_graph_builder_raises_on_an_unregistered_type_variant_instead_of_dropping_it():
    with pytest.raises(ValueError, match="no feature_graph_v2 shape registered"):
        _graph(_feat("SimpleHole", "made_up", {"centroid": (0, 0, 0), "diameter_mm": 5.0}))


# ── Ring / Edge / Slot toroid + outer-diameter shapes ────────────────────────

def test_outer_diameter_ring_survives_with_length_as_depth():
    params = {"centroid": (0, 0, 0), "diameter_mm": 25.0, "length_mm": 40.0, "position_along_axis_mm": 5.0}
    entry = _graph(_feat("Ring", "outer_diameter", params))["features"][0]
    assert (entry["feature_type"], entry["variant"]) == ("Ring", "outer_diameter")
    assert entry["diameter_mm"] == pytest.approx(25.0)
    assert entry["occurrences"][0]["depth_mm"] == pytest.approx(40.0)  # length_mm -> depth_mm


@pytest.mark.parametrize("ftype,variant", [("Edge", "round"), ("Ring", "groove"), ("Slot", "groove")])
def test_toroidal_features_bucket_by_major_diameter(ftype, variant):
    params = {"centroid": (5.0, 5.0, 0.0), "major_diameter_mm": 30.0, "radius_mm": 3.0}
    graph = _graph(_feat(ftype, variant, params))
    assert len(graph["features"]) == 1
    entry = graph["features"][0]
    assert (entry["feature_type"], entry["variant"]) == (ftype, variant)
    assert entry["diameter_mm"] == pytest.approx(30.0)
    assert entry["occurrences"][0]["radius_mm"] == pytest.approx(3.0)
    # No fabricated removed volume -- the volume a blend or groove takes off is not measured.
    assert entry["occurrences"][0]["material_removed_mm3"] == 0.0
    # A feature that states no sweep / profile / path (an analysis from before geo_v89) gets none invented.
    assert not {"sweep_deg", "profile_deg", "path_length_mm", "depth_mm", "width_mm", "concave"} & set(entry["occurrences"][0])


def test_toroidal_occurrences_carry_the_measured_sweep_profile_and_path():
    fillet = {"centroid": (5.0, 5.0, 0.0), "major_diameter_mm": 36.0, "radius_mm": 2.0, "sweep_deg": 14.0, "profile_deg": 90.0,
              "path_length_mm": 4.398, "concave": True, "axis": [1.0, 0.0, 0.0]}
    groove = {"centroid": (0.0, 0.0, 20.0), "major_diameter_mm": 20.0, "radius_mm": 2.0, "sweep_deg": 360.0, "profile_deg": 180.0,
              "path_length_mm": 62.832, "depth_mm": 2.0, "width_mm": 4.0, "concave": True, "axis": [0.0, 0.0, 1.0]}
    shoulder = {**fillet, "major_diameter_mm": 20.0, "sweep_deg": 360.0, "path_length_mm": 62.832, "turned_shoulder": True}
    graph = _graph(_feat("Edge", "round", fillet), _feat("Ring", "groove", groove), _feat("Edge", "round", shoulder))
    by = {(e["feature_type"], e["diameter_mm"]): e["occurrences"][0] for e in graph["features"]}
    occ = by[("Edge", 36.0)]
    assert {k: occ[k] for k in ("radius_mm", "sweep_deg", "profile_deg", "path_length_mm", "concave", "axis")} == {
        "radius_mm": 2.0, "sweep_deg": 14.0, "profile_deg": 90.0, "path_length_mm": 4.398, "concave": True, "axis": [1.0, 0.0, 0.0]}
    assert "depth_mm" not in occ and "turned_shoulder" not in occ  # a fillet states no groove section
    assert (by[("Ring", 20.0)]["depth_mm"], by[("Ring", 20.0)]["width_mm"]) == (2.0, 4.0)
    assert by[("Edge", 20.0)]["turned_shoulder"] is True
    assert all(o["material_removed_mm3"] == 0.0 for o in by.values())


# ── A hole's own diameter ────────────────────────────────────────────────────

def test_a_hole_keeps_its_measured_diameter_inside_its_size_group():
    """Holes are grouped by size to 0.1 mm; each one still states what was measured on it."""
    hole = lambda d, x, faces: _feat("SimpleHole", "blind", {"centroid": (x, 0.0, 0.0), "diameter_mm": d, "depth_mm": 7.008}, face_ids=faces)
    graph = _graph(hole(3.162, 0.0, [1, 2]), hole(3.162, 10.0, [3, 4]), hole(3.24, 20.0, [5, 6]))
    assert len(graph["features"]) == 1
    entry = graph["features"][0]
    assert entry["diameter_mm"] == pytest.approx(3.2)  # the group
    assert [o["diameter_mm"] for o in entry["occurrences"]] == [3.162, 3.162, 3.24]


def test_an_outer_diameter_keeps_its_measured_diameter_too():
    graph = _graph(_feat("Ring", "outer_diameter", {"centroid": (0.0, 0.0, 0.0), "diameter_mm": 25.004, "length_mm": 40.0}))
    assert graph["features"][0]["occurrences"][0]["diameter_mm"] == 25.004


# ── SimpleHole / pcd_pattern ─────────────────────────────────────────────────

def test_pcd_pattern_survives_as_one_occurrence_with_real_hole_count():
    """Member bores are absorbed into the pattern, so the part bbox centre is
    the disclosed positional stand-in -- not a fabricated per-hole value."""
    params = {"pcd_mm": 60.0, "hole_count": 6, "hole_diameter_mm": 5.0, "depth_mm": 12.0}
    graph = _graph(_feat("SimpleHole", "pcd_pattern", params, face_ids=[1, 2, 3, 4, 5, 6]),
                   bbox_center=(1.0, 2.0, 3.0))
    entry = graph["features"][0]
    assert (entry["feature_type"], entry["variant"]) == ("SimpleHole", "pcd_pattern")
    assert entry["diameter_mm"] == pytest.approx(5.0)
    occ = entry["occurrences"][0]
    assert occ["hole_count"] == 6
    assert occ["pcd_mm"] == pytest.approx(60.0)
    assert occ["depth_mm"] == pytest.approx(12.0)
    assert occ["face_ids"] == [1, 2, 3, 4, 5, 6]
    assert occ["centroid"] == [0.0, 0.0, 0.0]  # bbox_center applied, then re-centred


def test_pcd_pattern_without_a_diameter_buckets_at_zero():
    graph = _graph(_feat("SimpleHole", "pcd_pattern", {"pcd_mm": 60.0, "hole_count": 4}))
    assert graph["features"][0]["diameter_mm"] == 0.0


# ── _classify_cone ───────────────────────────────────────────────────────────

# A cone as _collect_cones lists it (face 7, next to faces 3 and 8) and a bore whose wall is face 3.

def _cone(concave, adjacent_faces=(3, 8)):
    return {"centroid": (10.0, 20.0, 5.0), "half_angle_deg": 45.0, "ref_radius": 3.0,
            "concave": concave, "adjacent_faces": list(adjacent_faces), "face_indices": [7]}


_BORE = {"kind": "blind_hole", "centroid": (10.0, 20.0, 4.9), "radius": 1.5, "face_indices": [3]}


def test_classify_cone_chamfer_carries_centroid():
    variant, params, _ = _classify_cone(_cone(concave=False), cylinders=[])
    assert variant == "chamfer"
    assert params["centroid"] == (10.0, 20.0, 5.0)
    assert params["diameter_mm"] == pytest.approx(6.0)


def test_classify_cone_countersink_carries_centroid_and_bore_data():
    variant, params, _ = _classify_cone(_cone(concave=True), cylinders=[_BORE])
    assert variant == "countersink"
    assert params["centroid"] == (10.0, 20.0, 5.0)
    assert params["entry_diameter_mm"] == pytest.approx(6.0)
    assert params["bore_diameter_mm"] == pytest.approx(3.0)


def test_classify_cone_a_convex_cone_beside_a_bore_is_a_chamfer():
    # The material is inside the cone: it is cut on the outside of a diameter, whatever hole shares its axis.
    variant, params, _ = _classify_cone(_cone(concave=False), cylinders=[_BORE])
    assert variant == "chamfer"
    assert params["diameter_mm"] == pytest.approx(6.0)


def test_classify_cone_a_concave_cone_that_does_not_touch_the_bore_is_a_chamfer():
    variant, _params, _ = _classify_cone(_cone(concave=True, adjacent_faces=(8, 9)), cylinders=[_BORE])
    assert variant == "chamfer"


# ── _detect_counterbores ─────────────────────────────────────────────────────

class _F:
    def __init__(self, id_, diameter_mm, depth_mm):
        self.id = id_
        self.params = {"diameter_mm": diameter_mm, "depth_mm": depth_mm}


def test_detect_counterbores_carries_centroid_from_outer_bore():
    bore_id_to_cyl = {"o1": {"centroid": (1.0, 2.0, 3.0)}, "i1": {"centroid": (1.05, 2.02, 3.0)}}
    (_, _, params), = _detect_counterbores([_F("o1", 10.0, 3.0), _F("i1", 5.0, 15.0)], bore_id_to_cyl)
    assert params["centroid"] == (1.0, 2.0, 3.0)
    assert params["counterbore_diameter_mm"] == 10.0
    assert params["counterbore_depth_mm"] == 3.0
    assert params["bore_diameter_mm"] == 5.0


def test_detect_counterbores_omits_centroid_without_position_data_rather_than_fabricating():
    (_, _, params), = _detect_counterbores([_F("o1", 10.0, 3.0), _F("i1", 5.0, 15.0)], bore_id_to_cyl=None)
    assert "centroid" not in params


# ── _classify_prismatic / _classify_prismatic_turned ─────────────────────────

def test_classify_prismatic_pocket():
    pocket = {"dims": [5.0, 20.0, 22.0], "normal": (0, 0, 1), "centroid": (3.0, 4.0, 5.0)}
    ftype, variant, params = _classify_prismatic(pocket, main_axis=(0, 0, 1))
    assert (ftype, variant) == ("PocketV2", "default")
    assert params["centroid"] == (3.0, 4.0, 5.0)


def test_classify_prismatic_straight_slot():
    # aspect 30/5 = 6 > 2.5, floor normal perpendicular to the datum axis
    pocket = {"dims": [2.0, 5.0, 30.0], "normal": (1, 0, 0), "centroid": (7.0, 8.0, 9.0)}
    ftype, variant, params = _classify_prismatic(pocket, main_axis=(0, 0, 1))
    assert (ftype, variant) == ("Slot", "straight")
    assert params["centroid"] == (7.0, 8.0, 9.0)


def test_classify_prismatic_keyway_carries_length_mm():
    pocket = {"dims": [2.0, 6.0, 40.0], "normal": (0, 0, 1), "centroid": (3.0, 4.0, 5.0)}
    ftype, variant, params = _classify_prismatic(pocket, main_axis=(0, 0, 1))
    assert (ftype, variant) == ("Keyway", "default")
    assert params["length_mm"] == pytest.approx(40.0)
    assert params["width_mm"] == pytest.approx(6.0)
    assert params["depth_mm"] == pytest.approx(2.0)


def _floor_along_the_axis(**over):
    """A recess floor facing along a turning axis along Z, as the collector hands it over: 6 wide, 40 long, walled on both sides."""
    return {"dims": [2.0, 6.0, 40.0], "normal": (0, 0, 1), "centroid": (1.0, 1.0, 1.0), "long_direction": (1, 0, 0),
            "area_mm2": 240.0, "walled_fraction": 0.87, "width_confined": True, **over}


def test_classify_prismatic_turned_channel_facing_along_the_axis_is_a_radial_slot_not_a_keyway():
    # It lies across the axis (a drive slot in an end face): nothing cut there runs along the shaft.
    ftype, variant, params = _classify_prismatic_turned(_floor_along_the_axis(), main_axis=(0, 0, 1))
    assert (ftype, variant) == ("Slot", "radial")
    assert (params["length_mm"], params["width_mm"], params["depth_mm"]) == (40.0, 6.0, 2.0)
    assert (params["area_mm2"], params["walled_fraction"], params["width_confined"]) == (240.0, 0.87, True)


def test_classify_prismatic_turned_end_wall_of_a_flat_is_neither_a_keyway_nor_a_slot():
    # Walled on one side only, however elongated: the shoulder a milled flat leaves.
    assert _classify_prismatic_turned(_floor_along_the_axis(width_confined=False, walled_fraction=0.47), main_axis=(0, 0, 1)) is None


def test_classify_prismatic_turned_squarish_floor_facing_along_the_axis_is_not_a_slot():
    # 12 x 6: the bottom of a socket or of a face groove, walled all round.
    assert _classify_prismatic_turned(_floor_along_the_axis(dims=[2.0, 6.0, 12.0], walled_fraction=1.0), main_axis=(0, 0, 1)) is None


def _floor_across_the_axis(long_direction, **over):
    """A recess floor facing across a turning axis along Z, as the collector hands it over: 5 wide, 12 long, walled on both sides."""
    return {"dims": [2.0, 5.0, 12.0], "normal": (1, 0, 0), "centroid": (1.0, 1.0, 1.0), "long_direction": long_direction,
            "area_mm2": 60.0, "walled_fraction": 0.706, "width_confined": True, **over}


def test_classify_prismatic_turned_radial_slot():
    # Long side across the axis.
    ftype, variant, params = _classify_prismatic_turned(_floor_across_the_axis((0, 1, 0)), main_axis=(0, 0, 1))
    assert (ftype, variant) == ("Slot", "radial")
    assert params["centroid"] == (1.0, 1.0, 1.0)
    assert params["walled_fraction"] == 0.706 and params["width_confined"] is True


def test_classify_prismatic_turned_floor_across_the_axis_is_a_keyway_when_its_long_side_runs_along_it():
    # 12 / 5 = 2.4: a keyway is named by its direction, whatever its proportions.
    ftype, variant, params = _classify_prismatic_turned(_floor_across_the_axis((0, 0, 1)), main_axis=(0, 0, 1))
    assert (ftype, variant) == ("Keyway", "default")
    assert (params["length_mm"], params["width_mm"], params["depth_mm"]) == (12.0, 5.0, 2.0)
    assert (params["area_mm2"], params["walled_fraction"], params["width_confined"]) == (60.0, 0.706, True)


def test_classify_prismatic_turned_open_flat_across_the_axis_is_not_a_channel():
    assert _classify_prismatic_turned(_floor_across_the_axis((0, 0, 1), width_confined=False), main_axis=(0, 0, 1)) is None


# ── _extract_diam_depth ──────────────────────────────────────────────────────

@pytest.mark.parametrize("variant", ["through", "blind", "threaded", "cross"])
def test_extract_diam_depth_simple_hole(variant):
    assert _extract_diam_depth("SimpleHole", variant, {"diameter_mm": 6.0, "depth_mm": 12.0}) == (6.0, 12.0)


def test_extract_diam_depth_counterbore_uses_its_own_field_names():
    diam, depth = _extract_diam_depth("MultiStepHole", "counterbore", {
        "counterbore_diameter_mm": 10.0, "counterbore_depth_mm": 3.0,
        "bore_diameter_mm": 5.0, "bore_depth_mm": 15.0,
    })
    assert (diam, depth) == (10.0, 3.0)


def test_extract_diam_depth_countersink_derives_depth_from_cone_geometry():
    diam, depth = _extract_diam_depth("Edge", "countersink", {
        "entry_diameter_mm": 8.0, "bore_diameter_mm": 4.0, "half_angle_deg": 45.0,
    })
    assert diam == 8.0
    assert depth == pytest.approx(2.0)  # (8-4)/2 / tan(45°)


def test_extract_diam_depth_countersink_without_geometry_returns_zero_not_fabricated():
    assert _extract_diam_depth("Edge", "countersink", {"entry_diameter_mm": 8.0}) == (8.0, 0.0)


def test_extract_diam_depth_chamfer_has_no_depth_concept():
    assert _extract_diam_depth("Edge", "chamfer", {"diameter_mm": 5.0}) == (5.0, 0.0)


# ── build_machining_feature_graph_v2: end-to-end preservation ────────────────

@pytest.mark.parametrize("ftype,variant,params", [
    ("SimpleHole", "through", {"centroid": (0, 0, 0), "diameter_mm": 6.0, "depth_mm": 10.0}),
    ("SimpleHole", "blind", {"centroid": (10, 0, 0), "diameter_mm": 8.0, "depth_mm": 5.0}),
    ("SimpleHole", "threaded", {"centroid": (20, 0, 0), "diameter_mm": 4.2, "depth_mm": 8.0, "spec": "M5x0.8"}),
    ("SimpleHole", "cross", {"centroid": (25, 0, 0), "diameter_mm": 4.0, "depth_mm": 9.0}),
    ("MultiStepHole", "counterbore", {"centroid": (30, 0, 0), "counterbore_diameter_mm": 10.0, "counterbore_depth_mm": 3.0, "bore_diameter_mm": 5.0}),
    ("Edge", "countersink", {"centroid": (40, 0, 0), "entry_diameter_mm": 8.0, "bore_diameter_mm": 4.0, "half_angle_deg": 45.0}),
    ("Edge", "chamfer", {"centroid": (50, 0, 0), "diameter_mm": 5.0, "half_angle_deg": 45.0}),
])
def test_each_diameter_feature_survives_with_its_type_and_variant(ftype, variant, params):
    graph = _graph(_feat(ftype, variant, params))
    assert len(graph["features"]) == 1, f"{ftype}/{variant} was silently dropped"
    entry = graph["features"][0]
    assert (entry["feature_type"], entry["variant"]) == (ftype, variant)
    assert entry["occurrences"][0]["tapped"] is (variant == "threaded")


@pytest.mark.parametrize("ftype,variant", [
    ("PocketV2", "default"), ("Slot", "straight"), ("Slot", "radial"),
])
def test_volumetric_features_keep_their_type_and_variant(ftype, variant):
    params = {"centroid": (0, 0, 0), "depth_mm": 5.0, "width_mm": 8.0, "length_mm": 30.0}
    entry = _graph(_feat(ftype, variant, params))["features"][0]
    assert (entry["feature_type"], entry["variant"]) == (ftype, variant)
    assert entry["occurrences"][0]["material_removed_mm3"] == pytest.approx(5.0 * 8.0 * 30.0)


def test_keyway_survives_with_real_length_width_depth():
    params = {"centroid": (0, 0, 0), "depth_mm": 4.0, "width_mm": 6.0, "length_mm": 40.0}
    entry = _graph(_feat("Keyway", "default", params))["features"][0]
    assert entry["feature_type"] == "Keyway"
    occ = entry["occurrences"][0]
    assert (occ["length_mm"], occ["width_mm"], occ["depth_mm"]) == (40.0, 6.0, 4.0)


def test_full_realistic_part_preserves_every_distinct_feature_and_drops_nothing():
    features = [
        _feat("SimpleHole", "through", {"centroid": (0, 0, 0), "diameter_mm": 6.0, "depth_mm": 10.0}),
        _feat("SimpleHole", "through", {"centroid": (20, 0, 0), "diameter_mm": 6.0, "depth_mm": 10.0}),
        _feat("SimpleHole", "threaded", {"centroid": (40, 0, 0), "diameter_mm": 4.2, "depth_mm": 8.0, "spec": "M5x0.8"}),
        _feat("MultiStepHole", "counterbore", {"centroid": (60, 0, 0), "counterbore_diameter_mm": 10.0, "counterbore_depth_mm": 3.0, "bore_diameter_mm": 5.0}),
        _feat("Edge", "countersink", {"centroid": (80, 0, 0), "entry_diameter_mm": 8.0, "bore_diameter_mm": 4.0, "half_angle_deg": 45.0}),
        _feat("Edge", "chamfer", {"centroid": (100, 0, 0), "diameter_mm": 5.0, "half_angle_deg": 45.0}),
        _feat("PocketV2", "default", {"centroid": (0, 20, 0), "depth_mm": 5.0, "width_mm": 20.0, "length_mm": 22.0}),
        _feat("Slot", "straight", {"centroid": (0, 40, 0), "depth_mm": 3.0, "width_mm": 6.0, "length_mm": 25.0}),
        _feat("Keyway", "default", {"centroid": (0, 60, 0), "depth_mm": 4.0, "width_mm": 6.0, "length_mm": 40.0}),
    ]
    by_key = {(f["feature_type"], f["variant"]): f for f in _graph(*features)["features"]}
    assert set(by_key) == {
        ("SimpleHole", "through"), ("SimpleHole", "threaded"), ("MultiStepHole", "counterbore"),
        ("Edge", "countersink"), ("Edge", "chamfer"), ("PocketV2", "default"),
        ("Slot", "straight"), ("Keyway", "default"),
    }
    # Two identical-diameter through holes group into one entry with two occurrences.
    assert len(by_key[("SimpleHole", "through")]["occurrences"]) == 2
