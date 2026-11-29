"""
How accurate a model built from a part's stated size and look is, measured against reference parts (benchmark_parts.py).

For each reference, the recipe the backend derives from the stated size and the look words (fixtures/benchmark_programs.json, which
the backend's own test pins to its programFromForm) is built here and compared with the reference, and so is the plain stand-in (a
box, or a box with a hollow). The scores are pinned: a change to the builder or to the backend's assumed radii, dome and draft moves
them, and the change is then seen here as better or worse, part by part.

A part that is put together from bodies and cuts (the flange with a boss) has a sketch in the fixture in place of a look: the one the
drawing reader's model gave of a picture of this reference, drawn for the test, in units where the longest side is 100. Its recipe is
the one the backend derives from that sketch and the stated size (pinned to its programFromSketch).
"""
import json
import math
import os

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRepCheck import BRepCheck_Analyzer  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCC.Core.gp import gp_Pnt  # noqa: E402

from shared.part_compare import ACCURATE, WEIGHTS, compare, shared_outline, shared_volume, volume_of  # noqa: E402
from shared.part_program import PartProgram, build, extents  # noqa: E402

from benchmark_parts import REFERENCES, plain_program  # noqa: E402

with open(os.path.join(os.path.dirname(__file__), "fixtures", "benchmark_programs.json")) as handle:
    PROGRAMS = json.load(handle)

# The score of the recipe and of the plain stand-in against each reference, as measured. A domed cap is the known gap: the recipe
# rounds and crowns a box, and a box cannot follow a dome, so it holds half as much material again as the part.
PINNED = {
    "mirror_cap": {"recipe": 50.4, "plain": 46.1, "accurate": False},
    "tray": {"recipe": 97.0, "plain": 94.3, "accurate": True},
    "rounded_block": {"recipe": 98.9, "plain": 97.0, "accurate": True},
    "lid": {"recipe": 99.7, "plain": 95.7, "accurate": True},
    # Built as a plain block it holds more than three times the part's material: the sketch is what makes it a flange with a boss.
    "flange_boss": {"recipe": 95.5, "plain": 48.4, "accurate": True},
}
# The mean score the recipes must keep. It is raised as the builder learns more forms.
MEAN_TO_KEEP = 85.0


@pytest.fixture(scope="module")
def references():
    return {name: make() for name, make in REFERENCES.items()}


def scored(program, reference):
    part, stages = build(PartProgram(**program))
    outer, _ = build(PartProgram(**{**program, "shell": None}))
    return compare(part, reference["part"], outer, reference["outer"]), stages


def box(x, y, z, at=(0.0, 0.0, 0.0)):
    return BRepPrimAPI_MakeBox(gp_Pnt(at[0] - x / 2, at[1] - y / 2, at[2]), x, y, z).Shape()


def test_every_reference_is_one_valid_solid_of_its_stated_size(references):
    assert set(references) == set(PROGRAMS) == set(PINNED)
    for name, reference in references.items():
        shape = reference["shape"]
        assert BRepCheck_Analyzer(reference["part"]).IsValid(), name
        assert extents(reference["part"]) == pytest.approx((shape["lengthMm"], shape["widthMm"], shape["heightMm"]), abs=0.02), name
        assert 0 < volume_of(reference["part"]) <= volume_of(reference["outer"]) + 1e-6, name
        # What the fixture states of the part is what the reference states: the recipe was derived for this part.
        assert PROGRAMS[name]["shape"] == shape and PROGRAMS[name]["look"] == reference["look"], name


def test_the_references_hold_the_material_their_geometry_says(references):
    # Half an ellipsoid of semi-axes 125, 60, 90, and the same less a 2.5 mm wall.
    half = lambda a, b, c: 2.0 / 3.0 * math.pi * a * b * c  # noqa: E731
    assert volume_of(references["mirror_cap"]["outer"]) == pytest.approx(half(125, 60, 90), rel=5e-3)
    assert volume_of(references["mirror_cap"]["part"]) == pytest.approx(half(125, 60, 90) - half(122.5, 57.5, 87.5), rel=5e-3)
    # A block rounded at its edges holds a little less than its box, and a lid about its surface times its wall.
    assert 0.97 * 120 * 60 * 30 < volume_of(references["rounded_block"]["part"]) < 120 * 60 * 30
    assert volume_of(references["lid"]["part"]) == pytest.approx(2.0 * (180 * 120 + 2 * 40 * (180 + 120)), rel=0.12)


def test_a_part_scores_100_against_itself(references):
    for name, reference in references.items():
        result = compare(reference["part"], reference["part"], reference["outer"], reference["outer"])
        assert result["score"] == 100.0 and result["accurate"] is True, name
        assert result["errors"] == {"size": 0.0, "volume": 0.0, "area": 0.0} and result["overlap"] == 1.0 and result["silhouette"] == 1.0, name


