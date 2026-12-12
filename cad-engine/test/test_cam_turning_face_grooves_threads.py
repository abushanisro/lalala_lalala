"""
What a lathe makes that the turned profile alone does not show (cam/turning.py, cam-turn-6), on made-up turned parts built here:
a bore whose wall is cut away over most of its turn, a ring groove in a face and in the floor of a bore, and a thread the model
draws as a helix in its bore.

What must hold: each is the lathe's work (bored, plunged with a face-grooving insert, thread turned), the tool never enters the part,
and the live tools are left only what turning cannot make: nothing of it is milled as a 3D surface or sent to EDM.
"""
from __future__ import annotations

import math

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakePolygon, BRepBuilderAPI_MakeWire  # type: ignore  # noqa: E402
from OCC.Core.BRepLib import breplib  # type: ignore  # noqa: E402
from OCC.Core.BRepOffsetAPI import BRepOffsetAPI_MakePipeShell  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # type: ignore  # noqa: E402
from OCC.Core.GCE2d import GCE2d_MakeSegment  # type: ignore  # noqa: E402
from OCC.Core.Geom import Geom_CylindricalSurface  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax3, gp_Dir, gp_Pnt, gp_Pnt2d  # type: ignore  # noqa: E402

from cam.turning import generate_turning  # noqa: E402
from test_cam_turning import LATHE, _cyl, _live, _never_inside, _op_lines, _turned, _x_of  # noqa: E402
from cam.nc_time import nc_program_time  # noqa: E402

Z = (0, 0, 1)


def _ops(out):
    """The names of the lathe programs' operations, in order."""
    return [line for p in _turned(out) for line in p["gcode"].splitlines() if line.startswith("(") and not line.startswith("(MODEL")]


def _ring_cut(part, r_in, r_out, z, depth):
    """`part` with a ring groove from r_in to r_out cut `depth` down from height z."""
    ring = BRepAlgoAPI_Cut(_cyl(0, 0, z - depth, Z, r_out, depth + 1), _cyl(0, 0, z - depth - 1, Z, r_in, depth + 3)).Shape()
    return BRepAlgoAPI_Cut(part, ring).Shape()


def _lugged_bore():
    """OD 80 x 30 with a D40 through bore, most of whose wall is cut back by two slots across it: four lugs keep 18% of the turn."""
    part = BRepAlgoAPI_Cut(_cyl(0, 0, 0, Z, 40, 30), _cyl(0, 0, -1, Z, 20, 32)).Shape()
    part = BRepAlgoAPI_Cut(part, BRepPrimAPI_MakeBox(gp_Pnt(-24, -12, -1), 48, 24, 32).Shape()).Shape()
    return BRepAlgoAPI_Cut(part, BRepPrimAPI_MakeBox(gp_Pnt(-12, -24, -1), 24, 48, 32).Shape()).Shape()


def _threaded_bore(pitch=4.0, depth=2.0):
    """OD 80 x 30 with a D40 through bore and a square thread cut in it from z 6 to z 22: `pitch` lead, `depth` deep, half a pitch wide."""
    part = BRepAlgoAPI_Cut(_cyl(0, 0, 0, Z, 40, 30), _cyl(0, 0, -1, Z, 20, 32)).Shape()
    turns = 4.0
    helix = BRepBuilderAPI_MakeEdge(GCE2d_MakeSegment(gp_Pnt2d(0.0, 6.0), gp_Pnt2d(2 * math.pi * turns, 6.0 + pitch * turns)).Value(),
                                    Geom_CylindricalSurface(gp_Ax3(gp_Pnt(0, 0, 0), gp_Dir(*Z)), 20.0)).Edge()
    breplib.BuildCurves3d(helix)
    section = BRepBuilderAPI_MakePolygon()
    for x, z in ((19.0, 6.0 - pitch / 4), (20.0 + depth, 6.0 - pitch / 4), (20.0 + depth, 6.0 + pitch / 4), (19.0, 6.0 + pitch / 4)):
        section.Add(gp_Pnt(x, 0.0, z))
    section.Close()
    sweep = BRepOffsetAPI_MakePipeShell(BRepBuilderAPI_MakeWire(helix).Wire())
    sweep.SetMode(gp_Dir(*Z))           # the section keeps its side to the axis all the way up
    sweep.Add(section.Wire())
    sweep.Build()
    assert sweep.MakeSolid()
    return BRepAlgoAPI_Cut(part, sweep.Shape()).Shape()


