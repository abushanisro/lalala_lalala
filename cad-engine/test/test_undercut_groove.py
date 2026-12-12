"""
Undercut (dovetail) grooves (cam/undercut_groove.py), on made-up blocks built here: a seal groove whose walls lean in over its floor.

What must hold:
  - the groove is read with its own sizes (depth, mouth, how far a wall's top stands in over its foot), from the side that looks at
    its floor and from no other;
  - the dovetail mill is the widest that goes in: through the mouth, or through a wider hole drawn on the groove;
  - a groove nothing goes into is said, never guessed;
  - a plain slot, and the underside of a chamfer, are no undercut groove;
  - the planner cuts the groove with Finish Dovetail Milling and sends none of it to EDM.
"""
from __future__ import annotations

import math

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")
pytest.importorskip("shapely")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut  # type: ignore  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon  # type: ignore  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism  # type: ignore  # noqa: E402
from OCC.Core.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Vec  # type: ignore  # noqa: E402

from cam.generate import generate  # noqa: E402
from cam.undercut_groove import NECK_MIN_MM, dovetail_cutter, feed_per_tooth, passes_a_side  # noqa: E402
from machining.undercut_groove import find_undercut_grooves, floor_directions  # noqa: E402

UP, DOWN, SIDE = np.array([0.0, 0.0, 1.0]), np.array([0.0, 0.0, -1.0]), np.array([0.0, 1.0, 0.0])


def _groove(mouth: float, depth: float, under: float, y: float = 30.0, top: float = 20.0):
    """A dovetail groove's body along X: `mouth` wide at the top face, each wall's foot `under` further out at the floor."""
    poly = BRepBuilderAPI_MakePolygon()
    for py, pz in ((y - mouth / 2, top + 1), (y + mouth / 2, top + 1), (y + mouth / 2, top), (y + mouth / 2 + under, top - depth),
                   (y - mouth / 2 - under, top - depth), (y - mouth / 2, top)):
        poly.Add(gp_Pnt(10.0, py, pz))
    poly.Close()
    return BRepPrimAPI_MakePrism(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Vec(80.0, 0.0, 0.0)).Shape()


def _block(mouth: float = 4.0, depth: float = 3.0, under: float = 1.5, drop_hole: float = 0.0):
    part = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(100.0, 60.0, 20.0).Shape(), _groove(mouth, depth, under)).Shape()
    if drop_hole:
        hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(50.0, 30.0, -1.0), gp_Dir(0, 0, 1)), drop_hole / 2.0, 22.0).Shape()     # through
        part = BRepAlgoAPI_Cut(part, hole).Shape()
    return part


def test_a_dovetail_groove_is_read_with_its_own_sizes_from_the_side_that_looks_at_its_floor():
    grooves = find_undercut_grooves(_block(), [UP, DOWN, SIDE], 4.0)
    assert len(grooves) == 1
    g = grooves[0]
    assert g.direction @ UP == pytest.approx(1.0)
    assert (g.depth, g.undercut, g.mouth, g.floor_width) == pytest.approx((3.0, 1.5, 4.0, 7.0), abs=0.01)
    assert g.entry == pytest.approx(4.0, abs=0.01) and g.entry_point is None      # nothing wider than its mouth to go in by
    assert len(g.feet) == 2 and g.length == pytest.approx(160.0, abs=0.1)        # two walls of 80 mm
    assert g.lean_deg == pytest.approx(math.degrees(math.atan2(1.5, 3.0)), abs=0.01)
    assert len(g.faces) == 2 and len(g.floors) == 1 and not set(g.faces) & set(g.floors)     # its two walls, and its own floor
    # Each wall's foot lies on the floor, and "into the groove" points from it across to the other wall.
    for feet, into in zip(g.feet, g.into):
        assert feet[:, 2] == pytest.approx(17.0)
        assert np.abs(feet[:, 1] - 30.0) == pytest.approx(3.5, abs=0.01)
        assert np.sign(into[:, 1]) == pytest.approx(-np.sign(feet[:, 1] - 30.0))


