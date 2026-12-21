import math

import pytest

pytest.importorskip("OCC")
pytest.importorskip("shapely")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402

from composites.feature_extractor import CompositeFeatureExtractor  # noqa: E402


def box(x, y, z, at=(0.0, 0.0, 0.0)):
    return BRepPrimAPI_MakeBox(gp_Pnt(*at), x, y, z).Shape()


def measure(shape, dims):
    return CompositeFeatureExtractor().extract(shape, dims)


def test_a_flat_laminate_is_one_level_its_outline_and_no_curvature():
    r = measure(box(300, 200, 3), [300, 200, 3])
    assert r["layup_direction"]["axis"] in ("z", "-z")
    assert r["surfaces"]["tool_area_mm2"] == pytest.approx(60000, rel=1e-3)
    [level] = r["thickness"]["levels"]
    assert level["thickness_mm"] == pytest.approx(3.0, abs=0.05)
    assert level["region_area_mm2"] == pytest.approx(60000, rel=1e-3)
    assert level["region_perimeter_mm"] == pytest.approx(1000, rel=1e-3)
    assert r["outline"]["trim_length_mm"] == pytest.approx(1000, rel=1e-3)
    assert r["outline"]["footprint_mm"] == pytest.approx([300, 200], rel=1e-3)
    assert r["outline"]["openings"] == []
    assert r["curvature"]["max_per_m"] == 0.0
    types = {f["feature_type"] for f in r["feature_graph_v2"]["features"]}
    assert {"ToolSurface", "LaminateZone", "TrimEdge"} <= types
    m = r["feature_graph_v2"]["measurements"]
    assert m["tool_area"]["occurrences"][0]["face_ids"] == r["surfaces"]["tool_face_ids"]
    assert sorted(m["trim_length"]["occurrences"][0]["face_ids"]) == sorted(r["surfaces"]["edge_face_ids"])
    assert m["skin_area"]["value"] == pytest.approx(120000, rel=1e-3)
    assert len(m["layup_height"]["occurrences"][0]["face_ids"]) == 2
    assert m["footprint_length"]["value"] == pytest.approx(300, rel=1e-3)
    assert len(m["footprint_length"]["occurrences"][0]["face_ids"]) == 2


def test_a_ply_drop_off_is_a_second_level_covering_only_the_thick_region():
    r = measure(BRepAlgoAPI_Fuse(box(300, 200, 2), box(100, 100, 1, (100, 50, 2))).Shape(), [300, 200, 3])
    levels = r["thickness"]["levels"]
    assert [round(l["thickness_mm"], 1) for l in levels] == [2.0, 3.0]
    assert r["surfaces"]["tool_area_mm2"] == pytest.approx(60000, rel=1e-3)
    assert levels[1]["region_area_mm2"] == pytest.approx(10000, rel=1e-3)
    assert levels[1]["region_perimeter_mm"] == pytest.approx(400, rel=1e-3)
    assert levels[0]["region_area_mm2"] == pytest.approx(60000, rel=1e-3)
    assert levels[0]["region_perimeter_mm"] == pytest.approx(1000, rel=1e-3)


def test_a_sandwich_core_is_a_level_far_thicker_than_the_skins():
    r = measure(BRepAlgoAPI_Fuse(box(300, 200, 2), box(150, 100, 15, (75, 50, 2))).Shape(), [300, 200, 17])
    levels = r["thickness"]["levels"]
    assert levels[0]["thickness_mm"] == pytest.approx(2.0, abs=0.05)
    assert levels[-1]["thickness_mm"] == pytest.approx(17.0, abs=0.2)
    assert levels[-1]["region_area_mm2"] == pytest.approx(15000, rel=1e-3)
    assert levels[-1]["region_perimeter_mm"] == pytest.approx(500, rel=1e-3)
    assert r["outline"]["height_mm"] == pytest.approx(17.0, abs=1e-3)


def test_a_cutout_is_an_opening_and_a_drilled_hole_is_a_hole():
    plate = BRepAlgoAPI_Cut(box(300, 200, 3), box(50, 40, 10, (50, 50, -2))).Shape()
    plate = BRepAlgoAPI_Cut(plate, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(220, 100, -2), gp_Dir(0, 0, 1)), 3.0, 10).Shape()).Shape()
    r = measure(plate, [300, 200, 3])
    openings = r["outline"]["openings"]
    assert len(openings) == 2
    assert openings[0]["area_mm2"] == pytest.approx(2000, rel=1e-2)
    assert openings[1]["area_mm2"] == pytest.approx(math.pi * 9, rel=0.05)
    assert r["outline"]["outer_area_mm2"] == pytest.approx(60000, rel=1e-3)
    assert r["outline"]["trim_length_mm"] == pytest.approx(1000, rel=1e-3)
    assert len(r["holes"]) == 1 and r["holes"][0]["diameter_mm"] == pytest.approx(6.0, abs=0.05)
    assert set(openings[1]["face_ids"]) == set(r["holes"][0]["face_ids"])
    assert len(openings[0]["face_ids"]) == 4
    [level] = r["thickness"]["levels"]
    assert level["region_perimeter_mm"] == pytest.approx(1000 + 180, rel=1e-3)


