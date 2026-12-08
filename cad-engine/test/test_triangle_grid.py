"""The triangle grid only narrows a search: it never leaves out a triangle whose bounding box meets the query box."""
import numpy as np
import pytest

from injection_molding.recognition.triangle_grid import TriangleGrid


def _boxes(rng, count, sizes):
    """Triangle bounding boxes of mixed sizes inside a 200 x 120 x 40 part: mostly small, some long and thin, a few across the whole part."""
    lo = rng.uniform([0, 0, 0], [200, 120, 40], size=(count, 3))
    size = rng.choice(sizes, size=(count, 3)) * rng.uniform(0.2, 1.0, size=(count, 3))
    return lo, lo + size


def _meeting(tri_min, tri_max, lo, hi):
    return np.nonzero(np.all((tri_min <= hi) & (tri_max >= lo), axis=1))[0]


@pytest.mark.parametrize("seed", range(4))
def test_every_triangle_whose_box_meets_the_query_is_returned_once_in_ascending_order(seed):
    rng = np.random.default_rng(seed)
    tri_min, tri_max = _boxes(rng, 6000, sizes=[0.5, 1.0, 2.0, 2.0, 5.0, 40.0, 150.0])
    grid = TriangleGrid(tri_min, tri_max)
    served = 0
    for _ in range(400):
        centre = rng.uniform([-20, -20, -20], [220, 140, 60])       # some queries lie partly or wholly outside the part
        half = rng.choice([0.01, 0.5, 3.0, 15.0, 60.0]) * rng.uniform(0.1, 1.0, size=3)
        lo, hi = centre - half, centre + half
        near = grid.near(lo, hi)
        if near is None:
            continue
        served += 1
        assert np.all(np.diff(near) > 0)
        assert np.isin(_meeting(tri_min, tri_max, lo, hi), near).all()
    assert served > 300


def test_a_small_query_is_given_a_small_share_of_the_triangles():
    rng = np.random.default_rng(7)
    tri_min, tri_max = _boxes(rng, 20000, sizes=[0.5, 1.0, 1.0, 2.0])
    grid = TriangleGrid(tri_min, tri_max)
    near = grid.near(np.array([100.0, 60.0, 20.0]) - 1.0, np.array([100.0, 60.0, 20.0]) + 1.0)
    assert near is not None and near.size < 400


def test_a_query_over_most_of_a_fine_grid_is_not_served():
    rng = np.random.default_rng(3)
    tri_min, tri_max = _boxes(rng, 20000, sizes=[0.5, 1.0])
    assert TriangleGrid(tri_min, tri_max).near(np.array([0.0, 0.0, 0.0]), np.array([200.0, 120.0, 40.0])) is None


def test_a_flat_mesh_and_a_single_triangle_are_binned_too():
    rng = np.random.default_rng(1)
    tri_min, tri_max = _boxes(rng, 3000, sizes=[1.0, 3.0])
    tri_min[:, 2] = tri_max[:, 2] = 5.0                              # every triangle in one plane: no extent along z
    grid = TriangleGrid(tri_min, tri_max)
    lo, hi = np.array([50.0, 50.0, 4.0]), np.array([60.0, 60.0, 6.0])
    assert np.array_equal(grid.near(lo, hi)[np.isin(grid.near(lo, hi), _meeting(tri_min, tri_max, lo, hi))], _meeting(tri_min, tri_max, lo, hi))
    one = TriangleGrid(np.array([[1.0, 2.0, 3.0]]), np.array([[1.0, 2.0, 3.0]]))
    assert one.near(np.array([0.0, 0.0, 0.0]), np.array([5.0, 5.0, 5.0])).tolist() == [0]
