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
from cam.generate import CUTTING, Thread, generate, read_frame  # noqa: E402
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
        assert body["version"] == "cam-gen-2"
        assert [p["name"] for p in body["programs"]][:2] == ["SETUP 1 - TOP", "SETUP 2 - BOTTOM, FLIPPED"]
        assert all(read_frame(p["gcode"]) is not None for p in body["programs"])

    def test_refuses_without_the_key_and_with_a_wrong_input(self, client, tmp_path_factory):
        body = self.step_bytes(tmp_path_factory)
        assert self.post(client, body, headers={}).status_code in (401, 403)
        assert self.post(client, body, material="wood").status_code == 422
        assert self.post(client, body, max_rpm="10").status_code == 422
        assert self.post(client, body, threads="not json").status_code == 422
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
    drill = by_label["DRILL D8"]
    assert drill["fz"] == pytest.approx(0.18 + (0.28 - 0.18) * 2 / 4, abs=1e-3)     # D8 between the table's D6 0.18 and D10 0.28
    assert drill["rpm"] == round(min(12000, 200 * 1000 / (math.pi * 8)))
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


def test_no_drawing_says_tapping_is_not_generated_and_an_empty_one_says_none_called_for():
    assert any("no drawing was read" in w for w in generate(_tapped_block(), "steel")["warnings"])
    out = generate(_tapped_block(), "steel", 12000, 10000, [])
    assert out["holes"]["tapped"] == 0
    assert any("calls for no tapped thread" in a for a in out["assumptions"])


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
