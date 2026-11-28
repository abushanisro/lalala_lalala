"""A part built from a recipe: each stage moves the volume as its geometry says, the overall size is kept, and a stage that cannot be built is left out and said."""
import math
import os
import tempfile

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from pydantic import ValidationError  # noqa: E402

from shared.drawing_solid import DrawingSolidRequest, step_bytes  # noqa: E402
from shared.drawing_solid import build as build_plain  # noqa: E402
from shared.part_program import PartProgram, build, extents  # noqa: E402
from shared.services import StepReader  # noqa: E402
from shared.solid_measures import measure_solid  # noqa: E402

SIZE = (250, 120, 90)
BOX = 250 * 120 * 90


def made(**stages):
    return build(PartProgram(envelope_mm=SIZE, **stages))


def volume(shape) -> float:
    return float(measure_solid(shape)["volume"])


def status(stages):
    return {stage["id"]: stage["status"] for stage in stages}


def test_a_recipe_with_no_stage_is_the_box_of_the_overall_size():
    solid, stages = made()
    assert volume(solid) == pytest.approx(BOX, rel=1e-9)
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)
    assert status(stages) == {"base": "applied"}


def test_rounded_upright_edges_take_the_four_corners_off():
    solid, stages = made(rounding={"vertical_mm": 20})
    assert volume(solid) == pytest.approx((250 * 120 - (4 - math.pi) * 20 ** 2) * 90, rel=1e-6)
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)
    assert status(stages)["rounding.vertical"] == "applied"


def test_drafted_walls_lean_in_about_the_base():
    solid, stages = made(draft_deg=3)
    lean = math.tan(math.radians(3))
    assert volume(solid) == pytest.approx(BOX - (250 + 120) * lean * 90 ** 2 + (4 / 3) * lean ** 2 * 90 ** 3, rel=1e-6)
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)      # the base is the widest, so the overall size is kept
    assert status(stages)["draft"] == "applied"


def test_a_domed_top_is_highest_at_its_centre_and_keeps_the_overall_size():
    solid, stages = made(crown_mm=15)
    assert 250 * 120 * (90 - 15) < volume(solid) < BOX
    assert extents(solid) == pytest.approx(SIZE, abs=1e-4)
    assert status(stages)["crown"] == "applied"


def test_a_hollow_open_at_the_top_is_the_plain_shell_of_before():
    solid, stages = made(shell={"wall_mm": 2.5, "open": "top"})
    plain, _, _ = build_plain(DrawingSolidRequest(shape={"kind": "shell", "length_mm": 250, "width_mm": 120, "height_mm": 90, "wall_mm": 2.5}))
    assert volume(solid) == pytest.approx(volume(plain), rel=1e-9)
    assert volume(solid) == pytest.approx(BOX - 245 * 115 * 87.5, rel=1e-9)
    assert status(stages)["shell"] == "applied"


def test_a_hollow_open_at_the_bottom_has_the_same_material_as_one_open_at_the_top_when_the_body_is_a_box():
    solid, _ = made(shell={"wall_mm": 2.5, "open": "bottom"})
    assert volume(solid) == pytest.approx(BOX - 245 * 115 * 87.5, rel=1e-9)


def test_a_cover_with_every_stage_is_one_valid_hollow_body_lighter_than_the_box_shell():
    solid, stages = made(draft_deg=2, rounding={"vertical_mm": 25, "top_mm": 6}, crown_mm=12, shell={"wall_mm": 2.5, "open": "bottom"})
    assert set(status(stages).values()) == {"applied"}
    assert list(status(stages)) == ["base", "draft", "rounding.vertical", "crown", "rounding.top", "shell"]
    assert extents(solid) == pytest.approx(SIZE, abs=1e-3)
    box_shell = BOX - 245 * 115 * 87.5
    assert 0.6 * box_shell < volume(solid) < box_shell            # the rounding, the dome and the draft take material away
    # The material is about the skin's area times the wall: a hollow that is a wall thick, not a block with a dent.
    area = float(measure_solid(solid)["surface_area"])
    assert volume(solid) == pytest.approx(area / 2 * 2.5, rel=0.08)


def test_a_tray_keeps_its_wall_when_its_sides_are_drafted_and_rounded():
    solid, stages = made(draft_deg=2, rounding={"vertical_mm": 15}, shell={"wall_mm": 3, "open": "top"})
    assert status(stages)["shell"] == "applied"
    area = float(measure_solid(solid)["surface_area"])
    assert volume(solid) == pytest.approx(area / 2 * 3, rel=0.08)


def test_a_wall_that_leaves_nothing_hollow_is_left_out_and_said_and_the_body_is_kept():
    solid, stages = made(shell={"wall_mm": 70})
    assert volume(solid) == pytest.approx(BOX, rel=1e-9)
    shell = next(stage for stage in stages if stage["id"] == "shell")
    assert shell["status"] == "left_out"
    assert "leaves nothing hollow" in shell["why"]


def test_a_rounding_larger_than_the_body_is_made_as_large_as_fits_and_said():
    solid, stages = made(rounding={"vertical_mm": 500})
    rounding = next(stage for stage in stages if stage["id"] == "rounding.vertical")
    assert rounding["status"] == "adjusted"
    assert "500 mm does not fit" in rounding["why"]
    assert extents(solid) == pytest.approx(SIZE, abs=1e-6)


def test_a_dome_too_deep_for_the_body_is_made_as_deep_as_fits_and_the_overall_size_is_kept():
    solid, stages = made(crown_mm=400)
    assert status(stages)["crown.depth"] == "adjusted"
    assert status(stages)["crown"] == "applied"
    assert extents(solid) == pytest.approx(SIZE, abs=1e-3)


def test_a_draft_that_leaves_no_top_is_left_out():
    solid, stages = build(PartProgram(envelope_mm=(40, 20, 200), draft_deg=10))
    assert status(stages)["draft"] == "left_out"
    assert volume(solid) == pytest.approx(40 * 20 * 200, rel=1e-9)


def test_a_recipe_is_refused_when_it_is_not_one():
    for bad in ({"envelope_mm": (250, 120)}, {"envelope_mm": SIZE, "draft_deg": 45}, {"envelope_mm": SIZE, "base": "sphere"}, {"envelope_mm": SIZE, "code": "import os"},
                {"envelope_mm": SIZE, "shell": {"wall_mm": 0}}, {"envelope_mm": SIZE, "rounding": {"vertical_mm": -1}}):
        with pytest.raises(ValidationError):
            PartProgram.model_validate(bad)
    with pytest.raises(ValueError, match="between 0.5 and 20000 mm"):
        build(PartProgram(envelope_mm=(250, 120, 0.1)))


def test_the_part_reads_back_as_a_step_file_with_the_same_volume():
    solid, _ = made(draft_deg=2, rounding={"vertical_mm": 25, "top_mm": 6}, crown_mm=12, shell={"wall_mm": 2.5, "open": "bottom"})
    handle, path = tempfile.mkstemp(suffix=".step")
    os.close(handle)
    try:
        with open(path, "wb") as written:
            written.write(step_bytes(solid))
        assert volume(StepReader().read(path)) == pytest.approx(volume(solid), rel=1e-4)
    finally:
        os.remove(path)