def test_a_bore_whose_wall_is_mostly_cut_away_is_still_bored_and_only_its_recesses_milled():
    shape = _lugged_bore()
    out = generate_turning(shape, "steel", 4000)
    ops = _ops(out)
    # The four lugs are a turned face at the bore's radius: the lathe drills and bores to them. (It was read as solid there, and the
    # whole bore milled out by the live tools.)
    assert "(ROUGH BORE)" in ops and "(FINISH BORE)" in ops
    bore = [ln for p in _turned(out) for ln in _op_lines(p).get("FINISH BORE", [])]
    assert any(ln.startswith("G01") and _x_of(ln) == pytest.approx(40.0, abs=0.05) for ln in bore), bore[:6]
    assert _never_inside(shape, out) > 1000
    # The slots across the bore are what is left for the live tools; nothing goes to EDM.
    assert _live(out)
    assert [e for e in out["estimated"] if e["process"] == "edm"] == []


@pytest.mark.parametrize("at_the_top", [True, False])
def test_a_ring_groove_in_a_face_is_plunged_by_a_face_grooving_insert_from_the_end_it_opens_to(at_the_top):
    disc = _cyl(0, 0, 0, Z, 40, 20)
    shape = _ring_cut(disc, 25.0, 28.0, 20.0, 2.0) if at_the_top else BRepAlgoAPI_Cut(
        disc, BRepAlgoAPI_Cut(_cyl(0, 0, -1, Z, 28, 3), _cyl(0, 0, -2, Z, 25, 5)).Shape()).Shape()
    out = generate_turning(shape, "steel", 4000)
    grooving = [p for p in _turned(out) if "(GROOVE FACE)" in p["gcode"]]
    assert len(grooving) == 1
    lines = _op_lines(grooving[0])["GROOVE FACE"]
    # A 3 mm groove takes the 3 mm insert in one plunge, its middle at D53, to the groove's floor 2 mm under the face, with a dwell.
    plunges = [ln for ln in lines if ln.startswith("G01")]
    assert len(plunges) == 1 and _x_of(plunges[0]) == pytest.approx(53.0, abs=0.02)
    depth = float(plunges[0].split("Z")[1].split()[0])
    assert -2.0 <= depth <= -1.7            # to the last slice read open: never into the floor
    assert any(ln.startswith("G04") for ln in lines)
    assert nc_program_time(grooving[0]["gcode"], LATHE, "lathe")["total_s"] > 0
    assert _never_inside(shape, out) > 500
    # Nothing of it is left for the live tools, and nothing is estimated or named as not made.
    assert _live(out) == [] and out["estimated"] == [] and out["not_generated"] == []
    assert any(t["kind"] == "grooving" and "face grooving" in t["label"] for t in out["tools"])


def test_a_ring_groove_in_the_floor_of_a_bore_is_reached_through_the_bore():
    cup = BRepAlgoAPI_Cut(_cyl(0, 0, 0, Z, 40, 30), _cyl(0, 0, 10, Z, 30, 21)).Shape()
    shape = _ring_cut(cup, 20.0, 26.0, 10.0, 3.0)
    out = generate_turning(shape, "steel", 4000)
    grooving = [p for p in _turned(out) if "(GROOVE FACE)" in p["gcode"]]
    assert len(grooving) == 1
    plunges = [ln for ln in _op_lines(grooving[0])["GROOVE FACE"] if ln.startswith("G01")]
    # 6 mm wide: the 4 mm insert, side by side at most 75% of its width apart, each plunge 23 mm under the op's face.
    assert len(plunges) == 2
    assert sorted(_x_of(ln) for ln in plunges) == pytest.approx([44.0, 48.0], abs=0.03)
    assert all(-23.0 <= float(ln.split("Z")[1].split()[0]) <= -22.6 for ln in plunges)
    assert _never_inside(shape, out) > 500
    assert _live(out) == [] and out["estimated"] == []


def test_a_ring_groove_narrower_than_the_narrowest_insert_is_named_not_sent_to_edm():
    shape = _ring_cut(_cyl(0, 0, 0, Z, 40, 20), 25.0, 26.0, 20.0, 2.0)
    out = generate_turning(shape, "steel", 4000)
    assert not any("(GROOVE FACE)" in p["gcode"] for p in _turned(out))
    assert any("ring groove 1.0 mm wide in a face" in what for what in out["not_generated"])
    assert out["estimated"] == []


