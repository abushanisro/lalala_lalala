"""The unit contract of the drawing-to-solid reconstruction (drawing3d/units.py).

A drawing dimensioned in inches was once built with its numbers as millimetres and verified: the builder and the
verifier agreed with each other at any unit. The cases here are that defect and every way a sheet can say, not say or
contradict its unit: millimetres, inches, both, neither, a note against the scale.

The sheets of the first half are PDFs written stroke by stroke and read by the real reader; a 2 x 1 x 0.417 inch plate
is 50.8 x 25.4 x 10.5918 mm, drawn at 1:1 (144 x 72 points, 30 deep). The second half uses the exact plate of
test_drawing3d_verify.py, whose every size is dimensioned, so that the solid's status is the unit's alone.
"""
from __future__ import annotations

import copy
import math

import pytest

pdfium = pytest.importorskip("pypdfium2")
pytest.importorskip("OCC.Core.BRepPrimAPI")

from drawing3d.build import BUILD_VERSION, build  # noqa: E402
from drawing3d.sheet import MM_PER_POINT, SHEET_VERSION, read_sheet  # noqa: E402
from drawing3d.units import MM_PER_INCH, by_scale, declared_units, own_units, paper_check, record_of, resolve, trusted  # noqa: E402
from drawing3d.verify import verify  # noqa: E402
from test_drawing3d_build import _extent, _interpretation, _volume  # noqa: E402
from test_drawing3d_sheet import THICK, THIN, _across, _box, _frame, _head, _read, _stroke, _text  # noqa: E402
from test_drawing3d_verify import _exact_plate  # noqa: E402

INCH = ("2.000", "1.000", ".417")
MM = ("50.8", "25.4", "10.58")
BOX = (2.0, 1.0, 30 * MM_PER_POINT / MM_PER_INCH)          # the plate as drawn, in inches


def _block(sizes, *notes, scale="SCALE 1:1"):
    """A plain block, front view and side view, its width, height and depth dimensioned, with the notes given."""
    width, height, depth = sizes
    content = (
        _frame() + (_text(570, 530, scale) if scale else "")
        + _box(100, 200, 244, 272, THICK) + _box(320, 200, 350, 272, THICK)
        + _stroke([(100, 276), (100, 300)], THIN) + _stroke([(244, 276), (244, 300)], THIN) + _across(100, 244, 295, width)
        + _stroke([(96, 200), (66, 200)], THIN) + _stroke([(96, 272), (66, 272)], THIN)
        + _stroke([(70, 200), (70, 272)], THIN) + _head((70, 200), (0, -1)) + _head((70, 272), (0, 1))
        + _text(67, 246, height, angle=90)
        + _stroke([(320, 276), (320, 300)], THIN) + _stroke([(350, 276), (350, 300)], THIN) + _across(320, 350, 295, depth, text_x=356)
    )
    for at, note in enumerate(notes):
        content += _text(60, 420 + 14 * at, note)
    return _read(content)


def _values(sheet):
    return {t["text"]: t.get("value") for t in sheet["tokens"] if t["kind"] != "note"}


def _built(sheet):
    """The block built from its sheet and checked against it: the body and the verdict."""
    ids = {t["text"]: t["id"] for t in sheet["tokens"]}
    sizes = [t["id"] for t in sheet["tokens"] if t["kind"] == "linear" and not t.get("inTable")]
    interp = _interpretation("extrude", "v1", sizes)
    interp["views"] = [{"view": "v1", "role": "front", "sectionOf": None, "labelToken": None},
                       {"view": "v2", "role": "right", "sectionOf": None, "labelToken": None}]
    assert ids
    body = build(sheet, interp)
    return body, verify(body.shape, sheet, interp, body.coordinates)


