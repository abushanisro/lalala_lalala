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
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # type: ignore  # noqa: E402
from OCC.Core.TopAbs import TopAbs_IN  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # type: ignore  # noqa: E402

from cam.gcode import Move, parse, reading_kind  # noqa: E402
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


def _inside(shape, p, tol=1e-6) -> bool:
    return BRepClass3d_SolidClassifier(shape, gp_Pnt(*map(float, p)), tol).State() == TopAbs_IN


def _turned(out):
    """The lathe's own programs (the live tools' are read as a mill's)."""
    return [p for p in out["programs"] if reading_kind(p["gcode"], "lathe") == "lathe"]


def _never_inside(shape, out, tol=1e-6):
    checked = 0
    for p in _turned(out):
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
                    assert not _inside(shape, frame.to_model(local), tol), (p["name"], step.line, r, z)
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
        assert [p["name"] for p in _turned(out)] == ["OP 1 - FRONT", "OP 2 - BACK, TURNED ROUND"]
        for p in _turned(out):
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


def test_the_part_is_turned_from_the_bar_the_quote_buys():
    """The shaft is 90 long and D40: a D50 x 96 bar is 5 mm a side over it and 3 mm to face on each end, so it takes longer to turn than
    the bar the planner assumes (D44, 1.5 mm an end), and its stock is the one given."""
    shape = _shaft()
    assumed, bought = generate_turning(shape, "steel", 4000), generate_turning(shape, "steel", 4000, bar=(50.0, 96.0, 0.0))
    assert assumed["stock_mm"] == [44.0, 93.0] and bought["stock_mm"] == [50.0, 96.0]
    assert any("the bar the quote buys, D50 x 96 mm, 3.00 mm to face on each end" in a for a in bought["assumptions"])
    time = lambda out: sum(nc_program_time(p["gcode"], LATHE, "lathe")["total_s"] for p in out["programs"])
    assert time(bought) > time(assumed)
    assert _never_inside(shape, bought) > 1000


def test_a_tube_is_not_drilled_and_a_piece_too_small_is_said():
    shape = _shaft()                                   # a D12 bore, 25 deep
    tube = generate_turning(shape, "steel", 4000, bar=(50.0, 96.0, 8.0))
    labels = {o["label"] for p in tube["programs"] for o in nc_program_time(p["gcode"], LATHE, "lathe")["operations"]}
    assert not any(label.startswith("DRILL") for label in labels) and "FINISH BORE" in labels
    assert any("the tube the quote buys, D50 x 96 mm with a D8 bore" in a for a in tube["assumptions"])
    # A piece that does not hold the model is not turned from: the assumed bar, and why.
    small = generate_turning(shape, "steel", 4000, bar=(30.0, 96.0, 0.0))
    assert small["stock_mm"] == [44.0, 93.0]
    assert any("does not hold the model" in w for w in small["warnings"])


def test_each_tool_keeps_its_station_through_both_ops_and_states_its_cutting_data(shaft):
    """The setup sheet matches a program's tool calls: T0202 is tool 202 in both ops, with its insert, speed, feed and depth of cut. At
    constant surface speed the spindle turns faster towards the axis: a face runs from the bar's speed up to the spindle's limit."""
    _shape, out = shaft
    tools = {t["number"]: t for t in out["tools"]}
    called = {int(word[1:]) for p in out["programs"] for word in p["gcode"].split() if word.startswith("T") and word[1:].isdigit()}
    assert called == set(tools)
    for p in out["programs"]:
        lines = p["gcode"].splitlines()
        assert lines[lines.index("(ROUGH OD)") + 1] == "T0202"
    face, drill = tools[101], next(t for t in tools.values() if t["kind"] == "drill")
    assert face["label"].startswith("carbide turning insert") and (face["vc"], face["fz"], face["ap"]) == (220.0, 0.3, 3.0)
    assert face["rpm"] == round(220.0 * 1000 / (math.pi * 48.0)) and face["rpm_to"] == 4000        # from over the D44 bar to the axis
    assert face["diameter_mm"] is None and face["teeth"] is None
    assert (drill["label"], drill["diameter_mm"], drill["rpm"], drill["rpm_to"]) == ("carbide drill D10", 10.0, 3820, 3820)


