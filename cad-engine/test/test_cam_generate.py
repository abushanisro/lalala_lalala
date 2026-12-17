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
import re

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")
pytest.importorskip("shapely")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore  # noqa: E402
from OCC.Core.BRepClass3d import BRepClass3d_SolidClassifier  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere  # type: ignore  # noqa: E402
from OCC.Core.TopAbs import TopAbs_IN  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # type: ignore  # noqa: E402

from cam.gcode import Move, parse  # noqa: E402
import cam.generate as planner  # noqa: E402
from cam.catalog import MILL_OPERATIONS, ROUGH_MILLING  # noqa: E402
from cam.generate import CUTTING, Thread, ball_stepover, deep_drill, generate, reach, read_frame, surface_faces  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402

MACHINE = MachineLimits(rapid_mm_min=30000, max_feed_mm_min=10000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                        tool_change_s=5.0, block_rate_per_s=None)


def _cut(a, b):
    return BRepAlgoAPI_Cut(a, b).Shape()


def _fuse(a, b):
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse
    return BRepAlgoAPI_Fuse(a, b).Shape()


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
    # The block's D8 holes run 4 x D deep: a long drill at 4 x D's data (DEEP_DRILL_REDUCTION).
    assert labels == ["FACE", "ROUGH Z-LEVEL", "REST ROUGH Z-LEVEL", "FINISH WALLS AND FLOORS", "SPOT DRILL", "DRILL D8 LONG 4XD"]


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
            if kinds.get(tool) in ("drill", "spot", "tap"):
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
    assert out["holes"] == {"drilled": 5, "found": 5, "tapped": 0}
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
    assert any("tool makers' metric tables" in a for a in out["assumptions"])
    assert any("tapping" in w for w in out["warnings"])
    assert out["volumes_mm3"]["to_remove"] == pytest.approx(out["volumes_mm3"]["stock"] - out["volumes_mm3"]["part"], abs=1)
    assert 0 <= out["unreached_pct"] < 10


def test_unknown_material_is_cut_as_steel_and_said():
    out = generate(BRepPrimAPI_MakeBox(60, 40, 20).Shape(), "unobtainium")
    assert out["material_group"] == "steel"
    # Said as a warning, where a person sees it, not among the assumptions.
    assert any("unobtainium" in w and "assumption" in w for w in out["warnings"])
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
        assert body["version"] == planner.VERSION == "cam-gen-23"
        # What each operation is travels with its program through the route, one entry for each tool call.
        assert all(o["operation"] in MILL_OPERATIONS for p in body["programs"] for o in p["operations"])
        assert all(len(p["operations"]) == p["gcode"].count(" M06") for p in body["programs"])
        assert [p["name"] for p in body["programs"]][:2] == ["SETUP 1 - TOP", "SETUP 2 - BOTTOM, FLIPPED"]
        assert all(read_frame(p["gcode"]) is not None for p in body["programs"])

    def test_refuses_without_the_key_and_with_a_wrong_input(self, client, tmp_path_factory):
        body = self.step_bytes(tmp_path_factory)
        assert self.post(client, body, headers={}).status_code in (401, 403)
        assert self.post(client, body, material="wood").status_code == 422
        assert self.post(client, body, max_rpm="10").status_code == 422
        assert self.post(client, body, threads="not json").status_code == 422
        assert self.post(client, body, stock_mm="[1, 2]").status_code == 422
        assert self.post(client, body, precision="[1]").status_code == 422
        assert self.post(client, body, precision='{"ra_um": -1}').status_code == 422
        assert self.post(client, body, threads='[{"size": "M8", "nominal_mm": 8, "pitch_mm": 9, "count": 4}]').status_code == 422

    def test_taps_the_threads_the_drawing_calls_for(self, client, tmp_path_factory):
        """The block's four D8 through holes are an M8's major diameter: drilled at 6.8 and tapped."""
        r = self.post(client, self.step_bytes(tmp_path_factory),
                      threads='[{"size": "M8x1.25", "nominal_mm": 8, "pitch_mm": 1.25, "count": 4}]')
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["holes"]["tapped"] == 4
        assert "TAP M8x1.25" in body["programs"][0]["gcode"] and "DRILL D6.8" in body["programs"][0]["gcode"]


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


# ----------------------------------------------------------------------------------------------------- cutting data, cutters, tapping

def test_cutting_data_are_the_tool_makers_metric_values_held_to_the_spindle(block):
    """Aluminium: a D20 end mill at the table's 610 m/min would turn 9,708 rpm; a D10 19,417, held to the machine's 12,000."""
    _shape, out = block
    by_label = {t["label"]: t for t in out["tools"]}
    rough = next(t for t in out["tools"] if t["kind"] == "end")
    d = rough["diameter_mm"]
    rpm = min(12000, 610 * 1000 / (math.pi * d))
    assert rough["rpm"] == round(rpm)
    assert rough["vc"] == pytest.approx(rpm * math.pi * d / 1000, abs=0.1)
    assert rough["ap"] == pytest.approx(min(1.0 * d, 25.0)) and rough["ae"] == pytest.approx(0.5 * d)
    power_cap = 15 * 0.8 / 0.0114 * 1000 / (rough["ap"] * rough["ae"])           # an assumed 15 kW spindle, aluminium's unit power
    assert rough["feed_mm_min"] == pytest.approx(min(10000, rpm * 3 * rough["fz"], power_cap), abs=1)
    finish = next(t for t in out["tools"] if t["kind"] == "finish")
    assert finish["fz"] < rough["fz"]                     # finishing at 70% of the roughing chip of its own size
    # D8 between the table's D6 0.18 and D10 0.28; its holes are 4 x D deep, so speed and feed less 10% each.
    drill = by_label["DRILL D8 LONG 4XD"]
    assert drill["fz"] == pytest.approx((0.18 + (0.28 - 0.18) * 2 / 4) * 0.9, abs=1e-3)
    assert drill["rpm"] == round(min(12000, 200 * 0.9 * 1000 / (math.pi * 8)))
    # A drill's table value is a feed a revolution: its two lips are not counted again (that doubled every drill's and spot drill's feed).
    assert abs(drill["feed_mm_min"] - drill["rpm"] * drill["fz"]) <= 1
    spot = next(t for t in out["tools"] if t["kind"] == "spot")
    assert abs(spot["feed_mm_min"] - spot["rpm"] * spot["fz"]) <= 1


def test_every_material_group_has_the_whole_table():
    for group, c in CUTTING.items():
        assert {"vc", "fz", "ap", "ae", "flutes", "drill_vc", "drill_f", "face_vc", "face_fz", "tap_vc"} <= set(c), group
        assert [d for d, _ in c["fz"]] == sorted(d for d, _ in c["fz"]), group
        assert all(b[1] >= a[1] for a, b in zip(c["fz"], c["fz"][1:])), group       # a bigger cutter takes a bigger chip


def _slotted_block():
    """100 x 60 x 40 with a 12 mm wide slot 30 deep along its length: most of the material to remove is in the slot."""
    part = BRepPrimAPI_MakeBox(100, 60, 40).Shape()
    return _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(-1, 24, 10), 102, 12, 31).Shape())


def test_a_slot_narrower_than_the_roughing_cutter_is_rest_roughed_at_the_rest_cutters_own_depth():
    """
    A D20 cannot enter the 12 mm slot: the slot is roughed by a cutter that fits it, level by level at that cutter's own depth of cut
    (at the D20's 20 mm levels a D10 would cut twice its depth).
    """
    out = generate(_slotted_block(), "steel")
    tools = {t["number"]: t for t in out["tools"]}
    rough = next(t for t in out["tools"] if t["kind"] == "end")
    assert any(a.startswith(f"roughing with a D{rough['diameter_mm']:g} end mill") for a in out["assumptions"])
    prog = parse(out["programs"][0]["gcode"], "mill")
    for o in prog.operations:
        if not o.label.startswith(("ROUGH", "REST ROUGH")):
            continue
        tool = tools[int(o.tool)]
        assert tool["diameter_mm"] + 2 * 0.3 <= 12 or o.label.startswith("ROUGH")      # what roughs the slot fits in it
        zs = sorted({round(m.end[2], 3) for m in prog.steps if isinstance(m, Move) and m.op == o.index and m.kind == "feed"
                     and m.start[2] == m.end[2]}, reverse=True)
        steps = [a - b for a, b in zip([0.0, *zs], zs)]
        assert zs and max(steps) <= tool["ap"] + 1e-3, (o.label, tool["ap"], steps)
    rest = next(o for o in prog.operations if o.label.startswith("REST ROUGH"))
    floor = min(m.end[2] for m in prog.steps if isinstance(m, Move) and m.op == rest.index and m.kind == "feed")
    assert floor == pytest.approx(-30.0 + 0.2, abs=0.01)     # down to the slot's floor, leaving the floor allowance


def test_an_open_part_is_roughed_with_a_big_cutter(block):
    _shape, out = block
    assert next(t for t in out["tools"] if t["kind"] == "end")["diameter_mm"] >= 16


def _pocket_with_small_corners():
    """A 60 x 40 pocket 10 deep whose corners are R2 (cylinders of the corner radius)."""
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    tool = BRepPrimAPI_MakeBox(gp_Pnt(20, 20, 20), 60, 40, 11).Shape()
    fillet = BRepFilletAPI_MakeFillet(tool)
    exp = TopExp_Explorer(tool, TopAbs_EDGE)
    while exp.More():
        e = topods.Edge(exp.Current())
        c = BRepAdaptor_Curve(e)
        p, q = c.Value(c.FirstParameter()), c.Value(c.LastParameter())
        if abs(p.X() - q.X()) < 1e-6 and abs(p.Y() - q.Y()) < 1e-6:      # the four vertical edges
            fillet.Add(2.0, e)
        exp.Next()
    return _cut(BRepPrimAPI_MakeBox(100, 80, 30).Shape(), fillet.Shape())


