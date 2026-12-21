import math

import pytest

pytest.importorskip("shapely")

from cam.feature_cam import DRILLING, PERIMETER_ROUTERING, generate_features  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402

FRAME = {"u": [1, 0, 0], "v": [0, 1, 0], "n": [0, 0, 1], "lo": 0.0, "hi": 12.8}
ROUTER = MachineLimits(rapid_mm_min=30000, max_feed_mm_min=20000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.02,
                       tool_change_s=8.0, block_rate_per_s=None)


def circle(r, n=72, cx=0.0, cy=0.0):
    return [[cx + r * math.cos(2 * math.pi * k / n), cy + r * math.sin(2 * math.pi * k / n)] for k in range(n + 1)]


def ferrule(**kw):
    return generate_features(FRAME, [circle(15.8)], [{"id": "hole-1", "diameter_mm": 9.6, "depth_mm": 12.8, "center_uv": [0, 0],
                                                      "face_ids": [0]}], kw.get("cutouts", []), [3, 4, 5])


def test_a_ring_is_one_drill_cycle_on_its_hole_and_one_contour_on_its_outline_each_naming_its_faces():
    r = ferrule()
    [program] = r["programs"]
    assert program["operations"] == [{"operation": DRILLING, "faces": [0]}, {"operation": PERIMETER_ROUTERING, "faces": [3, 4, 5]}]
    g = program["gcode"]
    assert "(MODEL FRAME" in g
    assert "(DRILL hole-1 - DRILL D9.6" in g and "(ROUTE OUTLINE - END MILL D6)" in g
    assert "G98 G81" in g and "G98 G83" not in g
    tip = 4.8 / math.tan(math.radians(59))
    assert f"Z{-(12.8 + tip + 1.0):.3f}".rstrip("0") in g


def test_the_outline_is_offset_by_the_router_radius_and_cut_through_in_depth_passes():
    r = ferrule()
    g = r["programs"][0]["gcode"]
    route = g.split("(ROUTE OUTLINE")[1]
    xs = [float(t[1:]) for line in route.splitlines() if line.startswith("G01") for t in line.split() if t.startswith("X")]
    ys = [float(t[1:]) for line in route.splitlines() if line.startswith("G01") for t in line.split() if t.startswith("Y")]
    assert max(math.hypot(x, y) for x, y in zip(xs, ys)) == pytest.approx(15.8 + 3.0, abs=0.05)
    zs = sorted({float(t[1:]) for line in route.splitlines() if line.startswith("G01") for t in line.split() if t.startswith("Z")})
    passes = math.ceil((12.8 + 1.0) / 5.58)
    assert len(zs) == passes and zs[0] == pytest.approx(-13.8, abs=1e-3)


def test_a_cutout_is_routed_inside_before_the_outline_and_a_narrow_one_with_a_smaller_cutter():
    square = [[-30, -30], [-20, -30], [-20, -20], [-30, -20], [-30, -30]]
    slit = [[20, 20], [24, 20], [24, 40], [20, 40], [20, 20]]
    big = [[-50, -50], [50, -50], [50, 50], [-50, 50], [-50, -50]]
    r = generate_features(FRAME, [big], [], [{"id": "cutout-1", "ring_uv": square, "face_ids": [7]},
                                             {"id": "cutout-2", "ring_uv": slit, "face_ids": [8]}], [1])
    g = r["programs"][0]["gcode"]
    assert g.index("(ROUTE cutout-1") < g.index("(ROUTE OUTLINE")
    assert "(ROUTE cutout-1 - END MILL D6)" in g
    assert "(ROUTE cutout-2 - END MILL D3)" in g
    assert [o["faces"] for o in r["programs"][0]["operations"]] == [[7], [8], [1]]


def test_it_times_on_a_machine_like_any_program_with_a_time_per_operation():
    t = nc_program_time(ferrule()["programs"][0]["gcode"], ROUTER)
    assert t["total_s"] > 0
    ops = t["operations"]
    assert [o["label"].split(" - ")[0] for o in ops] == ["DRILL hole-1", "ROUTE OUTLINE"]
    assert all(o["cutting_s"] > 0 for o in ops)


def test_it_refuses_a_part_with_no_outline_or_height():
    with pytest.raises(ValueError):
        generate_features(FRAME, [], [], [], [])
    with pytest.raises(ValueError):
        generate_features({**FRAME, "hi": 0.0}, [circle(5)], [], [], [])


def test_a_hole_past_the_largest_drill_is_routed_round_inside_with_its_faces():
    r = generate_features(FRAME, [circle(40)], [{"id": "hole-1", "diameter_mm": 30.0, "depth_mm": 12.8, "center_uv": [0, 0],
                                                 "face_ids": [9]}], [], [1])
    g = r["programs"][0]["gcode"]
    assert "(DRILL" not in g and "(ROUTE hole-1 - END MILL D6)" in g
    assert r["holes"] == {"drilled": 0, "routed": 1}
    assert [o["faces"] for o in r["programs"][0]["operations"]] == [[9], [1]]
