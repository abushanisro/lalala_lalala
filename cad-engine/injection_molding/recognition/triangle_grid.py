from __future__ import annotations

import math
from typing import List, Optional, Sequence, Tuple

import numpy as np

_FINEST_CELLS_PER_AXIS = 128
_COARSER_BY = 2.0
_MAX_COLUMNS = 2000
_EMPTY = np.zeros(0, dtype=np.intp)


class _Level:

    def __init__(self, lo: Sequence[float], cell: float, top: np.ndarray, first: np.ndarray, triangles: np.ndarray):
        self.lo_x, self.lo_y, self.lo_z = lo
        self.cell = cell
        self.top_x, self.top_y, self.top_z = (int(t) for t in top)
        self.ny, self.nz = self.top_y + 1, self.top_z + 1
        cell_of = (first[:, 0] * self.ny + first[:, 1]) * self.nz + first[:, 2]
        order = np.argsort(cell_of, kind="stable")
        self.entries = triangles[order]
        self.starts = np.searchsorted(cell_of[order], np.arange((self.top_x + 1) * self.ny * self.nz + 1)).tolist()

    def gather(self, lo: Tuple[float, float, float], hi: Tuple[float, float, float], parts: List[np.ndarray]) -> bool:
        cell = self.cell
        x0 = min(max(math.floor((lo[0] - self.lo_x) / cell) - 1, 0), self.top_x)
        x1 = min(max(math.floor((hi[0] - self.lo_x) / cell), 0), self.top_x)
        y0 = min(max(math.floor((lo[1] - self.lo_y) / cell) - 1, 0), self.top_y)
        y1 = min(max(math.floor((hi[1] - self.lo_y) / cell), 0), self.top_y)
        if (x1 - x0 + 1) * (y1 - y0 + 1) > _MAX_COLUMNS:
            return False
        z0 = min(max(math.floor((lo[2] - self.lo_z) / cell) - 1, 0), self.top_z)
        z1 = min(max(math.floor((hi[2] - self.lo_z) / cell), 0), self.top_z) + 1
        starts, entries, ny, nz = self.starts, self.entries, self.ny, self.nz
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                column = (x * ny + y) * nz
                begin, end = starts[column + z0], starts[column + z1]
                if end > begin:
                    parts.append(entries[begin:end])
        return True


def _cells(points: np.ndarray, lo: np.ndarray, cell: float, top: np.ndarray) -> np.ndarray:
    return np.clip(np.floor((points - lo) / cell), 0, top).astype(np.intp)


class TriangleGrid:
    def __init__(self, tri_min: np.ndarray, tri_max: np.ndarray):
        lo = tri_min.min(axis=0)
        extent = tri_max.max(axis=0) - lo
        whole = max(float(extent.max()), 1e-9)
        self.cell = max(float(np.median((tri_max - tri_min).max(axis=1))), whole / _FINEST_CELLS_PER_AXIS)
        self.levels: List[_Level] = []
        left = np.arange(len(tri_min), dtype=np.intp)
        cell = self.cell
        while left.size:
            top = np.floor(extent / cell).astype(np.intp)
            first = _cells(tri_min[left], lo, cell, top)
            fits = (_cells(tri_max[left], lo, cell, top) - first).max(axis=1) <= 1
            if cell > whole:
                fits[:] = True
            if fits.any():
                self.levels.append(_Level(lo.tolist(), cell, top, first[fits], left[fits]))
            left = left[~fits]
            cell *= _COARSER_BY

    def near(self, lo: np.ndarray, hi: np.ndarray) -> Optional[np.ndarray]:
        low, high = lo.tolist(), hi.tolist()
        parts: List[np.ndarray] = []
        for level in self.levels:
            if not level.gather(low, high, parts):
                return None
        if not parts:
            return _EMPTY
        return np.sort(parts[0] if len(parts) == 1 else np.concatenate(parts))