# ---------------------------------------------------------------------------------------------------------------------
# What a sheet says of its unit
# ---------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("note, unit", [
    ("ALL DIMENSIONS ARE IN INCHES", "inch"), ("ALL DIMENSIONS ARE IN INCH", "inch"), ("DIMENSIONS IN MILLIMETERS", "mm"),
    ("UNLESS OTHERWISE SPECIFIED DIMENSIONS ARE IN MILLIMETRES", "mm"), ("ALL DIMS IN MM", "mm"), ("DIMENSIONS: MM", "mm"),
    ("UNITS: MM", "mm"), ("UNIT = IN", "inch"), ("UNITS INCHES", "inch"), ("Linear dimensions are in mm", "mm"),
])
def test_a_note_that_states_the_unit_is_read(note, unit):
    assert [(d["unit"], d["token"]) for d in declared_units([("t1", note, (0, 0, 10, 10))])] == [(unit, "t1")]


@pytest.mark.parametrize("note", [
    "SURFACE ROUGHNESS IN MICRO INCHES", "UNIT IN STOCK", "SHEET SIZE - A2 (594 x 420 mm)", "THREAD DEPTHS ARE MINIMUM", "6 MM PLATE",
    "INCH SERIES THREADS", "UNIT WEIGHT 2 KG", "DIMENSIONS APPLY AFTER PLATING. THICKNESS IN MM",
])
def test_a_note_that_only_names_a_unit_states_nothing(note):
    assert declared_units([("t1", note, (0, 0, 10, 10))]) == []


def test_a_title_block_cell_states_the_unit_beside_its_label():
    texts = [("t1", "UNITS", (100, 100, 130, 108)), ("t2", "mm", (100, 112, 112, 120)), ("t3", "INCH", (400, 400, 420, 408))]
    assert [(d["unit"], d["token"]) for d in declared_units(texts)] == [("mm", "t2")]


def test_a_note_written_over_two_lines_is_read_from_its_block():
    texts = [("t1", "ALL DIMENSIONS ARE IN", (10, 10, 90, 18)), ("t2", "INCHES", (10, 20, 40, 28))]
    assert declared_units(texts) == []
    (found,) = declared_units(texts, [("ALL DIMENSIONS ARE IN\nINCHES", (10, 10, 90, 28))])
    assert (found["unit"], found["token"]) == ("inch", "t1")


def test_the_second_unit_of_a_dual_dimension_is_not_the_drawings():
    both = declared_units([("t1", "DIMENSIONS ARE IN INCHES [MM]", (0, 0, 10, 10))])
    assert [(d["unit"], d.get("secondary", False)) for d in both] == [("inch", False), ("mm", True)]
    (bracketed,) = declared_units([("t1", "DIMENSIONS IN BRACKETS ARE IN MILLIMETERS", (0, 0, 10, 10))])
    assert bracketed["unit"] == "mm" and bracketed["secondary"] is True


def test_a_number_with_its_own_unit_and_a_dual_dimension_are_found():
    texts = [("t1", '2.000"', ()), ("t2", "50.8 mm", ()), ("t3", "2 IN", ()), ("t4", "2.000 [50.8]", ()), ("t5", "50.8", ()), ("t6", "4X Ø5 (2)", ())]
    assert [(o["token"], o["unit"]) for o in own_units(texts)] == [("t1", "inch"), ("t2", "mm"), ("t3", "inch"), ("t4", "dual")]


def test_the_scale_shows_a_unit_only_when_most_dimensions_measure_in_it():
    title = MM_PER_POINT                                    # 1:1
    assert by_scale([(50.8, 144), (25.4, 72)], title) == {"dimensions": 2, "mm": 2, "inch": 0}
    assert by_scale([(2.0, 144), (1.0, 72)], title) == {"dimensions": 2, "mm": 0, "inch": 2}
    assert by_scale([(2.0, 144)], None) is None and by_scale([], title) is None
    # An A2 sheet printed on an A3 page is 0.707 of its size: still the unit it is.
    assert by_scale([(50.8, 144 * 0.707), (25.4, 72 * 0.707)], title)["mm"] == 2
    assert resolve([], [], {"dimensions": 4, "mm": 2, "inch": 2})["status"] == "unknown"
    assert resolve([], [], {"dimensions": 1, "mm": 1, "inch": 0})["status"] == "unknown"   # one dimension shows nothing


# ---------------------------------------------------------------------------------------------------------------------
# The reader: one record, and the one conversion
# ---------------------------------------------------------------------------------------------------------------------

