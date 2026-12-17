"""
One NC program for each setup of a machine (cam/setup_program.py), on made-up parts built by the planner tests.

What must hold:
  - nothing is lost and nothing is planned again: every operation of every side is in exactly one setup program, as it was written,
    and its cutting takes the time it took;
  - the order is by stage, then by tool: every side is roughed, then drilled, then tapped, then finished, then its edges broken,
    and inside a stage the tool in the spindle goes on;
  - the stage goes before a side's planned order (a bore planned after its side's holes is still roughed first); inside a stage a
    side's planned order is never changed (a pilot stays before its long drill);
  - the table's turn between sides is an event the reader reads and times, and the path is still drawn where it cuts the part;
  - a machine that holds one side a setup (a 3 axis mill) runs each side's own operations, by stage, and each cuts what it cut.
"""
from __future__ import annotations

import math

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")
pytest.importorskip("shapely")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeHalfSpace  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Dir, gp_Pln, gp_Pnt  # type: ignore  # noqa: E402

import test_cam_generate as milled  # noqa: E402
from cam.catalog import (CENTER_DRILLING, CHAMFER_MILLING, DRILLING, FINISH_BORING, GENERAL_MILL_FINISHING, PECKING, REAMING,  # noqa: E402
                         ROUGH_BORING, ROUGH_MILLING, TAPPING)
from cam.gcode import Event, Move, parse  # noqa: E402
from cam.generate import generate, read_frame  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402
from cam.setup_program import STAGE, TOOL_AWAY, Block, Side, assemble, order, read_side, write  # noqa: E402
from cam.toolpath import toolpath  # noqa: E402

MACHINE = MachineLimits(rapid_mm_min=30000, max_feed_mm_min=10000, accel_mm_s2=2000, jerk_mm_s3=None, junction_deviation_mm=0.01,
                        tool_change_s=5.0, block_rate_per_s=None, index_s=1.1)


def _inclined():
    """A 100 x 100 x 50 block with a corner cut off by a plane square to (1, 1, 1), and the planner tests' block beside it in kind:
    its programs are a top, a bottom, sides and a side at an angle."""
    plane = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(75, 75, 25), gp_Dir(1, 1, 1)), -500, 500, -500, 500).Face()
    return BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(100.0, 100.0, 50.0).Shape(), BRepPrimAPI_MakeHalfSpace(plane, gp_Pnt(200, 200, 200)).Solid()).Shape()


@pytest.fixture(scope="module")
def block():
    """Top (a pocket, four holes), bottom (a pocket), a side (a hole): three sides."""
    return generate(milled._block(), "aluminium", 12000, 10000, [], 30.0)


@pytest.fixture(scope="module")
def inclined():
    return generate(_inclined(), "aluminium", 12000, 10000, [], 30.0)


def _time(gcode: str):
    return nc_program_time(gcode, MACHINE, "mill")


def _one_setup(out):
    return [list(range(len(out["programs"])))]


# ---------------------------------------------------------------------------------------------------------------- the order rule

def _side(index: int, ops) -> Side:
    blocks = [Block(side=index, index=j, tool=tool, label=f"{operation} T{tool}", lines=[f"({operation})", f"T{tool} M06"], operation=operation)
              for j, (tool, operation) in enumerate(ops)]
    return Side(index=index, name=f"SIDE {index}", frame=(0.0,) * 12, banner="", modal="G21", blocks=blocks)


def _loads(run) -> int:
    return sum(1 for k, x in enumerate(run) if k == 0 or x.tool != run[k - 1].tool)


def _places(run):
    """Where each operation of a run stands in it, by (side, its place on the side)."""
    return {(x.side, x.index): k for k, x in enumerate(run)}


def test_every_side_is_roughed_then_drilled_then_tapped_then_finished_and_the_tool_in_the_spindle_goes_on():
    a = _side(0, [("1", ROUGH_MILLING), ("2", GENERAL_MILL_FINISHING), ("3", DRILLING), ("4", TAPPING)])
    b = _side(1, [("1", ROUGH_MILLING), ("2", GENERAL_MILL_FINISHING), ("3", DRILLING)])
    c = _side(2, [("5", ROUGH_MILLING), ("2", GENERAL_MILL_FINISHING), ("6", CHAMFER_MILLING)])
    run = order([a, b, c])
    assert [(x.side, x.tool) for x in run] == [
        (0, "1"), (1, "1"), (2, "5"),                 # roughing: tool 1 on both sides it is on, then the third side's own
        (0, "3"), (1, "3"),                           # holes
        (0, "4"),                                     # threads
        (0, "2"), (1, "2"), (2, "2"),                 # finishing: one tool, three sides
        (2, "6"),                                     # edges
    ]
    # Side by side this is 10 tool calls of 10; in this order six tools are loaded once each.
    assert _loads(run) == 6
    assert [STAGE[x.operation] for x in run] == sorted(STAGE[x.operation] for x in run)


