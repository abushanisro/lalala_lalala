"""
NC programs generated from a 3D model (cam/generate.py), on made-up parts built here: a block with a top pocket, four through holes, a
side hole and a pocket from the bottom.

What must hold for a program that will drive a machine:
  - the cutter never enters the part: every cutting move, mapped back to the model through the program's own frame, keeps the
    cutter's body (points on its side and its tip) out of the solid;
  - the same reader and motion model as an uploaded program read it completely and time it;
  - every hole is drilled from its open end, in the setup facing it;
  - a pocket narrower than the roughing cutter is rest-roughed with the smaller one, not skipped;
  - what is not generated is said.
"""
from __future__ import annotations

import math

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")
pytest.importorskip("shapely")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore  # noqa: E402
from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # type: ignore  # noqa: E402
from OCC.Core.TopAbs import TopAbs_IN  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # type: ignore  # noqa: E402

from cam.gcode import Move, parse  # noqa: E402
from cam.generate import generate, read_frame  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402

MACHINE = MachineLimits(rapid_mm_min=30000, max_feed_mm_min=10000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                        tool_change_s=5.0, block_rate_per_s=None)


def _cut(a, b):
    return BRepAlgoAPI_Cut(a, b).Shape()


def _block():
    part = BRepPrimAPI_MakeBox(100, 80, 30).Shape()
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(30, 25, 20), 40, 30, 10.5).Shape())              # top pocket, 10 deep
    for x, y in ((10, 10), (90, 10), (10, 70), (90, 70)):                                         # four through holes D8
        part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, -1), gp_Dir(0, 0, 1)), 4, 32).Shape())
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(101, 40, 15), gp_Dir(-1, 0, 0)), 3, 16).Shape())   # side hole D6, 15 deep
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(35, 30, -1), 20, 20, 6).Shape())                # bottom pocket 20 x 20, 5 deep
    return part


@pytest.fixture(scope="module")
def block():
    shape = _block()
    return shape, generate(shape, "aluminium", 12000, 10000)


def _inside(shape, p) -> bool:
    return BRepClass3d_SolidClassifier(shape, gp_Pnt(*map(float, p)), 1e-6).State() == TopAbs_IN


def test_three_setups_each_read_completely_and_timed(block):
    _shape, out = block
    names = [p["name"] for p in out["programs"]]
    assert names == ["SETUP 1 - TOP", "SETUP 2 - BOTTOM, FLIPPED", "SETUP 3 - SIDE +X"]
    for p in out["programs"]:
        r = nc_program_time(p["gcode"], MACHINE, "mill")
        assert r["complete"], r["warnings"]
        assert r["total_s"] > 0
        assert all(o["label"] and "MODEL FRAME" not in o["label"] for o in r["operations"])
    top = nc_program_time(out["programs"][0]["gcode"], MACHINE, "mill")
    labels = [o["label"].split(" - ")[0] for o in top["operations"]]
    assert labels == ["FACE", "ROUGH Z-LEVEL", "REST ROUGH Z-LEVEL", "FINISH WALLS AND FLOORS", "SPOT DRILL", "DRILL D8"]


def test_the_cutter_never_enters_the_part(block):
    shape, out = block
    diam = {str(t["number"]): t["diameter_mm"] for t in out["tools"]}
    kinds = {str(t["number"]): t["kind"] for t in out["tools"]}
    checked = 0
    for p in out["programs"]:
        frame = read_frame(p["gcode"])
        assert frame is not None
        prog = parse(p["gcode"], "mill")
        tool_of = {op.index: op.tool for op in prog.operations}
        for step in prog.steps:
            if not isinstance(step, Move) or step.kind == "rapid":
                continue
            tool = tool_of.get(step.op)
            if kinds.get(tool) in ("drill", "spot"):
                # A drill goes into its hole: its axis must lie in the hole, not in the material.
                pts = [step.end]
                r = 0.0
            else:
                r = diam[tool] / 2.0 - 0.05
                pts = [step.start, step.end, tuple((np.array(step.start) + np.array(step.end)) / 2.0)]
            for q in pts:
                for lift in (0.05, 3.0):
                    for k in range(8 if r else 1):
                        a = 2.0 * math.pi * k / 8
                        local = np.array([q[0] + r * math.cos(a), q[1] + r * math.sin(a), q[2] + lift])
                        assert not _inside(shape, frame.to_model(local)), (p["name"], step.line, local)
                        checked += 1
    assert checked > 1000


def test_no_rapid_move_passes_through_the_part(block):
    """Between cuts the tool travels over the level already cleared, or over the safe plane: no rapid crosses the material."""
    shape, out = block
    for p in out["programs"]:
        frame = read_frame(p["gcode"])
        for step in parse(p["gcode"], "mill").steps:
            if not isinstance(step, Move) or step.kind != "rapid" or step.length < 1e-6:
                continue
            a, b = np.array(step.start), np.array(step.end)
            for k in range(1, 20):
                q = a + (b - a) * k / 20
                assert not _inside(shape, frame.to_model(q)), (p["name"], step.line, q)


