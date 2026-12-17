"""Wire EDM programs from a model's slots: every expected length and time is worked out by hand from the slot's own sizes."""
import math

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")
from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore  # noqa: E402
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse  # type: ignore  # noqa: E402
from OCC.Core.BRepGProp import brepgprop  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # type: ignore  # noqa: E402
from OCC.Core.GProp import GProp_GProps  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt  # type: ignore  # noqa: E402
from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore  # noqa: E402
from OCC.Core.TopExp import topexp  # type: ignore  # noqa: E402
from OCC.Core.TopoDS import topods  # type: ignore  # noqa: E402
from OCC.Core.TopTools import TopTools_IndexedMapOfShape  # type: ignore  # noqa: E402

from cam.gcode import parse  # noqa: E402
from cam.generate import read_frame  # noqa: E402
from cam.motion import MachineLimits  # noqa: E402
from cam.nc_time import nc_program_time, time_program  # noqa: E402
from cam.toolpath import toolpath  # noqa: E402
from cam.wire_edm import LEAD_MM, WirePass, WireSlot, generate_wire  # noqa: E402

# A made-up wire EDM: rapid 3 m/min, its wire threaded in 12 s. Its feeds are a few mm/min, so its acceleration plays no part.
WIRE = MachineLimits(rapid_mm_min=3000.0, max_feed_mm_min=1000.0, accel_mm_s2=1000.0, jerk_mm_s3=None, junction_deviation_mm=0.01,
                     tool_change_s=0.0, block_rate_per_s=None, thread_s=12.0)
# The rough cut and two skims of a 6 mm wall: 4 mm/min, then twice and three times as fast.
PASSES = (WirePass("rough", 4.0), WirePass("skim 1", 8.0), WirePass("skim 2", 12.0))
T = 6.0   # the plate's thickness: the wall the wire goes through


def _faces(shape, inside):
    """The numbers of the model's faces whose middle `inside` accepts: how a slot's faces are named to the generator."""
    numbered = TopTools_IndexedMapOfShape()
    topexp.MapShapes(shape, TopAbs_FACE, numbered)
    found = []
    for i in range(1, numbered.Size() + 1):
        props = GProp_GProps()
        brepgprop.SurfaceProperties(topods.Face(numbered.FindKey(i)), props)
        c = props.CentreOfMass()
        if inside(c.X(), c.Y(), c.Z()):
            found.append(i - 1)
    return tuple(found)


def _plate():
    return BRepPrimAPI_MakeBox(100.0, 60.0, T).Shape()


def _open_slot():
    """A plate with a slot 2 mm wide running 8 mm in from its front edge (y = 0), through its 6 mm: three walls, open at the edge."""
    part = BRepAlgoAPI_Cut(_plate(), BRepPrimAPI_MakeBox(gp_Pnt(49.0, -1.0, -1.0), 2.0, 9.0, T + 2.0).Shape()).Shape()
    walls = _faces(part, lambda x, y, z: 48.9 < x < 51.1 and -0.1 < y < 8.1 and 0.1 < z < T - 0.1)
    return part, walls


def _closed_slot(depth=T + 2.0, z0=-1.0):
    """A plate with a slot with round ends, 20 mm long and 6 mm wide, in its middle: two flat walls and two half rounds."""
    slot = BRepPrimAPI_MakeBox(gp_Pnt(43.0, 27.0, z0), 14.0, 6.0, depth).Shape()
    for x in (43.0, 57.0):
        slot = BRepAlgoAPI_Fuse(slot, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, 30.0, z0), gp_Dir(0, 0, 1)), 3.0, depth).Shape()).Shape()
    part = BRepAlgoAPI_Cut(_plate(), slot).Shape()
    top = z0 + depth
    walls = _faces(part, lambda x, y, z: 39.9 < x < 60.1 and 26.9 < y < 33.1 and 0.1 < z < min(top, T) - 0.1)
    return part, walls