def test_a_side_planned_holes_then_its_bore_has_the_bore_roughed_first_and_finished_after_the_holes():
    """The stage goes before a side's planned order: the planner writes a tilted side's holes, then its bore (spot, drill, tap, rough
    bore, finish bore). Run so, the bore would be roughed after another side is finished."""
    tilted = _side(0, [("19", CENTER_DRILLING), ("20", DRILLING), ("22", TAPPING), ("17", ROUGH_BORING), ("18", FINISH_BORING)])
    top = _side(1, [("2", ROUGH_MILLING), ("9", GENERAL_MILL_FINISHING)])
    run = order([tilted, top])
    assert [(x.side, x.operation) for x in run] == [
        (0, ROUGH_BORING), (1, ROUGH_MILLING),
        (0, CENTER_DRILLING), (0, DRILLING),
        (0, TAPPING),
        (0, FINISH_BORING), (1, GENERAL_MILL_FINISHING),
    ]
    at = _places(run)
    assert at[(0, 3)] < at[(1, 1)], "the tilted side's bore is roughed before the top is finished"


def test_several_bores_are_all_roughed_then_all_finished():
    """A side planned bore by bore (rough, finish, rough, finish): every bore is roughed before one is finished, each in planned order."""
    side = _side(0, [("3", ROUGH_BORING), ("13", FINISH_BORING), ("4", ROUGH_BORING), ("14", FINISH_BORING)])
    assert [x.index for x in order([side])] == [0, 2, 1, 3]


def test_a_pilot_stays_before_its_long_drill_and_a_spot_before_its_drill():
    """Inside a stage a side's planned order is kept, whatever it costs in tool loads: the long drill starts at its pilot's bottom
    (cam/generate.py drill_ops). The other side asks for the same two drills the other way round."""
    deep = _side(0, [("19", CENTER_DRILLING), ("60", DRILLING), ("61", PECKING)])        # spot, pilot, long drill
    other = _side(1, [("61", DRILLING), ("60", DRILLING)])
    run = order([deep, other])
    for side in (deep, other):
        assert [x.index for x in run if x.side == side.index] == list(range(len(side.blocks)))
    assert _loads(run) == 4                                                              # 19, and one of the two drills twice


def test_a_hole_is_drilled_before_it_is_tapped_reamed_or_fine_bored():
    """The planner writes a side's holes as spot, drill, ream or fine bore, tap (cam/generate.py drill_ops): a precise hole is drilled
    undersize for its reamer. The holes are made in their stage, the threads in theirs, the reaming with the finishing."""
    side = _side(0, [("2", ROUGH_MILLING), ("9", GENERAL_MILL_FINISHING), ("19", CENTER_DRILLING), ("20", DRILLING), ("30", REAMING),
                     ("31", FINISH_BORING), ("22", TAPPING)])
    run = order([side])
    assert [x.operation for x in run] == [ROUGH_MILLING, CENTER_DRILLING, DRILLING, TAPPING, GENERAL_MILL_FINISHING, REAMING, FINISH_BORING]
    at = _places(run)
    assert at[(0, 3)] < min(at[(0, 4)], at[(0, 5)], at[(0, 6)])


def test_the_tool_loaded_next_is_the_one_that_can_do_most_of_its_work_now():
    """Three sides drill with two drills. Tool 7 is one side's first and two sides' second; tool 8 is those two sides' first. Loading 8
    first frees all of 7's work for one load of it: two loads. Taking the first side's tool (7) first would load 7 a second time."""
    a = _side(0, [("7", DRILLING)])
    b = _side(1, [("8", DRILLING), ("7", DRILLING)])
    c = _side(2, [("8", DRILLING), ("7", DRILLING)])
    run = order([a, b, c])
    assert [(x.side, x.tool) for x in run] == [(1, "8"), (2, "8"), (0, "7"), (1, "7"), (2, "7")]
    assert sum(1 for k, x in enumerate(run) if k == 0 or x.tool != run[k - 1].tool) == 2