def test_walls_are_finished_with_a_big_cutter_and_only_the_corners_with_a_small_one():
    out = generate(_pocket_with_small_corners(), "aluminium")
    top = nc_program_time(out["programs"][0]["gcode"], MACHINE, "mill")
    ops = {o["label"].split(" - ")[0]: o for o in top["operations"]}
    finish = ops["FINISH WALLS AND FLOORS"]
    corners = ops["REST FINISH CORNERS"]
    tools = {t["label"]: t for t in out["tools"]}
    assert "D3" in corners["label"] and tools[corners["label"].split(" - ")[1]]["diameter_mm"] == 3       # fits R2 x 0.95 x 2 = 3.8
    assert tools[finish["label"].split(" - ")[1]]["diameter_mm"] >= 8
    assert corners["cutting_mm"] < finish["cutting_mm"]      # the corner cutter cleans the corners, it does not re-finish the walls
    shape = _pocket_with_small_corners()
    frame = read_frame(out["programs"][0]["gcode"])
    prog = parse(out["programs"][0]["gcode"], "mill")
    op = next(o.index for o in prog.operations if o.label.startswith("REST FINISH CORNERS"))
    for m in prog.steps:
        if isinstance(m, Move) and m.op == op and m.kind != "rapid":
            for k in range(8):
                a = 2.0 * math.pi * k / 8
                q = np.array([m.end[0] + 1.45 * math.cos(a), m.end[1] + 1.45 * math.sin(a), m.end[2] + 0.05])
                assert not _inside(shape, frame.to_model(q)), (m.line, q)


def _tapped_block():
    """80 x 60 x 20: four D5.0 holes 15 deep (an M6's tap drill) and two D10 through holes drawn at an M10's major diameter."""
    part = BRepPrimAPI_MakeBox(80, 60, 20).Shape()
    for x, y in ((15, 15), (65, 15), (15, 45), (65, 45)):
        part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, 5), gp_Dir(0, 0, 1)), 2.5, 16).Shape())
    for x in (30, 50):
        part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, 30, -1), gp_Dir(0, 0, 1)), 5, 22).Shape())
    return part


def test_the_drawings_threads_are_drilled_at_the_tap_drill_and_tapped():
    threads = [Thread("M6", 6.0, 1.0, 4), Thread("M10", 10.0, 1.5, 2), Thread("M4", 4.0, 0.7, 3)]
    out = generate(_tapped_block(), "steel", 12000, 10000, threads)
    assert out["holes"]["tapped"] == 6
    gcode = out["programs"][0]["gcode"]
    labels = [o["label"].split(" - ")[0] for o in nc_program_time(gcode, MACHINE, "mill")["operations"]]
    assert labels[-5:] == ["SPOT DRILL", "DRILL D5", "DRILL D8.5", "TAP M6", "TAP M10"]
    taps = [ln for ln in gcode.splitlines() if ln.startswith("G98 G84")]
    assert len(taps) == 6
    m6 = next(t for t in out["tools"] if t["label"] == "TAP M6")
    rpm = min(3000, 12 * 1000 / (math.pi * 6))
    assert m6["rpm"] == round(rpm) and m6["pitch"] == 1.0
    assert all(float(ln.rsplit("F", 1)[1]) == pytest.approx(m6["rpm"] * 1.0) for ln in taps[:4])     # 1.0 mm a revolution
    # A blind M6 in a 15 mm hole is tapped two pitches short of the bottom: 13 mm from the top face.
    assert all(" Z-13.0 " in ln for ln in taps[:4]), taps[:4]
    assert any("3 x M4" in w for w in out["warnings"])                        # no hole of an M4 in the model
    timed = nc_program_time(gcode, MACHINE, "mill")
    assert timed["complete"]
    assert next(o for o in timed["operations"] if o["label"].startswith("TAP M6"))["holes"] == 4


def test_the_models_tapped_holes_are_tapped_at_their_own_drill_even_a_thread_inserts_wider_one():
    """An M6 thread insert's holes are drilled at 6.5 mm, wider than an M6's 6 mm: read from the model, they are matched at that size."""
    part = BRepPrimAPI_MakeBox(80, 60, 20).Shape()
    for x, y in ((15, 15), (65, 15), (15, 45), (65, 45)):
        part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, 5), gp_Dir(0, 0, 1)), 3.25, 16).Shape())
    assert generate(part, "steel", 12000, 10000, [Thread("M6", 6.0, 1.0, 4)])["holes"]["tapped"] == 0     # the callout's window misses it
    out = generate(part, "steel", 12000, 10000, [Thread("M6×1.0", 6.0, 1.0, 4, None, 6.5)])
    assert out["holes"]["tapped"] == 4
    labels = [o["label"].split(" - ")[0] for o in nc_program_time(out["programs"][0]["gcode"], MACHINE, "mill")["operations"]]
    assert "DRILL D6.5" in labels and labels[-1].startswith("TAP M6")
    assert any("4 holes tapped" in a and "the model's analysis" in a for a in out["assumptions"])


def test_no_drawing_says_tapping_is_not_generated_and_an_empty_one_says_none_called_for():
    assert any("no drawing was read" in w for w in generate(_tapped_block(), "steel")["warnings"])
    out = generate(_tapped_block(), "steel", 12000, 10000, [])
    assert out["holes"]["tapped"] == 0
    assert any("calls for no tapped thread" in a for a in out["assumptions"])


def test_a_cutter_slows_down_as_it_reaches_deeper_and_none_cuts_beyond_ten_diameters():
    assert reach(30, 10) == (1.0, 1.0)                       # 3 x D: full data
    assert reach(35, 10) == (0.85, 1.0)                      # to 4 x D: feed 85%
    assert reach(55, 10) == (0.70, 1.0)
    assert reach(75, 10) == (0.60, 0.5)                      # to 8 x D: depth of cut halved
    assert reach(95, 10) == (pytest.approx(0.375), 0.5)      # to 10 x D: feed 50% at 75% speed
    assert reach(101, 10) is None


def test_a_deep_cavity_open_only_on_top_is_cut_by_slower_then_longer_reaching_cutters():
    """A 200 x 200 x 320 block with a 150 x 150 pocket 300 deep from the top, closed below: the D25 reaches 250 mm at most."""
    part = _cut(BRepPrimAPI_MakeBox(200, 200, 320).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(25, 25, 20), 150, 150, 301).Shape())
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    ops = nc_program_time(out["programs"][0]["gcode"], MACHINE, "mill")["operations"]
    labels = [o["label"] for o in ops]
    assert any("ROUGH Z-LEVEL - LONG REACH D32" in x for x in labels), labels        # below 250 mm: an indexable D32 on an extension
    assert any("FINISH WALLS AND FLOORS - LONG REACH" in x for x in labels), labels  # the deep walls take a cutter that reaches them
    feeds = {float(ln.rsplit(" F", 1)[1]) for ln in out["programs"][0]["gcode"].splitlines() if ln.startswith("G01") and " F" in ln}
    rough = next(t for t in out["tools"] if t["label"] == "END MILL D25")
    assert any(f < rough["feed_mm_min"] * 0.6 for f in feeds)                          # deep in, the D25 cuts at half its feed or less
    assert any("10 x D" in a for a in out["assumptions"])


def test_the_programs_cut_from_the_bought_piece_with_its_thick_faces_roughed_first():
    """A 100 x 80 x 20 block bought as a 110 x 90 x 40 piece: 5 mm a side and 10 mm on the top and the bottom face."""
    part = BRepPrimAPI_MakeBox(100, 80, 20).Shape()
    out = generate(part, "aluminium", 12000, 10000, [], 30.0, [40, 110, 90])
    assert out["stock_mm"] == [110.0, 90.0, 40.0]
    assert out["volumes_mm3"]["stock"] == pytest.approx(110 * 90 * 40)
    labels = [o["label"] for o in nc_program_time(out["programs"][0]["gcode"], MACHINE, "mill")["operations"]]
    assert labels[0].startswith("ROUGH THE STOCK'S FACE") and labels[1].startswith("FACE")
    assert any("110 x 90 x 40 mm piece" in a for a in out["assumptions"])
    # A piece too small for the part is not cut from: the box with its allowances, and a warning.
    small = generate(part, "aluminium", 12000, 10000, [], 30.0, [50, 50, 50])
    assert small["stock_mm"] == [104.0, 84.0, 23.0]
    assert any("does not hold the part" in w for w in small["warnings"])


def test_a_deep_hole_is_drilled_slower_by_its_depth_from_a_pilot_and_one_too_deep_is_not_drilled():
    """Mitsubishi's reduction rows, stepwise; a D10 hole 150 deep (15 x D) from a 2 x D pilot; a D5 hole 200 deep (40 x D) not drilled."""
    assert deep_drill(25, 10) == (0.0, 1.0, 1.0)
    assert deep_drill(45, 10) == pytest.approx((4.0, 0.9, 0.9))
    assert deep_drill(185, 10) == pytest.approx((15.0, 0.6, 0.7))
    assert deep_drill(400, 10) == pytest.approx((20.0, 0.6, 0.55))
    block = BRepPrimAPI_MakeBox(gp_Pnt(-60, -60, 0), 120.0, 120.0, 150.0).Shape()
    deep = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 5.0, 150.0).Shape()
    part = BRepAlgoAPI_Cut(block, deep).Shape()
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    gcode = out["programs"][0]["gcode"]
    labels = [o["label"] for o in nc_program_time(gcode, MACHINE, "mill")["operations"]]
    assert "PILOT DRILL D10 - 2XD - DRILL D10" in labels and any(l.startswith("DRILL D10 LONG 15XD") for l in labels)
    long_drill = next(t for t in out["tools"] if t["label"] == "DRILL D10 LONG 15XD")
    full = next(t for t in out["tools"] if t["label"] == "DRILL D10")
    assert long_drill["rpm"] == pytest.approx(full["rpm"] * 0.6, abs=1) and long_drill["fz"] == pytest.approx(full["fz"] * 0.7, abs=1e-3)
    assert "G83" in gcode
    thin = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(gp_Pnt(-60, -60, 0), 120.0, 120.0, 200.0).Shape(),
                           BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 2.5, 200.0).Shape()).Shape()
    too = generate(thin, "aluminium", 12000, 10000, [], 30.0)
    assert any("deeper than 30 x their diameter" in n for n in too["not_generated"])


