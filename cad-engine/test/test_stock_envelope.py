import hashlib
import math
from pathlib import Path

import pytest

pytest.importorskip("OCC")

from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # noqa: E402
from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane  # noqa: E402
from OCC.Core.TopAbs import TopAbs_FACE  # noqa: E402
from OCC.Core.TopExp import TopExp_Explorer  # noqa: E402

from machining.stock_envelope import PLATE_VERSION, VERSION, measure_stock  # noqa: E402
from shared.planar_outline import enclosing_circle, enclosing_circle_diameter, regular_hexagon  # noqa: E402

import machined_parts as P  # noqa: E402

MM = 1e-3


def _surfaces(shape):
    out = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        s = BRepAdaptor_Surface(exp.Current())
        if s.GetType() == GeomAbs_Plane:
            pl = s.Plane()
            p, d = pl.Location(), pl.Axis().Direction()
            out.append(("plane", (p.X(), p.Y(), p.Z()), (d.X(), d.Y(), d.Z())))
        elif s.GetType() == GeomAbs_Cylinder:
            c = s.Cylinder()
            d = c.Axis().Direction()
            out.append(("cylinder", c.Radius(), (d.X(), d.Y(), d.Z())))
        else:
            out.append(("other", None, None))
        exp.Next()
    return out


def planes_at(shape, axis, value):
    return sorted(i for i, (kind, p, d) in enumerate(_surfaces(shape))
                  if kind == "plane" and abs(abs(d[axis]) - 1.0) < 1e-9 and abs(p[axis] - value) < 1e-6)


def cylinders_of(shape, diameter):
    return sorted(i for i, (kind, r, _) in enumerate(_surfaces(shape)) if kind == "cylinder" and abs(2.0 * r - diameter) < 1e-6)


def sides(stock):
    out = {"w+": {}, "w-": {}, "h+": {}, "h-": {}}
    for f in stock["stock_surface"]["rect"]:
        assert f["kind"] == "PlanarFace"
        out[f["side"]][f["face_id"]] = f["area_mm2"]
    return out