def test_two_sides_that_use_two_tools_in_opposite_orders_load_one_of_them_twice():
    """Inside a stage neither side's own order may change, so one tool has to come back: three loads, not two."""
    a = _side(0, [("1", ROUGH_MILLING), ("2", ROUGH_MILLING)])
    b = _side(1, [("2", ROUGH_MILLING), ("1", ROUGH_MILLING)])
    run = order([a, b])
    assert _loads(run) == 3
    for side in (a, b):
        assert [x.index for x in run if x.side == side.index] == [0, 1]


def test_sides_whose_operations_state_no_catalog_operation_are_run_one_after_another():
    """Programs planned before the operations were stated say no stage: nothing is reordered on a guess."""
    a = _side(0, [("1", ROUGH_MILLING), ("2", GENERAL_MILL_FINISHING)])
    b = _side(1, [("1", ROUGH_MILLING), ("2", GENERAL_MILL_FINISHING)])
    b.blocks[1].operation = None
    assert [(x.side, x.index) for x in order([a, b])] == [(0, 0), (0, 1), (1, 0), (1, 1)]


def test_every_catalog_operation_of_the_mill_planner_has_a_stage():
    from cam.catalog import MILL_OPERATIONS
    assert set(STAGE) == set(MILL_OPERATIONS)


# ------------------------------------------------------------------------------------------------------------- the setup programs

def test_a_side_program_is_read_into_its_operations_as_they_were_written(block):
    for i, program in enumerate(block["programs"]):
        side = read_side(i, program["gcode"], program["operations"])
        assert len(side.blocks) == len(program["operations"]) > 0
        assert side.name == program["name"].split(" - ", 1)[1]
        assert side.frame == tuple(float(v) for v in [*read_frame(program["gcode"]).origin, *read_frame(program["gcode"]).axes.reshape(-1)])
        # Its blocks, put back together, are the program's own lines between its head and its end.
        body = [line for line in program["gcode"].splitlines() if line.strip()]
        assert [line for b in side.blocks for line in b.lines] == body[3:-2]


def test_one_setup_holds_every_operation_once_each_side_in_its_own_order_inside_a_stage(inclined):
    setups = assemble(inclined["programs"], _one_setup(inclined))
    assert len(setups) == 1 and len(inclined["programs"]) >= 4
    ran = [(o["side"], o["index"]) for o in setups[0]["operations"]]
    assert sorted(ran) == sorted((i, j) for i, p in enumerate(inclined["programs"]) for j in range(len(p["operations"])))
    for i, p in enumerate(inclined["programs"]):
        for stage in set(STAGE.values()):
            of_stage = [j for j, o in enumerate(p["operations"]) if STAGE[o["operation"]] == stage]
            assert [j for s, j in ran if s == i and j in of_stage] == of_stage
    # What each operation is comes with it: the catalog operation and the faces its side program states.
    for o in setups[0]["operations"]:
        said = inclined["programs"][o["side"]]["operations"][o["index"]]
        assert (o["operation"], o["faces"]) == (said["operation"], said["faces"])
    assert setups[0]["name"].startswith("SETUP 1 OF 1 - TOP AND ") and setups[0]["frame"] == "setup"


def test_no_stage_starts_while_an_earlier_one_has_work_left_on_any_side(inclined, block):
    """Over the whole setup the stages never go back: nothing is finished while a side still waits to be roughed, drilled or tapped."""
    for part, least in ((inclined, 2), (block, 3)):          # the block has holes too: its holes are made before it is finished
        run = assemble(part["programs"], _one_setup(part))[0]["operations"]
        stages = [STAGE[o["operation"]] for o in run]
        assert stages == sorted(stages) and len(set(stages)) >= least


