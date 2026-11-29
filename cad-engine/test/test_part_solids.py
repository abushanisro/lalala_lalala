"""A part put together from bodies and cuts: each moves the volume as its geometry says, and one that cannot be built is left out and said."""
import math
import os
import tempfile

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from pydantic import ValidationError  # noqa: E402

from shared.drawing_solid import step_bytes  # noqa: E402
from shared.part_program import PartProgram, build, extents  # noqa: E402
from shared.services import StepReader  # noqa: E402
from shared.solid_measures import measure_solid  # noqa: E402

SIZE = (120.0, 80.0, 40.0)
PLATE = {"op": "add", "kind": "box", "lo_mm": (0, 0, 0), "hi_mm": (120, 80, 10), "label": "flange plate"}
BOSS = {"op": "add", "kind": "cylinder", "axis": "z", "lo_mm": (40, 20, 10), "hi_mm": (80, 60, 40), "label": "boss"}
BORE = {"op": "cut", "kind": "cylinder", "axis": "z", "lo_mm": (52, 32, 0), "hi_mm": (68, 48, 40), "label": "bore"}
CORNER_HOLES = [
    {"op": "cut", "kind": "cylinder", "axis": "z", "lo_mm": (x - 4, y - 4, 0), "hi_mm": (x + 4, y + 4, 10), "label": "corner hole"}
    for x in (12, 108) for y in (12, 68)
]
CHANNEL = {"op": "cut", "kind": "box", "lo_mm": (45, 0, 0), "hi_mm": (75, 80, 4), "label": "underside channel"}

PLATE_VOLUME = 120 * 80 * 10
BOSS_VOLUME = math.pi * 20 ** 2 * 30


def made(*solids, size=SIZE):
    return build(PartProgram(envelope_mm=size, solids=list(solids)))


def volume(shape) -> float:
    return float(measure_solid(shape)["volume"])


def status(stages):
    return {stage["id"]: stage["status"] for stage in stages}


def why(stages, stage_id):
    return next(stage["why"] for stage in stages if stage["id"] == stage_id)


def test_a_boss_standing_on_a_plate_is_one_body_of_both_volumes_and_the_overall_size():
    solid, stages = made(PLATE, BOSS)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME, rel=1e-6)
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)
    assert status(stages) == {"add:0": "applied", "add:1": "applied"}


def test_it_stands_on_the_base_plane_centred_on_the_z_axis_like_every_recipe_part():
    from OCC.Core.Bnd import Bnd_Box
    from OCC.Core.BRepBndLib import brepbndlib

    solid, _ = made(PLATE, BOSS)
    box = Bnd_Box()
    brepbndlib.AddOptimal(solid, box, False, False)
    x0, y0, z0, x1, y1, z1 = box.Get()
    assert (x0, y0, z0) == pytest.approx((-60, -40, 0), abs=1e-6)
    assert (x1, y1, z1) == pytest.approx((60, 40, 40), abs=1e-6)


def test_a_bore_through_the_boss_and_the_plate_takes_its_cylinder_out():
    solid, stages = made(PLATE, BOSS, BORE)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME - math.pi * 8 ** 2 * 40, rel=1e-6)
    assert status(stages)["cut:2"] == "applied"


def test_a_hole_at_each_corner_goes_through_the_plate_only():
    solid, stages = made(PLATE, BOSS, *CORNER_HOLES)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME - 4 * math.pi * 4 ** 2 * 10, rel=1e-6)
    assert [status(stages)[f"cut:{i}"] for i in range(2, 6)] == ["applied"] * 4


def test_a_blind_hole_ends_where_it_is_said_to_and_keeps_its_floor():
    blind = {"op": "cut", "kind": "cylinder", "axis": "z", "lo_mm": (52, 32, 25), "hi_mm": (68, 48, 40), "label": "counterbore"}
    solid, stages = made(PLATE, BOSS, blind)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME - math.pi * 8 ** 2 * 15, rel=1e-6)
    assert status(stages)["cut:2"] == "applied"


def test_a_channel_across_the_underside_takes_its_box_out():
    solid, stages = made(PLATE, BOSS, CHANNEL)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME - 30 * 80 * 4, rel=1e-6)
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)      # the feet on both sides still reach the base
    assert status(stages)["cut:2"] == "applied"


def test_the_whole_flange_is_one_valid_solid_that_survives_a_step_file():
    solid, stages = made(PLATE, BOSS, BORE, *CORNER_HOLES, CHANNEL)
    bore_in_channel = math.pi * 8 ** 2 * 4            # the bore and the channel share this much: it is taken out once
    expected = PLATE_VOLUME + BOSS_VOLUME - math.pi * 8 ** 2 * 40 - 4 * math.pi * 4 ** 2 * 10 - 30 * 80 * 4 + bore_in_channel
    assert volume(solid) == pytest.approx(expected, rel=1e-6)
    assert all(state == "applied" for state in status(stages).values())
    handle, path = tempfile.mkstemp(suffix=".step")
    os.close(handle)
    try:
        with open(path, "wb") as written:
            written.write(step_bytes(solid))
        read = StepReader().read(path)
        assert volume(read) == pytest.approx(expected, rel=1e-5)
    finally:
        os.remove(path)