def test_millimetres_stated_are_read_as_they_are_printed():
    sheet = _block(MM, "ALL DIMENSIONS ARE IN MM")
    units = sheet["units"]
    assert sheet["version"] == SHEET_VERSION == "sheet_v3"
    assert (units["unit"], units["status"], units["mmPerUnit"], units["converted"]) == ("mm", "stated", 1.0, False)
    assert _values(sheet) == {"50.8": 50.8, "25.4": 25.4, "10.58": 10.58}
    assert not any("printed" in t for t in sheet["tokens"])
    assert all(v["scale"]["from"] == "title" for v in sheet["views"])


def test_millimetres_not_stated_are_shown_by_the_scale():
    units = _block(MM)["units"]
    assert (units["unit"], units["status"], units["converted"]) == ("mm", "shown", False)
    assert units["scale"] == {"title": "1:1", "dimensions": 3, "mm": 3, "inch": 0} and trusted(units)


def test_inches_stated_become_millimetres_and_keep_what_was_printed():
    sheet = _block(INCH, "ALL DIMENSIONS ARE IN INCHES")
    units = sheet["units"]
    assert (units["unit"], units["status"], units["mmPerUnit"], units["converted"]) == ("inch", "stated", 25.4, True)
    assert units["declared"][0]["unit"] == "inch" and units["declared"][0]["token"] and trusted(units)
    assert _values(sheet) == pytest.approx({"2.000": 50.8, "1.000": 25.4, ".417": 10.5918})
    printed = {t["text"]: t["printed"] for t in sheet["tokens"] if "printed" in t}
    assert printed == {"2.000": {"value": 2.0, "unit": "inch"}, "1.000": {"value": 1.0, "unit": "inch"}, ".417": {"value": 0.417, "unit": "inch"}}
    # Converted before the dimensions are laid against the scale: the paper's millimetres agree with the title block.
    assert all(d["mmPerPt"] == pytest.approx(MM_PER_POINT, rel=2e-3) and d["agrees"] is True for d in sheet["dimensions"])
    assert all(v["scale"]["from"] == "title" for v in sheet["views"])


def test_a_tolerance_is_converted_with_its_size_and_an_angle_or_a_thread_is_not():
    from drawing3d.sheet import _set_units, _Sheet, _token
    from shared.pdf_text import TextLine

    texts = ["ALL DIMENSIONS ARE IN INCHES", "2.000 ±.005", "45°", "Ø.500 +.001/-.000", "R.125", "1/4-20 UNC", "4X Ø.250 THRU"]
    lines = [TextLine(10.0, 10.0 * at, 90.0, 10.0 * at + 6.0, text) for at, text in enumerate(texts, start=1)]
    tokens = [_token(at, line) for at, line in enumerate(lines, start=1)]
    record = _set_units(_Sheet(width=842.0, height=595.0), tokens, lines, None)
    assert (record["unit"], record["status"], record["converted"]) == ("inch", "stated", True)
    by_text = {t.text: t for t in tokens}
    size = by_text["2.000 ±.005"]
    assert (size.value, size.printed, size.per_unit) == (pytest.approx(50.8), 2.0, 25.4)
    assert size.tolerance == pytest.approx({"upper": 0.127, "lower": -0.127})
    assert by_text["Ø.500 +.001/-.000"].value == pytest.approx(12.7) and by_text["Ø.500 +.001/-.000"].tolerance == pytest.approx({"upper": 0.0254, "lower": 0.0})
    assert by_text["R.125"].value == pytest.approx(3.175) and by_text["4X Ø.250 THRU"].value == pytest.approx(6.35) and by_text["4X Ø.250 THRU"].count == 4
    assert (by_text["45°"].value, by_text["45°"].printed) == (45.0, None)                  # degrees are degrees
    assert by_text["1/4-20 UNC"].value is None and by_text["1/4-20 UNC"].thread == "1/4-20 UNC"   # a thread is read from its own callout


def test_inches_not_stated_are_inferred_from_the_scale_and_converted():
    sheet = _block(INCH)
    units = sheet["units"]
    assert (units["unit"], units["status"], units["converted"]) == ("inch", "inferred", True)
    assert units["scale"] == {"title": "1:1", "dimensions": 3, "mm": 0, "inch": 3} and not trusted(units)
    assert _values(sheet)["2.000"] == pytest.approx(50.8)