def _labels(out, name_part):
    prog = next(p for p in out["programs"] if name_part in p["name"])
    return [o["label"] for o in nc_program_time(prog["gcode"], MACHINE, "mill")["operations"]]


def test_a_pocket_only_the_side_sees_is_roughed_and_finished_from_that_side():
    """A 100 x 100 x 60 block with a 30 deep, 40 wide, 20 high pocket into its +X face and one into its +Y face, between its top and
    bottom faces: whichever direction the top setup takes, one pocket is the side's."""
    block = BRepPrimAPI_MakeBox(100.0, 100.0, 60.0).Shape()
    pockets = [BRepPrimAPI_MakeBox(gp_Pnt(70.0, 30.0, 20.0), 40.0, 40.0, 20.0).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(30.0, 70.0, 20.0), 40.0, 40.0, 20.0).Shape()]
    out = generate(BRepAlgoAPI_Cut(BRepAlgoAPI_Cut(block, pockets[0]).Shape(), pockets[1]).Shape(), "aluminium", 12000, 10000, [], 30.0)
    side = next(p["name"] for p in out["programs"] if "ROUGH FROM THE SIDE" in p["gcode"])
    labels = _labels(out, side)
    assert any(l.startswith("ROUGH FROM THE SIDE") for l in labels) and any(l.startswith("FINISH FROM THE SIDE") for l in labels)
    # Without the side setup 17.8% stayed uncut; what is left is the pockets' sharp inside corners, which no round cutter clears.
    assert out["unreached_pct"] < 10.0, out["not_generated"]


def test_a_side_bore_wider_than_a_drill_is_milled_in_helices_and_a_deep_through_one_from_both_ends():
    """D40 bores across a 120 cube along X and along Y (one is a side bore, whichever way is up), milled from one end; and D40 bores
    across a 400 x 400 x 120 plate, past every cutter's reach from one end (a D32's 320 mm), milled half from each end."""
    def crossed(size: float, height: float):
        part = BRepPrimAPI_MakeBox(size, size, height).Shape()
        for d in (gp_Dir(1, 0, 0), gp_Dir(0, 1, 0)):          # at two heights: the bores do not cross
            start = gp_Pnt(-1, size / 2, height / 3) if d.X() else gp_Pnt(size / 2, -1, 2 * height / 3)
            part = BRepAlgoAPI_Cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(start, d), 20.0, size + 2.0).Shape()).Shape()
        return part
    out = generate(crossed(120.0, 120.0), "aluminium", 12000, 10000, [], 30.0)
    labels = _labels(out, next(p["name"] for p in out["programs"] if "HELICAL BORE" in p["gcode"]))
    assert any(l.startswith("HELICAL BORE - ROUGH") for l in labels) and any(l.startswith("HELICAL BORE - FINISH") for l in labels)
    assert not any("side bores" in n for n in out["not_generated"])
    both = generate(crossed(400.0, 120.0), "aluminium", 12000, 10000, [], 30.0)
    # The plate's longer bore runs along the top setup's direction then (milled as a pocket); the other is milled from both of its ends.
    bored_from = sorted(p["name"].split()[-1] for p in both["programs"] if "HELICAL BORE" in p["gcode"])
    assert bored_from in (["+X", "-X"], ["+Y", "-Y"]), bored_from
    assert not any("side bores" in n for n in both["not_generated"])


def test_an_angled_hole_is_drilled_in_an_indexed_setup_along_its_axis():
    """A D8 hole at 30 degrees from the top, through a 100 x 100 x 40 block."""
    block = BRepPrimAPI_MakeBox(gp_Pnt(-50, -50, 0), 100.0, 100.0, 40.0).Shape()
    a = math.radians(30.0)
    hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(-30 * math.sin(a), 0, -10 * math.cos(a)), gp_Dir(math.sin(a), 0, math.cos(a))), 4.0, 80.0).Shape()
    out = generate(BRepAlgoAPI_Cut(block, hole).Shape(), "aluminium", 12000, 10000, [], 30.0)
    names = [p["name"] for p in out["programs"]]
    assert any("INDEXED, TILTED 30.0 DEG" in n for n in names), names
    assert any(l.startswith("DRILL D8") for l in _labels(out, "INDEXED"))
    assert not any("angled holes" in n for n in out["not_generated"])


def test_a_ball_noses_stepover_leaves_the_cusp_of_the_finish_asked():
    """Ra 3.2 um: a cusp of 4 x Ra = 12.8 um; a D12 ball (R6) steps 2 sqrt(2 x 6 x 0.0128 - 0.0128^2) = 0.783 mm."""
    assert ball_stepover(12.0, 3.2) == pytest.approx(0.7834, abs=1e-3)
    assert ball_stepover(20.0, 3.2) > ball_stepover(12.0, 3.2) > ball_stepover(12.0, 1.6)


def test_a_dish_is_semi_finished_and_finished_with_a_ball_nose_and_drill_points_are_not_surfaces():
    """A 120 x 120 x 60 block with a R60 spherical dish 30 deep in its top, and a D10 blind hole with a 118 degree point."""
    block = BRepPrimAPI_MakeBox(gp_Pnt(-60, -60, 0), 120.0, 120.0, 60.0).Shape()
    dish = BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, 90.0), 60.0).Shape()
    part = BRepAlgoAPI_Cut(block, dish).Shape()
    kinds = [k for _f, k, _r in surface_faces(part, np.array([0.0, 0.0, 1.0]))]
    assert kinds == ["free-form"], kinds
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    labels = [o["label"] for o in nc_program_time(out["programs"][0]["gcode"], MACHINE, "mill")["operations"]]
    assert any(l.startswith("SEMI-FINISH 3D SURFACES - BALL NOSE D20") for l in labels), labels
    assert any(l.startswith("FINISH 3D SURFACES - BALL NOSE D20") for l in labels), labels
    assert any("finished to Ra 3.2 um" in a for a in out["assumptions"])
    cone = BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(0, 0, 10.0), gp_Dir(0, 0, -1)), 5.0, 0.0, 5.0 / math.tan(math.radians(59.0))).Shape()
    drilled = BRepAlgoAPI_Cut(BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 10.0), gp_Dir(0, 0, 1)), 5.0, 51.0).Shape()).Shape(),
                              cone).Shape()
    assert surface_faces(drilled, np.array([0.0, 0.0, 1.0])) == []


def test_an_inclined_plane_is_faced_flat_in_a_setup_square_to_it():
    """A 100 x 100 x 50 block with a corner cut off by a plane square to (1, 1, 1): inclined from every setup direction."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace  # type: ignore
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeHalfSpace  # type: ignore
    from OCC.Core.gp import gp_Pln  # type: ignore
    block = BRepPrimAPI_MakeBox(100.0, 100.0, 50.0).Shape()
    n = gp_Dir(1, 1, 1)
    plane = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(100 - 25, 100 - 25, 50 - 25), n), -500, 500, -500, 500).Face()
    corner = BRepPrimAPI_MakeHalfSpace(plane, gp_Pnt(200, 200, 200)).Solid()
    out = generate(BRepAlgoAPI_Cut(block, corner).Shape(), "aluminium", 12000, 10000, [], 30.0)
    tilted = [p for p in out["programs"] if "INDEXED" in p["name"]]
    assert tilted and "FACE THE INCLINED PLANE" in tilted[0]["gcode"], [p["name"] for p in out["programs"]]
    assert "TILTED 54.7 DEG" in tilted[0]["name"]


def test_the_spindles_power_holds_the_roughing_removal_rate_down():
    part = _slotted_block()
    small = generate(part, "aluminium", 12000, 10000, [], 5.0)
    big = generate(part, "aluminium", 12000, 10000, [], 40.0)
    assumed = generate(part, "aluminium", 12000, 10000, [])
    rate = lambda out, d: next(t["ap"] * t["ae"] * t["feed_mm_min"] for t in out["tools"] if t["kind"] == "end" and t["diameter_mm"] == d)
    d = next(t["diameter_mm"] for t in small["tools"] if t["kind"] == "end")
    assert rate(small, d) <= 5.0 * 0.8 / 0.0114 * 1000 + 1
    assert any("5 kW spindle x 80%" in a for a in small["assumptions"])
    assert any("15 kW spindle (assumed: the machine states none)" in a for a in assumed["assumptions"])
    assert sum(t["feed_mm_min"] for t in big["tools"] if t["kind"] == "end") >= sum(t["feed_mm_min"] for t in small["tools"] if t["kind"] == "end")


def _edged_block():
    """A 100 x 80 x 30 block: a 2 mm 45 degree chamfer along its top edge at y = 0, a R2 round along its top edge at y = 80, a D8 hole
    countersunk to D16 at (30, 40) and a D5 hole countersunk to D9 at (70, 40), both through."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace  # type: ignore
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeHalfSpace  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.gp import gp_Pln  # type: ignore
    part = BRepPrimAPI_MakeBox(100.0, 80.0, 30.0).Shape()
    fillet = BRepFilletAPI_MakeFillet(part)
    exp = TopExp_Explorer(part, TopAbs_EDGE)
    while exp.More():
        e = topods.Edge(exp.Current())
        exp.Next()
        c = BRepAdaptor_Curve(e)
        a, b = c.Value(c.FirstParameter()), c.Value(c.LastParameter())
        if abs(a.Y() - 80) < 1e-6 and abs(b.Y() - 80) < 1e-6 and abs(a.Z() - 30) < 1e-6 and abs(b.Z() - 30) < 1e-6:
            fillet.Add(2.0, e)
    part = fillet.Shape()
    plane = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(50, 0, 28), gp_Dir(0, -1, 1)), -500, 500, -500, 500).Face()
    part = BRepAlgoAPI_Cut(part, BRepPrimAPI_MakeHalfSpace(plane, gp_Pnt(50, -50, 80)).Solid()).Shape()
    for x, r, wide in ((30.0, 4.0, 8.0), (70.0, 2.5, 4.5)):
        part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, 40, -1), gp_Dir(0, 0, 1)), r, 32).Shape())
        part = _cut(part, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(x, 40, 30.0 - (wide - r)), gp_Dir(0, 0, 1)), r, wide + 0.5, wide + 0.5 - r).Shape())
    return part


