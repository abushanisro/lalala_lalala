"""
NC programs planned from a part's 2D drawing alone (cam/drawing_cam.py): the sizes and features a drawing gives, no solid.

What must hold:
  - the same reader and motion model read every program completely and time it;
  - on a made-up part that also has a 3D model (the block and the shaft of test_cam_generate / test_cam_turning), the time from the
    drawing comes close to the time from the model: the same planner, cutting data and cutters cut the same material;
  - every feature is cut: holes drilled (and tapped, reamed) from their face, pockets, slots and steps milled to their depth;
  - the programs carry no model frame and say they are an estimate from the drawing; positions are said to be assumed;
  - a request that does not describe a part is refused, saying why.
"""
from __future__ import annotations

import math

import pytest

pytest.importorskip("shapely")

from cam.catalog import MILL_OPERATIONS  # noqa: E402
from cam.drawing_cam import DRAWING_BANNER, generate_from_drawing, read_request  # noqa: E402
from cam.generate import read_frame  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402

MILL = MachineLimits(rapid_mm_min=30000, max_feed_mm_min=10000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                     tool_change_s=5.0, block_rate_per_s=None)
LATHE = MachineLimits(rapid_mm_min=20000, max_feed_mm_min=10000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                      tool_change_s=1.5, block_rate_per_s=None)

# test_cam_generate's block, as its drawing gives it.
BLOCK = {"kind": "block", "length_mm": 100, "width_mm": 80, "height_mm": 30}
BLOCK_FEATURES = [
    {"kind": "pocket", "face": "top", "length_mm": 40, "width_mm": 30, "depth_mm": 10, "corner_radius_mm": 0},
    {"kind": "hole", "face": "top", "diameter_mm": 8, "depth_mm": None, "count": 4},
    {"kind": "hole", "face": "right", "diameter_mm": 6, "depth_mm": 15},
    {"kind": "pocket", "face": "bottom", "length_mm": 20, "width_mm": 20, "depth_mm": 5, "corner_radius_mm": 0},
]
# test_cam_turning's shaft: D40 x 30 with a D12 bore 25 deep from its end, D25 x 40, D30 x 20.
SHAFT = {"kind": "turned", "segments": [{"diameter_mm": 40, "length_mm": 30}, {"diameter_mm": 25, "length_mm": 40},
                                        {"diameter_mm": 30, "length_mm": 20}], "bore_diameter_mm": 12, "bore_depth_mm": 25}


def _times(out, machine, kind):
    res = [nc_program_time(p["gcode"], machine, kind) for p in out["programs"]]
    for r in res:
        assert r["complete"], r["warnings"]
    return res


@pytest.fixture(scope="module")
def block():
    return generate_from_drawing(BLOCK, BLOCK_FEATURES, "aluminium", 12000, 10000)


def test_the_setups_are_read_completely_and_timed(block):
    assert [p["name"] for p in block["programs"]] == ["SETUP 1 - TOP", "SETUP 2 - BOTTOM, FLIPPED", "SETUP 3 - SIDE RIGHT"]
    res = _times(block, MILL, "mill")
    assert all(r["total_s"] > 0 for r in res)
    top = [o["label"].split(" - ")[0] for o in res[0]["operations"]]
    assert top[:2] == ["FACE", "ROUGH Z-LEVEL"]
    assert "FINISH WALLS AND FLOORS" in top and "DRILL D8" in top
    side = [o["label"].split(" - ")[0] for o in res[2]["operations"]]
    assert side == ["SPOT DRILL", "DRILL D6"]
    assert block["source"] == "drawing" and block["kind"] == "mill"


def test_no_model_frame_and_said_to_be_an_estimate(block):
    for p in block["programs"]:
        assert read_frame(p["gcode"]) is None
        assert DRAWING_BANNER in p["gcode"].splitlines()[1]
    assert any("positions" in a for a in block["assumptions"])