def test_the_setup_program_is_read_completely_and_cuts_exactly_what_its_sides_cut(inclined):
    setup = assemble(inclined["programs"], _one_setup(inclined))[0]
    whole = _time(setup["gcode"])
    sides = [_time(p["gcode"]) for p in inclined["programs"]]
    assert whole["complete"], whole["warnings"]
    assert whole["cutting_mm"] == pytest.approx(sum(s["cutting_mm"] for s in sides), abs=1e-3)
    # Each figure is stated to the millisecond: a sum of rounded sides is within one of the whole's for each side.
    assert whole["cutting_s"] == pytest.approx(sum(s["cutting_s"] for s in sides), abs=1e-3 * len(sides))
    assert whole["counts"]["holes"] == sum(s["counts"]["holes"] for s in sides)
    # Each operation's own cutting is what it was in its side's program.
    for done, o in zip(whole["operations"], setup["operations"]):
        was = sides[o["side"]]["operations"][o["index"]]
        assert done["label"] == was["label"] and done["tool"] == was["tool"]
        assert done["cutting_s"] == pytest.approx(was["cutting_s"], rel=1e-9, abs=1e-9)
        assert done["cutting_mm"] == pytest.approx(was["cutting_mm"], abs=1e-6)


def test_combining_the_sides_never_takes_more_tool_changes_and_the_tables_turns_are_timed(inclined):
    setup = assemble(inclined["programs"], _one_setup(inclined))[0]
    whole = _time(setup["gcode"])
    apart = sum(_time(p["gcode"])["counts"]["tool_changes"] for p in inclined["programs"])
    assert whole["counts"]["tool_changes"] <= apart
    # A turn each time the run goes to a side the table stands another way for.
    sides = [read_side(i, p["gcode"]) for i, p in enumerate(inclined["programs"])]
    turns, on = 0, setup["operations"][0]["side"]
    for o in setup["operations"]:
        if o["side"] != on:
            turns += 0 if sides[o["side"]].frame[3:] == sides[on].frame[3:] else 1
            on = o["side"]
    first = setup["operations"][0]["side"] != setup["sides"][0]["index"]
    assert whole["counts"]["table_turns"] == turns + (1 if first else 0) > 0
    assert whole["index_s"] == pytest.approx(whole["counts"]["table_turns"] * MACHINE.index_s, abs=1e-3)
    assert whole["total_s"] == pytest.approx(sum(whole[k] for k in ("cutting_s", "rapid_s", "tool_change_s", "index_s", "dwell_s", "spindle_s")), abs=0.01)


def test_the_path_of_a_setup_program_is_drawn_where_its_sides_cut_the_part(inclined):
    """Each run is placed by the frame of the side it is cut in: the cuts of the setup's program are the cuts of its sides' programs."""
    setup = assemble(inclined["programs"], _one_setup(inclined))[0]

    def cuts(gcode):
        path = toolpath(parse(gcode, "mill"), MACHINE, "mill", 10 ** 9, read_frame(gcode))
        return sorted(tuple(r["points"][k:k + 3]) for r in path["runs"] if r["kind"] == "cut" for k in range(0, len(r["points"]), 3)), path

    whole, path = cuts(setup["gcode"])
    apart = sorted(p for program in inclined["programs"] for p in cuts(program["gcode"])[0])
    assert len(whole) == len(apart) > 100
    assert all(math.dist(a, b) < 2e-3 for a, b in zip(whole, apart))
    # A run cut on a turned side says the way the spindle stands for it.
    axes = {tuple(r["tool_axis"]) for r in path["runs"] if "tool_axis" in r}
    assert len(axes) >= 2


def test_a_machine_that_holds_one_side_a_setup_runs_each_sides_own_operations_by_stage(block):
    """A 3 axis mill: a setup for each side. Nothing is combined and the table never turns; a side's own operations are run in the
    stages' order (its holes before its finishing), and each cuts what it cut."""
    setups = assemble(block["programs"], [[i] for i in range(len(block["programs"]))])
    assert len(setups) == len(block["programs"]) == 3
    for setup, program in zip(setups, block["programs"]):
        now, was = _time(setup["gcode"]), _time(program["gcode"])
        planned = list(range(len(program["operations"])))
        assert [o["index"] for o in setup["operations"]] == sorted(planned, key=lambda j: STAGE[program["operations"][j]["operation"]])
        assert now["counts"]["table_turns"] == 0 and now["index_s"] == 0
        for key in ("cutting_s", "cutting_mm"):
            assert now[key] == pytest.approx(was[key], abs=1e-6), key
        assert now["counts"]["holes"] == was["counts"]["holes"] and now["complete"]
        assert setup["name"] == f"SETUP {setups.index(setup) + 1} OF 3 - {program['name'].split(' - ', 1)[1]}"