def test_every_hole_is_drilled_from_its_open_end(block):
    _shape, out = block
    assert out["holes"] == {"drilled": 5, "found": 5}
    top = parse(out["programs"][0]["gcode"], "mill")
    side = parse(out["programs"][2]["gcode"], "mill")
    assert top.holes == 4 + 4         # spot + drill at each through hole
    assert side.holes == 2            # spot + drill at the side hole
    frame = read_frame(out["programs"][2]["gcode"])
    np.testing.assert_allclose(frame.axes[2], [1.0, 0.0, 0.0], atol=1e-9)     # the side hole is reached from +X
    np.testing.assert_allclose(frame.origin[0], 100.0, atol=1e-6)


def test_a_pocket_narrower_than_the_roughing_cutter_is_rest_roughed_from_the_bottom(block):
    _shape, out = block
    bottom = nc_program_time(out["programs"][1]["gcode"], MACHINE, "mill")
    labels = [o["label"].split(" - ")[0] for o in bottom["operations"]]
    assert "REST ROUGH FROM THE BOTTOM Z-LEVEL" in labels
    rest = next(o for o in bottom["operations"] if o["label"].startswith("REST ROUGH FROM THE BOTTOM"))
    assert rest["cutting_mm"] > 35      # one 9.4 mm square ring of the D10 clears the 20 mm pocket
    # The tip reaches the pocket's ceiling, 5 mm into the part from its bottom face (the bottom setup's Z0).
    prog = parse(out["programs"][1]["gcode"], "mill")
    op = next(o.index for o in prog.operations if o.label.startswith("REST ROUGH FROM THE BOTTOM"))
    tips = [m.end[2] for m in prog.steps if isinstance(m, Move) and m.op == op and m.kind != "rapid"]
    assert min(tips) == pytest.approx(-5.0, abs=1e-3)


def test_it_says_what_it_assumed_and_what_it_does_not_generate(block):
    _shape, out = block
    assert any("general carbide starting values" in a for a in out["assumptions"])
    assert any("tapping" in w for w in out["warnings"])
    assert out["volumes_mm3"]["to_remove"] == pytest.approx(out["volumes_mm3"]["stock"] - out["volumes_mm3"]["part"], abs=1)
    assert 0 <= out["unreached_pct"] < 10


def test_unknown_material_is_cut_as_steel_and_said():
    out = generate(BRepPrimAPI_MakeBox(60, 40, 20).Shape(), "unobtainium")
    assert out["material_group"] == "steel"
    assert any("unobtainium" in a for a in out["assumptions"])
    assert [p["name"] for p in out["programs"]] == ["SETUP 1 - TOP", "SETUP 2 - BOTTOM, FLIPPED"]


def test_read_frame_ignores_a_program_without_one():
    assert read_frame("%\nO1000 (PART)\nG0 X0 Y0\n%\n") is None


def test_a_generated_programs_toolpath_is_drawn_in_the_models_coordinates(block):
    from cam.toolpath import toolpath

    _shape, out = block
    for p in out["programs"]:
        tp = toolpath(parse(p["gcode"], "mill"), MACHINE, "mill", 200_000, read_frame(p["gcode"]))
        assert tp["frame"] == "model"
        np.testing.assert_allclose(tp["tool_axis"], read_frame(p["gcode"]).axes[2], atol=1e-6)     # the spindle stands along the setup's Z
        lo, hi = np.array(tp["bounds"]["min"]), np.array(tp["bounds"]["max"])
        # Within the 100 x 80 x 30 block, its stock, the cutters' reach outside it and the safe planes.
        assert (lo > [-50, -50, -40]).all() and (hi < [150, 130, 70]).all(), (p["name"], lo, hi)
    top = toolpath(parse(out["programs"][0]["gcode"], "mill"), MACHINE, "mill", 200_000, read_frame(out["programs"][0]["gcode"]))
    milling = {o["index"] for o in top["operations"] if not o["label"].startswith(("SPOT", "DRILL"))}
    cuts = np.concatenate([np.array(r["points"]).reshape(-1, 3) for r in top["runs"] if r["kind"] == "cut" and r["op"] in milling])
    assert cuts[:, 2].min() == pytest.approx(0.0, abs=0.2)       # the profile goes down to the part's bottom face, z = 0 in the model
    # Nothing cuts above the stock's top (the faced 1.5 mm); a run starts where the rapid before it ended, 2 mm over the stock at most.
    assert cuts[:, 2].max() <= 30.0 + 1.5 + 2.0 + 1e-6


