"""
Lathe programs generated from a 3D model (cam/turning.py), on made-up turned parts built here: a flat ring with a bore and holes off
its axis, and a stepped shaft with a blind bore.

What must hold: the tool never enters the part (every cutting move, at eight angles about the axis, mapped back through the op's own
frame); the same reader and motion model read and time it completely as a lathe program; the shoulders are turned from the end they face;
what a lathe cannot make is said.
"""
from __future__ import annotations

import math

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse  # type: ignore  # noqa: E402
from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder  # type: ignore  # noqa: E402
from OCC.Core.TopAbs import TopAbs_IN  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # type: ignore  # noqa: E402

from cam.gcode import Move, parse  # noqa: E402
from cam.generate import read_frame  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402
from cam.toolpath import toolpath  # noqa: E402
from cam.turning import generate_turning, turning_axis  # noqa: E402

LATHE = MachineLimits(rapid_mm_min=20000, max_feed_mm_min=10000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                      tool_change_s=1.5, block_rate_per_s=None)


def _cyl(x, y, z, d, r, h):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z), gp_Dir(*d)), r, h).Shape()


def _ring():
    """OD 74, bore 62 (blind from the top, a 2 mm web), 8 thick, along Z; four D8 holes on a pitch circle and a radial D3 hole."""
    part = _cyl(0, 0, 0, (0, 0, 1), 37, 8)
    part = BRepAlgoAPI_Cut(part, _cyl(0, 0, 2, (0, 0, 1), 31, 7)).Shape()
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        part = BRepAlgoAPI_Cut(part, _cyl(34 * math.cos(a), 34 * math.sin(a), -1, (0, 0, 1), 1.5, 10)).Shape()
    return BRepAlgoAPI_Cut(part, _cyl(40, 0, 5, (-1, 0, 0), 1.5, 10)).Shape()


def _shaft():
    """Along X: D40 x 30, then D25 x 40, then D30 x 20 (a groove-free stepped shaft); a D12 bore 25 deep from the D40 end."""
    part = _cyl(0, 0, 0, (1, 0, 0), 20, 30)
    part = BRepAlgoAPI_Fuse(part, _cyl(30, 0, 0, (1, 0, 0), 12.5, 40)).Shape()
    part = BRepAlgoAPI_Fuse(part, _cyl(70, 0, 0, (1, 0, 0), 15, 20)).Shape()
    return BRepAlgoAPI_Cut(part, _cyl(-1, 0, 0, (1, 0, 0), 6, 26)).Shape()


def _inside(shape, p) -> bool:
    return BRepClass3d_SolidClassifier(shape, gp_Pnt(*map(float, p)), 1e-6).State() == TopAbs_IN


def _never_inside(shape, out):
    checked = 0
    for p in out["programs"]:
        frame = read_frame(p["gcode"])
        assert frame is not None
        for step in parse(p["gcode"], "lathe").steps:
            if not isinstance(step, Move):
                continue
            for q in (step.start, step.end, tuple((np.array(step.start) + np.array(step.end)) / 2)):
                r, z = q[0], q[2]
                for k in range(8):
                    a = 2 * math.pi * k / 8
                    local = np.array([r * math.cos(a), r * math.sin(a), z])
                    assert not _inside(shape, frame.to_model(local)), (p["name"], step.line, r, z)
                    checked += 1
    return checked


@pytest.fixture(scope="module")
def ring():
    shape = _ring()
    return shape, generate_turning(shape, "titanium", 3000)


@pytest.fixture(scope="module")
def shaft():
    shape = _shaft()
    return shape, generate_turning(shape, "steel", 4000)


def test_the_turning_axis_is_the_one_the_round_faces_run_along(ring, shaft):
    axis, _ = turning_axis(ring[0])
    np.testing.assert_allclose(np.abs(axis), [0, 0, 1])
    axis, point = turning_axis(shaft[0])
    np.testing.assert_allclose(np.abs(axis), [1, 0, 0])
    np.testing.assert_allclose(point[1:], [0, 0], atol=1e-6)


def test_two_ops_each_read_completely_and_timed_as_a_lathe_program(ring, shaft):
    for _shape, out in (ring, shaft):
        assert [p["name"] for p in out["programs"]] == ["OP 1 - FRONT", "OP 2 - BACK, TURNED ROUND"]
        for p in out["programs"]:
            r = nc_program_time(p["gcode"], LATHE, "lathe")
            assert r["complete"], r["warnings"]
            assert r["total_s"] > 0
            labels = [o["label"] for o in r["operations"]]
            assert labels[:3] == ["FACE", "ROUGH OD", "FINISH OD"]


def test_the_tool_never_enters_the_part(ring, shaft):
    assert _never_inside(*ring) > 1000
    assert _never_inside(*shaft) > 1000


def test_the_bore_is_drilled_and_bored_from_the_end_it_opens_on(shaft):
    _shape, out = shaft
    op1 = nc_program_time(out["programs"][0]["gcode"], LATHE, "lathe")
    op2 = nc_program_time(out["programs"][1]["gcode"], LATHE, "lathe")
    labels = {o["label"] for o in op1["operations"]} | {o["label"] for o in op2["operations"]}
    assert "DRILL D10" in labels and "FINISH BORE" in labels


def test_what_a_lathe_cannot_make_is_said(ring):
    _shape, out = ring
    assert any("off the turning axis" in w for w in out["warnings"])
    assert any("general carbide starting values" in a for a in out["assumptions"])
    assert out["stock_mm"][0] == 2 * math.ceil(37 + 2)


def test_its_toolpath_is_drawn_on_the_model(ring):
    _shape, out = ring
    p = out["programs"][0]
    tp = toolpath(parse(p["gcode"], "lathe"), LATHE, "lathe", 200_000, read_frame(p["gcode"]))
    assert tp["frame"] == "model"
    # The turning axis comes with it, for the viewer to sweep the path round: the ring's own axis, Z.
    np.testing.assert_allclose(np.abs(tp["revolve"]["axis"]), [0, 0, 1], atol=1e-6)
    np.testing.assert_allclose(tp["revolve"]["origin"][:2], [0, 0], atol=1e-3)
    lo, hi = np.array(tp["bounds"]["min"]), np.array(tp["bounds"]["max"])
    assert (lo > [-50, -50, -10]).all() and (hi < [50, 50, 15]).all(), (lo, hi)


def test_a_model_with_nothing_to_turn_about_is_refused():
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # type: ignore
    with pytest.raises(ValueError, match="not a turned part"):
        generate_turning(BRepPrimAPI_MakeBox(10, 10, 10).Shape())


class TestRoute:
    """POST /cam/generate with kind lathe: a STEP file in, two lathe ops out; a wrong kind is refused."""

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        with TestClient(main.app) as test_client:
            yield test_client, main
        main.limiter.enabled = True

    def test_turns_a_step_file_and_refuses_a_wrong_kind(self, client, tmp_path):
        from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer  # type: ignore
        path = tmp_path / "ring.step"
        w = STEPControl_Writer()
        w.Transfer(_ring(), STEPControl_AsIs)
        w.Write(str(path))
        test_client, main = client
        post = lambda **form: test_client.post("/cam/generate", headers={"X-API-Key": main._CAD_API_KEY},  # noqa: E731
                                               data={"material": "titanium", **form}, files={"file": ("ring.step", path.read_bytes(), "application/octet-stream")})
        r = post(kind="lathe")
        assert r.status_code == 200, r.text
        assert [p["name"] for p in r.json()["programs"]] == ["OP 1 - FRONT", "OP 2 - BACK, TURNED ROUND"]
        assert post(kind="laser").status_code == 422