def _through_slit():
    """A plate cut right across by a slit 2 mm wide, open at both its ends: two walls 60 mm long that do not meet."""
    part = BRepAlgoAPI_Cut(_plate(), BRepPrimAPI_MakeBox(gp_Pnt(49.0, -1.0, -1.0), 2.0, 62.0, T + 2.0).Shape()).Shape()
    walls = _faces(part, lambda x, y, z: 48.9 < x < 51.1 and 0.1 < y < 59.9 and 0.1 < z < T - 0.1)
    return part, walls


def _timed(gcode):
    prog = parse(gcode, "wire")
    return prog, time_program(prog, WIRE)


class TestOpenSlot:
    def setup_method(self):
        part, walls = _open_slot()
        assert len(walls) == 3
        self.out = generate_wire(part, [WireSlot("s1", "8 mm slot x 2 mm through 6 mm", walls, T, PASSES)], wire_mm=0.25)

    def test_one_program_along_the_plate_s_thickness_one_operation_for_the_slot(self):
        assert self.out["not_generated"] == []
        assert len(self.out["programs"]) == 1
        program = self.out["programs"][0]
        assert program["axis"] == [0.0, 0.0, 1.0]
        (op,) = program["operations"]
        assert op["slot"] == "s1" and op["closed"] is False and op["threaded"] is True
        # The outline is the slot's own three walls at mid height: 8 mm in, 2 mm across, 8 mm out.
        assert op["path_mm"] == pytest.approx(18.0, abs=1e-3)
        assert op["thickness_mm"] == pytest.approx(T)

    def test_its_time_is_its_recorded_moves_at_the_feeds_given(self):
        prog, r = _timed(self.out["programs"][0]["gcode"])
        assert [o.label for o in prog.operations][-1] == "WIRE D0.25 - 8 MM SLOT X 2 MM THROUGH 6 MM"
        (op,) = r["operations"]
        # Each pass cuts the 18 mm outline: rough at 4, skims at 8 and 12 mm/min. The 3 mm outside the part at each end of a pass
        # cuts no metal: it is a move at the positioning rate, in the rapid figure.
        each = 18.0
        assert op["cutting_mm"] == pytest.approx(3 * each, abs=1e-2)
        assert op["cutting_s"] == pytest.approx(60.0 * each * (1 / 4.0 + 1 / 8.0 + 1 / 12.0), rel=2e-3)
        assert op["rapid_mm"] >= 6 * LEAD_MM - 1e-6
        assert op["thread_s"] == 12.0
        assert r["total_s"] == pytest.approx(op["cutting_s"] + op["rapid_s"] + 12.0, abs=0.01)
        assert r["warnings"] == [] or all(w["code"] != "no_feed" for w in r["warnings"])

    def test_each_further_pass_goes_back_the_other_way_and_the_wire_ends_outside_the_part(self):
        gcode = self.out["programs"][0]["gcode"]
        assert gcode.count("M60") == 1 and gcode.count("M50") == 1
        assert [line for line in gcode.splitlines() if line.startswith("(")][-3:] == ["(ROUGH)", "(SKIM 1)", "(SKIM 2)"]
        prog = parse(gcode, "wire")
        cuts = [s for s in prog.steps if getattr(s, "kind", "") == "feed"]
        rapids = [s for s in prog.steps if getattr(s, "kind", "") == "rapid"]
        # The wire comes in from 3 mm outside the front edge (y = -3) and leaves to 3 mm outside it: moves in the open. Every cut
        # starts and ends at the edge itself (y = 0).
        assert min(r.end[1] for r in rapids) == pytest.approx(-LEAD_MM, abs=1e-3)
        assert min(c.start[1] for c in cuts) == pytest.approx(0.0, abs=1e-3)
        assert cuts[0].start[1] == pytest.approx(0.0, abs=1e-3) and cuts[-1].end[1] == pytest.approx(0.0, abs=1e-3)
        # Three passes: in along one wall and out along the other, back, and in again: it ends outside the other wall, 2 mm across.
        assert abs(cuts[0].start[0] - cuts[-1].end[0]) == pytest.approx(2.0, abs=1e-3)

    def test_the_path_lies_on_the_model_at_the_wall_s_top_with_the_threading_as_a_run_of_its_own(self):
        gcode = self.out["programs"][0]["gcode"]
        frame = read_frame(gcode)
        assert frame is not None
        tp = toolpath(parse(gcode, "wire"), WIRE, "wire", frame=frame)
        assert tp["frame"] == "model" and tp["tool_axis"] == [0.0, 0.0, 1.0]
        kinds = [r["kind"] for r in tp["runs"]]
        # The wire begins where its program says it stands (G92), is threaded there, and only then moves: no move from anywhere else.
        assert kinds[0] == "thread"
        assert kinds.count("thread") == 1
        first = tp["runs"][0]["points"][:3]
        assert first[1] == pytest.approx(-LEAD_MM, abs=1e-3) and first[2] == pytest.approx(T, abs=1e-3)
        thread = next(r for r in tp["runs"] if r["kind"] == "thread")
        assert thread["t_end"] - thread["t_start"] == pytest.approx(12.0, abs=1e-3)
        cut = [r for r in tp["runs"] if r["kind"] == "cut"]
        pts = np.array([p for r in cut for p in zip(r["points"][0::3], r["points"][1::3], r["points"][2::3])])
        # Every cut point is on the slot's walls or its leads: x between 49 and 51, y from 3 mm outside the edge to the slot's end, z the top.
        assert pts[:, 0].min() == pytest.approx(49.0, abs=1e-3) and pts[:, 0].max() == pytest.approx(51.0, abs=1e-3)
        assert pts[:, 1].min() == pytest.approx(0.0, abs=1e-3) and pts[:, 1].max() == pytest.approx(8.0, abs=1e-3)
        assert np.allclose(pts[:, 2], T)
        assert tp["total_s"] == pytest.approx(nc_program_time(gcode, WIRE, "wire")["total_s"], abs=0.02)


