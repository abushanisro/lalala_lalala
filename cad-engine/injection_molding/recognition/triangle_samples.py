"""
Points spread over every triangle of a mesh, as arrays: what the depth buffer of the undercut analysis and the outline of the parting line are
filled from (a large flat face is two triangles, so its corners alone say nothing about what lies between them).

A triangle whose longest edge is n spacings long is sampled at the points with weights (i/n, j/n) of two of its corners, i + j <= n: its
corners, points along its edges and points inside it, about one spacing apart. Triangles with the same n share those weights, so they are
worked together. Every coordinate is made by the same operations in the same order as when the points are taken one at a time, so what is
built from them is the same to the last digit.
"""
from __future__ import annotations

import math
from typing import Iterator, Sequence, Tuple

import numpy as np

from .mesh import Triangle

# The most points handed out at a time (a caller keeps a few arrays of this many numbers alive at once).
_POINTS_AT_A_TIME = 1_000_000

Points = Tuple[np.ndarray, np.ndarray, np.ndarray]


def spread_points(triangles: Sequence[Triangle], spacing: float) -> Iterator[Points]:
    """The x, y and z of the sample points, a batch of triangles at a time (each array is triangle by sample)."""
    corners = np.asarray([t.vertices for t in triangles], dtype=np.float64).reshape(-1, 3, 3)      # triangle, corner, coordinate
    steps = np.asarray([
        max(1, int(math.ceil(max(math.dist(p, q), math.dist(q, r), math.dist(r, p)) / spacing))) for p, q, r in (t.vertices for t in triangles)
    ], dtype=np.int64)
    for n in np.unique(steps).tolist():
        ij = [(i, j) for i in range(n + 1) for j in range(n + 1 - i)]
        wq = np.asarray([i / n for i, _ in ij])
        wr = np.asarray([j / n for _, j in ij])
        wp = 1.0 - wq - wr
        members = np.nonzero(steps == n)[0]
        at_a_time = max(1, _POINTS_AT_A_TIME // len(ij))
        for start in range(0, len(members), at_a_time):
            p, q, r = (corners[members[start:start + at_a_time], corner, :, None] for corner in range(3))   # triangle, coordinate, 1
            yield tuple(wp * p[:, k] + wq * q[:, k] + wr * r[:, k] for k in range(3))  # type: ignore[misc]
