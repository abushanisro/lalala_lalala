"""The drawing-to-solid benchmark's judge (drawing3d/compare.py) and gate (drawing3d/bench.py).

The judge must call a solid the same as itself wherever and however it is placed, and must call it different when one
size is off by a few microns: a `verified` model that is not the part is the one result the benchmark may never pass.
The real drawings run from DRAWING3D_BENCH (a folder of customer PDFs + STEP models kept outside the repository).
"""
from __future__ import annotations

import json
import math
import os

import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse  # noqa: E402
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_Transform  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # noqa: E402
from OCC.Core.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402

from drawing3d.bench import Case, load_cases, run, run_case  # noqa: E402
from drawing3d.compare import compare  # noqa: E402
from drawing3d.pipeline import Reconstruction, reconstruct  # noqa: E402


def _cut(a, b):
    return BRepAlgoAPI_Cut(a, b).Shape()


def _fuse(a, b):
    return BRepAlgoAPI_Fuse(a, b).Shape()


def _hole(x, y, d, depth=100.0, z=-1.0):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z), gp_Dir(0, 0, 1)), d / 2, depth).Shape()


def _bracket(hole_x=20.0, hole_d=8.0, step=12.0):
    """An L-shaped block (not symmetric) with a hole and a step: 60 x 40 x 20."""
    body = BRepPrimAPI_MakeBox(60.0, 40.0, 20.0).Shape()
    body = _cut(body, BRepPrimAPI_MakeBox(gp_Pnt(40.0, -1.0, step), 21.0, 42.0, 10.0).Shape())
    return _cut(body, _hole(hole_x, 15.0, hole_d))


def _shaft(cross_angle=17.0, cross_z=30.0, collar=40.0):
    """A stepped shaft (Ø20 x 60 with a Ø30 collar) and a Ø5 cross hole turned `cross_angle` about the axis."""
    shaft = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 10.0, 60.0).Shape()
    shaft = _fuse(shaft, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, collar), gp_Dir(0, 0, 1)), 15.0, 8.0).Shape())
    a = math.radians(cross_angle)
    hole = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(-20 * math.cos(a), -20 * math.sin(a), cross_z),
                                           gp_Dir(math.cos(a), math.sin(a), 0)), 2.5, 40.0).Shape()
    return _cut(shaft, hole)


def _placed(shape, angle_deg, axis, move):
    trsf = gp_Trsf()
    trsf.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(*axis)), math.radians(angle_deg))
    shift = gp_Trsf()
    shift.SetTranslation(gp_Vec(*move))
    return BRepBuilderAPI_Transform(shape, shift.Multiplied(trsf), True).Shape()


def _mirrored(shape):
    trsf = gp_Trsf()
    trsf.SetMirror(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)))
    return BRepBuilderAPI_Transform(shape, trsf, True).Shape()


def test_a_solid_is_the_same_as_itself_moved_and_turned_anywhere():
    ref = _bracket()
    result = compare(_placed(ref, 37.0, (0.3, 0.5, 0.8), (125.0, -40.0, 7.5)), ref)
    assert result.same, result.as_dict()
    assert result.max_distance_mm < 1e-3


@pytest.mark.parametrize("change", [
    {"hole_x": 20.01},   # a hole 10 microns off its place
    {"hole_d": 8.004},   # a hole 4 microns larger
    {"step": 12.005},    # a step 5 microns higher
])
def test_a_few_microns_off_is_not_the_same(change):
    result = compare(_bracket(**change), _bracket())
    assert not result.same, result.as_dict()


def test_a_mirror_image_is_not_the_same():
    assert not compare(_mirrored(_bracket()), _bracket()).same


def test_a_turned_part_is_found_at_any_turn_about_its_axis():
    ref = _shaft()
    result = compare(_placed(_shaft(cross_angle=17.0), 123.4, (0.0, 0.0, 1.0), (5.0, 5.0, 5.0)), ref)
    assert result.same, result.as_dict()


def test_a_turned_part_with_its_cross_hole_moved_is_not_the_same():
    assert not compare(_shaft(cross_z=30.02), _shaft()).same


# ── the gate ─────────────────────────────────────────────────────────────────


def _write_case(tmp_path, name, shape, scope="prismatic"):
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer

    writer = STEPControl_Writer()
    writer.Transfer(shape, STEPControl_AsIs)
    step = tmp_path / f"{name}.step"
    assert writer.Write(str(step)) == IFSelect_RetDone
    pdf = tmp_path / f"{name}.pdf"
    pdf.write_bytes(b"%PDF-1.7\n%%EOF\n")
    return Case(name, str(pdf), str(step), scope)


def test_a_verified_model_that_is_not_the_part_fails_the_benchmark(tmp_path):
    case = _write_case(tmp_path, "bracket", _bracket())
    wrong = run([case], lambda pdf: Reconstruction("verified", "test", shape=_bracket(hole_x=21.0)))
    right = run([case], lambda pdf: Reconstruction("verified", "test", shape=_bracket()))
    assert wrong["summary"]["false_verified"] == ["bracket"] and not wrong["summary"]["passed"]
    assert right["summary"]["false_verified"] == [] and right["summary"]["passed"]
    assert right["summary"]["verified_rate_in_scope"] == 1.0


def test_a_wrong_model_sent_for_review_is_not_a_false_verified(tmp_path):
    case = _write_case(tmp_path, "bracket", _bracket())
    report = run([case], lambda pdf: Reconstruction("needs_review", "a dimension is missing", shape=_bracket(step=13.0)))
    assert report["summary"]["passed"]
    assert report["cases"][0]["comparison"]["same"] is False


def test_verifying_a_drawing_out_of_scope_fails_the_benchmark(tmp_path):
    case = _write_case(tmp_path, "casting", _bracket(), scope="out_of_scope")
    report = run([case], lambda pdf: Reconstruction("verified", "test", shape=_bracket()))
    assert not report["summary"]["passed"]


def test_the_pipeline_builds_nothing_yet_and_passes(tmp_path):
    case = _write_case(tmp_path, "bracket", _bracket())
    row = run_case(case, reconstruct)
    assert row["status"] == "not_built" and row["false_verified"] is False


def test_a_case_list_names_its_scope(tmp_path):
    (tmp_path / "cases.json").write_text(json.dumps([{"name": "a", "pdf": "a.pdf", "step": "a.step", "scope": "cast"}]))
    with pytest.raises(ValueError):
        load_cases(str(tmp_path))


@pytest.mark.skipif(not os.environ.get("DRAWING3D_BENCH"), reason="DRAWING3D_BENCH names no folder of real drawings")
def test_no_real_drawing_is_verified_wrongly():
    report = run(load_cases(os.environ["DRAWING3D_BENCH"]), reconstruct)
    assert report["summary"]["false_verified"] == [], report["summary"]
