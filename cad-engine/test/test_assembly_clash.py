"""/assembly/interference: placed part instances that overlap in volume, touch, or stand clear, on real STEP assemblies."""
import json
import math
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.gp import gp_Ax1, gp_Dir, gp_Pln, gp_Pnt, gp_Trsf, gp_Vec
from OCC.Core.TDataStd import TDataStd_Name
from OCC.Core.TDocStd import TDocStd_Document
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool

import main
import shared.assembly_clash as clash
from conftest import _write
from shared.assembly import read_assembly
from shared.assembly_clash import check_interference, interference_report

BOX = (10, 20, 30)  # x, y, z in mm


def _loc(x: float = 0, y: float = 0, z: float = 0, turn_z_deg: float = 0) -> TopLoc_Location:
    t = gp_Trsf()
    if turn_z_deg:
        t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.radians(turn_z_deg))
    move = gp_Trsf()
    move.SetTranslation(gp_Vec(x, y, z))
    return TopLoc_Location(move.Multiplied(t))  # turn first, then move


def _assembly(tmp_path, placements, name="top.step", extra=None) -> str:
    """One top assembly of boxes, one instance per placement (each a TopLoc_Location)."""
    doc = TDocStd_Document("clash")
    tool = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    box = tool.AddShape(BRepPrimAPI_MakeBox(*BOX).Shape(), False)
    top = tool.NewShape()
    TDataStd_Name.Set(box, "Box")
    TDataStd_Name.Set(top, "Top")
    for loc in placements:
        tool.AddComponent(top, box, loc)
    if extra:
        extra(tool, top)
    tool.UpdateAssemblies()
    return _write(doc, str(tmp_path / name))


def _report(path, contacts=False):
    return check_interference(read_assembly(path), contacts_wanted=contacts)


def test_two_overlapping_parts_interfere_by_the_volume_they_share(tmp_path):
    r = _report(_assembly(tmp_path, [_loc(0), _loc(5)]))
    assert r["status"] == "complete" and r["version"] == "clash_2"
    (hit,) = r["interferences"]
    assert hit["volume_mm3"] == pytest.approx(5 * 20 * 30, rel=1e-6)
    assert hit["centre_mm"] == pytest.approx([7.5, 10, 15])
    assert hit["extent_mm"] == pytest.approx([5, 20, 30])
    assert {hit["a"]["path"], hit["b"]["path"]} == {"Top > Box #1", "Top > Box #2"}


def test_parts_that_share_a_face_touch_and_do_not_interfere(tmp_path):
    r = _report(_assembly(tmp_path, [_loc(0), _loc(10)]), contacts=True)
    assert r["interferences"] == [] and r["contacts_measured"] is True
    assert r["pairs"]["contact"] == 1 and len(r["contacts"]) == 1 and r["pairs"]["no_shared_volume"] == 1


def test_without_contacts_asked_a_pair_sharing_no_volume_is_counted_as_that_and_contact_is_not_measured(tmp_path):
    r = _report(_assembly(tmp_path, [_loc(0), _loc(10)]))
    assert r["contacts_measured"] is False and r["contacts"] == []
    assert r["pairs"] == {"apart_by_box": 0, "compared": 1, "no_shared_volume": 1, "contact": None, "clear": None, "failed": 0}


def test_parts_apart_are_ruled_out_by_their_boxes(tmp_path):
    r = _report(_assembly(tmp_path, [_loc(0), _loc(50)]))
    assert r["interferences"] == [] and r["pairs"] == {"apart_by_box": 1, "compared": 0, "no_shared_volume": 0, "contact": None, "clear": None, "failed": 0}


def test_a_turned_placement_is_applied_before_its_move(tmp_path):
    """Turned 90 degrees about z the box spans x -20..0 and y 0..10; moved 5 along x it shares x 0..5, y 0..10, z 0..30 with the first."""
    r = _report(_assembly(tmp_path, [_loc(0), _loc(5, turn_z_deg=90)]))
    (hit,) = r["interferences"]
    assert hit["volume_mm3"] == pytest.approx(5 * 10 * 30, rel=1e-6)