def test_the_dovetail_mill_is_the_widest_that_goes_in_through_the_mouth_or_a_hole_on_the_groove():
    through_mouth = find_undercut_grooves(_block(), [UP], 4.0)[0]
    head, teeth, neck = dovetail_cutter(through_mouth)
    assert head == pytest.approx(3.96875) and teeth == 2        # the widest head under the 4 mm mouth
    assert neck == pytest.approx(3.96875 - 2 * 1.5, abs=0.01)   # what is left of it once it has reached 1.5 mm under a wall
    assert passes_a_side(through_mouth.depth, neck) == math.ceil(4.81 * 3.0 / neck - 0.93)

    with_hole = find_undercut_grooves(_block(drop_hole=8.0), [UP], 4.0)[0]
    assert with_hole.entry == pytest.approx(8.0, abs=0.01) and with_hole.entry_point is not None
    assert with_hole.entry_point == pytest.approx([50.0, 30.0, 17.0], abs=0.01)
    head, teeth, neck = dovetail_cutter(with_hole)
    assert head == pytest.approx(6.35)                          # in by the hole, and no wider than the 7 mm between the walls' feet
    assert neck == pytest.approx(6.35 - 2 * 1.5, abs=0.01) and neck <= with_hole.mouth
    assert passes_a_side(with_hole.depth, neck) == 4            # 4.81 x 3 / 3.35 - 0.93 = 3.4


def test_a_groove_on_an_inclined_face_is_read_from_that_face_s_own_direction():
    # The same block, turned 30 degrees about X: no setup named by an axis looks at the groove's floor.
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform
    from OCC.Core.gp import gp_Ax1, gp_Trsf
    turn = gp_Trsf()
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), math.radians(30.0))
    part = BRepBuilderAPI_Transform(_block(), turn, True).Shape()
    assert find_undercut_grooves(part, [UP, DOWN, SIDE, -SIDE], 4.0) == []
    grooves = find_undercut_grooves(part, floor_directions(part), 4.0)
    assert len(grooves) == 1
    g = grooves[0]
    assert g.direction == pytest.approx([0.0, -math.sin(math.radians(30.0)), math.cos(math.radians(30.0))], abs=1e-6)
    assert (g.depth, g.undercut, g.mouth) == pytest.approx((3.0, 1.5, 4.0), abs=0.01)


def test_a_groove_no_dovetail_mill_goes_into_is_said():
    narrow = find_undercut_grooves(_block(mouth=1.0), [UP], 4.0)[0]
    assert narrow.mouth == pytest.approx(1.0, abs=0.01)
    assert dovetail_cutter(narrow) is None                      # a 0.79 mm head less 3 mm of undercut leaves no neck
    out = generate(_block(mouth=1.0), "aluminium")
    assert any("undercut groove" in line and "no dovetail mill goes in" in line for line in out["not_generated"])
    assert not any("DOVETAIL" in p["gcode"] for p in out["programs"])


def test_passes_never_fall_under_the_minimum_and_the_feed_goes_by_the_neck():
    assert passes_a_side(1.0, 19.05) == 2
    assert feed_per_tooth((0.00432, 0.20955), NECK_MIN_MM) == pytest.approx(0.00432)
    assert feed_per_tooth((0.00432, 0.20955), 19.05) == pytest.approx(0.20955)
    assert feed_per_tooth((0.00432, 0.20955), 0.1) == pytest.approx(0.00432)      # held at the table's ends
    assert feed_per_tooth((0.00432, 0.20955), (NECK_MIN_MM + 19.05) / 2) == pytest.approx((0.00432 + 0.20955) / 2)


def test_a_plain_slot_and_the_underside_of_a_chamfer_are_no_undercut_groove():
    slot = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(100.0, 60.0, 20.0).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(10, 28, 17), 80, 4, 4).Shape()).Shape()
    assert find_undercut_grooves(slot, [UP, DOWN, SIDE], 4.0) == []
    # A V groove widens towards the tool: its walls look at it. From below they face away, and stand on no floor. Seen along one of
    # its own walls the other leans over it, but reaches up to no face the groove would be cut into.
    vee = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(100.0, 60.0, 20.0).Shape(), _groove(8.0, 6.0, -4.0)).Shape()      # walls at 67 degrees
    assert find_undercut_grooves(vee, [UP, DOWN, SIDE], 4.0) == []
    assert find_undercut_grooves(vee, floor_directions(vee), 4.0) == []
    block = BRepPrimAPI_MakeBox(100.0, 60.0, 20.0).Shape()
    assert len(floor_directions(block)) == 6 and find_undercut_grooves(block, floor_directions(block), 4.0) == []


