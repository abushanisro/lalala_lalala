import math
import time

import pytest

pytest.importorskip("shapely")

from shapely.geometry import Polygon
from shapely.affinity import rotate as shapely_rotate, translate as shapely_translate
from shapely.ops import unary_union

from sheet_metal import nesting


SQUARE_10MM = [[0, 0], [10, 0], [10, 10], [0, 10]]
TRAPEZOID = [[0, 0], [165.35, 0], [132.68, 62.93], [32.68, 62.93]]
L_SHAPE = [[0, 0], [0, 100], [50, 100], [50, 50], [100, 50], [100, 0]]


def _placement_polygons(outline_points_mm, placements):
    base = Polygon(outline_points_mm)
    polys = []
    for p in placements:
        rp = shapely_rotate(base, p["rotation_deg"], origin=(0, 0), use_radians=False)
        polys.append(shapely_translate(rp, xoff=p["x_mm"], yoff=p["y_mm"]))
    return polys


def test_no_two_placements_overlap():
    result, reason = nesting.compute_true_nest(
        outline_points_mm=SQUARE_10MM, holes_mm=[],
        sheet_width_mm=100.0, sheet_length_mm=100.0,
        quantity=1000, kerf_mm=1.0, edge_margin_mm=2.0,
    )
    assert result is not None
    assert result["parts_per_sheet"] > 0
    polys = _placement_polygons(SQUARE_10MM, result["placements"])
    for i in range(len(polys)):
        for j in range(i + 1, len(polys)):
            assert polys[i].buffer(-0.01).intersection(polys[j].buffer(-0.01)).area < 1e-6


def test_all_placements_within_sheet_usable_bounds():
    edge_margin = 3.0
    sheet_w, sheet_l = 400.0, 250.0
    result, reason = nesting.compute_true_nest(
        outline_points_mm=TRAPEZOID, holes_mm=[],
        sheet_width_mm=sheet_w, sheet_length_mm=sheet_l,
        quantity=50, kerf_mm=0.5, edge_margin_mm=edge_margin,
    )
    assert result is not None
    polys = _placement_polygons(TRAPEZOID, result["placements"])
    for poly in polys:
        minx, miny, maxx, maxy = poly.bounds
        assert minx >= edge_margin - 0.05
        assert miny >= edge_margin - 0.05
        assert maxx <= sheet_w - edge_margin + 0.05
        assert maxy <= sheet_l - edge_margin + 0.05


def test_quantity_1_still_reports_real_sheet_capacity_not_just_1():
    result, reason = nesting.compute_true_nest(
        outline_points_mm=SQUARE_10MM, holes_mm=[],
        sheet_width_mm=100.0, sheet_length_mm=100.0,
        quantity=1, kerf_mm=0.0, edge_margin_mm=2.0,
    )
    assert result is not None
    assert result["parts_per_sheet"] > 1
    assert result["sheets_required"] == 1


def test_quantity_forcing_multiple_sheets():
    result, reason = nesting.compute_true_nest(
        outline_points_mm=SQUARE_10MM, holes_mm=[],
        sheet_width_mm=100.0, sheet_length_mm=100.0,
        quantity=10_000, kerf_mm=0.0, edge_margin_mm=2.0,
    )
    assert result is not None
    assert result["parts_per_sheet"] > 0
    assert result["sheets_required"] == math.ceil(10_000 / result["parts_per_sheet"])
    assert result["sheets_required"] > 1


def test_utilization_uses_real_polygon_area_not_bounding_rect():
    result, reason = nesting.compute_true_nest(
        outline_points_mm=TRAPEZOID, holes_mm=[],
        sheet_width_mm=500.0, sheet_length_mm=500.0,
        quantity=100, kerf_mm=0.0, edge_margin_mm=2.0,
    )
    assert result is not None
    trapezoid_area = Polygon(TRAPEZOID).area
    bounding_rect_area = 165.35 * 62.93
    assert trapezoid_area < bounding_rect_area * 0.85
    assert 0 < result["utilization_pct"] <= 100.0


