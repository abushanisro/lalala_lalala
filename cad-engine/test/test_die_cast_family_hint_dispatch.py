import pytest

pytest.importorskip("OCC")

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox

from shared.memory_optimizer import AdvancedCADMemoryOptimizer
from shared.part_family import DIE_CAST, MILLED


def test_family_hint_die_cast_dispatches_to_die_casting_extractor():
    shape = BRepPrimAPI_MakeBox(50.0, 40.0, 20.0).Shape()
    optimizer = AdvancedCADMemoryOptimizer()
    result = optimizer.analyze_and_optimize(shape, family_hint="die_cast")

    mi = result.geometry_features.manufacturing_features["manufacturing_intelligence"]
    assert mi["detected_family"] == DIE_CAST
    assert "manual family_hint=die_cast" in mi["classification_reason"][0]
    features = mi["features"]
    assert "feature_graph_v2" in features
    assert features["primary_setup_axis"] is not None


def test_no_family_hint_does_not_trigger_die_casting_path():
    shape = BRepPrimAPI_MakeBox(50.0, 40.0, 20.0).Shape()
    optimizer = AdvancedCADMemoryOptimizer()
    result = optimizer.analyze_and_optimize(shape)

    mi = result.geometry_features.manufacturing_features["manufacturing_intelligence"]
    assert mi["detected_family"] != DIE_CAST


def test_family_hint_generalizes_to_a_non_die_cast_real_family():
    shape = BRepPrimAPI_MakeBox(50.0, 40.0, 20.0).Shape()
    optimizer = AdvancedCADMemoryOptimizer()
    result = optimizer.analyze_and_optimize(shape, family_hint="milled")

    mi = result.geometry_features.manufacturing_features["manufacturing_intelligence"]
    assert mi["detected_family"] == MILLED
    assert "manual family_hint=milled" in mi["classification_reason"][0]


def test_unrecognized_family_hint_is_ignored_not_fabricated():
    shape = BRepPrimAPI_MakeBox(50.0, 40.0, 20.0).Shape()
    optimizer = AdvancedCADMemoryOptimizer()
    baseline = optimizer.analyze_and_optimize(shape)
    hinted = optimizer.analyze_and_optimize(shape, family_hint="not_a_real_family")

    mi_baseline = baseline.geometry_features.manufacturing_features["manufacturing_intelligence"]
    mi_hinted = hinted.geometry_features.manufacturing_features["manufacturing_intelligence"]
    assert mi_hinted["detected_family"] == mi_baseline["detected_family"]
    assert "manual family_hint" not in mi_hinted["classification_reason"][0]