@pytest.mark.parametrize("sizes", [INCH, MM])
def test_no_note_and_no_scale_is_an_unknown_unit_never_millimetres_in_silence(sizes):
    sheet = _block(sizes, scale=None)
    units = sheet["units"]
    assert (units["unit"], units["status"], units["mmPerUnit"], units["converted"]) == (None, "unknown", None, False)
    assert "built as millimetres" in units["why"] and not trusted(units)
    assert list(_values(sheet).values()) == [float(s) for s in sizes]          # as printed: nothing is converted on a guess


def test_a_note_against_the_scale_is_a_conflict():
    units = _block(MM, "ALL DIMENSIONS ARE IN INCHES")["units"]
    assert (units["unit"], units["status"]) == ("inch", "conflict") and not trusted(units)
    assert "states inches" in units["why"] and "shows millimetres" in units["why"]


@pytest.mark.parametrize("notes, unit", [
    (("DIMENSIONS ARE IN INCHES [MM]",), "inch"),
    (("ALL DIMENSIONS ARE IN INCHES", "DIMENSIONS IN BRACKETS ARE IN MILLIMETERS"), "inch"),
    (("ALL DIMENSIONS ARE IN INCHES", "ALL DIMENSIONS ARE IN MM"), None),      # two statements, neither the second of a pair
    (("UNITS: MM", "DIMENSIONS ARE IN INCHES"), None),
])
def test_both_units_stated_is_mixed_and_never_trusted(notes, unit):
    units = _block(INCH, *notes)["units"]
    assert (units["unit"], units["status"]) == (unit, "mixed") and not trusted(units)


def test_a_dimension_that_carries_another_unit_makes_the_sheet_mixed():
    units = _block(INCH, "ALL DIMENSIONS ARE IN INCHES", "50.8 mm")["units"]
    assert (units["unit"], units["status"]) == ("inch", "mixed")
    assert [o["unit"] for o in units["ownUnits"]] == ["mm"]
    assert _block(INCH, "ALL DIMENSIONS ARE IN INCHES", '2.000"')["units"]["status"] == "stated"   # its own unit is the drawing's


def test_a_sheet_without_a_record_has_an_unknown_unit():
    assert record_of({})["status"] == "unknown" and record_of({"units": {"status": "fine"}})["status"] == "unknown"
    assert not trusted(record_of({})) and not trusted({"status": "stated", "unit": "inch", "converted": False})


# ---------------------------------------------------------------------------------------------------------------------
# The solid: the right size, or with an engineer
# ---------------------------------------------------------------------------------------------------------------------

def test_a_drawing_in_inches_is_built_in_millimetres_at_its_true_size():
    body, verdict = _built(_block(INCH, "ALL DIMENSIONS ARE IN INCHES"))
    assert body.version == BUILD_VERSION == "d3b_3"
    assert sorted(_extent(body.shape)) == pytest.approx(sorted((50.8, 25.4, 10.5918)), abs=1e-6)
    assert _volume(body.shape) == pytest.approx(50.8 * 25.4 * 10.5918, rel=1e-9)
    assert verdict.status == "verified", verdict.mismatches
    assert {s["text"]: s["measured"] for s in verdict.sizes} == pytest.approx({"2.000": 50.8, "1.000": 25.4, ".417": 10.5918})
    assert verdict.units["unit"] == "inch" and verdict.units["converted"] and verdict.units["paper"]["result"] == "agrees" and verdict.units["ok"]
    assert body.flags[0].startswith("The drawing states inches") and "converted at 25.4 mm to the inch" in body.flags[0]


def test_the_same_part_in_millimetres_and_in_inches_is_the_same_solid():
    mm, mm_verdict = _built(_block(("50.8", "25.4", "10.5918"), "ALL DIMENSIONS ARE IN MM"))
    inch, inch_verdict = _built(_block(INCH, "ALL DIMENSIONS ARE IN INCHES"))
    assert mm_verdict.status == inch_verdict.status == "verified"
    assert sorted(_extent(inch.shape)) == pytest.approx(sorted(_extent(mm.shape)), abs=1e-6)
    assert _volume(inch.shape) == pytest.approx(_volume(mm.shape), rel=1e-9)
    assert mm.flags == [] and mm_verdict.units["unit"] == "mm" and not mm_verdict.units["converted"]