def test_the_upright_corners_of_a_plate_are_rounded_when_asked():
    solid, _ = made({**PLATE, "corner_mm": 8}, BOSS)
    assert volume(solid) == pytest.approx(PLATE_VOLUME - (4 - math.pi) * 8 ** 2 * 10 + BOSS_VOLUME, rel=1e-6)
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)


def test_a_cylinder_lies_along_the_axis_it_is_given():
    shaft = {"op": "add", "kind": "cylinder", "axis": "x", "lo_mm": (0, 0, 0), "hi_mm": (100, 30, 30)}
    collar = {"op": "add", "kind": "cylinder", "axis": "x", "lo_mm": (40, -10, -10), "hi_mm": (60, 40, 40)}      # reaches past the envelope: it is kept inside it
    cross = {"op": "cut", "kind": "cylinder", "axis": "z", "lo_mm": (10, 10, 0), "hi_mm": (20, 20, 30), "label": "cross hole"}
    solid, stages = made(shaft, size=(100, 30, 30))
    assert volume(solid) == pytest.approx(math.pi * 15 ** 2 * 100, rel=1e-6)
    solid, stages = made(shaft, collar, cross, size=(100, 30, 30))
    assert extents(solid) == pytest.approx((100, 30, 30), abs=1e-6)
    assert status(stages) == {"add:0": "applied", "add:1": "applied", "cut:2": "applied"}
    assert volume(solid) < math.pi * 15 ** 2 * 100


def test_a_body_that_touches_nothing_is_left_out_and_said_and_the_rest_is_built():
    apart = {"op": "add", "kind": "box", "lo_mm": (0, 0, 30), "hi_mm": (20, 20, 40), "label": "loose block"}
    solid, stages = made(PLATE, apart, BOSS)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME, rel=1e-6)
    assert status(stages) == {"add:0": "applied", "add:2": "applied", "add:1": "left_out"}
    assert why(stages, "add:1") == "loose block does not touch the rest of the part."


def test_a_body_that_sits_on_a_later_one_is_joined_once_that_one_is_there():
    cap = {"op": "add", "kind": "box", "lo_mm": (30, 10, 35), "hi_mm": (90, 70, 40), "label": "cap"}        # touches only the boss
    solid, stages = made(PLATE, cap, BOSS)
    assert status(stages) == {"add:0": "applied", "add:2": "applied", "add:1": "applied"}
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)


def test_a_cut_with_no_material_where_it_is_is_left_out_and_said():
    in_the_air = {"op": "cut", "kind": "cylinder", "axis": "z", "lo_mm": (5, 5, 20), "hi_mm": (15, 15, 40), "label": "hole in the air"}
    solid, stages = made(PLATE, BOSS, in_the_air)
    assert volume(solid) == pytest.approx(PLATE_VOLUME + BOSS_VOLUME, rel=1e-6)
    assert status(stages)["cut:2"] == "left_out"
    assert why(stages, "cut:2") == "hole in the air removes nothing: there is no material where it is."


def test_a_cut_that_would_split_or_remove_the_part_is_left_out():
    through_the_middle = {"op": "cut", "kind": "box", "lo_mm": (55, 0, 0), "hi_mm": (65, 80, 40), "label": "saw cut"}
    everything = {"op": "cut", "kind": "box", "lo_mm": (0, 0, 0), "hi_mm": (120, 80, 40), "label": "everything"}
    solid, stages = made(PLATE, through_the_middle, everything, size=(120, 80, 10))
    assert volume(solid) == pytest.approx(PLATE_VOLUME, rel=1e-6)
    assert status(stages) == {"add:0": "applied", "cut:1": "left_out", "cut:2": "left_out"}


def test_bodies_that_do_not_fill_the_overall_size_are_said():
    solid, stages = made({**PLATE, "hi_mm": (100, 80, 10)})
    assert extents(solid) == pytest.approx((100, 80, 10), abs=1e-6)
    assert status(stages)["envelope"] == "adjusted"
    assert why(stages, "envelope") == "The bodies fill 100 x 80 x 10 mm of the overall 120 x 80 x 40 mm."


def test_a_part_of_bodies_needs_a_body_and_takes_no_stage_of_the_whole():
    with pytest.raises(ValueError, match="at least one body"):
        made(BORE)
    with pytest.raises(ValueError, match="no draft, rounding, domed top or hollow"):
        build(PartProgram(envelope_mm=SIZE, solids=[PLATE], crown_mm=5))
    with pytest.raises(ValidationError):
        PartProgram(envelope_mm=SIZE, solids=[{**PLATE, "op": "glue"}])
    with pytest.raises(ValidationError):
        PartProgram(envelope_mm=SIZE, solids=[PLATE] * 41)