def test_two_setups_split_the_sides_between_them(block):
    """The part turned over once: the top and the side in the first setup, the bottom in the second."""
    names = [p["name"] for p in block["programs"]]
    bottom = next(i for i, n in enumerate(names) if "BOTTOM" in n)
    first = [i for i in range(len(names)) if i != bottom]
    setups = assemble(block["programs"], [first, [bottom]])
    assert [[s["index"] for s in setup["sides"]] for setup in setups] == [first, [bottom]]
    assert setups[0]["name"].startswith("SETUP 1 OF 2 - TOP AND 1 MORE SIDE") and setups[1]["name"] == "SETUP 2 OF 2 - BOTTOM, FLIPPED"
    assert sum(len(setup["operations"]) for setup in setups) == sum(len(p["operations"]) for p in block["programs"])
    assert all(_time(setup["gcode"])["complete"] for setup in setups)


def test_every_side_is_in_exactly_one_setup(block):
    n = len(block["programs"])
    for wrong in ([[0, 1]], [[0, 1, 2], [2]], [list(range(n)), []], [[0, 1, 5]]):
        with pytest.raises(ValueError):
            assemble(block["programs"], wrong)


def test_a_program_that_is_not_a_planners_is_not_taken_for_a_side():
    with pytest.raises(ValueError, match="model frame"):
        read_side(0, "%\nO0001 (MY PROGRAM)\nG21 G90\n(DRILL)\nT1 M06\nG00 X0 Y0\nM30\n%\n")
    with pytest.raises(ValueError, match="title"):
        read_side(0, "G21 G90\nT1 M06\nG00 X0 Y0\nM30\n")


# ---------------------------------------------------------------------------------------------------------- the reader's part

FRAME_A = "(MODEL FRAME 0 0 0 1 0 0 0 1 0 0 0 1)"
FRAME_B = "(MODEL FRAME 100 0 50 0 1 0 0 0 1 1 0 0)"      # another side: its tool axis is the model's +X
FRAME_C = "(MODEL FRAME 10 20 0 1 0 0 0 1 0 0 0 1)"       # the first side's axes, another zero


def _program(*calls: str) -> str:
    body = ["%", f"O0001 (SETUP 1 OF 1 - TOP) {FRAME_A} (CHECK)", "G21 G90 G17 G40 G49 G80 G94", "(ROUGH - END MILL D10)", "T1 M06", "S8000 M03",
            "G00 G54 X0 Y0", "G43 H1 Z5", "G01 Z-1 F500", "G01 X10 F1000", "G00 Z50"]
    for k, frame in enumerate(calls, start=2):
        body += [f"(DRILL - DRILL D{k})", f"T{k} M06", "G69", f"G68.2 P3 Q1 X0 Y0 Z0 I1 J0 K0 {frame}", "G68.2 P3 Q2 I0 J0 K1", "G53.1 (A SIDE)",
                 "S3000 M03", "G00 G54 X5 Y5", "G43 H2 Z5", "G01 Z-2 F200", "G00 Z50"]
    return "\n".join([*body, "G69", "M30", "%"]) + "\n"


def test_a_work_plane_call_is_a_table_turn_not_a_move_and_names_no_operation():
    prog = parse(_program(FRAME_B), "mill")
    assert [e.kind for e in prog.steps if isinstance(e, Event)].count("index") == 1
    assert [o.label for o in prog.operations] == ["ROUGH - END MILL D10", "DRILL - DRILL D2"]
    # The call's X Y Z I J K are the plane's, not a position: no move goes to them.
    assert all(m.end != (0.0, 0.0, 0.0) for m in prog.steps if isinstance(m, Move))
    # The turn is the operation's it positions for, and the moves after it are in the new plane.
    turn = next(e for e in prog.steps if isinstance(e, Event) and e.kind == "index")
    assert turn.op == 1
    assert {m.plane for m in prog.steps if isinstance(m, Move) and m.op == 1} == {1} and len(prog.planes) == 2
    timed = nc_program_time(_program(FRAME_B), MACHINE, "mill")
    assert timed["complete"] and timed["counts"]["table_turns"] == 1 and timed["operations"][1]["index_s"] == pytest.approx(1.1)


def test_a_plane_the_table_already_stands_for_takes_no_turn():
    """Another zero on the same axes (two programs' origins on one side): the table does not move."""
    timed = nc_program_time(_program(FRAME_C), MACHINE, "mill")
    assert timed["counts"]["table_turns"] == 0 and timed["index_s"] == 0
    back = nc_program_time(_program(FRAME_B, FRAME_A), MACHINE, "mill")
    assert back["counts"]["table_turns"] == 2