def test_a_groove_behind_a_shoulder_is_not_seen_from_either_end():
    # A ring void closed at both ends (a cavity no tool fed along the axis reaches): not the face-grooving insert's.
    part = _cyl(0, 0, 0, Z, 40, 30)
    shape = BRepAlgoAPI_Cut(part, BRepAlgoAPI_Cut(_cyl(0, 0, 10, Z, 28, 5), _cyl(0, 0, 9, Z, 25, 7)).Shape()).Shape()
    out = generate_turning(shape, "steel", 4000)
    assert not any("(GROOVE FACE)" in p["gcode"] for p in _turned(out))


def test_a_thread_the_model_draws_as_a_helix_in_its_bore_is_turned_not_milled_as_a_surface():
    shape = _threaded_bore(pitch=4.0, depth=2.0)
    out = generate_turning(shape, "steel", 4000)
    ops = _ops(out)
    # Its size is the bottom of the thread (D44), its lead the helix's own (4 mm).
    assert "(THREAD BORE D44x4)" in ops, ops
    program = next(p for p in _turned(out) if "(THREAD BORE D44x4)" in p["gcode"])
    lines = _op_lines(program)["THREAD BORE D44x4"]
    passes = [ln for ln in lines if ln.startswith("G32")]
    assert 11 <= len(passes) <= 18 and all("F4.000" in ln for ln in passes)       # the passes a 4 mm pitch takes
    # From the bore (D40) out to the thread's own depth: the last pass at D44.
    starts = [float(ln.split("X")[1].split()[0]) for ln in lines if ln.startswith("G00 X") and float(ln.split("X")[1].split()[0]) > 40.0]
    assert max(starts) == pytest.approx(44.0, abs=0.01) and min(starts) > 40.0
    assert nc_program_time(program["gcode"], LATHE, "lathe")["total_s"] > 0
    assert any(t["kind"] == "threading" and "internal threading" in t["label"] for t in out["tools"])
    # The bore it is in is bored; nothing of the thread is the live tools' (no 3D surface passes, no EDM estimate).
    assert "(FINISH BORE)" in ops
    assert _live(out) == [] and out["estimated"] == [] and out["not_generated"] == []
    assert any("drawn in the model as a helix" in a for a in out["assumptions"])


def test_a_thread_called_for_in_a_bore_too_wide_for_a_tap_is_bored_and_turned_by_the_lathe():
    """A plain D40 bore through a ring, called M42x2 by the drawing: no tap of the live tools makes it. The lathe bores it and turns the
    thread (it was left solid "for the tap", milled out by the live tools, and the thread named as not generated)."""
    from cam.generate import Thread
    shape = BRepAlgoAPI_Cut(_cyl(0, 0, 0, Z, 40, 30), _cyl(0, 0, -1, Z, 20, 32)).Shape()
    out = generate_turning(shape, "steel", 4000, threads=[Thread("M42x2", 42.0, 2.0, 1)])
    ops = _ops(out)
    assert "(ROUGH BORE)" in ops and "(FINISH BORE)" in ops and "(THREAD BORE M42x2)" in ops, ops
    program = next(p for p in _turned(out) if "(THREAD BORE M42x2)" in p["gcode"])
    lines = _op_lines(program)["THREAD BORE M42x2"]
    passes = [ln for ln in lines if ln.startswith("G32")]
    assert 7 <= len(passes) <= 12 and all("F2.000" in ln for ln in passes)
    # From the thread's minor diameter (42 - 1.0825 x 2) out to its size.
    cuts = [_x_of(ln) for ln in lines if ln.startswith("G00 X") and _x_of(ln) > 39.9]
    assert max(cuts) == pytest.approx(42.0, abs=0.01) and min(cuts) > 39.8
    assert _live(out) == [] and out["estimated"] == []
    assert not any("thread" in what for what in out["not_generated"]), out["not_generated"]
    # With the thread also drawn as a helix in the model, it is turned once, as drawn.
    drawn = generate_turning(_threaded_bore(pitch=4.0, depth=2.0), "steel", 4000, threads=[Thread("M44x4", 44.0, 4.0, 1)])
    assert [o for o in _ops(drawn) if o.startswith("(THREAD")] == ["(THREAD BORE D44x4)"]
    assert not any("thread" in what for what in drawn["not_generated"]), drawn["not_generated"]