def test_a_curved_shell_reports_its_curvature():
    ax = gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 1, 0))
    tube = BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(ax, 200, 400).Shape(), BRepPrimAPI_MakeCylinder(ax, 197, 400).Shape()).Shape()
    half = BRepAlgoAPI_Cut(tube, box(500, 500, 500, (-250, -50, -500))).Shape()
    r = measure(half, [400, 400, 200])
    assert r["curvature"]["max_per_m"] == pytest.approx(1000 / 200, rel=0.02) or r["curvature"]["max_per_m"] == pytest.approx(1000 / 197, rel=0.02)
    assert r["curvature"]["near_max_area_fraction"] == pytest.approx(1.0, abs=0.01)
    [level] = r["thickness"]["levels"]
    assert level["thickness_mm"] == pytest.approx(3.0, abs=0.1)


def test_a_laminate_is_a_shell_with_no_stack():
    r = measure(box(300, 200, 3), [300, 200, 3])
    assert r["form"] == "shell"
    assert r["stack"] is None


def test_a_thick_ring_is_a_flat_stack_along_its_thin_axis_with_the_machined_volume():
    ax = gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 1, 0))
    ring = BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(ax, 15.8, 12.8).Shape(), BRepPrimAPI_MakeCylinder(ax, 5.0, 12.8).Shape()).Shape()
    r = measure(ring, [31.6, 12.8, 31.6])
    assert r["form"] == "flat_stack"
    assert r["layup_direction"]["axis"] == "y"
    assert r["layup_direction"]["source"] == "thin_axis"
    [level] = r["thickness"]["levels"]
    assert level["thickness_mm"] == pytest.approx(12.8, abs=0.01)
    disc = math.pi * 15.8 ** 2
    assert r["surfaces"]["tool_area_mm2"] == pytest.approx(disc, rel=0.01)
    assert level["region_area_mm2"] == pytest.approx(disc, rel=0.01)
    assert r["outline"]["footprint_mm"] == pytest.approx([31.6, 31.6], rel=0.01)
    stack = r["stack"]
    assert stack["height_mm"] == pytest.approx(12.8, abs=0.01)
    assert stack["stock_volume_mm3"] == pytest.approx(disc * 12.8, rel=0.01)
    assert stack["part_volume_mm3"] == pytest.approx(math.pi * (15.8 ** 2 - 5.0 ** 2) * 12.8, rel=1e-3)
    assert stack["removed_volume_mm3"] == pytest.approx(math.pi * 25.0 * 12.8, rel=0.05)
    assert r["feature_graph_v2"]["measurements"]["tool_area"]["value"] == pytest.approx(disc, rel=0.01)
    [bore] = r["outline"]["openings"]
    assert bore["area_mm2"] == pytest.approx(math.pi * 25.0, rel=0.02)
    assert bore["perimeter_mm"] == pytest.approx(math.pi * 10.0, rel=0.02)
    assert bore["face_ids"] and not set(bore["face_ids"]) & set(r["surfaces"]["tool_face_ids"])


def test_a_flared_bore_is_one_opening_at_its_throat_with_the_flare_faces_on_it():
    cone = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(15, 15, -1), gp_Dir(0, 0, 1)), 2.7, 6.3, 12).Shape()
    plate = BRepAlgoAPI_Cut(box(30, 30, 10), cone).Shape()
    r = measure(plate, [30, 30, 10])
    [bore] = r["outline"]["openings"]
    assert bore["area_mm2"] == pytest.approx(math.pi * 3.0 ** 2, rel=0.03)
    assert bore["face_ids"]
    assert not set(bore["face_ids"]) & set(r["surfaces"]["tool_face_ids"]) - set(r["surfaces"]["edge_face_ids"])


