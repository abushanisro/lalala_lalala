from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse, BRepAlgoAPI_Cut
from OCC.Core.gp import gp_Pnt, gp_Dir, gp_Ax2

from machining.machining_feature_recognizer import MachiningFeatureRecognizer
from machining.face_classification import classify_and_group_milled_faces


def _recognize(shape):
    return MachiningFeatureRecognizer().recognize(shape, "milled")


def _by_type(tree, ftype, variant=None):
    return [f for f in tree.features if f.type == ftype and (variant is None or f.variant == variant)]


def test_plain_box_yields_six_distinct_planar_face_regions_not_one_blob():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    tree = _recognize(box)
    regions = _by_type(tree, "PlanarFace")

    assert len(regions) == 6, f"a plain box has 6 real distinct planes -- got {len(regions)}"
    areas = sorted(round(f.params["area_mm2"], 1) for f in regions)
    assert areas == [1000.0, 1000.0, 1200.0, 1200.0, 3000.0, 3000.0]
    for f in regions:
        assert len(f.face_ids) == 1
        assert "bbox" in f.params


def test_adjacent_but_non_coplanar_faces_stay_separate_even_though_they_touch():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    tree = _recognize(box)
    regions = _by_type(tree, "PlanarFace")
    face_id_sets = [set(f.face_ids) for f in regions]
    assert all(len(s) == 1 for s in face_id_sets), (
        "every region here must be a single real face -- any region with >1 "
        "face proves two non-coplanar adjacent faces were wrongly merged"
    )


def test_pocket_opening_leaves_one_correctly_holed_planar_region():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    tool = BRepPrimAPI_MakeBox(gp_Pnt(20.0, 17.5, 12.0), 20.0, 15.0, 8.0).Shape()
    part = BRepAlgoAPI_Cut(box, tool).Shape()
    tree = _recognize(part)

    regions = _by_type(tree, "PlanarFace")
    top_region = [f for f in regions if abs(f.params["centroid"][2] - 20.0) < 0.01]
    assert len(top_region) == 1
    assert top_region[0].params["area_mm2"] == 3000.0 - (20.0 * 15.0)

    assert len(regions) == 6 + 4
    pocket_floor_ids = set(_by_type(tree, "PocketV2")[0].face_ids)
    for f in regions:
        assert not (set(f.face_ids) & pocket_floor_ids)


def test_real_cylindrical_boss_is_classified_curved_wall_with_real_area():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    ax = gp_Ax2(gp_Pnt(30.0, 25.0, 20.0), gp_Dir(0, 0, 1))
    boss = BRepPrimAPI_MakeCylinder(ax, 10.0, 15.0).Shape()
    part = BRepAlgoAPI_Fuse(box, boss).Shape()
    tree = _recognize(part)

    walls = _by_type(tree, "CurvedWall")
    assert len(walls) == 1
    w = walls[0]
    import math
    expected_lateral_area = 2 * math.pi * 10.0 * 15.0
    assert abs(w.params["area_mm2"] - expected_lateral_area) < 0.5
    assert len(w.face_ids) == 1

    caps = [f for f in _by_type(tree, "PlanarFace") if abs(f.params["area_mm2"] - math.pi * 10.0 ** 2) < 0.5]
    assert len(caps) == 1


def test_a_hole_wall_is_never_double_counted_as_a_curved_wall_region():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    ax = gp_Ax2(gp_Pnt(30.0, 25.0, 20.0), gp_Dir(0, 0, -1))
    drill = BRepPrimAPI_MakeCylinder(ax, 5.0, 20.0).Shape()
    part = BRepAlgoAPI_Cut(box, drill).Shape()
    tree = _recognize(part)

    hole_face_ids = set()
    for f in tree.features:
        if f.type == "SimpleHole" and f.variant in ("through", "blind", "threaded"):
            hole_face_ids.update(f.face_ids)
    assert hole_face_ids, "fixture must actually produce a real detected hole"

    for f in _by_type(tree, "CurvedWall"):
        assert not (set(f.face_ids) & hole_face_ids)


def test_no_false_positive_regions_when_every_face_is_already_claimed():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    regions = classify_and_group_milled_faces(box, claimed_face_ids={0, 1, 2, 3, 4, 5})
    assert regions == []


def test_a_sphere_and_a_swept_face_are_curved_surfaces_not_faces_in_no_feature():
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeSphere
    from OCC.Core.GeomAbs import GeomAbs_OffsetSurface, GeomAbs_Sphere, GeomAbs_SurfaceOfExtrusion, GeomAbs_SurfaceOfRevolution
    import pytest
    from OCC.Core.gp import gp_Pnt
    from machining.face_classification import _classify_surface_type, classify_and_group_milled_faces
    for surface in (GeomAbs_Sphere, GeomAbs_SurfaceOfRevolution, GeomAbs_SurfaceOfExtrusion, GeomAbs_OffsetSurface):
        assert _classify_surface_type(surface) == "CurvedSurface"
    domed = BRepAlgoAPI_Fuse(BRepPrimAPI_MakeBox(60.0, 60.0, 20.0).Shape(), BRepPrimAPI_MakeSphere(gp_Pnt(30.0, 30.0, 20.0), 12.0).Shape()).Shape()
    regions = classify_and_group_milled_faces(domed, set())
    curved = [r for r in regions if r["feature_type"] == "CurvedSurface"]
    assert len(curved) == 1 and curved[0]["area_mm2"] == pytest.approx(2 * 3.141592653589793 * 12.0 ** 2, rel=1e-3)