def test_chamfers_countersinks_and_rounds_are_cut_by_edge_tools():
    from cam.generate import _Outside, edge_faces
    part = _edged_block()
    kinds = sorted((k, round(w, 1)) for _f, k, w in edge_faces(part, _Outside(part), np.eye(3)))
    assert ("chamfer", 2.8) in kinds and ("round", 2.0) in kinds, kinds
    assert sum(1 for k, _w in kinds if k == "chamfer") == 3, kinds              # the bevel and both countersinks
    assert surface_faces(part, np.array([0.0, 0.0, 1.0])) == []                # none of them a 3D surface
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    names = [p["name"] for p in out["programs"]]
    # The setup is chosen by what it reaches: the edges are cut from whichever of the top or bottom setup looks at them.
    labels = [l for n in names for l in _labels(out, n)]
    assert any(l.startswith("CHAMFER EDGES - CHAMFER MILL D10") for l in labels), labels     # the bevel and the D16 countersink
    assert any(l.startswith("ROUND EDGES - CORNER ROUNDING R2") for l in labels), labels
    assert any("1 hole countersinks up to D10 (90 degree) made by the spot drill" in a for a in out["assumptions"]), out["assumptions"]
    # The D9 countersink: the spot drill's point the D5 hole's radius below the hole's top (the countersink's narrow end, 2 mm down) is
    # 4.5 mm below the face, so its 90 degree cone is 9 wide there.
    spot = next(p for p in out["programs"] if "SPOT DRILL" in p["gcode"])["gcode"]
    assert re.search(r"G81 X72\.0 Y42\.0 Z-4\.5 ", spot), spot[spot.find("SPOT DRILL"):][:400]
    assert not any("chamfers or rounds" in g for g in out["not_generated"]), out["not_generated"]


def test_a_floor_near_the_bottom_keeps_the_bottoms_level_and_every_floor_its_own():
    """A 100 x 80 x 16 plate with a pocket 10 deep (its floor 6 mm over the bottom), a second pocket 13 deep beside it (3 mm under the
    first's floor) and a 20 x 20 window through. A floor took the levels within 0.3 x ap away, the bottom's and the other floor's
    among them: the window's last 6 mm and the deeper pocket were never cut (a plate read 24% not reached)."""
    part = BRepPrimAPI_MakeBox(100.0, 80.0, 16.0).Shape()
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(10, 20, 6), 30, 40, 11).Shape())
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(45, 20, 3), 20, 40, 14).Shape())
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(72, 30, -1), 20, 20, 18).Shape())
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    assert out["unreached_pct"] < 2.0, (out["unreached_pct"], out["volumes_mm3"])
    from cam.generate import _floors, _levels, _mesh
    tris, _ = _mesh(part, 0.05)
    tris = tris - np.array([0.0, 0.0, 16.0])
    levels = _levels(tris, 16.0, 25.0, 25.0)
    assert {-10.0, -13.0, -16.0} <= set(levels), levels


def _ops(out):
    return [(p["name"], o["label"]) for p in out["programs"] for o in nc_program_time(p["gcode"], MACHINE, "mill")["operations"]]


def test_without_a_drawing_nothing_is_reamed_and_the_result_says_so(block):
    _shape, out = block
    assert not any(l.startswith(("REAM", "FINE BORE", "SEMI-FINISH WALLS")) for _n, l in _ops(out))
    assert any(a.startswith("no drawing tolerance or finish was read") for a in out["assumptions"])


def test_a_hole_the_drawing_tolerances_is_drilled_undersize_and_reamed():
    """The block's four D8 holes toleranced to a 0.02 band: drilled D7.8 (0.2 left on the diameter), then reamed D8 in and out (G85)."""
    out = generate(_block(), "aluminium", 12000, 10000, [], 30.0, None, {"holes": [{"diameter": 8.0, "span": 0.02}]})
    labels = [l for _n, l in _ops(out)]
    assert any(l.startswith("REAM D8") for l in labels), labels
    assert any(l.startswith("DRILL D7.8") for l in labels) and not any(l.startswith("DRILL D8 ") or l == "DRILL D8 - DRILL D8" for l in labels), labels
    top = out["programs"][0]["gcode"]
    assert top.count("G98 G85") == 4
    assert any("4 holes drilled undersize" in a for a in out["assumptions"]), out["assumptions"]
    # A hole with a loose band is drilled as before; a toleranced size the model has no hole of is said.
    loose = generate(_block(), "aluminium", 12000, 10000, [], 30.0, None, {"holes": [{"diameter": 8.0, "span": 0.2}, {"diameter": 9.5, "span": 0.01}]})
    assert not any(l.startswith("REAM") for _n, l in _ops(loose))
    assert any("match no hole of the model, not reamed: D9.5" in w for w in loose["warnings"]), loose["warnings"]


def test_the_tightest_tolerance_of_a_reamed_hole_reams_the_smallest_plain_holes():
    out = generate(_block(), "aluminium", 12000, 10000, [], 30.0, None, {"tightest_mm": 0.04, "ream_smallest": True})
    labels = [l for _n, l in _ops(out)]
    assert any(l.startswith("REAM D6") for l in labels), labels                          # the D6 side hole is the smallest
    assert not any(l.startswith("REAM D8") for l in labels)


def test_a_tight_tolerance_or_a_fine_finish_semi_finishes_walls_and_floors():
    plain = generate(_block(), "aluminium", 12000, 10000, [], 30.0, None, {"tightest_mm": 0.05})
    tight = generate(_block(), "aluminium", 12000, 10000, [], 30.0, None, {"tightest_mm": 0.02})
    fine = generate(_block(), "aluminium", 12000, 10000, [], 30.0, None, {"ra_um": 0.8})
    assert not any(l.startswith("SEMI-FINISH WALLS") for _n, l in _ops(plain))
    for out in (tight, fine):
        labels = [l for _n, l in _ops(out)]
        i = next(i for i, l in enumerate(labels) if l.startswith("SEMI-FINISH WALLS AND FLOORS"))
        assert labels[i + 1].startswith("FINISH WALLS AND FLOORS"), labels
    t = lambda out: sum(nc_program_time(p["gcode"], MACHINE, "mill")["total_s"] for p in out["programs"])
    assert t(tight) > t(plain)


def test_the_drawings_finish_sets_the_ball_noses_stepover():
    block = BRepPrimAPI_MakeBox(gp_Pnt(-60, -60, 0), 120.0, 120.0, 60.0).Shape()
    part = BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, 90.0), 60.0).Shape()).Shape()
    t = lambda out: sum(nc_program_time(p["gcode"], MACHINE, "mill")["total_s"] for p in out["programs"])
    default = generate(part, "aluminium", 12000, 10000, [], 30.0)
    fine = generate(part, "aluminium", 12000, 10000, [], 30.0, None, {"ra_um": 0.8})
    assert any("finished to Ra 0.8 um (the drawing" in a for a in fine["assumptions"]), fine["assumptions"]
    assert t(fine) > 1.5 * t(default)
    ground = generate(part, "aluminium", 12000, 10000, [], 30.0, None, {"ra_um": 0.2})
    assert any("finer than milling holds" in w for w in ground["warnings"])


def test_a_drilled_step_and_a_truncated_point_are_drill_points_and_a_120_degree_countersink_is_an_edge():
    """A D10 hole 8 deep stepping into a D5 hole through, with the 118 degree cone a drill leaves between them; a D8 blind hole whose
    point stops at D1.7 (a flat tip); a D5 hole countersunk 120 degrees to D9. The step and the tip are the drills'; the countersink is an
    edge."""
    from cam.generate import _Neighbours, _drill_point, edge_faces, _Outside
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.GeomAbs import GeomAbs_Cone
    from OCC.Core.TopAbs import TopAbs_FACE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.TopoDS import topods
    part = BRepPrimAPI_MakeBox(90.0, 40.0, 30.0).Shape()
    h = 2.5 / math.tan(math.radians(59.0))
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(15, 20, -1), gp_Dir(0, 0, 1)), 2.5, 32).Shape())
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(15, 20, 22), gp_Dir(0, 0, 1)), 5.0, 9).Shape())
    part = _cut(part, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(15, 20, 22 - h), gp_Dir(0, 0, 1)), 2.5, 5.0, h).Shape())
    t = (4.0 - 0.85) / math.tan(math.radians(59.0))
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(45, 20, 20), gp_Dir(0, 0, 1)), 4.0, 11).Shape())
    part = _cut(part, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(45, 20, 20 - t), gp_Dir(0, 0, 1)), 0.85, 4.0, t).Shape())
    c = (4.5 - 2.5) / math.tan(math.radians(60.0))
    part = _cut(part, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(75, 20, -1), gp_Dir(0, 0, 1)), 2.5, 32).Shape())
    part = _cut(part, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(75, 20, 30 - c), gp_Dir(0, 0, 1)), 2.5, 4.5 + 0.3 * math.tan(math.radians(60)), c + 0.3).Shape())
    nb = _Neighbours(part)
    verdicts = {}
    exp = TopExp_Explorer(part, TopAbs_FACE)
    while exp.More():
        f = topods.Face(exp.Current()); exp.Next()
        s = BRepAdaptor_Surface(f, True)
        if s.GetType() == GeomAbs_Cone:
            verdicts[round(s.Cone().Location().X())] = _drill_point(f, nb)
    assert verdicts == {15: True, 45: True, 75: False}, verdicts
    kinds = [k for _f, k, _w in edge_faces(part, _Outside(part), np.eye(3))]
    assert kinds == ["chamfer"], kinds


def _rough_s(out):
    return sum(o["total_s"] for p in out["programs"] for o in nc_program_time(p["gcode"], MACHINE, "mill")["operations"]
               if o["label"].startswith("ROUGH Z-LEVEL"))