def test_close_to_the_time_from_the_model():
    """The block of test_cam_generate: its time from the drawing within 20% of its time from the model."""
    pytest.importorskip("OCC.Core.BRepPrimAPI")
    from test_cam_generate import _block  # noqa: E402
    from cam.generate import generate

    model = sum(r["total_s"] for r in _times(generate(_block(), "aluminium", 12000, 10000), MILL, "mill"))
    drawing = sum(r["total_s"] for r in _times(generate_from_drawing(BLOCK, BLOCK_FEATURES, "aluminium", 12000, 10000), MILL, "mill"))
    assert abs(drawing - model) / model < 0.20, (drawing, model)


def test_the_shaft_close_to_the_time_from_the_model():
    pytest.importorskip("OCC.Core.BRepPrimAPI")
    from test_cam_turning import _shaft  # noqa: E402
    from cam.turning import generate_turning

    model = sum(r["total_s"] for r in _times(generate_turning(_shaft(), "steel", 4000), LATHE, "lathe"))
    out = generate_from_drawing(SHAFT, [], "steel", 4000)
    assert out["kind"] == "lathe" and [p["name"] for p in out["programs"]] == ["OP 1 - FRONT", "OP 2 - BACK, TURNED ROUND"]
    drawing = sum(r["total_s"] for r in _times(out, LATHE, "lathe"))
    assert abs(drawing - model) / model < 0.20, (drawing, model)


def test_threads_are_tapped_and_fits_reamed():
    out = generate_from_drawing(BLOCK, [
        {"kind": "hole", "face": "top", "diameter_mm": 10, "depth_mm": 20, "count": 3,
         "thread": {"size": "M10x1.5", "nominal_mm": 10, "pitch_mm": 1.5, "length_mm": 15}},
        {"kind": "hole", "face": "front", "diameter_mm": 8, "depth_mm": None, "count": 2, "ream": True},
    ], "steel", 8000)
    labels = [o["label"].split(" - ")[0] for r in _times(out, MILL, "mill") for o in r["operations"]]
    assert "DRILL D8.5" in labels and "TAP M10x1.5" in labels           # the tap drill, then the tap
    assert "DRILL D7.7" in labels and "REAM D8" in labels               # drilled undersize, then reamed
    assert out["holes"]["tapped"] == 3 and out["holes"]["drilled"] == 5
    assert any("G84" in p["gcode"] for p in out["programs"]) and any("G85" in p["gcode"] for p in out["programs"])


def test_a_taller_part_and_more_features_take_longer():
    """(A deeper pocket alone need not: like the model's plan, roughing goes in steps of up to 25 mm with each floor a level.)"""
    base = sum(r["total_s"] for r in _times(generate_from_drawing(BLOCK, BLOCK_FEATURES, "steel", 8000), MILL, "mill"))
    taller = dict(BLOCK, height_mm=60)
    more = BLOCK_FEATURES + [{"kind": "slot", "face": "top", "length_mm": 50, "width_mm": 10, "depth_mm": 6},
                             {"kind": "step", "face": "top", "length_mm": 100, "width_mm": 12, "depth_mm": 8}]
    t_taller = sum(r["total_s"] for r in _times(generate_from_drawing(taller, BLOCK_FEATURES, "steel", 8000), MILL, "mill"))
    t_more = sum(r["total_s"] for r in _times(generate_from_drawing(BLOCK, more, "steel", 8000), MILL, "mill"))
    assert t_taller > base * 1.05 and t_more > base * 1.05


