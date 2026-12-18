import math

import pytest

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # type: ignore
from OCC.Core.BRepFilletAPI import BRepFilletAPI_MakeFillet  # type: ignore
from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
from OCC.Core.GeomAbs import GeomAbs_Circle  # type: ignore
from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
from OCC.Core.TopAbs import TopAbs_EDGE  # type: ignore
from OCC.Core.TopoDS import topods  # type: ignore

from machining.machining_feature_recognizer import MachiningFeatureRecognizer


def _make_filleted_cylinder(radius=20.0, height=30.0, fillet_radius=4.0):
    cyl = BRepPrimAPI_MakeCylinder(radius, height).Shape()
    mkfillet = BRepFilletAPI_MakeFillet(cyl)
    exp = TopExp_Explorer(cyl, TopAbs_EDGE)
    target_edge = None
    while exp.More():
        edge = topods.Edge(exp.Current())
        curve = BRepAdaptor_Curve(edge)
        if curve.GetType() == GeomAbs_Circle:
            target_edge = edge
            break
        exp.Next()
    assert target_edge is not None, "cylinder must have a real circular edge -- fixture itself is broken"
    mkfillet.Add(fillet_radius, target_edge)
    mkfillet.Build()
    assert mkfillet.IsDone(), "real fillet construction failed -- test fixture itself is broken"
    return mkfillet.Shape(), fillet_radius


def test_collect_toroids_produces_real_nonzero_centroid():
    shape, fillet_radius = _make_filleted_cylinder()
    recognizer = MachiningFeatureRecognizer()
    toroids = recognizer._collect_toroids(shape)

    assert len(toroids) >= 1, "real filleted cylinder rim must produce at least one real torus face"
    tor = toroids[0]

    assert "centroid" in tor, "Phase 0 fix: every toroid must carry a real centroid"
    cx, cy, cz = tor["centroid"]
    assert not (cx == 0.0 and cy == 0.0 and cz == 0.0)

    assert tor["minor_radius"] == pytest.approx(fillet_radius, abs=0.5)
    assert tor["is_concave"] is False


def test_toroid_centroid_is_stable_across_repeated_calls():
    shape, _ = _make_filleted_cylinder()
    recognizer = MachiningFeatureRecognizer()
    first = recognizer._collect_toroids(shape)[0]["centroid"]
    second = recognizer._collect_toroids(shape)[0]["centroid"]
    assert first == second


def test_milled_path_now_detects_fillets_too():
    shape, _ = _make_filleted_cylinder()
    recognizer = MachiningFeatureRecognizer()
    tree = recognizer.recognize(shape, family="milled")
    fillet_features = [f for f in tree.features if (f.type, f.variant) == ("Edge", "round")]
    assert len(fillet_features) >= 1
    feat = fillet_features[0]
    assert len(feat.face_ids) >= 1
    assert "centroid" in feat.params
    assert feat.params["centroid"] != [0.0, 0.0, 0.0]


def test_no_false_positive_fillet_on_a_plain_box():
    box = BRepPrimAPI_MakeBox(40.0, 30.0, 20.0).Shape()
    recognizer = MachiningFeatureRecognizer()
    toroids = recognizer._collect_toroids(box)
    assert toroids == []