def _milled_shaft():
    """The stepped shaft with what a lathe cannot turn: a flat 3 mm deep along its D40 section, a 6 mm slot 4 deep across the face of
    its D30 end, and a D5 cross hole through its D25 section."""
    part = _shaft()
    part = BRepAlgoAPI_Cut(part, BRepPrimAPI_MakeBox(gp_Pnt(5, -20, 17), 20, 40, 10).Shape()).Shape()
    part = BRepAlgoAPI_Cut(part, BRepPrimAPI_MakeBox(gp_Pnt(86, -3, -20), 5, 6, 40).Shape()).Shape()
    return BRepAlgoAPI_Cut(part, _cyl(50, 0, -20, (0, 0, 1), 2.5, 40)).Shape()


def _live(out):
    return [p for p in out["programs"] if reading_kind(p["gcode"], "lathe") == "mill"]


def _live_ops(out):
    return {o["label"].split(" - ")[0] for p in _live(out) for o in nc_program_time(p["gcode"], LATHE, "lathe")["operations"]}


def test_a_part_that_is_only_turned_has_no_live_tool_work(shaft):
    """Every face of the plain stepped shaft is the lathe's: nothing is left for a live tool, and its two ops are all its programs."""
    assert _live(shaft[1]) == [] and len(shaft[1]["programs"]) == 2


def test_holes_off_the_axis_are_drilled_by_live_tools_from_the_turned_piece(ring):
    """The ring's four holes on a pitch circle are drilled along the axis and its radial hole from the side, each read as a mill's
    program; its bore, on the axis, stays the lathe's, and no face the lathe turned is milled."""
    _shape, out = ring
    assert [p["name"] for p in _live(out)] == ["LIVE TOOL 1 - TOP", "LIVE TOOL 2 - SIDE +X"]
    assert out["holes"] == {"drilled": 5, "found": 5, "tapped": 0}
    assert _live_ops(out) == {"SPOT DRILL", "DRILL D3"}
    assert not any("off the turning axis" in w for w in out["warnings"])
    for p in _live(out):                    # timed with the lathe's programs, read as a mill's
        assert nc_program_time(p["gcode"], LATHE, "lathe")["complete"]
        assert p["gcode"].splitlines()[1].startswith(f"O{out['programs'].index(p) + 1:04d} (LIVE TOOL ")


def test_a_flat_a_slot_and_a_cross_hole_are_milled_and_drilled_and_nothing_turned_is_cut_again():
    shape = _milled_shaft()
    out = generate_turning(shape, "steel", 4000)
    ops = _live_ops(out)
    assert any(o.startswith("DRILL D5") for o in ops) and any(o.startswith("ROUGH") for o in ops) and any(o.startswith("FINISH") for o in ops)
    assert not any(o.startswith("FACE") for o in ops)                  # the faces are the lathe's
    # The material to mill is the flat (about 1,500 mm3) and the slot (about 600 mm3): a few minutes, not the stock around a block.
    seconds = sum(nc_program_time(p["gcode"], LATHE, "lathe")["total_s"] for p in _live(out))
    assert 30.0 < seconds < 900.0
    assert out["unreached_pct"] < 25.0
    # No cutting move ends inside the part.
    checked = 0
    for p in _live(out):
        frame = read_frame(p["gcode"])
        for step in parse(p["gcode"], "lathe").steps:
            if isinstance(step, Move) and step.kind != "rapid":
                assert not _inside(shape, frame.to_model(np.array(step.end))), (p["name"], step.line)
                checked += 1
    assert checked > 50


