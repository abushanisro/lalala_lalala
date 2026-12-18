import pytest

pytest.importorskip("OCC")

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCC.Core.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCC.Core.gp import gp_Ax2, gp_Pnt, gp_Dir

from die_casting.features.base_properties import analyze_base_properties
from die_casting.features.combo_void import detect_voids


def test_straight_blind_pocket_produces_no_void_candidate():
    box = BRepPrimAPI_MakeBox(50.0, 50.0, 20.0).Shape()
    axis = gp_Ax2(gp_Pnt(25.0, 25.0, 20.0), gp_Dir(0, 0, -1))
    pocket = BRepPrimAPI_MakeCylinder(axis, 8.0, 10.0).Shape()
    shape = BRepAlgoAPI_Cut(box, pocket).Shape()
    base = analyze_base_properties(shape, [50.0, 50.0, 20.0])
    result = detect_voids(shape, [50.0, 50.0, 20.0], base["primary_setup_axis"])
    assert result["void_count"] == 0
    assert result["slide_bundle_count"] == 0


def test_fully_enclosed_tunnel_promotes_to_a_recognized_void_and_slide_bundle():
    box = BRepPrimAPI_MakeBox(60.0, 50.0, 20.0).Shape()
    tunnel = BRepPrimAPI_MakeBox(gp_Pnt(20.0, -1.0, 5.0), 10.0, 52.0, 10.0).Shape()
    shape = BRepAlgoAPI_Cut(box, tunnel).Shape()
    base = analyze_base_properties(shape, [60.0, 50.0, 20.0])
    assert base["primary_setup_axis_name"] == "z"
    result = detect_voids(shape, [60.0, 50.0, 20.0], base["primary_setup_axis"])
    print(result)
    assert result["void_count"] == 1
    occ = result["void_candidates"][0]
    assert occ["recognition_status"] == "recognized"
    assert occ["retraction_axis_name"] == "z"
    assert result["slide_bundle_count"] == 1
    assert result["slide_bundle_candidates"][0]["member_count"] == 1
    assert result["slide_bundle_candidates"][0]["face_ids"] == sorted(occ["face_ids"])
    assert result["combo_void_count"] == 0