def test_a_tilted_plane_that_states_no_model_frame_is_timed_and_said():
    """Another post's G68.2: the turn is real, where the plane is on the part is not known."""
    text = _program(FRAME_B).replace(FRAME_B, "")
    timed = nc_program_time(text, MACHINE, "mill")
    assert timed["counts"]["table_turns"] == 1
    assert any(w["code"] == "work_plane" for w in timed["warnings"]) and timed["complete"]


def test_a_program_with_no_work_plane_call_is_timed_as_before():
    timed = nc_program_time(_program(), MACHINE, "mill")
    assert timed["counts"]["table_turns"] == 0 and timed["index_s"] == 0 and len(timed["operations"]) == 1


def _cuts(text: str):
    return [(m.kind, round(m.length, 3), m.feed) for m in parse(text).steps if isinstance(m, Move)]


def test_a_safety_line_that_cancels_the_work_plane_still_sets_its_units_and_modes():
    """A post writes G69 on its safety line, beside the units and the modes: only the G69 is the work plane's."""
    body = "T1 M06\nS1000 M03\nG00 X0 Y0 Z1.\nG01 Z-1. F10.\nG01 X4.\nM30\n%\n"
    plain = _cuts("%\nO0001 (INCH)\nG20 G17 G40 G49 G80 G90\n" + body)
    assert plain == [("rapid", 25.4, None), ("feed", 50.8, 254.0), ("feed", 101.6, 254.0)]
    assert _cuts("%\nO0001 (INCH)\nG20 G17 G40 G49 G69 G80 G90\n" + body) == plain


def test_a_mode_set_beside_a_work_plane_word_is_kept():
    """G91 on a line with G69: the moves after it are incremental."""
    text = "%\nO0001 (STEPS)\nG21 G90\nT1 M06\nS1000 M03\nG00 X0 Y0 Z10.\nG91 G69\nG01 X10. F100\nG01 X10.\nM30\n%\n"
    assert [length for kind, length, _ in _cuts(text) if kind == "feed"] == [10.0, 10.0]


def test_a_move_on_the_line_that_turns_the_table_is_read_and_the_planes_own_values_are_not():
    """G68.2's X Y Z I J K are the plane's, never a place to go to; a move written beside G53.1 or G69 is a move."""
    head = "%\nO0001 (ANOTHER POST)\nG21 G90\nT1 M06\nS1000 M03\nG00 X0 Y0 Z50.\n"
    called = parse(head + "G68.2 P1 Q123 X100. Y0 Z0 I0 J90. K0\nG53.1 P1\nG01 X10. F100\nM30\n%\n")
    assert [(m.kind, m.length) for m in called.steps if isinstance(m, Move)] == [("rapid", 50.0), ("feed", 10.0)]
    assert [e.kind for e in called.steps if isinstance(e, Event) and e.kind == "index"] == ["index"]
    beside = parse(head + "G68.2 X100. Y0 Z0 I0 J90. K0\nG53.1 G00 X20.\nG69 G00 Z80.\nM30\n%\n")
    assert [(m.kind, m.length) for m in beside.steps if isinstance(m, Move)] == [("rapid", 50.0), ("rapid", 20.0), ("rapid", 30.0)]


# ------------------------------------------------------------------------------------------------------------------ the routes

