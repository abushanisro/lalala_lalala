"""The sample points of a mesh, worked as arrays, are the points taken one at a time: the same numbers to the last digit."""
import math

import numpy as np

from injection_molding.recognition.mesh import Triangle
from injection_molding.recognition.pull_direction import _basis, _depth_buffer
from injection_molding.recognition.triangle_samples import spread_points
from injection_molding.recognition.vec import dot, unit


def _triangles(seed=5, count=300):
    rng = np.random.default_rng(seed)
    out = []
    for _ in range(count):
        a = tuple(rng.uniform(-50, 50, size=3).tolist())
        # short, long and thin, and degenerate (two corners the same) triangles
        b = tuple((np.asarray(a) + rng.uniform(-1, 1, size=3) * rng.choice([0.0, 0.3, 4.0, 40.0])).tolist())
        c = tuple((np.asarray(a) + rng.uniform(-1, 1, size=3) * rng.choice([0.3, 4.0, 40.0])).tolist())
        centroid = tuple((a[k] + b[k] + c[k]) / 3.0 for k in range(3))
        out.append(Triangle(centroid=centroid, normal=(0.0, 0.0, 1.0), area=1.0, vertices=(a, b, c)))
    return out


def _one_at_a_time(triangles, spacing):
    """How the points were taken before they were worked as arrays."""
    points = []
    for t in triangles:
        p, q, r = t.vertices
        n = max(1, int(math.ceil(max(math.dist(p, q), math.dist(q, r), math.dist(r, p)) / spacing)))
        for i in range(n + 1):
            for j in range(n + 1 - i):
                wq, wr = i / n, j / n
                wp = 1.0 - wq - wr
                points.append((wp * p[0] + wq * q[0] + wr * r[0], wp * p[1] + wq * q[1] + wr * r[1], wp * p[2] + wq * q[2] + wr * r[2]))
    return points


def test_the_points_are_the_same_numbers_as_when_taken_one_at_a_time():
    triangles = _triangles()
    for spacing in (0.7, 3.0):
        batched = [point for x, y, z in spread_points(triangles, spacing) for point in zip(x.ravel().tolist(), y.ravel().tolist(), z.ravel().tolist())]
        assert sorted(batched) == sorted(_one_at_a_time(triangles, spacing))


def test_a_mesh_larger_than_one_batch_is_handed_out_whole(monkeypatch):
    monkeypatch.setattr("injection_molding.recognition.triangle_samples._POINTS_AT_A_TIME", 50)
    triangles = _triangles(count=120)
    batches = list(spread_points(triangles, 2.0))
    assert len(batches) > 20 and sum(x.size for x, _, _ in batches) == len(_one_at_a_time(triangles, 2.0))


def test_the_depth_buffer_is_the_one_filled_a_point_at_a_time():
    triangles = _triangles(seed=11)
    d = unit((0.2, -0.4, 0.9))
    e1, e2 = _basis(d)
    u_min = min(dot(t.centroid, e1) for t in triangles)
    v_min = min(dot(t.centroid, e2) for t in triangles)
    cell = 1.3
    top, bottom = {}, {}
    for point in [t.centroid for t in triangles] + _one_at_a_time(triangles, cell):
        k = (math.floor((dot(point, e1) - u_min) / cell), math.floor((dot(point, e2) - v_min) / cell))
        h = dot(point, d)
        top[k] = max(top.get(k, h), h)
        bottom[k] = min(bottom.get(k, h), h)
    assert _depth_buffer(triangles, d, e1, e2, u_min, v_min, cell) == (top, bottom)