def test_a_round_pocket_and_a_slot_are_cut():
    """
    A bore is a pocket whose corner radius is half its diameter, and a slot's ends are rounded to half its width: each is cut, its whole
    volume taken out, and the part takes longer for it. (cam-draw-1 laid both out as nothing: a chamber's main bore was not machined.)
    """
    plain = generate_from_drawing(BLOCK, [], "aluminium", 12000, 10000)
    bore = {"kind": "pocket", "face": "top", "length_mm": 50, "width_mm": 50, "depth_mm": 20, "corner_radius_mm": 25}
    slot = {"kind": "slot", "face": "front", "length_mm": 40, "width_mm": 12, "depth_mm": 8}
    bored = generate_from_drawing(BLOCK, [bore], "aluminium", 12000, 10000)
    slotted = generate_from_drawing(BLOCK, [slot], "aluminium", 12000, 10000)
    removed = lambda out: out["volumes_mm3"]["to_remove"] - plain["volumes_mm3"]["to_remove"]  # noqa: E731
    assert removed(bored) == pytest.approx(math.pi * 25 ** 2 * 20, rel=0.005)
    assert removed(slotted) == pytest.approx((28 * 12 + math.pi * 6 ** 2) * 8, rel=0.005)
    time = lambda out: sum(r["total_s"] for r in _times(out, MILL, "mill"))  # noqa: E731
    assert time(bored) > time(plain) * 1.1 and time(slotted) > time(plain) * 1.05
    assert any(p["frame"] == "front" for p in slotted["programs"])


def test_a_hole_wider_than_any_drill_is_milled():
    out = generate_from_drawing(BLOCK, [{"kind": "hole", "face": "top", "diameter_mm": 40, "depth_mm": None}], "steel", 8000)
    assert not any(t["label"].startswith("DRILL D40") for t in out["tools"])
    assert any("circular" in a for a in out["assumptions"])


def test_features_that_do_not_fit_are_said():
    out = generate_from_drawing(BLOCK, [{"kind": "pocket", "face": "top", "length_mm": 45, "width_mm": 35, "depth_mm": 5,
                                         "count": 6}], "steel", 8000)
    assert any("do not all fit" in w for w in out["warnings"])


def test_a_pocket_drawn_many_times_is_one_plan_copied_to_each_place():
    """
    A pattern: the pocket is planned once and each op is copied to every place, nearest first, all copies before the next tool. What is
    removed is the count times one pocket, and the time is close to the count times one pocket's milling (the moves between copies aside).
    """
    one = {"kind": "pocket", "face": "top", "length_mm": 20, "width_mm": 15, "depth_mm": 6, "corner_radius_mm": 3}
    plain = generate_from_drawing(BLOCK, [], "aluminium", 12000, 10000)
    single = generate_from_drawing(BLOCK, [one], "aluminium", 12000, 10000)
    six = generate_from_drawing(BLOCK, [dict(one, count=6)], "aluminium", 12000, 10000)
    removed = lambda out: out["volumes_mm3"]["to_remove"] - plain["volumes_mm3"]["to_remove"]  # noqa: E731
    assert removed(six) == pytest.approx(6 * removed(single), abs=1.0)
    top = _times(six, MILL, "mill")[0]
    assert any("PATTERN x6" in o["label"] for o in top["operations"])
    assert any("pattern" in a for a in six["assumptions"])
    # Each copy adds the same cutting (the tools are changed once for all of them): the time grows by one step a copy.
    time = lambda out: sum(r["total_s"] for r in _times(out, MILL, "mill"))  # noqa: E731
    t2, t4, t6 = (time(generate_from_drawing(BLOCK, [dict(one, count=k)], "aluminium", 12000, 10000)) for k in (2, 4, 6))
    assert t4 - t2 > 0
    assert (t6 - t4) == pytest.approx(t4 - t2, rel=0.15)


def test_a_lattice_plate_plans_every_pocket():
    """
    A 1060 x 910 x 241 mm plate with a lattice of 285 pockets on its bottom (a customer's drawing listed 404 instances in all): the plan
    was refused at 400 instances, and the face's rows held about 121 of the pockets, so the rest were laid over them and not counted.
    """
    plate = {"kind": "block", "length_mm": 1060, "width_mm": 910, "height_mm": 241}
    lattice = {"kind": "pocket", "face": "bottom", "length_mm": 87.2, "width_mm": 75.5, "depth_mm": 25, "count": 285}
    holes = {"kind": "hole", "face": "top", "diameter_mm": 6.2, "depth_mm": 20, "count": 110}
    out = generate_from_drawing(plate, [lattice, holes], "aluminium", 12000, 10000)
    bottom = next(p for p in out["programs"] if p["frame"] == "bottom")
    res = nc_program_time(bottom["gcode"], MILL, "mill")
    assert res["complete"], res["warnings"]
    assert any("PATTERN x285" in o["label"] for o in res["operations"])
    one = generate_from_drawing(plate, [dict(lattice, count=1)], "aluminium", 12000, 10000)
    plain = generate_from_drawing(plate, [], "aluminium", 12000, 10000)
    assert (out["volumes_mm3"]["to_remove"] - plain["volumes_mm3"]["to_remove"]) == pytest.approx(
        285 * (one["volumes_mm3"]["to_remove"] - plain["volumes_mm3"]["to_remove"]) + 110 * math.pi * 3.1 ** 2 * 20, rel=1e-3)
    assert any("placed over others" in w for w in out["warnings"])