def test_shelves_in_a_pocket_are_roughed_step_up_not_by_clearing_the_whole_pocket_again_at_each():
    """A 160 x 160 x 40 block with a 140 x 140 pocket 25 deep (one depth of cut), then the same pocket with eight 8 x 8 shelves at eight
    heights along its wall. Each shelf's level clears only what stands over the shelves between it and the next step down (step-up roughing); clearing the
    whole pocket again at every shelf made the roughing about three times as long. Every level still reaches all of it."""
    plain = _cut(BRepPrimAPI_MakeBox(160.0, 160.0, 40.0).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(10, 10, 15), 140, 140, 26).Shape())
    shelved = plain
    for i in range(8):
        shelved = _fuse(shelved, BRepPrimAPI_MakeBox(gp_Pnt(10 + 16 * i, 10, 15), 8, 8, 2.0 + 3.0 * i).Shape())
    a, b = generate(plain, "aluminium", 12000, 10000, [], 30.0), generate(shelved, "aluminium", 12000, 10000, [], 30.0)
    assert b["unreached_pct"] < 2.0, b["unreached_pct"]
    assert _rough_s(b) < 1.3 * _rough_s(a), (_rough_s(a), _rough_s(b))


def _deep_feeds(out, below: float):
    """The feeds of the top program's Z-level roughing moves deeper than `below` mm under the top face, and the roughing cutter's feed."""
    prog = parse(out["programs"][0]["gcode"], "mill")
    rough = next(o.index for o in prog.operations if o.label == "ROUGH Z-LEVEL - END MILL D25")
    feeds = {m.feed for m in prog.steps if isinstance(m, Move) and m.op == rough and m.kind == "feed" and m.end[2] < -below
             and abs(m.end[2] - m.start[2]) < 1e-6}
    return feeds, next(t for t in out["tools"] if t["label"] == "END MILL D25")["feed_mm_min"]


def test_a_cutter_deep_in_a_wide_pocket_cuts_at_full_data_and_in_a_narrow_one_slower():
    """The reach rule counts the cutter's stick-out below its holder: 150 mm down a 300 x 300 pocket the D25's holder goes in after it
    (a standard length, full feed, away from the walls), down a 45 x 45 one it cannot (the holder is 52 mm across): 6 x D, slower."""
    wide = _cut(BRepPrimAPI_MakeBox(400, 400, 170).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(50, 50, 20), 300, 300, 151).Shape())
    feeds, full = _deep_feeds(generate(wide, "aluminium", 12000, 10000, [], 30.0), 140.0)
    assert any(f == pytest.approx(full) for f in feeds), (feeds, full)
    narrow = _cut(BRepPrimAPI_MakeBox(200, 200, 170).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(77.5, 77.5, 20), 45, 45, 151).Shape())
    feeds, full = _deep_feeds(generate(narrow, "aluminium", 12000, 10000, [], 30.0), 140.0)
    assert feeds and all(f < 0.9 * full for f in feeds), (feeds, full)


def test_a_tall_open_ring_is_cut_through_with_no_band_left_between_the_top_and_the_bottom():
    """A ring 300 across, 20 thick, 300 tall, from a block: the top setup reaches down the bore part of the way, the bottom setup cuts
    what the top left (a band between the two was cut by neither), and what is left is measured, not estimated."""
    ring = _cut(BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 150.0, 300.0).Shape(),
                BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -1), gp_Dir(0, 0, 1)), 130.0, 302.0).Shape())
    out = generate(ring, "aluminium", 12000, 10000, [], 30.0)
    assert out["unreached_pct"] < 1.0, out["not_generated"]
    assert not any("material to remove" in n for n in out["not_generated"]), out["not_generated"]
    assert any("stock model" in a for a in out["assumptions"])


def test_an_angled_tapped_hole_is_tapped_in_its_indexed_setup():
    """A D5.0 hole (an M6's tap drill) 15 deep at 30 degrees from the top of a 100 x 100 x 40 block, an M6 on the drawing."""
    block = BRepPrimAPI_MakeBox(gp_Pnt(-50, -50, 0), 100.0, 100.0, 40.0).Shape()
    a = math.radians(30.0)
    axis = gp_Dir(-math.sin(a), 0, -math.cos(a))
    hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(20 * math.sin(a), 0, 40 + 20 * math.cos(a) - 5 * math.cos(a)), axis), 2.5, 20.0).Shape()
    out = generate(BRepAlgoAPI_Cut(block, hole).Shape(), "aluminium", 12000, 10000, [Thread("M6", 6.0, 1.0, 1)], 30.0)
    assert out["holes"]["tapped"] == 1, out["warnings"]
    assert any(l.startswith("TAP M6") for l in _labels(out, "INDEXED")), [p["name"] for p in out["programs"]]
    assert not any("M6" in n for n in out["not_generated"]), out["not_generated"]


def test_spline_fillets_are_edges_not_3d_surfaces():
    """A box's top edges rounded R1.5 and its faces converted to B-splines (as some CAD exports write them): the rounds are still
    rounds, cut by a corner rounding cutter, not free-form 3D surfaces."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert  # type: ignore
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    part = BRepPrimAPI_MakeBox(100.0, 80.0, 30.0).Shape()
    fillet = BRepFilletAPI_MakeFillet(part)
    exp = TopExp_Explorer(part, TopAbs_EDGE)
    while exp.More():
        e = topods.Edge(exp.Current())
        exp.Next()
        c = BRepAdaptor_Curve(e)
        if abs(c.Value(c.FirstParameter()).Z() - 30) < 1e-6 and abs(c.Value(c.LastParameter()).Z() - 30) < 1e-6:
            fillet.Add(1.5, e)
    part = BRepBuilderAPI_NurbsConvert(fillet.Shape(), True).Shape()
    assert surface_faces(part, np.array([0.0, 0.0, 1.0])) == []
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    labels = [l for p in out["programs"] for l in _labels(out, p["name"])]
    assert any(l.startswith("ROUND EDGES - CORNER ROUNDING R1.5") for l in labels), labels
    assert not any("3D surfaces" in n or "chamfers or rounds" in n for n in out["not_generated"]), out["not_generated"]


def test_the_height_map_sees_the_highest_point_within_a_radius_never_lower():
    """A 100 x 100 x 10 plate with a 20 x 20 post 40 tall in its middle (x, y 40..60): 10 mm off the post a radius of 12 sees its top,
    a radius of 8 the plate's; a sloped face is never under the map."""
    from cam.generate import _HeightMap, _mesh
    part = _fuse(BRepPrimAPI_MakeBox(100, 100, 10).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(40, 40, 0), 20, 20, 50).Shape())
    tris, _ = _mesh(part, 0.05)
    hm = _HeightMap(tris, 0.5)
    pts = np.array([[30.0, 50.0], [70.0, 50.0], [50.0, 30.0]])
    assert np.allclose(hm.highest(pts, 12.0), 50.0)
    assert np.allclose(hm.highest(pts, 8.0), 10.0)
    assert hm.highest(np.array([[500.0, 500.0]]), 5.0)[0] == -np.inf
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeFace  # type: ignore
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakePrism  # type: ignore
    from OCC.Core.gp import gp_Vec  # type: ignore
    poly = BRepBuilderAPI_MakePolygon(gp_Pnt(0, 0, 0), gp_Pnt(100, 0, 0), gp_Pnt(100, 0, 50), True)
    wedge = BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(0, 100, 0)).Shape()
    tris, _ = _mesh(wedge, 0.05)
    hm = _HeightMap(tris, 1.0)
    x = np.linspace(1, 99, 50)
    got = hm.highest(np.c_[x, np.full(50, 50.0)], 0.0)
    assert np.all(got >= 0.5 * x - 1e-6) and np.all(got <= 0.5 * x + 2.0)     # the slope's height there, at most a cell's rise more


def test_a_slot_narrower_than_the_finishing_cutter_is_rest_roughed_smaller_and_the_bottom_takes_what_it_does_not_reach():
    """Two 8 wide slots through a 160 x 60 x 70 block: no D10 fits, a D6 does; it reaches 60 mm (10 x D) from the top, so the bottom
    setup's D6 takes the last 10 mm (2026-12-10: the rest roughing had one cutter, and the slots were counted as cut)."""
    part = BRepPrimAPI_MakeBox(160, 60, 70).Shape()
    for y in (12, 40):
        part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(20, y, -1), 120, 8, 72).Shape())
    part = _cut(part, BRepPrimAPI_MakeBox(gp_Pnt(20, 22, 50), 120, 16, 21).Shape())
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    top, bottom = _labels(out, "TOP"), _labels(out, "BOTTOM")
    assert any(l.startswith("REST ROUGH Z-LEVEL - D6") for l in top), top
    assert any(l.startswith("REST ROUGH FROM THE BOTTOM Z-LEVEL - D6") for l in bottom), bottom
    assert out["unreached_pct"] < 1.0, out["not_generated"]


def test_a_groove_narrower_than_a_rest_cutter_and_its_allowances_is_slotted_to_size():
    """A 3.5 wide, 2 deep groove round a 200 x 120 x 16 plate: a D3 and 0.3 mm a side need 3.6, so the groove is slotted to size by the
    D3 (2026-12-11: the fit was measured inside the allowances, no rest cutter went in and the groove was left uncut)."""
    part = BRepPrimAPI_MakeBox(200, 120, 16).Shape()
    ring = _cut(BRepPrimAPI_MakeBox(gp_Pnt(20, 20, 14), 160, 80, 3).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(23.5, 23.5, 13), 153, 73, 5).Shape())
    part = _cut(part, ring)
    out = generate(part, "aluminium", 12000, 10000, [], 30.0)
    top = _labels(out, "TOP")
    assert any(l.startswith("REST ROUGH Z-LEVEL - D3") for l in top), top
    assert out["unreached_pct"] < 0.5, out["not_generated"]


def _pocket(corner_r, depth, height=30.0):
    """A 60 x 40 pocket `depth` deep, open on top only, in a 100 x 80 block `height` tall, its four corners of `corner_r`."""
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet  # type: ignore
    from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    tool = BRepPrimAPI_MakeBox(gp_Pnt(20, 20, height - depth), 60, 40, depth + 1).Shape()
    fillet = BRepFilletAPI_MakeFillet(tool)
    exp = TopExp_Explorer(tool, TopAbs_EDGE)
    while exp.More():
        e = topods.Edge(exp.Current())
        c = BRepAdaptor_Curve(e)
        p, q = c.Value(c.FirstParameter()), c.Value(c.LastParameter())
        if abs(p.X() - q.X()) < 1e-6 and abs(p.Y() - q.Y()) < 1e-6:
            fillet.Add(corner_r, e)
        exp.Next()
    return _cut(BRepPrimAPI_MakeBox(100, 80, height).Shape(), fillet.Shape())