class TestThroughSlit:
    def setup_method(self):
        part, walls = _through_slit()
        assert len(walls) == 2
        self.out = generate_wire(part, [WireSlot("t1", "60 mm slot x 2 mm through 6 mm", walls, T, PASSES[:2])])

    def test_its_two_walls_are_each_cut_from_end_to_end_the_wire_going_through_the_6_mm_wall(self):
        assert self.out["not_generated"] == []
        (program,) = self.out["programs"]
        # Its walls are 60 x 6: the wire goes the way that measures the 6 mm wall its passes were worked out for.
        assert program["axis"] == [0.0, 0.0, 1.0]
        (op,) = program["operations"]
        assert op["closed"] is False and op["walls"] == 2
        assert op["path_mm"] == pytest.approx(120.0, abs=1e-3)

    def test_the_second_wall_is_cut_back_the_other_way_and_the_move_between_them_is_outside_the_part(self):
        gcode = self.out["programs"][0]["gcode"]
        prog, r = _timed(gcode)
        (op,) = r["operations"]
        # Two passes over two walls of 60 mm: 120 mm at 4 mm/min and 120 mm at 8 mm/min; the wire threaded once.
        assert op["cutting_mm"] == pytest.approx(240.0, abs=1e-2)
        assert op["cutting_s"] == pytest.approx(60.0 * 120.0 * (1 / 4.0 + 1 / 8.0), rel=2e-3)
        assert op["thread_s"] == 12.0 and gcode.count("M60") == 1
        cuts = [s for s in prog.steps if getattr(s, "kind", "") == "feed"]
        assert len(cuts) == 4
        # The first wall is cut one way, the second back: each cut starts at the edge where the one before ended.
        assert cuts[0].end[1] == pytest.approx(cuts[1].start[1], abs=1e-3)
        assert abs(cuts[0].start[0] - cuts[1].start[0]) == pytest.approx(2.0, abs=1e-3)
        # Between the walls the wire is moved outside the part: never across the plate between its edges.
        for move in (s for s in prog.steps if getattr(s, "kind", "") == "rapid"):
            assert not (0.0 < move.start[1] < 60.0 and 0.0 < move.end[1] < 60.0)