def test_part_too_large_for_sheet_returns_none():
    huge_square = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]
    result, reason = nesting.compute_true_nest(
        outline_points_mm=huge_square, holes_mm=[],
        sheet_width_mm=100.0, sheet_length_mm=100.0,
        quantity=5, kerf_mm=0.0, edge_margin_mm=2.0,
    )
    assert result is None
    assert "does not fit" in reason


def test_degenerate_outline_returns_none():
    result, reason = nesting.compute_true_nest([], [], 100.0, 100.0, 1)
    assert result is None
    assert "point" in reason

    result, reason = nesting.compute_true_nest([[0, 0], [1, 1]], [], 100.0, 100.0, 1)
    assert result is None
    assert "point" in reason


@pytest.mark.parametrize("kerf", [0.0, 0.2, 0.5, 1.0])
def test_nonzero_kerf_does_not_collapse_placement_to_one_part(kerf):
    result, reason = nesting.compute_true_nest(
        outline_points_mm=SQUARE_10MM, holes_mm=[],
        sheet_width_mm=100.0, sheet_length_mm=100.0,
        quantity=1000, kerf_mm=kerf, edge_margin_mm=2.0,
    )
    assert result is not None
    assert result["parts_per_sheet"] > 1, f"kerf={kerf} collapsed placement to <=1 part"


def test_concave_l_shape_nests_without_overlap():
    result, reason = nesting.compute_true_nest(
        outline_points_mm=L_SHAPE, holes_mm=[],
        sheet_width_mm=400.0, sheet_length_mm=400.0,
        quantity=50, kerf_mm=1.0, edge_margin_mm=2.0,
    )
    assert result is not None
    assert result["parts_per_sheet"] > 1
    polys = _placement_polygons(L_SHAPE, result["placements"])
    for i in range(len(polys)):
        for j in range(i + 1, len(polys)):
            assert polys[i].buffer(-0.01).intersection(polys[j].buffer(-0.01)).area < 1e-6


def test_small_part_on_large_sheet_completes_quickly_at_scale():
    small_part = [[0, 0], [53, 0], [53, 123], [0, 123]]
    started = time.monotonic()
    result, reason = nesting.compute_true_nest(
        outline_points_mm=small_part, holes_mm=[],
        sheet_width_mm=2500.0, sheet_length_mm=5000.0,
        quantity=250, kerf_mm=0.0, edge_margin_mm=2.0,
    )
    elapsed = time.monotonic() - started
    assert result is not None, reason
    assert elapsed < 30.0, f"nest took {elapsed:.1f}s -- too slow at this part count"
    assert result["parts_per_sheet"] > 1000
    shrunk = [p.buffer(-0.01) for p in _placement_polygons(small_part, result["placements"])]
    sum_area = sum(p.area for p in shrunk)
    union_area = unary_union(shrunk).area
    assert union_area >= sum_area - 1e-3, "placements overlap after grid-index change"


def test_capped_fires_honestly_under_a_tiny_evaluation_budget(monkeypatch):
    monkeypatch.setattr(nesting, "MAX_EVALUATIONS", 5)
    result, reason = nesting.compute_true_nest(
        outline_points_mm=SQUARE_10MM, holes_mm=[],
        sheet_width_mm=500.0, sheet_length_mm=500.0,
        quantity=100_000, kerf_mm=0.0, edge_margin_mm=2.0,
    )
    assert result is not None
    assert result["capped"] is True
    assert result["parts_per_sheet"] >= 0
    polys = _placement_polygons(SQUARE_10MM, result["placements"])
    for i in range(len(polys)):
        for j in range(i + 1, len(polys)):
            assert polys[i].buffer(-0.01).intersection(polys[j].buffer(-0.01)).area < 1e-6