def test_inches_no_note_states_are_converted_and_wait_for_an_engineer():
    body, verdict = _built(_block(INCH))
    assert sorted(_extent(body.shape)) == pytest.approx(sorted((50.8, 25.4, 10.5918)), abs=1e-6)
    assert verdict.status == "needs_review" and verdict.reason == verdict.mismatches[0]
    assert "does not state its unit" in verdict.reason and "shows inches" in verdict.reason
    assert body.flags[0] == verdict.reason


def test_the_defect_inch_numbers_with_no_unit_evidence_are_never_verified():
    """What was verified before: the numbers taken as millimetres, 25.4 times too small in every direction."""
    body, verdict = _built(_block(INCH, scale=None))
    small = sorted(_extent(body.shape))
    assert small == pytest.approx(sorted(BOX), abs=2e-3)                       # 2 x 1 x 0.417 "mm"
    assert _volume(body.shape) * MM_PER_INCH ** 3 == pytest.approx(50.8 * 25.4 * 10.5918, rel=2e-3)   # 16,387 times too little
    assert verdict.status == "needs_review"
    assert "does not state its unit" in verdict.reason and "built as millimetres" in verdict.reason
    assert verdict.units["status"] == "unknown" and verdict.units["ok"] is False


@pytest.mark.parametrize("notes", [
    ("DIMENSIONS ARE IN INCHES [MM]",), ("ALL DIMENSIONS ARE IN INCHES", "ALL DIMENSIONS ARE IN MM"), ("ALL DIMENSIONS ARE IN INCHES", "50.8 mm"),
])
def test_mixed_units_are_built_and_never_verified(notes):
    _, verdict = _built(_block(INCH, *notes))
    assert verdict.status == "needs_review" and verdict.units["status"] == "mixed"


def test_a_note_against_the_scale_is_never_verified():
    _, verdict = _built(_block(MM, "ALL DIMENSIONS ARE IN INCHES"))
    assert verdict.status == "needs_review" and verdict.units["status"] == "conflict"


def _as_inches(sheet):
    """The exact plate with its numbers in inches and nothing that says so: what a reader without the contract gave."""
    sheet = copy.deepcopy(sheet)
    for t in sheet["tokens"]:
        if "value" in t:
            t["value"] = round(t["value"] / MM_PER_INCH, 6)
    for v in sheet["views"]:
        v["scale"]["mmPerPt"] /= MM_PER_INCH
    for d in sheet["dimensions"]:
        d["mmPerPt"] /= MM_PER_INCH
    return sheet


def test_a_sheet_read_before_the_contract_is_never_verified():
    sheet, interp = _exact_plate()
    assert verify(build(sheet, interp).shape, sheet, interp).status == "verified"          # millimetres, stated: as before
    old = _as_inches(sheet)
    del old["units"]
    body = build(old, interp)
    verdict = verify(body.shape, old, interp, body.coordinates)
    assert max(_extent(body.shape)) == pytest.approx(40 / MM_PER_INCH, abs=1e-5)           # the wrong solid is still buildable
    assert verdict.status == "needs_review" and "read without its unit" in verdict.reason
    assert verdict.mismatches == [verdict.reason]                                          # the unit is its only fault


@pytest.mark.parametrize("status", ["inferred", "unknown", "conflict", "mixed"])
def test_no_record_but_a_trusted_one_lets_a_solid_be_verified(status):
    sheet, interp = _exact_plate()
    sheet["units"] = {**sheet["units"], "status": status}
    body = build(sheet, interp)
    assert verify(body.shape, sheet, interp, body.coordinates).status == "needs_review"