class TestAWallWithAHoleAcrossIt:
    def test_a_hole_drilled_across_the_slit_does_not_break_its_walls_in_two(self):
        # The through slit with a 3 mm hole drilled across it at mid height: where the plane cuts the walls each is open at the hole.
        part, _ = _through_slit()
        hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(40.0, 30.0, T / 2.0), gp_Dir(1, 0, 0)), 1.5, 20.0).Shape()
        part = BRepAlgoAPI_Cut(part, hole).Shape()
        walls = _faces(part, lambda x, y, z: 48.9 < x < 51.1 and 0.1 < y < 59.9 and 0.1 < z < T - 0.1 and abs(abs(x - 50.0) - 1.0) < 0.01)
        assert len(walls) == 2
        out = generate_wire(part, [WireSlot("h1", "slit with a cross hole", walls, T, PASSES[:1])])
        assert out["not_generated"] == []
        (op,) = out["programs"][0]["operations"]
        # Each wall is one cut from end to end, straight on across the hole: 60 mm a wall.
        assert op["walls"] == 2 and op["path_mm"] == pytest.approx(120.0, abs=1e-3)


class TestClosedSlot:
    def setup_method(self):
        part, walls = _closed_slot()
        self.part, self.walls = part, walls
        self.out = generate_wire(part, [WireSlot("c1", "20 mm slot x 6 mm through 6 mm", walls, T, PASSES)])

    def test_its_outline_is_two_straights_and_two_half_rounds_gone_round_once_a_pass(self):
        assert self.out["not_generated"] == []
        (op,) = self.out["programs"][0]["operations"]
        assert op["closed"] is True and op["threaded"] is True
        # 2 x (20 - 6) + pi x 6 = 46.85 mm, the outline the costing's rule states for a slot with round ends.
        assert op["path_mm"] == pytest.approx(2 * 14.0 + math.pi * 6.0, rel=1e-3)

    def test_the_wire_is_threaded_inside_the_slot_cuts_in_goes_round_for_each_pass_and_comes_back(self):
        gcode = self.out["programs"][0]["gcode"]
        assert gcode.count("M60") == 1 and gcode.count("M50") == 1
        prog, r = _timed(gcode)
        (op,) = r["operations"]
        outline = 2 * 14.0 + math.pi * 6.0
        # The start hole is inside the slot: the cut in and the cut back are each at most half the slot's width.
        lead = (op["cutting_mm"] - 3 * outline) / 6.0
        assert 0.0 < lead <= 3.0 + 1e-6
        assert op["thread_s"] == 12.0
        thread = [s for s in prog.steps if getattr(s, "kind", "") == "thread"]
        assert len(thread) == 1
        start = prog.start
        assert start is not None and 40.0 < start[0] < 60.0 and 27.0 < start[1] < 33.0     # threaded inside the slot
        # A closed slot is all cutting: no move outside the metal, so no positioning time before or within it.
        assert op["rapid_s"] == 0.0

    def test_two_slots_of_one_direction_are_one_program_each_threaded_at_its_own_start_hole(self):
        part, walls = self.part, self.walls
        out = generate_wire(part, [WireSlot("a", "slot a", walls, T, PASSES[:1]), WireSlot("b", "slot b", walls, T, PASSES[:2])])
        (program,) = out["programs"]
        assert [o["slot"] for o in program["operations"]] == ["a", "b"]
        assert program["gcode"].count("M60") == 2 and program["gcode"].count("M50") == 2
        prog, r = _timed(program["gcode"])
        assert len(r["operations"]) == 2
        assert [o["thread_s"] for o in r["operations"]] == [12.0, 12.0]
        # Each operation is named by its own slot: the passes written between two slots are not the next one's name.
        assert [o["label"] for o in r["operations"]] == ["WIRE - SLOT A", "WIRE - SLOT B"]
        outline = 2 * 14.0 + math.pi * 6.0
        assert r["operations"][1]["cutting_mm"] - r["operations"][0]["cutting_mm"] == pytest.approx(outline + 2 * ((r["operations"][0]["cutting_mm"] - outline) / 2.0), rel=1e-3)