def test_placements_compose_down_the_tree(tmp_path):
    """Top places Sub twice (at 0 and at 5 along x); Sub places one Box at y 100. The two boxes overlap 5 mm, far from the origin."""
    doc = TDocStd_Document("nested")
    tool = XCAFDoc_DocumentTool.ShapeTool(doc.Main())
    box = tool.AddShape(BRepPrimAPI_MakeBox(*BOX).Shape(), False)
    sub, top = tool.NewShape(), tool.NewShape()
    for label, name in ((box, "Box"), (sub, "Sub"), (top, "Top")):
        TDataStd_Name.Set(label, name)
    tool.AddComponent(sub, box, _loc(y=100))
    tool.AddComponent(top, sub, _loc(0))
    tool.AddComponent(top, sub, _loc(5))
    tool.UpdateAssemblies()
    r = _report(_write(doc, str(tmp_path / "nested.step")))
    (hit,) = r["interferences"]
    assert hit["volume_mm3"] == pytest.approx(3000, rel=1e-6)
    assert hit["centre_mm"][1] == pytest.approx(110)
    assert {hit["a"]["path"], hit["b"]["path"]} == {"Top > Sub #1 > Box", "Top > Sub #2 > Box"}


def test_a_part_with_no_solid_is_listed_not_checked(tmp_path):
    def sheet(tool, top):
        face = BRepBuilderAPI_MakeFace(gp_Pln(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 0, 40, 0, 40).Shape()
        label = tool.AddShape(face, False)
        TDataStd_Name.Set(label, "Skin")
        tool.AddComponent(top, label, _loc(z=15))
    r = _report(_assembly(tmp_path, [_loc(0)], extra=sheet))
    assert [p["name"] for p in r["skipped_parts"]] == ["Skin"]
    assert r["interferences"] == [] and r["instances"] == 1


def test_parts_sent_as_separate_files_are_not_compared(tmp_path):
    """Each file has its own origin: two single parts in two files are not in one frame, so they never clash."""
    a = _assembly(tmp_path, [_loc(0)], name="a.step")
    b = _assembly(tmp_path, [_loc(0)], name="b.step")
    r = interference_report([("a.step", a), ("b.step", b)])
    assert r["interferences"] == [] and r["pairs"]["compared"] == 0


def test_past_a_work_bound_the_result_is_partial_and_says_what_was_left(tmp_path, monkeypatch):
    monkeypatch.setattr(clash, "MAX_PAIRS", 0)
    r = _report(_assembly(tmp_path, [_loc(0), _loc(5)]))
    assert r["status"] == "partial"
    assert r["not_checked"] == [{"reason": "too_many_pairs", "count": 1, "detail": "Only 0 pairs whose boxes meet were compared."}]
    assert r["interferences"] == []


def test_an_exhausted_time_budget_is_partial(tmp_path):
    r = check_interference(read_assembly(_assembly(tmp_path, [_loc(0), _loc(5)])), deadline=0.0)
    assert r["status"] == "partial" and r["not_checked"][0]["reason"] == "time_budget"


def test_the_result_follows_its_contract(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((Path(__file__).resolve().parents[1] / "contract" / "interference.schema.json").read_text())
    jsonschema.validate(interference_report([("top.step", _assembly(tmp_path, [_loc(0), _loc(5), _loc(10.0)]))]), schema)


def test_endpoint_returns_the_report_and_refuses_what_is_not_step(tmp_path):
    path = _assembly(tmp_path, [_loc(0), _loc(5)])
    headers = {"X-API-Key": main._CAD_API_KEY}
    with TestClient(main.app) as client:
        with open(path, "rb") as f:
            ok = client.post("/assembly/interference", files=[("files", ("top.step", f.read(), "application/step"))], headers=headers)
        bad = client.post("/assembly/interference", files=[("files", ("part.sldprt", b"x", "application/octet-stream"))], headers=headers)
    assert ok.status_code == 200 and len(ok.json()["interferences"]) == 1
    assert bad.status_code == 400


def test_a_pair_the_kernel_cannot_compare_is_reported_by_an_id_and_the_rest_still_compared(tmp_path, monkeypatch):
    def broken(*_args):
        raise RuntimeError("/secret/path inside the kernel")
    monkeypatch.setattr(clash, "BRepAlgoAPI_Common", broken)
    r = _report(_assembly(tmp_path, [_loc(0), _loc(5)]))
    (failed,) = r["failed_pairs"]
    assert failed["detail"].startswith("Comparing two parts for interference failed (error ") and "secret" not in failed["detail"]
    assert r["status"] == "partial" and r["pairs"]["failed"] == 1


# ── An assembly described as a tree of part files (a BOM whose assembly file is not kept) ─────────────────────────────────────────

def _part_file(tmp_path, name="box.step", size=BOX) -> str:
    from OCC.Core.IFSelect import IFSelect_RetDone
    from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer
    writer = STEPControl_Writer()
    writer.Transfer(BRepPrimAPI_MakeBox(*size).Shape(), STEPControl_AsIs)
    path = str(tmp_path / name)
    assert writer.Write(path) == IFSelect_RetDone
    return path


def _at_x(x):
    return [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0, 0]


def test_a_tree_of_part_files_places_them_and_finds_the_overlap(tmp_path):
    from shared.assembly_clash import tree_interference_report
    files = {"box.step": _part_file(tmp_path)}
    tree = {"name": "Top", "kind": "assembly", "children": [
        {"name": "Sub", "kind": "assembly", "placements": [_at_x(0), _at_x(5)], "children": [{"name": "Box", "kind": "part", "file": "box.step"}]},
    ]}
    r = tree_interference_report(tree, files)
    (hit,) = r["interferences"]
    assert hit["volume_mm3"] == pytest.approx(3000, rel=1e-6)
    assert {hit["a"]["path"], hit["b"]["path"]} == {"Top > Sub #1 > Box", "Top > Sub #2 > Box"}
    assert r["status"] == "complete"


def test_a_part_whose_file_was_not_sent_is_listed_and_nothing_stands_in_for_it(tmp_path):
    from shared.assembly_clash import tree_interference_report
    tree = {"name": "Top", "kind": "assembly", "children": [
        {"name": "Box", "kind": "part", "file": "box.step", "placements": [_at_x(0), _at_x(50)]},
        {"name": "Bracket", "kind": "part", "file": "bracket.step"},
    ]}
    r = tree_interference_report(tree, {"box.step": _part_file(tmp_path)})
    assert r["status"] == "partial"
    assert [(p["name"], p["reason"]) for p in r["skipped_parts"]] == [("Bracket", "no_file")]
    assert r["instances"] == 2 and r["interferences"] == []


@pytest.mark.parametrize("tree, says", [
    ({"name": "Top", "kind": "thing"}, "kind must be"),
    ({"name": "Top", "kind": "part", "file": "x.step", "placements": [[1, 2, 3]]}, "12 finite numbers"),
    ([1, 2], "must be an object"),
])
def test_a_tree_that_cannot_be_read_is_refused_with_why(tree, says):
    from shared.assembly_clash import TreeError, tree_interference_report
    with pytest.raises(TreeError, match=says):
        tree_interference_report(tree, {})


def test_tree_endpoint(tmp_path):
    path = _part_file(tmp_path)
    tree = {"name": "Top", "kind": "assembly", "children": [{"name": "Box", "kind": "part", "file": "box.step", "placements": [_at_x(0), _at_x(5)]}]}
    headers = {"X-API-Key": main._CAD_API_KEY}
    with TestClient(main.app) as client:
        with open(path, "rb") as f:
            body = f.read()
        ok = client.post("/assembly/interference/tree", files=[("files", ("box.step", body, "application/step"))], data={"tree": json.dumps(tree)}, headers=headers)
        bad = client.post("/assembly/interference/tree", files=[("files", ("box.step", body, "application/step"))], data={"tree": "{"}, headers=headers)
        wrong = client.post("/assembly/interference/tree", files=[("files", ("box.step", body, "application/step"))], data={"tree": json.dumps({"kind": "x"})}, headers=headers)
    assert ok.status_code == 200 and len(ok.json()["interferences"]) == 1
    assert bad.status_code == 400 and wrong.status_code == 400