def test_the_paper_contradicts_a_record_that_claims_the_wrong_unit():
    """The verifier's own evidence: the solid against the arrow spans at the title block's scale. A record that says
    millimetres over numbers that are inches is caught by the paper, with nothing taken from the builder."""
    sheet, interp = _exact_plate(k=5.0)
    wrong = _as_inches(sheet)                                     # the record still says millimetres, stated
    wrong["scale"] = {"text": "5:1", "mmPerPt": 1 / 5.0}
    body = build(wrong, interp)
    verdict = verify(body.shape, wrong, interp, body.coordinates)
    assert verdict.status == "needs_review" and verdict.units["paper"]["result"] == "unit_off"
    assert "25.4 times off" in verdict.reason and "5:1" in verdict.reason
    right = copy.deepcopy(sheet)
    right["scale"] = {"text": "5:1", "mmPerPt": 1 / 5.0}
    good = verify(build(right, interp).shape, right, interp)
    assert good.status == "verified" and good.units["paper"] == {"sizes": 5, "agree": 5, "unitOff": 0, "result": "agrees"}   # the five arrowed sizes


def test_the_paper_check_allows_a_page_printed_to_fit_and_says_nothing_without_a_scale():
    assert paper_check([(40.0, 200.0), (20.0, 100.0)], 0.2)["result"] == "agrees"
    assert paper_check([(40.0, 200.0 * 0.707), (20.0, 100.0 * 0.5)], 0.2)["result"] == "agrees"
    assert paper_check([(40.0 / 25.4, 200.0), (20.0 / 25.4, 100.0)], 0.2)["result"] == "unit_off"
    assert paper_check([(40.0 * 25.4, 200.0)], 0.2)["result"] == "unit_off"
    assert paper_check([(40.0, 200.0)], None)["result"] == "none" and paper_check([], 0.2)["result"] == "none"
    assert paper_check([(8.0, 200.0)], 0.2)["result"] == "none"                # a view at its own scale says neither


def test_sizes_converted_from_inches_under_a_record_that_does_not_say_so_are_not_verified():
    sheet, interp = _exact_plate()
    sheet["tokens"][0]["printed"] = {"value": round(40 / MM_PER_INCH, 4), "unit": "inch"}
    verdict = verify(build(sheet, interp).shape, sheet, interp)
    assert verdict.status == "needs_review" and "converted from inches" in verdict.reason


def test_a_note_the_record_does_not_agree_with_is_not_verified():
    sheet, interp = _exact_plate()
    sheet["tokens"].append({"id": "t90", "text": "ALL DIMENSIONS ARE IN INCHES", "box": [10, 500, 200, 510], "kind": "note"})
    verdict = verify(build(sheet, interp).shape, sheet, interp)
    assert verdict.status == "needs_review" and "notes state inch" in verdict.reason


def test_the_build_route_answers_the_unit_record_with_the_solid():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from drawing3d.build_api import router

    app = FastAPI()
    app.include_router(router, prefix="/drawing")
    sheet = _block(INCH, "ALL DIMENSIONS ARE IN INCHES")
    sizes = [t["id"] for t in sheet["tokens"] if t["kind"] == "linear" and not t.get("inTable")]
    interp = _interpretation("extrude", "v1", sizes)
    interp["views"] = [{"view": "v1", "role": "front", "sectionOf": None, "labelToken": None}, {"view": "v2", "role": "right", "sectionOf": None, "labelToken": None}]
    answer = TestClient(app).post("/drawing/build", json={"sheet": sheet, "interpretation": interp}).json()
    assert answer["status"] == "verified" and answer["version"] == "d3b_3" and answer["verification"]["version"] == "d3v_2"
    assert answer["units"] == answer["verification"]["units"]
    assert (answer["units"]["unit"], answer["units"]["status"], answer["units"]["converted"], answer["units"]["ok"]) == ("inch", "stated", True, True)
    assert math.isclose(max(answer["measured"]["box_mm"]), 50.8, abs_tol=1e-4)


def test_a_sheet_that_cannot_be_asked_its_unit_fails_closed():
    sheet, interp = _exact_plate()
    shape = build(sheet, interp).shape
    broken = copy.deepcopy(sheet)
    broken["tokens"].append({"id": "t91", "text": "UNITS", "box": ["not", "a", "box"], "kind": "note"})
    verdict = verify(shape, broken, interp)
    assert verdict.status == "needs_review" and verdict.units.get("ok") is not True
    assert verify(shape, "not a sheet", interp).status == "needs_review"          # type: ignore[arg-type]