class TestWhatAWireCannotCut:
    def test_a_slot_with_a_floor_is_not_given_a_path(self):
        part, _ = _closed_slot(depth=4.0, z0=3.0)      # 3 mm deep from the top: blind
        walls = _faces(part, lambda x, y, z: 39.9 < x < 60.1 and 26.9 < y < 33.1 and 2.9 < z < T - 0.1)
        out = generate_wire(part, [WireSlot("b1", "blind slot", walls, 3.0, PASSES)])
        assert out["programs"] == []
        assert out["not_generated"] == [{"slot": "b1", "label": "blind slot", "reason": "the slot has a floor: a wire cuts through the part, not to a depth"}]

    def test_a_wall_that_is_not_the_thickness_the_passes_were_worked_out_for(self):
        part, walls = _open_slot()
        out = generate_wire(part, [WireSlot("s1", "slot", walls, 12.0, PASSES)])
        assert out["programs"] == []
        assert out["not_generated"][0]["reason"] == "its wall measures 6.00 mm along the wire, and its passes were worked out for 12.00 mm"

    def test_a_slit_too_narrow_for_an_outline(self):
        part = BRepAlgoAPI_Cut(_plate(), BRepPrimAPI_MakeBox(gp_Pnt(49.8, -1.0, -1.0), 0.4, 9.0, T + 2.0).Shape()).Shape()
        walls = _faces(part, lambda x, y, z: 49.7 < x < 50.3 and -0.1 < y < 8.1 and 0.1 < z < T - 0.1)
        out = generate_wire(part, [WireSlot("n1", "slit", walls, T, PASSES)])
        assert out["programs"] == [] and "slit narrower than two kerfs" in out["not_generated"][0]["reason"]

    def test_a_slot_named_without_its_end_wall_is_not_cut_through_the_metal_past_it(self):
        # The open slot's two side walls alone: they read as a slit open at both ends, but past their inner end there is metal.
        part, walls = _open_slot()
        side = tuple(f for f in walls if abs(_normal_x(part, f)) > 0.9)
        assert len(side) == 2
        out = generate_wire(part, [WireSlot("p1", "two walls", side, T, PASSES)])
        assert out["programs"] == []
        assert out["not_generated"][0]["reason"] == "a wall of it ends inside the part: the slot's outline is not whole in the faces named for it"

    def test_parallel_walls_that_measure_the_stated_wall_both_ways_or_neither_way_give_no_wire_direction(self):
        # A slit right across a 6 mm plate 6 mm wide: its walls are 6 x 6, so the 6 mm wall is found both ways.
        square = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(100.0, 6.0, T).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(49.0, -1.0, -1.0), 2.0, 8.0, T + 2.0).Shape()).Shape()
        walls = _faces(square, lambda x, y, z: 48.9 < x < 51.1 and 0.1 < y < 5.9 and 0.1 < z < T - 0.1)
        assert len(walls) == 2
        both = generate_wire(square, [WireSlot("q", "square slit", walls, T, PASSES)])
        assert both["not_generated"][0]["reason"] == "its walls are all parallel and measure 6.00 mm both ways: they give no one direction for the wire"
        part, slit = _through_slit()
        neither = generate_wire(part, [WireSlot("q", "slit", slit, 20.0, PASSES)])
        assert neither["not_generated"][0]["reason"] == "its walls are all parallel and measure 20.00 mm neither way: the wall its passes were worked out for is not found"

    def test_a_face_that_is_not_the_model_s_and_a_slot_with_no_pass(self):
        part, walls = _open_slot()
        out = generate_wire(part, [WireSlot("x", "wrong face", (9999,), T, PASSES), WireSlot("y", "no pass", walls, T, ())])
        assert [n["reason"] for n in out["not_generated"]] == ["face 9999 is not a face of the model", "it has no pass with a feed"]

    def test_the_slots_that_can_be_cut_still_are(self):
        part, walls = _open_slot()
        out = generate_wire(part, [WireSlot("bad", "wrong wall", walls, 12.0, PASSES), WireSlot("good", "slot", walls, T, PASSES)])
        assert [o["slot"] for o in out["programs"][0]["operations"]] == ["good"]
        assert [n["slot"] for n in out["not_generated"]] == ["bad"]