def _slitted_plate():
    """A 60 x 40 plate 10 thick with a slit through it, 1 mm wide and 20 long with full round (R0.5) ends; and the indices of the
    slit's faces, in the order a face explorer visits the model's (as the part's analysis numbers them)."""
    from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Fuse  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeCylinder  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.gp import gp_Ax2, gp_Dir  # type: ignore
    slit = BRepPrimAPI_MakeBox(gp_Pnt(20.5, 19.5, -1), 19, 1, 12).Shape()
    for x in (20.5, 39.5):
        slit = BRepAlgoAPI_Fuse(slit, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, 20, -1), gp_Dir(0, 0, 1)), 0.5, 12).Shape()).Shape()
    plate = _cut(BRepPrimAPI_MakeBox(60, 40, 10).Shape(), slit)
    faces, exp, index = [], TopExp_Explorer(plate, TopAbs_FACE), 0
    while exp.More():
        props = GProp_GProps()
        brepgprop.SurfaceProperties(exp.Current(), props)
        c = props.CentreOfMass()
        if 19 < c.X() < 41 and 19 < c.Y() < 21 and 1 < c.Z() < 9:        # a wall of the slit, not a face of the plate
            faces.append(index)
        exp.Next()
        index += 1
    return plate, faces


def test_a_feature_another_process_makes_is_neither_cut_nor_estimated_here():
    """A 1 mm slit through a plate is no cutter's: left alone it is estimated as sinker EDM, on its own faces (the quote lights them).
    When the part's route cuts the slit by wire EDM, the planner is told its faces: the slit is no work of these programs, so it is
    costed once, by the wire (2026-12-11: a ring's wire-cut slits were also a Sinker EDM estimate, with no feature on its line)."""
    plate, slit = _slitted_plate()
    assert len(slit) >= 4
    alone = generate(plate, "aluminium")
    edm = [e for e in alone["estimated"] if e["process"] == "edm"]
    assert edm and any(set(e.get("face_ids", [])) & set(slit) for e in edm), alone["estimated"]
    assert all(set(e.get("face_ids", [])) <= set(slit) for e in edm)
    wired = generate(plate, "aluminium", made_elsewhere=[slit])
    assert not [e for e in wired["estimated"] if e["process"] == "edm"], wired["estimated"]
    assert wired["unreached_pct"] <= alone["unreached_pct"]
    assert not any("tighter than the smallest cutter" in w for w in wired["warnings"]), wired["warnings"]
    assert any("made by another process" in a for a in wired["assumptions"])


def test_each_setup_states_the_side_of_the_part_it_is_cut_from():
    """The costing counts a machine's clampings from them (a 3 axis mill clamps once per side): a pocketed block is cut from the top,
    and from the bottom when its stock leaves that face to make."""
    out = generate(_pocket(3.0, 10.0), "aluminium")
    sides = {p["frame"]: p["axis"] for p in out["programs"]}
    assert sides["top"] == [0.0, 0.0, 1.0]
    assert all(len(axis) == 3 and math.isclose(sum(v * v for v in axis), 1.0, abs_tol=1e-5) for axis in sides.values())
    if "bottom" in sides:
        assert sides["bottom"] == [0.0, 0.0, -1.0]


def test_an_inside_corner_of_the_smallest_cutters_own_radius_is_cut_whole_and_is_no_edm_estimate():
    """R1.5 corners: the D3 forms them and leaves nothing. They were listed as sinker EDM of 0 mm3 in 0 min, which the quote showed as
    work that could not be costed (a small milled part read Incomplete for it, 2026-12-11)."""
    out = generate(_pocket(1.5, 10.0), "aluminium")
    assert not [e for e in out["estimated"] if e["process"] == "edm"], out["estimated"]
    assert all(e["minutes"] > 0 for e in out["estimated"]), out["estimated"]
    assert not any("tighter than the smallest cutter" in w for w in out["warnings"]), out["warnings"]
    assert any("inside corners down to R1.50 cleaned with a D3" in a for a in out["assumptions"]), out["assumptions"]


def test_inside_corners_tighter_than_the_planned_cutters_are_a_small_end_mills_where_one_reaches_and_an_electrodes_burn_where_none_does():
    """R0.5 corners closed at the floor: the D3 leaves (1 - pi/4)(1.5^2 - 0.5^2) mm2 in each. 10 deep, a D1 end mill (the reference's
    flat end mill series runs from 0.1 mm) is as tight as the corner and reaches its length (10 x D): a mill estimate, no EDM. 25
    deep, no small end mill as tight reaches: burned by an EDM electrode at the reference's own burn rate (it was an assumed 6
    mm3/min for both). Neither is left uncosted (user decision 2026-12-11, "Estimate them")."""
    from cam.generate import EDM_BURN_MM3_MIN
    assert EDM_BURN_MM3_MIN == 68.28            # memory/Plastic Modeling/lookup/cmToolMachiningRates, "EDM Electrode Burn"
    out = generate(_pocket(0.5, 10.0), "aluminium")
    assert not any("tighter than" in g for g in out["not_generated"]), out["not_generated"]
    assert not [e for e in out["estimated"] if e["process"] == "edm"], out["estimated"]
    milled = [e for e in out["estimated"] if e["process"] == "mill" and "tighter than the D3" in e["what"]]
    assert len(milled) == 1 and "D1" in milled[0]["basis"] and milled[0]["minutes"] > 0.0 and len(milled[0]["face_ids"]) == 4, out["estimated"]
    deep = generate(_pocket(0.5, 25.0, height=35.0), "aluminium")
    edm = [e for e in deep["estimated"] if e["process"] == "edm"]
    assert len(edm) == 1 and "smallest end mill that reaches them" in edm[0]["what"], deep["estimated"]
    mm3 = (1.0 - math.pi / 4.0) * (1.5 ** 2 - 0.5 ** 2) * 100.0
    assert edm[0]["minutes"] == pytest.approx(mm3 / EDM_BURN_MM3_MIN, rel=0.05)
    assert "EDM Electrode Burn" in edm[0]["basis"]


def test_tight_inside_corners_of_a_through_window_are_a_wire_edm_cut_stated_for_the_wire_machines_table():
    """A 30 x 20 window right through a 10 mm plate, corners R0.5: a wire threaded through the window cuts each corner where the D3
    leaves it, 2 x (1.5 - 0.5) mm of wall and a quarter turn of R0.5, through 10 mm. One window: the wire is threaded once. The same
    corners in a pocket with a floor, too deep for a small end mill, stay an electrode's burn (no wire passes)."""
    from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet
    from OCC.Core.TopAbs import TopAbs_EDGE
    from OCC.Core.TopExp import TopExp_Explorer
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
    from OCC.Core.TopoDS import topods

    def window(x0: float):
        box = BRepPrimAPI_MakeBox(gp_Pnt(x0, 10, -1), 30, 20, 12).Shape()
        rounded = BRepFilletAPI_MakeFillet(box)
        exp = TopExp_Explorer(box, TopAbs_EDGE)
        seen = []
        while exp.More():
            edge = topods.Edge(exp.Current())
            exp.Next()
            c = BRepAdaptor_Curve(edge)
            a, b = c.Value(c.FirstParameter()), c.Value(c.LastParameter())
            if abs(a.Z() - b.Z()) > 1.0 and not any(edge.IsSame(e) for e in seen):      # the four edges along Z
                seen.append(edge)
                rounded.Add(0.5, edge)
        return rounded.Shape()

    one = generate(_cut(BRepPrimAPI_MakeBox(100, 40, 10).Shape(), window(10.0)), "aluminium")
    edm = [e for e in one["estimated"] if e["process"] == "edm"]
    assert len(edm) == 1 and "open at both ends" in edm[0]["what"] and "4 corners" in edm[0]["what"], one["estimated"]
    path = 2.0 * (1.5 - 0.5) + 0.5 * math.pi / 2.0
    assert edm[0]["wire"] == {"cuts": [{"path_mm": round(path, 2), "thickness_mm": 10.0, "count": 4}], "starts": 1}
    assert "wire EDM" in edm[0]["basis"] and len(edm[0]["face_ids"]) == 4
    two = generate(_cut(_cut(BRepPrimAPI_MakeBox(100, 40, 10).Shape(), window(10.0)), window(55.0)), "aluminium")
    wire = [e for e in two["estimated"] if e.get("wire")]
    assert len(wire) == 1 and wire[0]["wire"]["starts"] == 2 and wire[0]["wire"]["cuts"][0]["count"] == 8
    blind = generate(_pocket(0.5, 25.0, height=35.0), "aluminium")
    assert not [e for e in blind["estimated"] if e.get("wire")], blind["estimated"]
    assert any("EDM electrode" in e["basis"] for e in blind["estimated"] if e["process"] == "edm")


def test_inside_corners_deeper_than_the_corner_cutter_reaches_are_estimated_at_its_slowest_reach_step():
    """R2 corners 60 deep, open on top only: the D3 corner cutter reaches 30 mm, the rest is estimated with it at 10 x D on an extended
    holder (a mill estimate), not left uncosted."""
    out = generate(_pocket(2.0, 60.0, height=70.0), "aluminium")
    assert not any("corner cutter cannot reach" in g for g in out["not_generated"]), out["not_generated"]
    deep = [e for e in out["estimated"] if "corner cutter cannot reach" in e["what"]]
    assert len(deep) == 1 and deep[0]["process"] == "mill" and deep[0]["minutes"] > 0.0, out["estimated"]