def test_what_a_lathe_cannot_make_is_said(ring):
    """Nothing is parted off a sawn piece, and a thread the model has no diameter for is named, not left out silently."""
    _shape, out = ring
    assert any("nothing is parted off" in a for a in out["assumptions"])
    assert any("general carbide starting values" in a for a in out["assumptions"])
    assert out["stock_mm"][0] == 2 * math.ceil(37 + 2)
    lost = generate_turning(_ring(), "steel", 4000, features=[{"kind": "thread", "diameter": 20.0, "pitch": 1.5, "label": "M20 x 1.5"}])
    assert lost["not_generated"] == ["thread M20 x 1.5: the model has no turned diameter of its size"]


def _op_lines(program):
    """The program's lines under each operation's title, in order."""
    out, name = {}, None
    for line in program["gcode"].splitlines():
        if line.startswith("(") and line.endswith(")") and line[1:-1].split(" ")[0] in ("FACE", "ROUGH", "FINISH", "DRILL", "GROOVE", "THREAD", "KNURL"):
            name = line[1:-1]
            out.setdefault(name, [])
        elif name:
            out[name].append(line)
    return out


def _x_of(line):
    return float(next(w[1:] for w in line.split() if w.startswith("X")))


def _grooved():
    """D40 x 60 along X with a groove 3 wide and 2 deep on its outside at x 10 to 13, a D20 bore through it and a recess 4 wide and
    1.5 deep in the bore at x 40 to 44."""
    part = _cyl(0, 0, 0, (1, 0, 0), 20, 60)
    part = BRepAlgoAPI_Cut(part, BRepAlgoAPI_Cut(_cyl(10, 0, 0, (1, 0, 0), 21, 3), _cyl(10, 0, 0, (1, 0, 0), 18, 3)).Shape()).Shape()
    part = BRepAlgoAPI_Cut(part, _cyl(-1, 0, 0, (1, 0, 0), 10, 62)).Shape()
    return BRepAlgoAPI_Cut(part, _cyl(40, 0, 0, (1, 0, 0), 11.5, 4)).Shape()


def test_grooves_on_the_outside_and_in_the_bore_are_plunged_with_a_grooving_insert():
    """What a turning tool cannot reach from the face is the grooving insert's: the widest that enters the groove, plunged to its
    bottom with a dwell there, and never into the part. Both grooves are named as not generated no more."""
    shape = _grooved()
    out = generate_turning(shape, "steel", 4000)
    assert out["not_generated"] == [] and not any("groov" in w for w in out["warnings"])
    lines = {name: body for p in _turned(out) for name, body in _op_lines(p).items() if name.startswith("GROOVE")}
    od = [ln for ln in lines["GROOVE OD"] if ln.startswith("G01")]
    assert len(od) == 1 and abs(_x_of(od[0]) - 36.0) < 0.1                    # one plunge of the 3 mm insert to D36
    bore = [ln for ln in lines["GROOVE BORE"] if ln.startswith("G01")]
    assert len(bore) == 1 and abs(_x_of(bore[0]) - 23.0) < 0.1                # one plunge of the 4 mm insert out to D23
    assert all(any(ln.startswith("G04") for ln in body) for body in lines.values())
    kinds = {t["kind"] for t in out["tools"]}
    assert "grooving" in kinds
    assert _never_inside(shape, out) > 1000
    for p in _turned(out):
        timed = nc_program_time(p["gcode"], LATHE, "lathe")
        assert timed["complete"], timed["warnings"]


