"""near_net.compare: a finished part against the blank it is machined from, on OCC-built pairs with hand-computed values."""
import math

import pytest

pytest.importorskip("OCC")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402

from near_net.compare import allowed_outside_fraction, compare_models  # noqa: E402


def box(x, y, z, at=(0.0, 0.0, 0.0)):
    return BRepPrimAPI_MakeBox(gp_Pnt(*at), x, y, z).Shape()


def cut(a, b):
    return BRepAlgoAPI_Cut(a, b).Shape()


def fuse(a, b):
    return BRepAlgoAPI_Fuse(a, b).Shape()


def cylinder(at, axis, r, h):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*at), gp_Dir(*axis)), r, h).Shape()


def faces_of(result, state):
    return [f for f in result["faces"] if f["state"] == state]


def test_a_forging_with_another_allowance_on_each_surface_is_read_surface_by_surface():
    # A 100 x 80 x 40 part. Its forging has 6 mm of stock on the +x side and 2 mm on top; the other four faces are forged to size.
    part = box(100, 80, 40)
    forging = box(106, 80, 42)
    r = compare_models(part, forging)
    assert r["aligned"] is True
    assert len(faces_of(r, "as_supplied")) == 4
    stock = sorted(faces_of(r, "allowance"), key=lambda f: f["allowance_mm"]["mean"])
    assert [f["allowance_mm"] for f in stock] == [
        {"min": pytest.approx(2.0, abs=1e-3), "mean": pytest.approx(2.0, abs=1e-3), "max": pytest.approx(2.0, abs=1e-3)},
        {"min": pytest.approx(6.0, abs=1e-3), "mean": pytest.approx(6.0, abs=1e-3), "max": pytest.approx(6.0, abs=1e-3)},
    ]
    assert [f["area_mm2"] for f in stock] == [pytest.approx(100 * 80), pytest.approx(80 * 40)]
    assert faces_of(r, "cut_from_solid") == []
    # What is machined off, exactly, and how much of it is the stock lying on the two faces (the rest is the edge where they meet).
    assert r["removed_volume_mm3"] == pytest.approx(106 * 80 * 42 - 100 * 80 * 40, rel=1e-9)
    assert r["allowance_volume_mm3"] == pytest.approx(100 * 80 * 2 + 80 * 40 * 6, rel=1e-4)
    assert r["other_removed_volume_mm3"] == pytest.approx(6 * 80 * 2, rel=1e-3)
    assert r["allowance_mm"] == {"min": pytest.approx(2.0, abs=1e-3), "mean": pytest.approx((8000 * 2 + 3200 * 6) / 11200, abs=1e-3), "max": pytest.approx(6.0, abs=1e-3)}
    assert r["machined_area_mm2"] == pytest.approx(8000 + 3200) and r["as_supplied_area_mm2"] == pytest.approx(2 * 4000 + 3200 + 8000)


def test_a_part_machined_all_over_has_no_face_as_supplied():
    # A 110 x 90 x 50 blank with 5 mm of stock on every face of a 100 x 80 x 40 part.
    r = compare_models(box(100, 80, 40, (5, 5, 5)), box(110, 90, 50))
    assert r["aligned"] is True
    assert r["as_supplied_face_ids"] == [] and len(r["machined_face_ids"]) == 6
    assert all(f["allowance_mm"]["mean"] == pytest.approx(5.0, abs=1e-3) for f in r["faces"])
    assert r["removed_volume_mm3"] == pytest.approx(110 * 90 * 50 - 100 * 80 * 40, rel=1e-9)


def test_a_forged_stepped_shaft_has_its_own_allowance_on_each_diameter_and_on_the_ends():
    # A shaft: 60 mm diameter for 80 mm, then 40 mm diameter for 120 mm. Its forging has 2 mm on the large diameter, 3 mm on the small
    # one and 4 mm on each end; the shoulder between the diameters is forged in place.
    shaft = fuse(cylinder((0, 0, 0), (0, 0, 1), 30, 80), cylinder((0, 0, 80), (0, 0, 1), 20, 120))
    forging = fuse(cylinder((0, 0, -4), (0, 0, 1), 32, 84), cylinder((0, 0, 80), (0, 0, 1), 23, 124))
    r = compare_models(shaft, forging)
    assert r["aligned"] is True
    diameters = [f for f in faces_of(r, "allowance") if f["surface"] == "cylinder"]
    assert sorted(round(f["allowance_mm"]["mean"], 2) for f in diameters) == [2.0, 3.0], "2 mm on the large diameter, 3 mm on the small one"
    assert all(f["allowance_mm"]["max"] - f["allowance_mm"]["min"] < 0.01 for f in diameters), "the same all round each diameter"
    ends = [f for f in faces_of(r, "allowance") if f["surface"] == "plane"]
    assert sorted(round(f["allowance_mm"]["mean"], 1) for f in ends) == [4.0, 4.0]
    # The shoulder (the ring between the diameters) is where the forging already is: it is left as forged.
    assert [f["surface"] for f in faces_of(r, "as_supplied")] == ["plane"]
    assert faces_of(r, "cut_from_solid") == []
    assert r["allowance_mm"]["min"] == pytest.approx(2.0, abs=0.05) and r["allowance_mm"]["max"] == pytest.approx(4.0, abs=0.05)
    assert r["removed_volume_mm3"] == pytest.approx(math.pi * (32**2 * 84 + 23**2 * 124) - math.pi * (30**2 * 80 + 20**2 * 120), rel=1e-4)


