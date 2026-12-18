import pytest

pytest.importorskip("OCC")

from injection_molding.feature_extractor import InjectionMoldedFeatureExtractor  # noqa: E402  (after importorskip)
from sheet_metal.feature_extractor import SheetMetalFeatureExtractor  # noqa: E402  (after importorskip)


def test_instantiation_does_not_raise_nameerror():
    extractor = InjectionMoldedFeatureExtractor()
    assert isinstance(extractor._sm, SheetMetalFeatureExtractor)