def test_the_planner_cuts_the_groove_with_finish_dovetail_milling_and_sends_none_of_it_to_edm():
    out = generate(_block(drop_hole=8.0), "aluminium", max_rpm=12000.0)
    top = out["programs"][0]
    assert "FINISH DOVETAIL MILLING - DOVETAIL MILL D6.35" in top["gcode"]
    tool = next(t for t in out["tools"] if t["kind"] == "dovetail")
    assert tool["diameter_mm"] == pytest.approx(6.35) and tool["teeth"] == 2 and "NECK D3.35" in tool["label"]
    # The reference's wrought aluminium row: 304.8 m/min (the 12,000 rpm spindle holds it at 239), the feed per tooth for a 3.35 mm neck.
    assert tool["rpm"] == 12000 and tool["fz"] == pytest.approx(0.00432 + (3.35 - 0.381) / (19.05 - 0.381) * (0.20955 - 0.00432), abs=1e-4)
    assert tool["feed_mm_min"] == pytest.approx(12000 * tool["fz"] * 2, rel=0.01)
    # Its moves run on the groove's floor (3 mm under the top face), 4 passes along each 80 mm wall.
    block = top["gcode"].split("FINISH DOVETAIL MILLING")[1].split("M05")[0]
    cuts = [line for line in block.splitlines() if line.startswith("G01") and "Z-3.0" in line]
    assert len(cuts) >= 2 * 4
    assert not [e for e in out["estimated"] if e["process"] == "edm"]
    assert not any("undercut groove" in line for line in out["not_generated"])
    assert any("undercut (dovetail) grooves cut by Finish Dovetail Milling" in a for a in out["assumptions"])


def test_the_groove_is_one_dovetail_slot_feature_that_owns_its_walls_and_floor():
    from machining.machining_feature_recognizer import MachiningFeatureRecognizer, build_machining_feature_graph_v2
    from machining.face_coverage import enumerate_faces
    part = _block(drop_hole=8.0)
    tree = MachiningFeatureRecognizer().recognize(part, "milled")
    slots = [f for f in tree.features if f.type == "Slot"]
    assert [(f.variant, len(f.face_ids)) for f in slots] == [("dovetail", 6)]             # two walls and the floor, each cut in two by the hole
    assert slots[0].params == {
        # two walls of 80 mm, less the 3.873 mm the hole takes out of each (its chord 3.5 mm off its centre)
        "depth_mm": 3.0, "width_mm": 4.0, "floor_width_mm": 7.0, "undercut_mm": 1.5, "wall_angle_deg": 26.57, "wall_length_mm": 152.254,
        "entry_diameter_mm": 8.0, "axis": [0.0, 0.0, 1.0], "centroid": pytest.approx([50.0, 30.0, 17.0], abs=0.01),
    }
    # No other feature has those faces (the floor was a pocket's, a wall a plane to finish), and every face of the part is in one.
    owners = {}
    for f in tree.features:
        for i in f.face_ids:
            owners.setdefault(i, []).append(f.type)
    assert all(owners[i] == ["Slot"] for i in slots[0].face_ids)
    assert not [f for f in tree.features if f.type == "PocketV2"]
    assert {f["face_id"] for f in enumerate_faces(part)} == set(owners)
    # The stored feature graph states the groove's own sizes.
    graph = build_machining_feature_graph_v2(tree.to_dict(), (50.0, 30.0, 10.0), [], 0)
    stored = next(f for f in graph["features"] if f["feature_type"] == "Slot")
    assert stored["variant"] == "dovetail" and len(stored["occurrences"]) == 1
    occurrence = stored["occurrences"][0]
    assert {k: occurrence[k] for k in ("depth_mm", "width_mm", "floor_width_mm", "undercut_mm", "entry_diameter_mm")} == {
        "depth_mm": 3.0, "width_mm": 4.0, "floor_width_mm": 7.0, "undercut_mm": 1.5, "entry_diameter_mm": 8.0}
    assert occurrence["face_ids"] == slots[0].face_ids and occurrence["material_removed_mm3"] == 0.0


def test_a_part_without_an_undercut_keeps_its_features():
    from machining.machining_feature_recognizer import MachiningFeatureRecognizer
    slot = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(100.0, 60.0, 20.0).Shape(), BRepPrimAPI_MakeBox(gp_Pnt(10, 28, 17), 80, 4, 4).Shape()).Shape()
    tree = MachiningFeatureRecognizer().recognize(slot, "milled")
    assert not [f for f in tree.features if f.variant == "dovetail"]
    assert [f.type for f in tree.features if f.type in ("Slot", "Keyway", "PocketV2")]     # the plain slot is still read as it was