def test_a_through_bore_is_made_whole_from_op_1_and_op_2_faces_to_it_not_to_the_centre():
    """A D20 bore through a part 60 long is within a boring bar's reach (4 x its diameter): op 1 drills and bores it through, so op 2
    neither drills nor bores, and its facing passes stop just inside the bore instead of running to the centre (2026-12-11: a ring's
    facing took longer than its roughing, each end faced to X0 with the bore already open)."""
    out = generate_turning(_grooved(), "steel", 4000)
    op1, op2 = (_op_lines(p) for p in _turned(out))
    assert any(name.startswith("DRILL") for name in op1) and "FINISH BORE" in op1
    assert not any(name.startswith("DRILL") or "BORE" in name for name in op2)
    assert min(_x_of(ln) for ln in op1["FACE"] if ln.startswith("G01")) == 0.0
    assert min(_x_of(ln) for ln in op2["FACE"] if ln.startswith("G01")) == pytest.approx(19.0, abs=0.1)
    assert any("bored whole from op 1" in a for a in out["assumptions"])


def test_a_blind_bore_deeper_than_the_largest_diameter_is_bored_whole_from_its_own_end():
    """The bore is made from the end it opens on, as deep as it goes: it is not cut short where the outside is split between the ops."""
    part = BRepAlgoAPI_Fuse(_cyl(0, 0, 0, (1, 0, 0), 20, 10), _cyl(10, 0, 0, (1, 0, 0), 15, 50)).Shape()
    shape = BRepAlgoAPI_Cut(part, _cyl(20, 0, 0, (1, 0, 0), 8, 41)).Shape()            # D16, 40 deep from the far (+x) end
    out = generate_turning(shape, "steel", 4000)
    op1 = _op_lines(_turned(out)[0])
    deepest = min(float(next(w[1:] for w in ln.split() if w.startswith("Z"))) for ln in op1["FINISH BORE"] if ln.startswith("G01"))
    assert deepest < -39.0
    assert _never_inside(shape, out) > 1000


def test_the_drawings_threads_are_turned_and_its_knurls_rolled_on_the_diameters_of_their_size(shaft):
    """M30 x 2 on the shaft's D30 end, 15 long: ten passes (the middle of the published 7 to 12 for a 2 mm pitch) at the thread's lead,
    the last at the thread's depth, 0.614 x pitch. A knurl on its D40: the wheels fed in, then along it. Both are timed by the reader."""
    from cam.turning import THREAD_DEPTH, thread_passes
    shape, plain = shaft
    out = generate_turning(shape, "steel", 4000, features=[
        {"kind": "thread", "diameter": 30.0, "pitch": 2.0, "length": 15.0, "label": "M30 x 2"},
        {"kind": "knurl", "diameter": 40.0, "pitch": 1.0, "label": "D40"},
    ])
    assert out["not_generated"] == []
    op1, op2 = (_op_lines(p) for p in _turned(out))
    passes = [ln for ln in op1["THREAD M30 x 2"] if ln.startswith("G32")]
    assert len(passes) == thread_passes(2.0) == 10
    assert all(ln.endswith("F2.000") and "Z-15.000" in ln for ln in passes)
    starts = [_x_of(ln) for ln in op1["THREAD M30 x 2"] if ln.startswith("G00") and "Z2.000" in ln and _x_of(ln) < 30.0]
    assert min(starts) == pytest.approx(30.0 - 2 * THREAD_DEPTH * 2.0, abs=1e-3) and starts == sorted(starts, reverse=True)
    knurl = [ln for ln in {**op1, **op2}["KNURL D40"] if ln.startswith("G01")]
    assert [ln.split()[-1] for ln in knurl] == ["F0.075", "F0.130"]                   # fed in, then along at the 1 mm pitch's feed
    assert [float(ln.split()[2][1:]) for ln in knurl] == pytest.approx([-60.0, -90.0], abs=0.3)      # the whole D40, from one side
    assert {"threading", "knurling"} <= {t["kind"] for t in out["tools"]}
    timed = [nc_program_time(p["gcode"], LATHE, "lathe") for p in _turned(out)]
    assert all(t["complete"] for t in timed), [t["warnings"] for t in timed]
    by_op = {o["label"]: o["total_s"] for t in timed for o in t["operations"]}
    # Ten passes of 17 mm at 2 mm a revolution and 1,485 rpm (140 m/min on D30) cut for 3.4 s; the knurl's 30 mm at 0.13 mm a
    # revolution and 318 rpm (40 m/min on D40) for 43 s.
    assert 3.4 < by_op["THREAD M30 x 2"] < 15.0 and 43.0 < by_op["KNURL D40"] < 60.0
    assert sum(t["total_s"] for t in timed) > sum(nc_program_time(p["gcode"], LATHE, "lathe")["total_s"] for p in _turned(plain))


