import math

import pytest

from sheet_metal.din_6935 import DIN_6935, bend_allowance_mm, k_factor


def test_the_rule_names_its_source():
    assert DIN_6935 == "DIN 6935:2011-10"


@pytest.mark.parametrize(
    ("radius", "thickness", "expected"),
    [
        (2.0, 2.0, 0.325),
        (4.0, 2.0, 0.4002575),
        (1.0, 2.0, 0.2497425),
        (10.0, 2.0, 0.5),
        (20.0, 2.0, 0.5),
    ],
)
def test_k_is_half_the_din_correction_factor(radius, thickness, expected):
    assert k_factor(radius, thickness) == pytest.approx(expected, abs=1e-7)


def test_the_neutral_fibre_is_mid_sheet_from_r_over_s_5():
    assert k_factor(9.99, 2.0) < 0.5
    assert k_factor(10.0, 2.0) == 0.5


def test_a_sharp_corner_puts_the_neutral_fibre_on_the_inside_face():
    assert k_factor(0.0, 2.0) == 0.0
    assert k_factor(-1.0, 2.0) == 0.0
    assert k_factor(0.01, 2.0) == 0.0


def test_k_grows_with_the_radius():
    ks = [k_factor(r, 2.0) for r in (0.0, 0.2, 0.5, 1.0, 2.0, 4.0, 8.0, 10.0, 30.0)]
    assert ks == sorted(ks)
    assert all(0.0 <= k <= 0.5 for k in ks)


def test_a_90_degree_bend_at_r_equal_s_2_mm():
    assert bend_allowance_mm(math.pi / 2.0, 2.0, 2.0) == pytest.approx(math.pi / 2.0 * (2.0 + 0.325 * 2.0), abs=1e-9)
    assert bend_allowance_mm(math.pi / 2.0, 2.0, 2.0) == pytest.approx(4.1626, abs=1e-4)


def test_the_allowance_is_the_neutral_fibre_arc():
    assert bend_allowance_mm(math.pi, 12.0, 2.0) == pytest.approx(math.pi * 13.0, abs=1e-9)
    assert bend_allowance_mm(math.pi / 2.0, 0.0, 2.0) == 0.0
    assert bend_allowance_mm(0.0, 3.0, 2.0) == 0.0


def test_no_thickness_is_refused_not_guessed():
    with pytest.raises(ValueError, match="DIN 6935:2011-10"):
        k_factor(2.0, 0.0)
    with pytest.raises(ValueError):
        bend_allowance_mm(math.pi / 2.0, 2.0, -1.0)