def test_the_recipe_scores_as_pinned_and_never_below_the_plain_stand_in(references):
    scores = {}
    for name, reference in references.items():
        recipe, stages = scored(PROGRAMS[name]["program"], reference)
        plain, _ = scored(plain_program(reference["shape"], reference["look"]), reference)
        assert all(stage["status"] != "left_out" for stage in stages), (name, stages)
        assert recipe["score"] == pytest.approx(PINNED[name]["recipe"], abs=1.5), (name, recipe)
        assert plain["score"] == pytest.approx(PINNED[name]["plain"], abs=1.5), (name, plain)
        assert recipe["score"] > plain["score"], name
        assert recipe["accurate"] is PINNED[name]["accurate"], (name, recipe)
        # The overall size is the stated one, whatever else the recipe assumes.
        assert recipe["errors"]["size"] <= ACCURATE["size"], name
        scores[name] = recipe["score"]
    assert sum(scores.values()) / len(scores) >= MEAN_TO_KEEP, scores


def test_a_flange_with_a_boss_is_built_from_its_sketch_and_not_as_the_block_around_it(references):
    reference = references["flange_boss"]
    recipe, stages = scored(PROGRAMS["flange_boss"]["program"], reference)
    plain, _ = scored(plain_program(reference["shape"], reference["look"]), reference)
    # Every body and cut that was seen is in the model: the plate, the boss, the bore, the four corner holes, the channel underneath.
    assert [stage["status"] for stage in stages] == ["applied"] * 8, stages
    # The block around the part holds more than three times its material; the sketch is within a few percent, from proportions alone.
    assert plain["errors"]["volume"] > 2.0 and plain["overlap"] < 0.35
    assert recipe["errors"]["volume"] < 0.08 and recipe["errors"]["area"] < 0.05
    assert recipe["overlap"] > ACCURATE["overlap"] and recipe["silhouette"] > ACCURATE["silhouette"]
    assert volume_of(build(PartProgram(**PROGRAMS["flange_boss"]["program"]))[0]) == pytest.approx(volume_of(reference["part"]), rel=0.08)


def test_a_domed_cap_is_the_known_gap_and_the_measures_say_where(references):
    recipe, _ = scored(PROGRAMS["mirror_cap"]["program"], references["mirror_cap"])
    # The size is right; the material and the surface are about half as much again; the body and the outlines are a box's, not a dome's.
    assert recipe["errors"]["size"] == pytest.approx(0.0, abs=1e-3)
    assert 0.4 < recipe["errors"]["volume"] < 0.6 and 0.35 < recipe["errors"]["area"] < 0.55
    assert recipe["overlap"] < ACCURATE["overlap"] and recipe["silhouette"] < ACCURATE["silhouette"]


def test_the_measures_read_plain_cases_as_a_person_would():
    cube = box(100, 100, 100)
    # 5% longer on one side is a different part: no points for size, and the volume and the overlap say by how much.
    longer = compare(box(105, 100, 100), cube)
    assert longer["errors"]["size"] == pytest.approx(0.05, abs=1e-6) and longer["errors"]["volume"] == pytest.approx(0.05, abs=1e-6)
    assert longer["overlap"] == pytest.approx(100 / 105, abs=1e-4) and longer["accurate"] is False
    assert longer["score"] == pytest.approx(100 - WEIGHTS["size"] - 0.1 * WEIGHTS["volume"] - (1 - 100 / 105) * WEIGHTS["overlap"] - 0.0667 * WEIGHTS["area"] - 0.0317 * WEIGHTS["silhouette"], abs=0.6)
    # Half the height: half the material, half the space, and half the outline from the front and the side.
    lower = compare(box(100, 100, 50), cube)
    assert lower["errors"]["volume"] == pytest.approx(0.5, abs=1e-6) and lower["overlap"] == pytest.approx(0.5, abs=1e-4)
    assert lower["views"] == {"top": pytest.approx(1.0, abs=1e-4), "front": pytest.approx(0.5, abs=1e-4), "side": pytest.approx(0.5, abs=1e-4)}
    # Bodies apart share nothing.
    assert shared_volume(cube, box(100, 100, 100, at=(500.0, 0.0, 0.0))) == pytest.approx(0.0, abs=1e-9)
    assert shared_outline(cube, box(100, 100, 100, at=(500.0, 0.0, 0.0)), (0.0, 0.0, 1.0)) == pytest.approx(0.0, abs=1e-9)


def test_a_hollow_part_is_overlapped_on_its_outer_body(references):
    lid = references["lid"]
    recipe_part, _ = build(PartProgram(**PROGRAMS["lid"]["program"]))
    recipe_outer, _ = build(PartProgram(**{**PROGRAMS["lid"]["program"], "shell": None}))
    # Two 2 mm walls that follow slightly different surfaces share far less space than the bodies they enclose.
    walls = shared_volume(recipe_part, lid["part"])
    bodies = shared_volume(recipe_outer, lid["outer"])
    assert bodies > 0.99 and walls < bodies
    assert compare(recipe_part, lid["part"], recipe_outer, lid["outer"])["overlap"] == pytest.approx(bodies, abs=1e-4)
    assert compare(recipe_part, lid["part"])["overlap"] == pytest.approx(walls, abs=1e-4)