def test_a_tapped_hole_on_the_axis_is_left_to_the_tap_not_drilled_by_the_lathe_too():
    """An M8 hole in the shaft's D30 end, drawn at its tap drill: it is drilled and tapped with the off-axis work, once. The lathe's op
    on that end drills nothing (2026-12-11: it drilled the hole, and the live tools drilled it again)."""
    from cam.generate import Thread
    shape = BRepAlgoAPI_Cut(_shaft(), _cyl(91, 0, 0, (-1, 0, 0), 3.4, 19)).Shape()      # D6.8, 18 deep, on the axis from x = 90
    out = generate_turning(shape, "steel", 4000, threads=[Thread("M8", 8.0, 1.25, 1)])
    op1 = _op_lines(_turned(out)[0])
    assert not any(name.startswith("DRILL") or "BORE" in name for name in op1)
    assert out["holes"]["tapped"] == 1 and len(_live(out)) == 1
    assert any("left to the tap" in a or "leaves it solid" in a for a in out["assumptions"])
    plain = generate_turning(shape, "steel", 4000)                                        # not called a thread: the lathe's own hole
    assert any(name.startswith("DRILL") for name in _op_lines(_turned(plain)[0]))


def test_a_part_modelled_at_an_angle_is_turned_and_milled_as_the_same_part():
    """The turning axis is where the round faces run, wherever that lies in the model: the same shaft turned 30 degrees about Y and 20
    about Z has the same lathe ops, and its flat, slot and cross hole are still cut from the turned piece."""
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform  # type: ignore
    from OCC.Core.gp import gp_Ax1, gp_Trsf  # type: ignore
    straight = _milled_shaft()
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 1, 0)), math.radians(30))
    spin = gp_Trsf()
    spin.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(20))
    tilted = BRepBuilderAPI_Transform(straight, spin.Multiplied(turn), True).Shape()
    axis, _ = turning_axis(tilted)
    assert abs(float(np.abs(axis).max()) - 1.0) > 0.05                                   # along no model axis
    a, b = generate_turning(straight, "steel", 4000), generate_turning(tilted, "steel", 4000)
    assert [p["name"] for p in _turned(b)] == ["OP 1 - FRONT", "OP 2 - BACK, TURNED ROUND"]
    assert b["not_generated"] == a["not_generated"] and b["unreached_pct"] == pytest.approx(a["unreached_pct"], abs=1.5)

    def seconds(programs):
        return sum(nc_program_time(p["gcode"], LATHE, reading_kind(p["gcode"], "lathe"))["total_s"] for p in programs)
    assert seconds(_turned(b)) == pytest.approx(seconds(_turned(a)), rel=0.03)
    assert _live(b) and seconds(_live(b)) > 0             # set up along the part's own flats and holes: the same work, its own order
    assert b["holes"]["drilled"] == a["holes"]["drilled"] == 1
    assert _never_inside(tilted, b, 1e-3) > 1000          # a program states its frame to six decimals: on the surface to a micron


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
        assert [p["name"] for p in r.json()["programs"]] == ["OP 1 - FRONT", "OP 2 - BACK, TURNED ROUND", "LIVE TOOL 1 - TOP", "LIVE TOOL 2 - SIDE +X"]
        assert post(kind="laser").status_code == 422