class TestSetupRoutes:
    """POST /cam/setup-programs and /cam/setup-times: a part's side programs as each machine runs them, in its own setups."""

    LIMITS = {"rapid_mm_min": 30000, "max_feed_mm_min": 10000, "accel_mm_s2": 2000, "junction_deviation_mm": 0.01, "tool_change_s": 5,
              "index_s": 1.1}

    @pytest.fixture(scope="class")
    @classmethod
    def client(cls):
        from fastapi.testclient import TestClient
        import main
        main.limiter.enabled = False
        yield TestClient(main.app), main
        main.limiter.enabled = True

    def _send(self, client, route, programs, **data):
        import json as _json
        test_client, main = client
        files = [("programs", (f"side-{i}.nc", p["gcode"].encode(), "text/plain")) for i, p in enumerate(programs)]
        form = {k: v if isinstance(v, str) else _json.dumps(v) for k, v in data.items()}
        form.setdefault("stated", _json.dumps([p.get("operations") for p in programs]))
        return test_client.post(route, headers={"X-API-Key": main._CAD_API_KEY}, data=form, files=files)

    def test_the_setup_programs_of_a_machine_are_the_modules_own(self, client, block):
        setups = [[0, 2], [1]]
        r = self._send(client, "/cam/setup-programs", block["programs"], setups=setups)
        assert r.status_code == 200, r.text
        got = r.json()
        assert got["version"] == "cam-setup-3"
        assert got["setups"] == assemble(block["programs"], setups)

    def test_each_machine_is_timed_in_its_own_setups_in_one_call(self, client, block):
        n = len(block["programs"])
        machines = [
            {"key": "five", "limits": self.LIMITS, "setups": [list(range(n))]},
            {"key": "three", "limits": self.LIMITS, "setups": [[i] for i in range(n)]},
            {"key": "slow-spindle", "limits": self.LIMITS, "spindle_limit_rpm": 3000, "setups": [list(range(n))]},
        ]
        r = self._send(client, "/cam/setup-times", block["programs"], machines=machines)
        assert r.status_code == 200, r.text
        on = r.json()["machines"]
        assert [len(on[k]["setups"]) for k in ("five", "three", "slow-spindle")] == [1, n, 1]
        total = lambda key, field: sum(s["times"][field] for s in on[key]["setups"])   # noqa: E731
        # The same cutting whichever way the part is held; the turns only where sides share a setup.
        assert total("five", "cutting_s") == pytest.approx(total("three", "cutting_s"), abs=0.01)     # each program's time is to a millisecond
        assert on["five"]["setups"][0]["times"]["counts"]["table_turns"] > 0
        assert all(s["times"]["counts"]["table_turns"] == 0 for s in on["three"]["setups"])
        assert total("five", "tool_change_s") <= total("three", "tool_change_s")
        # A slower spindle cuts the same paths at a lower feed.
        assert total("slow-spindle", "cutting_s") > total("five", "cutting_s")
        # Every operation says the side and the place in it that it comes from.
        five = on["five"]["setups"][0]
        assert len(five["operations"]) == len(five["times"]["operations"]) == sum(len(p["operations"]) for p in block["programs"])
        assert all(s["times"]["complete"] for key in on for s in on[key]["setups"])

    def test_the_toolpaths_of_the_setups_are_in_the_models_coordinates_one_a_setup(self, client, block):
        setups = [[0, 2], [1]]
        r = self._send(client, "/cam/setup-toolpaths", block["programs"], setups=setups, machine=self.LIMITS)
        assert r.status_code == 200, r.text
        paths = r.json()["toolpaths"]
        assert len(paths) == 2 and all(p["frame"] == "model" for p in paths)
        # The operations of a path are its setup's, in the order they run; the first setup turns to its second side.
        written = assemble(block["programs"], setups)
        assert [len(p["operations"]) for p in paths] == [len(s["operations"]) for s in written]
        assert len({tuple(run["tool_axis"]) for run in paths[0]["runs"] if "tool_axis" in run}) == 2
        assert self._send(client, "/cam/setup-toolpaths", block["programs"], setups=setups, machine={"rapid_mm_min": 1}).status_code == 422
        assert self._send(client, "/cam/setup-toolpaths", block["programs"], setups=[[0]], machine=self.LIMITS).status_code == 422

    def test_refuses_setups_that_do_not_hold_every_side_once(self, client, block):
        n = len(block["programs"])
        for wrong in ([[0]], [list(range(n)), [0]], [[0, 1, 9]], [], "not json", [[0, "1", 2]]):
            assert self._send(client, "/cam/setup-programs", block["programs"], setups=wrong).status_code == 422
            bad = [{"key": "m", "limits": self.LIMITS, "setups": wrong}] if not isinstance(wrong, str) else wrong
            assert self._send(client, "/cam/setup-times", block["programs"], machines=bad).status_code == 422

    def test_refuses_bad_machines_and_programs_that_are_no_planners(self, client, block):
        n = len(block["programs"])
        one = [list(range(n))]
        same_key = [{"key": "a", "limits": self.LIMITS, "setups": one}, {"key": "a", "limits": self.LIMITS, "setups": one}]
        assert self._send(client, "/cam/setup-times", block["programs"], machines=same_key).status_code == 422
        negative = [{"key": "a", "limits": {**self.LIMITS, "index_s": -1}, "setups": one}]
        assert self._send(client, "/cam/setup-times", block["programs"], machines=negative).status_code == 422
        assert self._send(client, "/cam/setup-times", block["programs"], machines=[{"key": "a", "limits": self.LIMITS, "setups": one}],
                          stated="[1]").status_code == 422
        # What is stated of an operation is an object: a list of anything else is refused, not an internal error.
        words = [["Rough Milling"] * len(p["operations"]) for p in block["programs"]]
        assert self._send(client, "/cam/setup-programs", block["programs"], setups=one, stated=words).status_code == 422
        shop = [{"gcode": "%\nO0001 (SHOP PROGRAM)\nG21 G90\nT1 M06\nG01 X10 F100\nM30\n%\n", "operations": None}]
        refused = self._send(client, "/cam/setup-programs", shop, setups=[[0]])
        assert refused.status_code == 422 and "model frame" in refused.json()["detail"]