def test_the_stock_model_measures_what_is_left_by_the_biggest_cutter_that_fits_the_space_around_it():
    """On 1 mm voxels, what is left in a 5 mm gap between two walls is a D5's (the biggest whose 5 voxel cube fits the gap), all of it,
    in a 4 mm gap a D4's, in a 3 mm gap a D3's; in a 2 mm gap no cutter from D3 up fits, so it is none's (the EDM estimate's)."""
    from cam.generate import _StockModel
    sm = _StockModel(np.zeros((0, 3, 3)), 40.0, 40.0, 20.0)
    g = 1.0
    sm.g, sm.gx, sm.gy, sm.gz = g, np.arange(0.5, 40.0, g), np.arange(0.5, 40.0, g), np.arange(-20.0 + 0.5, 0.0, g)
    shape = (len(sm.gx), len(sm.gy), len(sm.gz))
    for gap, want in ((5, 5.0), (4, 4.0), (3, 3.0), (2, None)):      # a gap as wide as a cutter is that cutter's, odd or even in voxels
        sm.air = np.ones(shape, dtype=bool)
        sm.air[10:20, :, :] = False
        sm.air[20 + gap:30 + gap, :, :] = False
        sm.free = sm.air.copy()             # a milled piece: all that is not the part is stock
        sm.edge = np.zeros(shape, dtype=bool)
        sm.cut = np.ones(shape, dtype=bool)
        sm.cut[20:20 + gap, 15:25, 5:15] = False
        fits = sm.fits((10.0, 8.0, 6.0, 5.0, 4.0, 3.0))
        assert fits == [(want, pytest.approx(1.0))], fits
    # Round a turned piece the space beyond it is open, not stock and not the part: a 2 mm sliver to take off its side (a flat on a
    # diameter) with one wall of the part behind it is cut from outside by the biggest cutter, not a space no cutter fits.
    sm.free = np.ones(shape, dtype=bool)
    sm.free[10:20, :, :] = False            # the part
    sm.air = np.zeros(shape, dtype=bool)
    sm.air[20:22, :, :] = True              # the piece's own material beside it: 2 mm, then open space
    sm.cut = np.ones(shape, dtype=bool)
    sm.cut[20:22, 15:25, 5:15] = False
    assert sm.fits((10.0, 8.0, 6.0, 5.0, 4.0, 3.0)) == [(10.0, pytest.approx(1.0))]
    # A skin 1 mm thick left on a wide face at the very top of the stock (the part under it, nothing over it): the biggest cutter takes
    # it standing over the stock, it is not a space no cutter fits. The same at the stock's bottom and at its side.
    for skin in ((slice(None), slice(None), slice(19, 20)), (slice(None), slice(None), slice(0, 1)), (slice(0, 1), slice(None), slice(None))):
        sm.free = np.zeros(shape, dtype=bool)
        sm.free[skin] = True
        sm.air = sm.free.copy()
        sm.cut = np.ones(shape, dtype=bool)
        sm.cut[skin] = False
        assert sm.fits((10.0, 8.0, 6.0, 5.0, 4.0, 3.0)) == [(10.0, pytest.approx(1.0))], skin


def test_a_space_under_the_planned_cutters_is_a_small_end_mills_only_within_its_reach_of_where_a_planned_one_stands():
    """On 1 mm voxels a 2 mm gap between two walls, open at the top: what is left in it down to 10 x 2 mm below the opening is a D2
    end mill's (the reference's flat end mill series runs from 0.1 mm), deeper than that no small end mill reaches: none's (the
    electrode's). Without the small end mills it is all none's, as before."""
    from cam.generate import _StockModel
    sm = _StockModel(np.zeros((0, 3, 3)), 40.0, 40.0, 40.0)
    g = 1.0
    sm.g, sm.gx, sm.gy, sm.gz = g, np.arange(0.5, 40.0, g), np.arange(0.5, 40.0, g), np.arange(-40.0 + 0.5, 0.0, g)
    shape = (len(sm.gx), len(sm.gy), len(sm.gz))
    sm.air = np.ones(shape, dtype=bool)
    sm.air[10:20, :, :] = False
    sm.air[22:32, :, :] = False                # the gap: x 20..22, the whole height
    sm.air[20:22, :, 0] = False                # with a floor under it
    sm.air[20:22, :12, :] = False              # and closed at both ends: open at the top only
    sm.air[20:22, 28:, :] = False
    sm.free = sm.air.copy()
    sm.edge = np.zeros(shape, dtype=bool)
    sm.cut = np.ones(shape, dtype=bool)
    sm.cut[20:22, 15:25, 1:40] = False         # left in the gap, from the top (z index 39) down to the floor
    planned = (10.0, 8.0, 6.0, 5.0, 4.0, 3.0)
    assert sm.fits(planned) == [(None, pytest.approx(1.0))]
    fits = dict(sm.fits(planned, (2.0, 1.0), 10.0))
    # 39 levels left; the top 20 (10 x D2 below the open space over the stock) are the D2's.
    assert fits[2.0] == pytest.approx(20.0 / 39.0, abs=0.03) and fits[None] == pytest.approx(19.0 / 39.0, abs=0.03), fits
    assert 1.0 not in fits                      # the D1 reaches 10 mm: nothing the D2 did not take


def test_a_slot_at_an_angle_to_the_models_axes_is_the_smallest_cutters_where_its_circle_fits():
    """A slot 3 mm wide running at 45 degrees holds no 3 mm cube set along the axes, yet a D3 mills it: what is left in it is the D3's,
    not a space no cutter fits (it went to sinker EDM). One 1.5 mm wide at the same angle is narrower than the D3: none's."""
    from cam.generate import _StockModel
    sm = _StockModel(np.zeros((0, 3, 3)), 40.0, 40.0, 10.0)
    g = 0.5
    sm.g, sm.gx, sm.gy, sm.gz = g, np.arange(g / 2, 40.0, g), np.arange(g / 2, 40.0, g), np.arange(-10.0 + g / 2, 0.0, g)
    shape = (len(sm.gx), len(sm.gy), len(sm.gz))
    across = np.abs(sm.gx[:, None] - sm.gy[None, :]) / math.sqrt(2.0)       # each column's distance from the slot's middle line
    for width, want in ((3.0, 3.0), (1.5, None)):
        slot = np.repeat((across <= width / 2.0)[:, :, None], shape[2], axis=2)
        sm.air, sm.free = slot.copy(), slot.copy()
        sm.edge = np.zeros(shape, dtype=bool)
        sm.cut = np.ones(shape, dtype=bool)
        sm.cut[25:55, 25:55, 5:15] = ~slot[25:55, 25:55, 5:15]
        fits = sm.fits((10.0, 8.0, 6.0, 5.0, 4.0, 3.0))
        assert fits == [(want, pytest.approx(1.0))], (width, fits)


def test_the_stock_model_marks_side_cells_whole_with_no_lattice_between_them():
    """Cells 3 mm across on a stock model of 0.7 mm voxels: every voxel under a run of cells is cut, none left between them."""
    from cam.generate import _StockModel
    sm = _StockModel(np.zeros((0, 3, 3)), 30.0, 30.0, 30.0)
    sm.g, sm.gx, sm.gy, sm.gz = 0.7, np.arange(0.35, 30.0, 0.7), np.arange(0.35, 30.0, 0.7), np.arange(-30.0 + 0.35, 0.0, 0.7)
    sm.cut = np.zeros((len(sm.gx), len(sm.gy), len(sm.gz)), dtype=bool)
    c = np.array([[x, y, z] for x in np.arange(6.0, 24.0, 3.0) for y in np.arange(6.0, 24.0, 3.0) for z in np.arange(-24.0, -6.0, 3.0)])
    sm.cells(c, 3.0)
    inner = (sm.gx > 5.0) & (sm.gx < 22.0)
    innz = (sm.gz > -25.0) & (sm.gz < -8.0)
    assert sm.cut[np.ix_(inner, inner, innz)].all()


class TestLongReachSpindle:
    """A long reach turns the spindle slower (REACH_STEPS' speed share): the program writes that S, so its feed keeps the chip load."""

    def test_the_slow_rows_s_is_written_where_it_changes_and_set_back_after(self):
        from cam.generate import Op, Tool, _emit, _spin, REACH_STEPS
        slow = len(REACH_STEPS) - 1
        tool = Tool(6, "end", 3.0, 3, "END MILL D3", rpm=10000.0, feed=1140.0, plunge=342.0)
        op = Op(tool, "ROUGH", ROUGH_MILLING)
        op.moves += [("rapid", 0.0, 0.0, 5.0), ("feed", 0.0, 0.0, -1.0, 400.0), ("feed", 5.0, 0.0, -1.0, 428.0, _spin(slow)),
                     ("feed", 5.0, 5.0, -1.0, 428.0, _spin(slow)), ("feed", 0.0, 5.0, -1.0, 1140.0)]
        text = _emit(1, "T", None, [op], lambda x, y, z: (x, y, z))
        lines = text.splitlines()
        assert "S10000 M03" in lines
        assert lines.count("S7500") == 1 and lines.count("S10000") == 1
        assert lines.index("S7500") < lines.index("G01 X5.0 Y0.0 Z-1.0 F428") < lines.index("S10000")

    def test_a_program_at_full_reach_has_one_s_for_each_tool(self):
        from cam.generate import Op, Tool, _emit
        tool = Tool(2, "end", 16.0, 3, "END MILL D16", rpm=10000.0, feed=5040.0, plunge=1500.0)
        op = Op(tool, "ROUGH", ROUGH_MILLING, [("rapid", 0.0, 0.0, 5.0), ("feed", 0.0, 0.0, -1.0, 1500.0), ("feed", 50.0, 0.0, -1.0, 5040.0)])
        assert [ln for ln in _emit(1, "T", None, [op], lambda x, y, z: (x, y, z)).splitlines() if ln.startswith("S")] == ["S10000 M03"]


# ---- the dust two outlines of one edge leave (a plate of hundreds of bosses ran the engine out of memory) ----

def _dusty(real, n=400):
    """`real` with n pieces of dust spread over a 300 mm square: slivers a micron wide, as the difference of two outlines of an edge
    leaves them, and a triangle of no area."""
    import shapely
    dust = [shapely.box(10 + 0.7 * k, 5 + (k % 7), 10 + 0.7 * k + 0.4, 5 + (k % 7) + 0.001) for k in range(n)]
    dust.append(shapely.Polygon([(200, 200), (201, 200), (200.5, 200.0000001)]))
    return shapely.MultiPolygon([*getattr(real, "geoms", [real]), *dust])