def test_a_hole_the_forging_does_not_have_is_cut_from_solid_not_an_allowance():
    # The forging is the outside of the part exactly; a 10 mm hole is drilled through it.
    forging = box(100, 80, 40)
    part = cut(forging, cylinder((50, 40, -5), (0, 0, 1), 5, 50))
    r = compare_models(part, forging)
    assert r["aligned"] is True
    assert len(faces_of(r, "as_supplied")) == 6, "the six outer faces are as forged (two of them with the hole's opening in them)"
    (wall,) = faces_of(r, "cut_from_solid")
    assert wall["surface"] == "cylinder" and wall["allowance_mm"] is None
    assert wall["stock_mm"] == pytest.approx(10.0, abs=0.05), "across the hole to its far wall: the width of the cut"
    assert faces_of(r, "allowance") == []
    assert r["removed_volume_mm3"] == pytest.approx(math.pi * 25 * 40, rel=1e-6)
    assert r["allowance_volume_mm3"] == 0 and r["other_removed_volume_mm3"] == pytest.approx(math.pi * 25 * 40, rel=1e-6)
    assert r["allowance_mm"] is None


def test_a_hole_forged_undersize_carries_its_allowance_on_the_wall():
    # The forging has the hole at 8 mm; it is bored to 10 mm: 1 mm of stock on the wall all round.
    outside = box(100, 80, 40)
    forging = cut(outside, cylinder((50, 40, -5), (0, 0, 1), 4, 50))
    part = cut(outside, cylinder((50, 40, -5), (0, 0, 1), 5, 50))
    r = compare_models(part, forging)
    assert r["aligned"] is True
    (wall,) = faces_of(r, "allowance")
    assert wall["surface"] == "cylinder"
    assert wall["allowance_mm"]["mean"] == pytest.approx(1.0, abs=0.05)
    assert faces_of(r, "cut_from_solid") == []
    assert r["removed_volume_mm3"] == pytest.approx(math.pi * (25 - 16) * 40, rel=1e-6)


def test_a_pocket_and_a_hole_machined_into_the_blank_leave_its_outside_as_supplied():
    # A 100 x 80 x 40 blank; machined: a 40 x 30 x 10 pocket in the top and a 10 mm through hole.
    blank = box(100, 80, 40)
    part = cut(cut(blank, box(40, 30, 20, (20, 20, 30))), cylinder((80, 60, -5), (0, 0, 1), 5, 60))
    r = compare_models(part, blank)
    assert r["aligned"] is True
    assert r["removed_volume_mm3"] == pytest.approx(40 * 30 * 10 + math.pi * 25 * 40, rel=1e-6)
    assert len(r["as_supplied_face_ids"]) == 6 and len(r["machined_face_ids"]) == 6
    # The pocket's four walls and the hole look across the cut at the part; the pocket's floor has 10 mm of the blank above it.
    assert len(faces_of(r, "cut_from_solid")) == 5
    (floor,) = faces_of(r, "allowance")
    assert floor["allowance_mm"]["mean"] == pytest.approx(10.0, abs=1e-3)


def test_models_that_are_not_in_one_frame_are_reported_and_nothing_is_measured():
    r = compare_models(box(100, 80, 40, (500, 0, 0)), box(110, 90, 50))
    assert r["aligned"] is False
    assert "outside the blank" in r["misalignment"]
    assert "faces" not in r and "removed_volume_mm3" not in r


def test_a_part_slightly_outside_its_blank_is_accepted_only_as_far_as_the_sensitivity_allows():
    part, blank = box(100, 80, 40), box(100, 80, 39.5)  # 1.25 % of the part lies above the blank
    assert compare_models(part, blank, sensitivity=0)["aligned"] is True
    assert compare_models(part, blank, sensitivity=100)["aligned"] is False
    assert allowed_outside_fraction(0) == pytest.approx(0.10) and allowed_outside_fraction(100) == 0 and allowed_outside_fraction(82) == pytest.approx(0.018)


def test_every_face_carries_its_id_area_and_kind_of_surface():
    r = compare_models(box(100, 80, 40, (5, 5, 5)), box(110, 90, 50))
    assert [f["face_id"] for f in r["faces"]] == list(range(6))
    assert sum(f["area_mm2"] for f in r["faces"]) == pytest.approx(2 * (8000 + 4000 + 3200))
    assert {f["surface"] for f in r["faces"]} == {"plane"}


def test_the_boxes_are_the_solids_own_extents_so_the_stock_past_each_end_of_a_shaft_reads_off_them():
    # A 40 mm shaft, 120 long, along x. Its forging is 46 mm across and runs 2 mm past one end and 3.5 mm past the other.
    shaft = cylinder((0, 0, 0), (1, 0, 0), 20, 120)
    forging = cylinder((-2, 0, 0), (1, 0, 0), 23, 125.5)
    r = compare_models(shaft, forging)
    assert r["aligned"] is True and r["comparison_version"] == "near-net-2"
    # A round part's box is its diameter, not a looser box round it.
    assert r["target_bbox"] == pytest.approx([0, -20, -20, 120, 20, 20], abs=1e-3)
    assert r["source_bbox"] == pytest.approx([-2, -23, -23, 123.5, 23, 23], abs=1e-3)
    assert r["target_bbox"][0] - r["source_bbox"][0] == pytest.approx(2.0, abs=1e-3)
    assert r["source_bbox"][3] - r["target_bbox"][3] == pytest.approx(3.5, abs=1e-3)
    # The turned diameter carries 3 mm on the radius all round.
    round_face = [f for f in r["faces"] if f["surface"] == "cylinder"]
    assert len(round_face) == 1 and round_face[0]["allowance_mm"]["max"] == pytest.approx(3.0, abs=0.02)