def _normal_x(part, number):
    numbered = TopTools_IndexedMapOfShape()
    topexp.MapShapes(part, TopAbs_FACE, numbered)
    return BRepAdaptor_Surface(topods.Face(numbered.FindKey(number + 1)), True).Plane().Axis().Direction().X()


class TestReadingAWireProgram:
    PROGRAM = "%\nO0001 (WIRE EDM)\nG21 G90\nN1 (SLOT A)\nG00 X0 Y0 Z6\nM60\nG01 X10 Y0 F5\nM50\nN2 (SLOT B)\nG00 X20 Y0\nM60\nG01 X30 Y0 F10\nM50\nM30\n%\n"

    def test_a_numbered_comment_starts_an_operation_and_m60_is_the_threading(self):
        prog, r = _timed(self.PROGRAM)
        assert [o["label"] for o in r["operations"]] == ["SLOT A", "SLOT B"]
        assert [o["thread_s"] for o in r["operations"]] == [12.0, 12.0]
        assert r["operations"][0]["cutting_s"] == pytest.approx(120.0, rel=1e-3)     # 10 mm at 5 mm/min
        assert r["operations"][1]["cutting_s"] == pytest.approx(60.0, rel=1e-3)      # 10 mm at 10 mm/min
        assert r["thread_s"] == 24.0
        assert r["total_s"] == pytest.approx(r["cutting_s"] + r["rapid_s"] + 24.0, abs=0.01)

    def test_a_wire_program_says_where_its_wire_starts_and_makes_no_move_to_get_there(self):
        prog, r = _timed("%\nO0001 (WIRE EDM)\nG21 G90\nN1 (SLOT A)\nG92 X5 Y7 Z6\nM60\nG01 X15 Y7 F5\nM50\nM30\n%\n")
        assert prog.start == (5.0, 7.0, 6.0)
        assert r["rapid_s"] == 0.0 and r["rapid_mm"] == 0.0
        assert r["cutting_mm"] == pytest.approx(10.0)

    def test_a_mill_reads_the_same_lines_as_it_always_did(self):
        # On a mill a numbered comment starts nothing, and M60 and M50 are not its codes: one operation, no threading time.
        prog = parse(self.PROGRAM, "mill")
        r = time_program(prog, WIRE)
        assert len(r["operations"]) == 1
        assert r["thread_s"] == 0.0
        assert not any(getattr(s, "kind", "") in ("thread", "wire_cut") for s in prog.steps)

    def test_a_machine_that_states_no_threading_time_times_none(self):
        no_time = MachineLimits(rapid_mm_min=3000.0, max_feed_mm_min=1000.0, accel_mm_s2=1000.0, jerk_mm_s3=None, junction_deviation_mm=0.01,
                                tool_change_s=0.0, block_rate_per_s=None)
        r = nc_program_time(self.PROGRAM, no_time, "wire")
        assert r["thread_s"] == 0.0
        tp = toolpath(parse(self.PROGRAM, "wire"), no_time, "wire")
        assert [x["kind"] for x in tp["runs"]].count("thread") == 0