def test_the_instance_limit():
    read_request(BLOCK, [{"kind": "pocket", "face": "bottom", "length_mm": 5, "width_mm": 5, "depth_mm": 2, "count": 5000}])
    with pytest.raises(ValueError, match="5000"):
        read_request(BLOCK, [{"kind": "pocket", "face": "bottom", "length_mm": 5, "width_mm": 5, "depth_mm": 2, "count": 4000},
                             {"kind": "hole", "face": "top", "diameter_mm": 5, "count": 1001}])


@pytest.mark.parametrize("form,features,message", [
    ({"kind": "cone"}, [], "form.kind"),
    ({"kind": "block", "length_mm": 0, "width_mm": 1, "height_mm": 1}, [], "length_mm"),
    (BLOCK, [{"kind": "groove", "face": "top"}], "kind"),
    (BLOCK, [{"kind": "hole", "face": "under", "diameter_mm": 5}], "face"),
    (BLOCK, [{"kind": "step", "face": "top", "length_mm": 10, "width_mm": 5}], "depth"),
    (BLOCK, [{"kind": "hole", "diameter_mm": 5, "thread": {"nominal_mm": 5, "pitch_mm": 6}}], "pitch"),
    ({"kind": "turned", "segments": [{"diameter_mm": 10, "length_mm": 5}], "bore_diameter_mm": 12}, [], "bore"),
])
def test_a_request_that_is_not_a_part_is_refused(form, features, message):
    with pytest.raises(ValueError, match=message):
        read_request(form, features)


class TestRoute:
    """POST /cam/generate-from-drawing: the key, the body, programs out."""

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        with TestClient(main.app) as test_client:
            yield test_client, main
        main.limiter.enabled = True

    def test_plans_a_drawing_and_refuses_a_bad_one(self, client):
        test_client, main = client
        key = {"X-API-Key": main._CAD_API_KEY}
        body = {"form": BLOCK, "features": BLOCK_FEATURES, "material": "aluminium", "max_rpm": 12000, "max_feed_mm_min": 10000}
        assert test_client.post("/cam/generate-from-drawing", json=body).status_code in (401, 403)
        r = test_client.post("/cam/generate-from-drawing", json=body, headers=key)
        assert r.status_code == 200, r.text
        assert r.json()["source"] == "drawing" and len(r.json()["programs"]) == 3
        bad = test_client.post("/cam/generate-from-drawing", json={**body, "form": {"kind": "cone"}}, headers=key)
        assert bad.status_code == 422 and "form.kind" in bad.text
        assert test_client.post("/cam/generate-from-drawing", json={**body, "material": "wood"}, headers=key).status_code == 422


def test_a_drawings_programs_state_the_catalog_operation_of_every_operation_too(block):
    stated = [o for p in block["programs"] for o in p["operations"]]
    assert stated and all(o["operation"] in MILL_OPERATIONS for o in stated), stated
    for p in block["programs"]:
        timed = nc_program_time(p["gcode"], MILL, "mill")["operations"]
        assert len(p["operations"]) == len(timed), (p["name"], len(p["operations"]), len(timed))
    # A drawing has no model: its operations state no faces.
    assert all(o["faces"] == [] for o in stated)