class TestRoute:
    """POST /cam/generate: the key, the inputs, a STEP file in and programs out."""

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        with TestClient(main.app) as test_client:       # started, so the upload checker is in place
            yield test_client, main
        main.limiter.enabled = True

    @staticmethod
    def step_bytes(tmp_path_factory) -> bytes:
        from OCC.Core.IFSelect import IFSelect_RetDone  # type: ignore
        from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer  # type: ignore
        path = tmp_path_factory.mktemp("cam") / "block.step"
        w = STEPControl_Writer()
        w.Transfer(_block(), STEPControl_AsIs)
        assert w.Write(str(path)) == IFSelect_RetDone
        return path.read_bytes()

    def post(self, client, body, headers=None, **form):
        test_client, main = client
        return test_client.post("/cam/generate", headers={"X-API-Key": main._CAD_API_KEY} if headers is None else headers,
                                data={"material": "steel", **form}, files={"file": ("block.step", body, "application/octet-stream")})

    def test_generates_the_setups_from_a_step_file(self, client, tmp_path_factory):
        r = self.post(client, self.step_bytes(tmp_path_factory))
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["version"] == "cam-gen-1"
        assert [p["name"] for p in body["programs"]][:2] == ["SETUP 1 - TOP", "SETUP 2 - BOTTOM, FLIPPED"]
        assert all(read_frame(p["gcode"]) is not None for p in body["programs"])

    def test_refuses_without_the_key_and_with_a_wrong_input(self, client, tmp_path_factory):
        body = self.step_bytes(tmp_path_factory)
        assert self.post(client, body, headers={}).status_code in (401, 403)
        assert self.post(client, body, material="wood").status_code == 422
        assert self.post(client, body, max_rpm="10").status_code == 422


def test_two_holes_on_one_axis_line_are_two_holes_not_one_through_the_web():
    from cam.generate import find_holes

    part = BRepPrimAPI_MakeBox(60, 40, 40).Shape()
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(-1, 20, 20), gp_Dir(1, 0, 0)), 3, 16).Shape())    # 15 deep from x = 0
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(61, 20, 20), gp_Dir(-1, 0, 0)), 3, 16).Shape())   # 15 deep from x = 60
    holes, _, _ = find_holes(part, [np.array(v, dtype=float) for v in ((1, 0, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1), (0, 1, 0), (0, -1, 0))])
    assert sorted((round(float(h.entry[0])), round(h.depth, 3), h.through) for h in holes) == [(0, 15.0, False), (60, 15.0, False)]
    out = generate(part, "steel")
    shape = part
    for p in out["programs"]:
        frame = read_frame(p["gcode"])
        for step in parse(p["gcode"], "mill").steps:
            if isinstance(step, Move) and step.kind != "rapid":
                assert not _inside(shape, frame.to_model(np.array(step.end))), (p["name"], step.line)


def test_a_hole_into_a_narrow_cavity_breaks_through_no_further_than_the_gap_and_one_inside_it_is_not_drilled():
    from cam.generate import find_holes

    part = BRepPrimAPI_MakeBox(60, 40, 40).Shape()
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(25, -1, 10), 1, 42, 31).Shape())                          # a 1 mm slot from the top
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(-1, 20, 20), gp_Dir(1, 0, 0)), 3, 26.5).Shape())  # x 0 to 25: into the slot
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(25.5, 10, 20), gp_Dir(1, 0, 0)), 2, 10.5).Shape())  # from the slot, blind
    dirs = [np.array(v, dtype=float) for v in ((1, 0, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1), (0, 1, 0), (0, -1, 0))]
    holes, _, unreachable = find_holes(part, dirs, None, (np.zeros(3), np.array([60.0, 40.0, 40.0])))
    assert unreachable == 1
    (h,) = holes
    assert h.through and h.breakthrough == 0.5         # the gap is 1 mm: the drill's point and 1 mm would reach the slot's far wall
    out = generate(part, "steel")
    assert any("cannot be reached straight" in w for w in out["warnings"])
    for p in out["programs"]:
        frame = read_frame(p["gcode"])
        for step in parse(p["gcode"], "mill").steps:
            if isinstance(step, Move) and step.kind != "rapid":
                assert not _inside(part, frame.to_model(np.array(step.end))), (p["name"], step.line)


def test_the_setup_faces_the_side_most_material_is_reached_from_not_merely_the_thinnest():
    """
    A cup on a flange: a 40 x 40 x 34 box, its open bore (D24, 30 deep) facing +Y, with the box's thinnest direction Z (34). Cut from Z
    the bore is a side feature no top or bottom setup reaches; cut from Y it is a pocket. The setup must face Y.
    """
    part = BRepPrimAPI_MakeBox(40, 36, 34).Shape()
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20, 7, 17), gp_Dir(0, 1, 0)), 12, 30).Shape())
    out = generate(part, "aluminium")
    frame = read_frame(out["programs"][0]["gcode"])
    np.testing.assert_allclose(np.abs(frame.axes[2]), [0.0, 1.0, 0.0], atol=1e-9)
    assert out["unreached_pct"] < 5