def test_material_is_a_region_without_the_dust_of_two_outlines():
    import shapely
    pocket = shapely.box(100, 100, 140, 130)
    # A ring as wide as the finishing allowance is material (the roughing's own leave around a hole), and is kept whole.
    ring = shapely.Point(50, 250).buffer(6.3).difference(shapely.Point(50, 250).buffer(6.0))
    real = shapely.MultiPolygon([pocket, ring])
    kept = planner._material(_dusty(real))
    assert shapely.get_num_geometries(kept) == 2
    assert kept.equals(real)
    assert planner._material(real) is real                       # nothing to drop: the region itself, not a copy
    assert planner._material(shapely.Polygon()).is_empty
    only_dust = planner._material(_dusty(shapely.MultiPolygon([])))
    assert only_dust.is_empty and only_dust.area == 0.0
    # A line or a point a difference leaves beside its polygons is no material either.
    mixed = shapely.GeometryCollection([pocket, shapely.LineString([(0, 0), (5, 5)]), shapely.Point(1, 1)])
    assert planner._material(mixed).equals(pocket)
    nested = shapely.GeometryCollection([shapely.MultiPolygon([pocket, ring]), _dusty(shapely.MultiPolygon([]), 5)])
    assert planner._material(nested).equals(real)


def test_dust_grown_by_a_cutters_radius_is_what_made_the_planning_run_out_of_memory():
    """What the roughing does with its region (rough_level): grows it by the cutter's radius. Each piece of dust becomes a disc that
    every other must be united with, around nothing a cutter meets; without the dust the grown region is the real pieces' alone."""
    import shapely
    pocket = shapely.box(100, 100, 140, 130)
    dusty = _dusty(pocket)
    assert shapely.get_num_geometries(dusty) == 402
    assert dusty.buffer(12.45).area > 3 * pocket.buffer(12.45).area          # passes in the air around every piece of dust
    assert planner._material(dusty).buffer(12.45).equals(pocket.buffer(12.45))


def test_roughing_plans_only_what_material_keeps(monkeypatch, block):
    """The wiring: the roughing passes are planned from `_material`'s answer, so what it drops is not cut."""
    import shapely
    shape, out = block
    def cuts(plan) -> int:
        """The cutting moves of the plan's Z-level roughing operations (not the rest roughing's)."""
        n = 0
        for p in plan["programs"]:
            prog = parse(p["gcode"], "mill")
            rough = {o.index for o in prog.operations if o.label.startswith(("ROUGH Z-LEVEL", "ROUGH FROM THE BOTTOM Z-LEVEL"))}
            n += sum(1 for m in prog.steps if isinstance(m, Move) and m.op in rough and m.kind != "rapid")
        return n

    seen = []
    monkeypatch.setattr(planner, "_material", lambda region: (seen.append(region), shapely.Polygon())[1])
    without = generate(shape, "aluminium", 12000, 10000)
    assert seen, "the roughing asks _material what there is to cut"
    assert cuts(out) > 0
    assert cuts(without) == 0


# ---- each operation states which catalog operation it is and the faces of the model it cuts (cam/catalog.py, cam-gen-22) ----

def _faces_like(shape, kind, radius=None):
    """The numbers of the model's faces of a surface type (and radius), as the planner numbers faces: the order an explorer visits them."""
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Sphere  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import topexp  # type: ignore
    from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    faces = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, TopAbs_FACE, faces)
    found = []
    for i in range(1, faces.Size() + 1):
        surf = BRepAdaptor_Surface(topods.Face(faces.FindKey(i)), True)
        if kind == "cylinder" and surf.GetType() == GeomAbs_Cylinder and abs(surf.Cylinder().Radius() - radius) < 1e-6:
            found.append(i - 1)
        if kind == "sphere" and surf.GetType() == GeomAbs_Sphere:
            found.append(i - 1)
    return found


def test_each_program_states_the_catalog_operation_of_every_operation_it_runs(block):
    _shape, out = block
    for p in out["programs"]:
        timed = nc_program_time(p["gcode"], MACHINE, "mill")["operations"]
        # A program's n-th tool call is its n-th stated operation: what times an operation and what names it line up one to one.
        assert len(p["operations"]) == len(timed), (p["name"], len(p["operations"]), len(timed))
        assert all(o["operation"] in MILL_OPERATIONS for o in p["operations"]), p["operations"]
    # The block's top: faced, roughed and rest-roughed, its walls and floors finished, its four holes spotted and (4 x D deep) pecked.
    assert [o["operation"] for o in out["programs"][0]["operations"]] == [
        "Facing", "Rough Milling", "Rough Milling", "General Mill Finishing", "Center Drilling", "Pecking"]
    # The side hole is 2.5 x D deep: drilled in one stroke.
    assert [o["operation"] for o in out["programs"][2]["operations"]] == ["Center Drilling", "Drilling"]


def test_a_holes_operations_state_the_faces_of_its_wall_and_cutting_a_level_at_a_time_states_none(block):
    shape, out = block
    through, side = _faces_like(shape, "cylinder", 4.0), _faces_like(shape, "cylinder", 3.0)
    assert len(through) == 4 and len(side) == 1
    top = {o["operation"]: o["faces"] for o in out["programs"][0]["operations"]}
    assert top["Center Drilling"] == through and top["Pecking"] == through
    assert top["Rough Milling"] == [] and top["General Mill Finishing"] == [] and top["Facing"] == []
    assert [o["faces"] for o in out["programs"][2]["operations"]] == [side, side]


def test_a_tapped_hole_is_tapped_on_the_faces_it_is_drilled_on():
    # A D6.8 hole through a 12 mm plate: under 3 x its drill deep, so drilled in one stroke, then tapped M8.
    part = _cut(BRepPrimAPI_MakeBox(60, 40, 12).Shape(), BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(30, 20, -1), gp_Dir(0, 0, 1)), 3.4, 14).Shape())
    out = generate(part, "aluminium", 12000, 10000, [Thread("M8x1.25", 8.0, 1.25, 1)])
    wall = _faces_like(part, "cylinder", 3.4)
    stated = [o for p in out["programs"] for o in p["operations"] if o["faces"]]
    assert [o["operation"] for o in stated] == ["Center Drilling", "Drilling", "Tapping"], stated
    assert all(o["faces"] == wall for o in stated)


def test_a_3d_surface_and_an_edge_are_stated_on_the_operations_that_cut_them():
    block = BRepPrimAPI_MakeBox(gp_Pnt(-60, -60, 0), 120.0, 120.0, 60.0).Shape()
    dish = BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, 90.0), 60.0).Shape()).Shape()
    out = generate(dish, "aluminium", 12000, 10000, [], 30.0)
    contoured = [o for o in out["programs"][0]["operations"] if o["operation"] == "Contouring"]
    assert len(contoured) >= 2 and all(o["faces"] == _faces_like(dish, "sphere") for o in contoured), contoured
    # A chamfered and a rounded edge: each edge tool's operation states the edge's own face.
    edged = generate(_edged_block(), "aluminium", 12000, 10000, [], 30.0)
    by_operation = {}
    for p in edged["programs"]:
        for o in p["operations"]:
            by_operation.setdefault(o["operation"], set()).update(o["faces"])
    assert by_operation.get("Chamfer Milling") and by_operation.get("Rounding"), sorted(by_operation)
    assert not (by_operation["Chamfer Milling"] & by_operation["Rounding"])


def test_milling_that_is_estimated_states_its_catalog_operation_and_an_edm_burn_states_none():
    # R2 corners 60 deep: the corner cutter reaches half of them, the rest is estimated with it: corner picking, as the cut part is.
    deep = generate(_pocket(2.0, 60.0, height=70.0), "aluminium")
    milled = [e for e in deep["estimated"] if e["process"] == "mill"]
    assert milled and all(e["operation"] in MILL_OPERATIONS for e in milled), deep["estimated"]
    assert next(e for e in milled if "corner cutter cannot reach" in e["what"])["operation"] == "Corner Picking"
    # R0.5 corners 10 deep are a small end mill's (corner picking); 25 deep no end mill as tight reaches: an electrode's burn, which
    # is another machine's work and is no milling operation.
    small = generate(_pocket(0.5, 10.0), "aluminium")
    assert [e["operation"] for e in small["estimated"] if e["process"] == "mill" and "tighter than" in e["what"]] == ["Corner Picking"]
    burned = [e for e in generate(_pocket(0.5, 25.0), "aluminium")["estimated"] if e["process"] == "edm"]
    assert burned and all("operation" not in e for e in burned), burned


def test_an_operation_cannot_be_planned_without_saying_what_it_is():
    with pytest.raises(TypeError):
        planner.Op(planner.Tool(1, "end", 10.0, 3, "END MILL D10"), "ROUGH")  # type: ignore[call-arg]



def test_two_operations_of_the_same_tool_are_written_with_no_return_to_the_tool_change_between_them():
    from cam.catalog import ROUGH_MILLING
    from cam.generate import Op, Tool, _emit
    from cam.setup_program import TOOL_AWAY
    one, two = Tool(1, "end", 10.0, 3, "END MILL D10", rpm=3000, feed=600), Tool(2, "end", 6.0, 3, "END MILL D6", rpm=5000, feed=400)
    cut = [("rapid", 0.0, 0.0, 5.0), ("feed", 0.0, 0.0, -1.0, 300.0), ("feed", 20.0, 0.0, -1.0, 600.0), ("rapid", 20.0, 0.0, 5.0)]
    ops = [Op(one, "A", ROUGH_MILLING, list(cut)), Op(one, "B", ROUGH_MILLING, list(cut)), Op(two, "C", ROUGH_MILLING, list(cut)),
           Op(two, "EMPTY", ROUGH_MILLING, [])]
    text = _emit(1, "T", None, ops, lambda x, y, z: (x, y, z), "")
    lines = text.splitlines()
    assert text.count("G91 G28 Z0.") == 2 and text.count("M05") == 2          # after B (the tool changes) and after C (the end)
    a, b = lines.index("(A - END MILL D10)"), lines.index("(B - END MILL D10)")
    assert not set(TOOL_AWAY) & set(lines[a:b])
    assert lines[-6:-2] == list(TOOL_AWAY)                                    # an operation with no move is not what follows C
    assert sum(1 for line in lines if line.endswith("M06")) == 3              # each operation still calls its tool: it is its own
