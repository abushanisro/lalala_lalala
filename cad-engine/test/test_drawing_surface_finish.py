"""
The drawing analysis reads a surface finish only where the number can be a roughness. A general tolerance note beside the finish
cell ("ISO 2768-mH") was read as Ra 2768 micrometres and required of every surface of a part (2026-12-16).
"""
from shared.drawing_analyzer import _extract_surface_finish


def test_a_standards_number_is_not_a_roughness():
    assert _extract_surface_finish({"finish": "ISO 2768-mH"}, "") == (0.0, 0.0)
    assert _extract_surface_finish({"finish": "PER ASME Y14.5 - 2009"}, "") == (0.0, 0.0)
    assert _extract_surface_finish({"finish": "DIN ISO 1302"}, "GENERAL TOLERANCES ISO 2768-mK") == (0.0, 0.0)
    assert _extract_surface_finish({}, "TOLERANCES PER ISO 2768-fH UNLESS NOTED") == (0.0, 0.0)


def test_the_roughness_beside_a_standard_is_read():
    assert _extract_surface_finish({"finish": "ISO 1302 Ra 1.6"}, "") == (1.6, 0.90)
    assert _extract_surface_finish({"finish": "3.2"}, "") == (3.2, 0.90)
    assert _extract_surface_finish({}, "ALL MACHINED SURFACES Ra 0.8 ISO 2768-m") == (0.8, 0.90)
    assert _extract_surface_finish({}, "SURFACE 1.6 µm Ra") == (1.6, 0.90)


def test_a_number_over_the_coarsest_grade_is_not_a_roughness():
    assert _extract_surface_finish({"finish": "50"}, "") == (50.0, 0.90)
    assert _extract_surface_finish({"finish": "2768"}, "") == (0.0, 0.0)
    assert _extract_surface_finish({"finish": "125"}, "") == (0.0, 0.0)
    # The cell holds no roughness: the note in the drawing's text is read.
    assert _extract_surface_finish({"finish": "SEE NOTE 4, ISO 2768-mH"}, "4. FINISH Ra 3.2 ALL OVER") == (3.2, 0.90)