# ── An operation sends its tool away only when it must ───────────────────────

def _made_side(index: int, name: str) -> Side:
    frame = (0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
    return Side(index=index, name=name, frame=frame, banner="", modal="G21 G90 G17 G40 G49 G80 G94", blocks=[])


def _made_block(side: int, index: int, tool: str, away: bool = True) -> Block:
    lines = [f"(OP {side}.{index})", f"T{tool} M06", "S1000 M03", "G00 G54 X0. Y0.", f"G43 H{tool} Z5. M08", "G01 Z-1. F300", "G00 Z5."]
    return Block(side=side, index=index, tool=tool, label=f"OP {side}.{index}", lines=lines + (list(TOOL_AWAY) if away else []))


def _op_lines(text: str):
    """Each operation's lines, from its tool call to the next one's name."""
    out, cur = [], None
    for line in text.splitlines():
        if " M06" in line:
            cur = []
            out.append(cur)
        elif line.startswith("(OP") or line in ("M30", "%"):
            cur = None
        elif cur is not None:
            cur.append(line)
    if out and out[-1] and out[-1][-1] == "G69":
        out[-1].pop()                      # the program's own last line before M30, not the operation's
    return out


def test_the_same_tool_on_the_same_side_stays_at_the_part_between_two_operations():
    text = write(1, 1, [_made_side(0, "TOP")], [_made_block(0, 0, "1"), _made_block(0, 1, "1"), _made_block(0, 2, "2")])
    first, second, third = _op_lines(text)
    assert "G91 G28 Z0." not in first and "M05" not in first and "M09" not in first
    assert second[-4:] == list(TOOL_AWAY) and third[-4:] == list(TOOL_AWAY)
    # The machine reads it so: one way down, then up and down at the one tool change, then up at the end.
    r = nc_program_time(text, MachineLimits(rapid_mm_min=6000.0, max_feed_mm_min=10000.0, accel_mm_s2=1000.0, jerk_mm_s3=None,
                                            junction_deviation_mm=0.01, tool_change_s=2.0, block_rate_per_s=None, change_travel_mm=200.0))
    one_way = 200.0 / 100.0 + 100.0 / 1000.0
    assert r["counts"]["tool_changes"] == 2 and len(r["operations"]) == 3
    assert r["retract_s"] == pytest.approx(4 * one_way)
    assert r["operations"][1]["retract_s"] == pytest.approx(one_way)       # only its way up: it came from the first with no travel


def test_the_same_tool_on_another_side_goes_up_before_the_table_turns():
    text = write(1, 1, [_made_side(0, "TOP"), _made_side(1, "SIDE +X")], [_made_block(0, 0, "1"), _made_block(1, 0, "1")])
    first, second = _op_lines(text)
    assert first[-4:] == list(TOOL_AWAY) and second[-4:] == list(TOOL_AWAY)


def test_a_side_program_that_left_its_tool_at_the_part_is_ended_by_the_setup_where_its_order_needs_it():
    # In its own side's program the first block was followed by the same tool; the setup runs another tool after it.
    text = write(1, 1, [_made_side(0, "TOP")], [_made_block(0, 0, "1", away=False), _made_block(0, 1, "2")])
    first, second = _op_lines(text)
    assert first[-4:] == list(TOOL_AWAY)
    assert first.count("M05") == 1 and second.count("M05") == 1
