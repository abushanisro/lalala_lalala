"""The planner's speed-ups of cam-gen-21 change no answer: each is checked here against the plain way of working it out."""
from __future__ import annotations

import numpy as np
import pytest

pytest.importorskip("OCC.Core.BRepPrimAPI")

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCC.Core.TopAbs import TopAbs_FACE  # noqa: E402
from OCC.Core.TopExp import TopExp_Explorer  # noqa: E402

from cam.generate import CHORD_MM, _Outside, _face_grid, _thin  # noqa: E402


def _thin_by_the_book(p: np.ndarray, tol: float = CHORD_MM) -> np.ndarray:
    """The thinning as it was written: a cross product and two norms a point."""
    if len(p) <= 2:
        return p
    keep = [0]
    for i in range(1, len(p) - 1):
        a, b, c = p[keep[-1]], p[i], p[i + 1]
        ab = c - a
        ln = float(np.linalg.norm(ab))
        if ln < 1e-9 or float(np.linalg.norm(np.cross(b - a, ab))) / ln > tol:
            keep.append(i)
    keep.append(len(p) - 1)
    return p[keep]


def test_a_pass_is_thinned_to_the_same_points_as_before():
    rng = np.random.default_rng(11)
    for n in (2, 3, 4, 50, 400):
        # A wandering pass, with straight runs in it (points that must go) and repeated points (a zero length that must stay).
        steps = rng.normal(0.0, 1.0, size=(n, 3))
        steps[rng.random(n) < 0.4] = [1.0, 0.0, 0.0]
        steps[rng.random(n) < 0.05] = 0.0
        path = np.cumsum(steps, axis=0)
        assert np.array_equal(_thin(path), _thin_by_the_book(path))
        assert np.array_equal(_thin(path, 0.5), _thin_by_the_book(path, 0.5))


def test_a_straight_pass_keeps_its_two_ends_and_a_bend_keeps_its_corner():
    line = np.array([[float(i), 0.0, 0.0] for i in range(10)])
    assert _thin(line).tolist() == [[0.0, 0.0, 0.0], [9.0, 0.0, 0.0]]
    bend = np.array([[0.0, 0.0, 0.0], [5.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 5.0, 0.0], [10.0, 10.0, 0.0]])
    assert _thin(bend).tolist() == [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 10.0, 0.0]]


class _Counting:
    """The kernel's classifier, counting how often it is asked."""

    def __init__(self, real):
        self.real, self.asked = real, 0

    def Perform(self, *args):
        self.asked += 1
        return self.real.Perform(*args)

    def State(self):
        return self.real.State()


def test_the_solid_is_asked_about_a_point_once_and_never_about_a_point_outside_its_box():
    outside = _Outside(BRepPrimAPI_MakeBox(60.0, 40.0, 20.0).Shape())
    outside._classifier = _Counting(outside._classifier)
    inside, in_the_air, far = (30.0, 20.0, 10.0), (30.0, 20.0, 20.0005), (30.0, 20.0, 500.0)
    assert outside(inside) is False
    assert outside(in_the_air) is True          # within the box's margin, so the solid is asked
    assert outside._classifier.asked == 2
    assert outside(far) is True                  # outside the box: not asked
    assert outside._classifier.asked == 2
    for _ in range(5):
        assert outside(inside) is False and outside(np.array(inside)) is False and outside(in_the_air) is True and outside(far) is True
    assert outside._classifier.asked == 2


def test_the_answers_are_those_of_the_solid_itself():
    shape = BRepPrimAPI_MakeBox(60.0, 40.0, 20.0).Shape()
    kept, plain = _Outside(shape), _Outside(shape)
    plain._box = None
    rng = np.random.default_rng(5)
    for point in rng.uniform(-20.0, 80.0, size=(300, 3)):
        plain._known.clear()
        assert kept(point) == plain(point)


def test_a_faces_normals_are_unit_point_out_of_the_part_and_stand_only_where_the_face_is():
    shape = BRepPrimAPI_MakeBox(60.0, 40.0, 20.0).Shape()
    centre = np.array([30.0, 20.0, 10.0])
    explorer, seen = TopExp_Explorer(shape, TopAbs_FACE), 0
    while explorer.More():
        grid = _face_grid(explorer.Current(), 2.0, 4000)
        explorer.Next()
        if grid is None:
            continue
        seen += 1
        ok, pos, nor = grid["ok"], grid["pos"], grid["nor"]
        assert ok.any()
        assert np.allclose(np.linalg.norm(nor[ok], axis=1), 1.0)
        assert np.all(np.einsum("ij,ij->i", nor[ok], pos[ok] - centre) > 0)     # outward
        assert np.all(nor[~ok] == 0.0) and np.all(pos[~ok] == 0.0)
    assert seen == 6