def test_a_stepped_shaft_is_cut_from_round_bar_along_its_turning_axis():
    shaft = P.stepped_shaft_with_cross_holes_and_keyway()
    stock = measure_stock(shaft)
    assert stock["version"] == VERSION == "stk_v3"
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["axis_source"] == "turned"
    assert stock["length_mm"] == pytest.approx(P.SHAFT_LENGTH, abs=MM)
    assert stock["round"] == {"od_mm": pytest.approx(20.0, abs=MM)}
    assert stock["rect"]["width_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["rect"]["height_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["hex"] is None
    assert stock["bore"] == {"diameter_mm": pytest.approx(P.SHAFT_BORE, abs=MM)}
    assert stock["end_faces"] == {"min": planes_at(shaft, 0, 0.0), "max": planes_at(shaft, 0, P.SHAFT_LENGTH)}
    assert len(stock["end_faces"]["min"]) == 1 and len(stock["end_faces"]["max"]) == 1
    (collar,) = cylinders_of(shaft, 20.0)
    assert stock["stock_surface"]["round"] == [{"face_id": collar, "kind": "CurvedWall", "area_mm2": pytest.approx(math.pi * 20.0 * 10.0, abs=0.01)}]
    assert stock["stock_surface"]["rect"] == []
    assert stock["stock_surface"]["hex"] == []


def test_a_block_is_cut_from_rectangular_bar_along_its_longest_side():
    block = P.block_with_pocket()
    stock = measure_stock(block)
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["axis_source"] == "box"
    assert stock["length_mm"] == pytest.approx(80.0, abs=MM)
    assert stock["rect"] == {"width_mm": pytest.approx(50.0, abs=MM), "height_mm": pytest.approx(30.0, abs=MM), "angle_deg": 0.0}
    assert stock["round"]["od_mm"] == pytest.approx(math.hypot(50.0, 30.0), abs=MM)
    assert stock["hex"] is None and stock["bore"] is None
    assert stock["end_faces"] == {"min": planes_at(block, 0, 0.0), "max": planes_at(block, 0, 80.0)}
    got = sides(stock)
    assert got["w+"] == {planes_at(block, 1, 50.0)[0]: pytest.approx(2400.0, abs=0.01)}
    assert got["w-"] == {planes_at(block, 1, 0.0)[0]: pytest.approx(2400.0, abs=0.01)}
    assert got["h+"] == {planes_at(block, 2, 30.0)[0]: pytest.approx(80.0 * 50.0 - 40.0 * 20.0, abs=0.01)}
    assert got["h-"] == {planes_at(block, 2, 0.0)[0]: pytest.approx(4000.0, abs=0.01)}
    assert planes_at(block, 2, 20.0)[0] not in {f["face_id"] for f in stock["stock_surface"]["rect"]}
    assert stock["stock_surface"]["round"] == []


def test_a_block_modelled_off_the_model_axes_is_measured_in_its_own_box():
    block = P.rotated(P.block_with_pocket(), (0, 0, 1), 30.0)
    stock = measure_stock(block)
    assert stock["axis"] == pytest.approx([math.cos(math.radians(30)), math.sin(math.radians(30)), 0.0], abs=1e-6)
    assert stock["axis_source"] == "box"
    assert stock["length_mm"] == pytest.approx(80.0, abs=MM)
    assert stock["rect"]["width_mm"] == pytest.approx(50.0, abs=MM)
    assert stock["rect"]["height_mm"] == pytest.approx(30.0, abs=MM)
    got = sides(stock)
    assert sorted(round(a, 1) for side in ("w+", "w-") for a in got[side].values()) == [2400.0, 2400.0]
    assert sorted(round(a, 1) for side in ("h+", "h-") for a in got[side].values()) == [3200.0, 4000.0]
    assert len(stock["end_faces"]["min"]) == 1 and len(stock["end_faces"]["max"]) == 1


def test_a_hexagon_part_gives_its_across_flats_and_the_flats_on_the_hex_stock():
    bar = P.hex_bar_with_bore(across_flats=20.0, length=50.0, bore=8.0)
    stock = measure_stock(bar)
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["axis_source"] == "box"
    assert stock["length_mm"] == pytest.approx(50.0, abs=MM)
    assert stock["hex"] == {"across_flats_mm": pytest.approx(20.0, abs=MM)}
    across_corners = 2.0 * 20.0 / math.sqrt(3.0)
    assert stock["round"]["od_mm"] == pytest.approx(across_corners, abs=MM)
    assert stock["rect"]["width_mm"] == pytest.approx(across_corners, abs=MM)
    assert stock["rect"]["height_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["bore"] == {"diameter_mm": pytest.approx(8.0, abs=MM)}
    flats = stock["stock_surface"]["hex"]
    assert len(flats) == 6
    assert all(f["kind"] == "PlanarFace" and f["area_mm2"] == pytest.approx(20.0 / math.sqrt(3.0) * 50.0, abs=0.01) for f in flats)
    got = sides(stock)
    assert len(got["h+"]) == 1 and len(got["h-"]) == 1 and got["h+"].keys() != got["h-"].keys()
    assert set(got["h+"]) | set(got["h-"]) <= {f["face_id"] for f in flats}
    assert got["w+"] == {} and got["w-"] == {}
    assert stock["stock_surface"]["round"] == []


def test_a_bushing_gives_its_through_bore():
    bushing = P.bushing(od=30.0, bore=18.0, length=25.0)
    stock = measure_stock(bushing)
    assert stock["axis"] == [0.0, 0.0, 1.0]
    assert stock["axis_source"] == "turned"
    assert stock["length_mm"] == pytest.approx(25.0, abs=MM)
    assert stock["round"]["od_mm"] == pytest.approx(30.0, abs=MM)
    assert stock["bore"] == {"diameter_mm": pytest.approx(18.0, abs=MM)}
    (outside,) = cylinders_of(bushing, 30.0)
    assert stock["stock_surface"]["round"] == [{"face_id": outside, "kind": "CurvedWall", "area_mm2": pytest.approx(math.pi * 30.0 * 25.0, abs=0.01)}]
    assert stock["end_faces"] == {"min": planes_at(bushing, 2, 0.0), "max": planes_at(bushing, 2, 25.0)}


def test_the_bore_is_the_round_that_passes_the_whole_part():
    assert measure_stock(P.stepped_bushing())["bore"] == {"diameter_mm": pytest.approx(12.0, abs=MM)}
    d_bore = measure_stock(P.shaft_with_d_bore())
    assert d_bore["bore"] == {"diameter_mm": pytest.approx(6.0, abs=MM)}
    assert d_bore["round"]["od_mm"] == pytest.approx(20.0, abs=MM)
    blind = P.cut(P.cylinder((0, 0, 0), (0, 0, 1), 30.0, 25.0), P.cylinder((0, 0, 10), (0, 0, 1), 18.0, 20.0))
    assert measure_stock(blind)["bore"] is None


def test_a_block_holding_a_ring_bore_is_measured_along_the_bore_where_a_tube_is_no_more_stock():
    ring = P.cut(P.box((0, 0, 0), (60.0, 60.0, 30.0)), P.cylinder((30, 30, -1), (0, 0, 1), 52.0, 32.0))
    stock = measure_stock(ring)
    assert stock["version"] == VERSION
    assert stock["axis"] == [0.0, 0.0, 1.0]
    assert stock["length_mm"] == pytest.approx(30.0, abs=MM)
    assert stock["rect"]["width_mm"] == pytest.approx(60.0, abs=MM) and stock["rect"]["height_mm"] == pytest.approx(60.0, abs=MM)
    assert stock["bore"] == {"diameter_mm": pytest.approx(52.0, abs=MM)}
    assert measure_stock(P.box((0, 0, 0), (60.0, 60.0, 30.0)))["axis"] == [1.0, 0.0, 0.0]


def test_a_hole_through_the_middle_of_a_plate_or_a_block_is_no_tubes_bore():
    plate = P.cut(P.box((0, 0, 0), (400.0, 300.0, 20.0)), P.cylinder((200, 150, -1), (0, 0, 1), 4.0, 22.0))
    stock = measure_stock(plate)
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["length_mm"] == pytest.approx(400.0, abs=MM)
    assert stock["rect"]["width_mm"] == pytest.approx(300.0, abs=MM) and stock["rect"]["height_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["bore"] is None
    assert stock["plate"]["normal"] == [0.0, 0.0, 1.0] and stock["plate"]["thickness_mm"] == pytest.approx(20.0, abs=MM)
    block = measure_stock(P.cut(P.box((0, 0, 0), (60.0, 60.0, 30.0)), P.cylinder((30, 30, -1), (0, 0, 1), 40.0, 32.0)))
    assert block["axis"] == [1.0, 0.0, 0.0] and block["bore"] is None


def test_a_plate_is_a_wide_thin_rectangle_along_its_length():
    plate = P.plate_with_holes()
    stock = measure_stock(plate)
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["axis_source"] == "box"
    assert stock["length_mm"] == pytest.approx(200.0, abs=MM)
    assert stock["rect"] == {"width_mm": pytest.approx(120.0, abs=MM), "height_mm": pytest.approx(6.0, abs=MM), "angle_deg": 0.0}
    assert stock["round"]["od_mm"] == pytest.approx(math.hypot(120.0, 6.0), abs=MM)
    assert stock["hex"] is None and stock["bore"] is None
    got = sides(stock)
    face_area = 200.0 * 120.0 - 4.0 * math.pi * 16.0
    assert got["h+"] == {planes_at(plate, 2, 6.0)[0]: pytest.approx(face_area, abs=0.01)}
    assert got["h-"] == {planes_at(plate, 2, 0.0)[0]: pytest.approx(face_area, abs=0.01)}
    assert got["w+"] == {planes_at(plate, 1, 120.0)[0]: pytest.approx(1200.0, abs=0.01)}
    assert got["w-"] == {planes_at(plate, 1, 0.0)[0]: pytest.approx(1200.0, abs=0.01)}
    assert stock["end_faces"] == {"min": planes_at(plate, 0, 0.0), "max": planes_at(plate, 0, 200.0)}


def test_a_part_with_nothing_on_its_envelope_lists_no_face():
    spindle = P.spindle()
    stock = measure_stock(spindle)
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["axis_source"] == "box"
    assert stock["length_mm"] == pytest.approx(60.0, abs=MM)
    assert stock["round"]["od_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["rect"]["width_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["rect"]["height_mm"] == pytest.approx(20.0, abs=MM)
    assert stock["hex"] is None and stock["bore"] is None
    assert stock["end_faces"] == {"min": [], "max": []}
    assert stock["stock_surface"] == {"round": [], "rect": [], "hex": []}


def test_a_turned_boss_on_a_plate_does_not_make_it_round_bar():
    part = P.plate_with_hub()
    stock = measure_stock(part)
    assert stock["axis_source"] == "box"
    assert stock["axis"] == [1.0, 0.0, 0.0]
    assert stock["length_mm"] == pytest.approx(60.0, abs=MM)
    assert stock["rect"]["width_mm"] == pytest.approx(60.0, abs=MM)
    assert stock["rect"]["height_mm"] == pytest.approx(20.0, abs=MM)


def test_a_blend_standing_a_few_microns_proud_leaves_the_round_at_the_turned_diameter():
    shaft = P.fuse(P.cylinder((0, 0, 0), (1, 0, 0), 14.0, 20.0), P.box((8, -0.05, 6.9), (4, 0.1, 0.104)))
    stock = measure_stock(shaft)
    assert stock["axis_source"] == "turned"
    assert stock["round"]["od_mm"] == 14.0
    assert [f["face_id"] for f in stock["stock_surface"]["round"]] == cylinders_of(shaft, 14.0)
    keyed = P.fuse(P.fuse(P.cylinder((0, 0, 0), (1, 0, 0), 14.0, 20.0), P.box((8, -2, 5), (4, 4, 4))), P.box((8, -2, -9), (4, 4, 4)))
    stock = measure_stock(keyed)
    assert stock["round"]["od_mm"] == pytest.approx(2.0 * math.hypot(9.0, 2.0), abs=MM)
    assert stock["stock_surface"]["round"] == []


def outline(shape):
    plate = measure_stock(shape)["plate"]
    assert plate["version"] == PLATE_VERSION == "plt_v1"
    return plate, plate["outline"]


def test_a_rectangular_plate_is_seen_along_its_thickness():
    plate, seen = outline(P.box((0, 0, 0), (200, 120, 6)))
    assert plate["normal"] == [0.0, 0.0, 1.0]
    assert plate["thickness_mm"] == pytest.approx(6.0, abs=MM)
    assert seen["perimeter_mm"] == pytest.approx(2.0 * (200.0 + 120.0), abs=MM)
    assert seen["area_mm2"] == pytest.approx(200.0 * 120.0, abs=0.01)
    assert seen["rect"] == {"length_mm": pytest.approx(200.0, abs=MM), "width_mm": pytest.approx(120.0, abs=MM), "angle_deg": 0.0}
    assert seen["openings"] == {"count": 0, "perimeter_mm": 0.0, "area_mm2": 0.0}


def test_a_disc_is_seen_along_its_axis_and_its_rim_is_read_along_the_chords_of_the_mesh():
    stock = measure_stock(P.disc(100.0, 10.0))
    plate, seen = stock["plate"], stock["plate"]["outline"]
    assert stock["axis_source"] == "turned"
    assert plate["normal"] == stock["axis"] == [0.0, 0.0, 1.0]
    assert plate["thickness_mm"] == pytest.approx(10.0, abs=MM)
    circle, inside = math.pi * 100.0, math.pi * 50.0 ** 2
    assert circle * (1.0 - 0.0005) <= seen["perimeter_mm"] <= circle
    assert inside * (1.0 - 0.0015) <= seen["area_mm2"] <= inside
    assert seen["rect"]["length_mm"] == pytest.approx(100.0, abs=MM) and seen["rect"]["width_mm"] == pytest.approx(100.0, abs=MM)
    assert seen["openings"]["count"] == 0


def test_an_l_shaped_plate_gives_its_own_perimeter_not_its_hulls():
    plate, seen = outline(P.l_plate())
    assert plate["normal"] == [0.0, 0.0, 1.0] and plate["thickness_mm"] == pytest.approx(8.0, abs=MM)
    assert seen["perimeter_mm"] == pytest.approx(320.0, abs=MM)
    assert seen["area_mm2"] == pytest.approx(3900.0, abs=0.01)
    assert seen["rect"] == {"length_mm": pytest.approx(100.0, abs=MM), "width_mm": pytest.approx(60.0, abs=MM), "angle_deg": 0.0}
    assert seen["openings"]["count"] == 0


def test_a_window_and_through_holes_are_openings_and_leave_the_outer_boundary_alone():
    plate, seen = outline(P.plate_with_window_and_holes())
    assert plate["normal"] == [0.0, 0.0, 1.0]
    assert seen["perimeter_mm"] == pytest.approx(640.0, abs=MM)
    assert seen["area_mm2"] == pytest.approx(24000.0, abs=0.01)
    openings = seen["openings"]
    assert openings["count"] == 5
    round_length, round_area = 4.0 * math.pi * 8.0, 4.0 * math.pi * 16.0
    assert 240.0 + round_length * (1.0 - 0.0025) <= openings["perimeter_mm"] <= 240.0 + round_length
    assert 3200.0 + round_area * (1.0 - 0.01) <= openings["area_mm2"] <= 3200.0 + round_area


def test_a_counterbored_hole_is_one_opening_the_bore_that_goes_through():
    _, seen = outline(P.plate_with_counterbored_hole())
    openings = seen["openings"]
    assert openings["count"] == 1
    assert math.pi * 6.0 * (1.0 - 0.0025) <= openings["perimeter_mm"] <= math.pi * 6.0
    assert math.pi * 9.0 * (1.0 - 0.01) <= openings["area_mm2"] <= math.pi * 9.0


def test_a_pocket_and_a_blind_hole_are_not_openings():
    plate, seen = outline(P.plate_with_blind_pocket_and_hole())
    assert plate["thickness_mm"] == pytest.approx(10.0, abs=MM)
    assert seen["perimeter_mm"] == pytest.approx(640.0, abs=MM)
    assert seen["area_mm2"] == pytest.approx(24000.0, abs=0.01)
    assert seen["openings"] == {"count": 0, "perimeter_mm": 0.0, "area_mm2": 0.0}


def test_a_plate_lying_askew_in_the_model_gives_the_same_numbers():
    flat = measure_stock(P.plate_with_window_and_holes())["plate"]
    askew = measure_stock(P.rotated(P.rotated(P.plate_with_window_and_holes(), (0, 0, 1), 30.0), (1, 0, 0), 20.0))["plate"]
    assert askew["normal"] == pytest.approx([0.0, math.sin(math.radians(20)), -math.cos(math.radians(20))], abs=1e-6)
    assert askew["thickness_mm"] == pytest.approx(flat["thickness_mm"], abs=MM)
    for key in ("perimeter_mm", "area_mm2"):
        assert askew["outline"][key] == pytest.approx(flat["outline"][key], abs=0.01)
        assert askew["outline"]["openings"][key] == pytest.approx(flat["outline"]["openings"][key], abs=0.01)
    assert askew["outline"]["openings"]["count"] == 5
    assert askew["outline"]["rect"]["length_mm"] == pytest.approx(200.0, abs=MM)
    assert askew["outline"]["rect"]["width_mm"] == pytest.approx(120.0, abs=MM)
    assert askew["outline"]["rect"]["angle_deg"] == pytest.approx(150.0, abs=1e-3)


def test_a_block_that_is_no_plate_is_still_measured_along_its_thinnest_direction():
    plate, seen = outline(P.block_with_pocket())
    assert plate["normal"] == [0.0, 0.0, 1.0]
    assert plate["thickness_mm"] == pytest.approx(30.0, abs=MM)
    assert seen["perimeter_mm"] == pytest.approx(260.0, abs=MM)
    assert seen["area_mm2"] == pytest.approx(4000.0, abs=0.01)
    assert seen["rect"] == {"length_mm": pytest.approx(80.0, abs=MM), "width_mm": pytest.approx(50.0, abs=MM), "angle_deg": 0.0}
    assert seen["openings"]["count"] == 0


def test_a_turned_shaft_is_measured_too_seen_across_its_axis():
    stock = measure_stock(P.fuse(P.cylinder((0, 0, 0), (1, 0, 0), 12.0, 30.0), P.cylinder((30, 0, 0), (1, 0, 0), 20.0, 10.0)))
    plate, seen = stock["plate"], stock["plate"]["outline"]
    assert stock["axis_source"] == "turned" and stock["axis"] == [1.0, 0.0, 0.0]
    assert plate["normal"][0] == 0.0 and math.hypot(*plate["normal"]) == pytest.approx(1.0, abs=1e-6)
    assert plate["thickness_mm"] == pytest.approx(20.0, abs=MM)
    assert seen["perimeter_mm"] == pytest.approx(120.0, rel=0.005)
    assert seen["area_mm2"] == pytest.approx(560.0, rel=0.005) and seen["area_mm2"] <= 560.0
    assert seen["rect"]["length_mm"] == pytest.approx(40.0, abs=MM) and seen["rect"]["width_mm"] == pytest.approx(20.0, abs=MM)
    assert seen["openings"]["count"] == 0


def test_a_plate_outline_that_fails_is_null_and_the_stock_stands(monkeypatch, caplog):
    import machining.stock_envelope as stock_envelope

    def boom(*_args):
        raise RuntimeError("no outline today")
    monkeypatch.setattr(stock_envelope, "_silhouette", boom)
    with caplog.at_level("WARNING", logger="machining.stock_envelope"):
        stock = measure_stock(P.plate_with_holes())
    assert stock["plate"] is None
    assert "plate outline failed: no outline today" in caplog.text
    assert stock["version"] == "stk_v3" and stock["length_mm"] == pytest.approx(200.0, abs=MM)
    assert stock["rect"] == {"width_mm": pytest.approx(120.0, abs=MM), "height_mm": pytest.approx(6.0, abs=MM), "angle_deg": 0.0}


def test_the_smallest_circle_is_exact_for_an_outline_of_any_number_of_points():
    corners = ((0.0, 0.0), (40.0, 0.0), (20.0, 30.0))
    pts = [(cx + 2.0 * math.cos(math.radians(a)), cy + 2.0 * math.sin(math.radians(a))) for cx, cy in corners for a in range(360)]
    centre, radius = enclosing_circle(pts)
    assert all(math.dist(centre, p) <= radius + 1e-9 for p in pts)
    assert centre == pytest.approx((20.0, 25.0 / 3.0), abs=1e-3)
    assert radius == pytest.approx(65.0 / 3.0 + 2.0, abs=1e-3)
    square = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)]
    assert 2.0 * enclosing_circle(square)[1] == pytest.approx(enclosing_circle_diameter(square))


def test_a_regular_hexagon_is_told_from_a_circle_and_a_rectangle():
    hexagon = [(10.0 * math.cos(math.radians(60 * k)), 10.0 * math.sin(math.radians(60 * k))) for k in range(6)]
    found = regular_hexagon(hexagon)
    assert found is not None and found["across_flats_mm"] == pytest.approx(10.0 * math.sqrt(3.0))
    assert len(found["corners"]) == 6
    circle = [(10.0 * math.cos(math.radians(a)), 10.0 * math.sin(math.radians(a))) for a in range(0, 360, 4)]
    assert regular_hexagon(circle) is None
    assert regular_hexagon([(0.0, 0.0), (20.0, 0.0), (20.0, 10.0), (0.0, 10.0)]) is None


def _write_step(shape, path: Path) -> str:
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer
    writer = STEPControl_Writer()
    writer.Transfer(shape, STEPControl_AsIs)
    assert writer.Write(str(path)) == IFSelect_RetDone
    return str(path)


def _analyse(step_path: str, tmp_path: Path, family_hint: str = ""):
    from shared.memory_optimizer import AdvancedCADMemoryOptimizer
    from shared.part_analysis import ComponentFeatureCache, analyze_part
    from shared.services import StepReader
    return analyze_part(
        shape=StepReader().read(step_path), step_path=step_path, filename=Path(step_path).name,
        file_hash=hashlib.sha256(Path(step_path).read_bytes()).hexdigest(),
        memory_optimizer=AdvancedCADMemoryOptimizer(cache_dir=str(tmp_path / "cache")), component_cache=ComponentFeatureCache(tmp_path / "cf"),
        face_graph_max_faces=5000, force_reanalysis=True, family_hint=family_hint,
    )


def test_every_machined_part_carries_its_stock_in_machining_features(tmp_path):
    step = _write_step(P.stepped_shaft_with_cross_holes_and_keyway(), tmp_path / "shaft.step")
    result = _analyse(step, tmp_path)
    stock = result["machining_features"]["stock"]
    assert stock["version"] == "stk_v3"
    assert stock["axis_source"] == "turned" and stock["round"]["od_mm"] == pytest.approx(20.0, abs=MM)
    collar = stock["stock_surface"]["round"][0]["face_id"]
    assert collar in {f for feature in result["machining_features"]["features"] for f in feature["face_ids"]}
    assert collar < len(result["machining_features"]["face_map"])
    assert stock["plate"]["version"] == "plt_v1"
    assert stock["plate"]["thickness_mm"] == pytest.approx(20.0, abs=MM)


def test_a_stock_measurement_that_fails_is_null_and_the_analysis_still_succeeds(tmp_path, monkeypatch):
    import machining.stock_envelope as stock_envelope

    def boom(_shape):
        raise RuntimeError("no stock today")
    monkeypatch.setattr(stock_envelope, "measure_stock", boom)
    result = _analyse(_write_step(P.block_with_pocket(), tmp_path / "block.step"), tmp_path)
    assert result["success"] is True
    assert result["machining_features"]["stock"] is None
    assert result["machining_features"]["features"]


def test_a_part_that_is_not_machined_carries_no_stock(tmp_path):
    result = _analyse(_write_step(P.box((0, 0, 0), (200, 150, 2)), tmp_path / "sheet.step"), tmp_path, family_hint="sheet_metal")
    assert "stock" not in (result.get("machining_features") or {})