def test_a_thick_block_is_a_flat_stack_with_nothing_to_machine():
    r = measure(box(40, 30, 20), [40, 30, 20])
    assert r["form"] == "flat_stack"
    assert r["layup_direction"]["axis"] == "z"
    assert r["thickness"]["levels"][0]["thickness_mm"] == pytest.approx(20.0, abs=0.01)
    assert r["stack"]["removed_volume_mm3"] == pytest.approx(0.0, abs=1.0)


def test_family_hint_composite_runs_the_laminate_measurements():
    from shared.memory_optimizer import AdvancedCADMemoryOptimizer
    from shared.part_family import COMPOSITE

    result = AdvancedCADMemoryOptimizer().analyze_and_optimize(box(300, 200, 3), family_hint="composite")
    mi = result.geometry_features.manufacturing_features["manufacturing_intelligence"]
    assert mi["detected_family"] == COMPOSITE
    assert mi["features"]["extraction_version"] == "composites-4"
    assert mi["features"]["thickness"]["skin_mm"] == pytest.approx(3.0, abs=0.05)
    assert mi["features"]["outline"]["trim_length_mm"] == pytest.approx(1000, rel=1e-3)


def features_of(r, kind):
    return [f for f in r["feature_graph_v2"]["features"] if f["feature_type"] == kind]


def trim_faces(r):
    [trim] = features_of(r, "TrimEdge")
    return set(trim["occurrences"][0]["face_ids"])


def test_a_flared_bore_is_a_through_hole_feature_at_its_throat_and_not_trim_edge():
    cone = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(15, 15, -1), gp_Dir(0, 0, 1)), 2.7, 6.3, 12).Shape()
    r = measure(BRepAlgoAPI_Cut(box(30, 30, 10), cone).Shape(), [30, 30, 10])
    [hole] = r["holes"]
    assert hole["id"] == "hole-1"
    assert hole["diameter_mm"] == pytest.approx(6.0, rel=0.02)
    assert hole["depth_mm"] == pytest.approx(10.0, abs=0.01)
    assert hole["center_uv"] == pytest.approx([15, 15], abs=0.05) or hole["center_uv"] == pytest.approx([-15, 15], abs=0.05) \
        or hole["center_uv"] == pytest.approx([15, -15], abs=0.05) or hole["center_uv"] == pytest.approx([-15, -15], abs=0.05)
    [feature] = features_of(r, "SimpleHole")
    assert feature["id"] == "hole-1" and feature["variant"] == "through"
    faces = set(feature["occurrences"][0]["face_ids"])
    assert faces and not faces & trim_faces(r)
    assert r["cutouts"] == [] and features_of(r, "Cutout") == []


def test_a_rectangular_opening_is_a_cutout_feature_and_a_drilled_hole_stays_one_hole():
    plate = BRepAlgoAPI_Cut(box(300, 200, 3), box(50, 40, 10, (50, 50, -2))).Shape()
    plate = BRepAlgoAPI_Cut(plate, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(220, 100, -2), gp_Dir(0, 0, 1)), 3.0, 10).Shape()).Shape()
    r = measure(plate, [300, 200, 3])
    assert [h["id"] for h in r["holes"]] == ["hole-1"]
    [cutout] = r["cutouts"]
    assert cutout["id"] == "cutout-1"
    assert cutout["area_mm2"] == pytest.approx(2000, rel=1e-2)
    assert cutout["perimeter_mm"] == pytest.approx(180, rel=1e-2)
    assert len(cutout["ring_uv"]) == 5
    [feature] = features_of(r, "Cutout")
    faces = set(feature["occurrences"][0]["face_ids"])
    assert len(faces) == 4 and not faces & trim_faces(r)
    assert len(trim_faces(r)) == 4


def test_the_outline_gives_its_frame_and_rings_for_the_router():
    ax = gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 1, 0))
    ring = BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(ax, 15.8, 12.8).Shape(), BRepPrimAPI_MakeCylinder(ax, 5.0, 12.8).Shape()).Shape()
    r = measure(ring, [31.6, 12.8, 31.6])
    frame = r["outline"]["frame"]
    assert [abs(c) for c in frame["n"]] == pytest.approx([0, 1, 0], abs=1e-6)
    assert frame["hi"] - frame["lo"] == pytest.approx(12.8, abs=0.01)
    [outer] = r["outline"]["rings_uv"]
    assert len(outer) > 8
    assert all(math.hypot(x, y) == pytest.approx(15.8, abs=0.05) for x, y in outer)
    [hole] = r["holes"]
    assert hole["diameter_mm"] == pytest.approx(10.0, rel=0.01)
    assert hole["center_uv"] == pytest.approx([0, 0], abs=0.01)
