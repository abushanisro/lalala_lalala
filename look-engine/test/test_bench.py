"""The bench's own measures (bench/measures.py): the rest of the bench needs the CAD engine's image or a running worker."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bench"))
from measures import health, matched_holes  # noqa: E402

# A closed tetrahedron: every edge is shared by exactly two triangles.
TETRA = np.array([[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]])


def test_a_closed_mesh_has_no_open_or_non_manifold_edges():
    assert health(TETRA) == {"triangles": 4, "open_edges": 0, "non_manifold_edges": 0}


def test_a_gap_and_a_fin_are_counted():
    assert health(TETRA[:3])["open_edges"] == 3                                  # one face missing: its three edges are open
    fin = np.vstack([TETRA, [[0, 1, 4]]])                                         # a third triangle on edge 0-1
    assert health(fin)["non_manifold_edges"] == 1


def test_each_true_hole_takes_the_nearest_found_hole_once():
    found = [{"x_mm": 46.5, "y_mm": 26.4, "diameter_mm": 7.8}, {"x_mm": 0.0, "y_mm": 0.1, "diameter_mm": 16.8}]
    matched = matched_holes(found, [(0.0, 0.0, 18.0), (46.0, 26.0, 8.0), (-46.0, 26.0, 8.0)])
    assert matched[0] == {"true_mm": 18.0, "found_mm": 16.8, "error_pct": -6.7, "off_mm": 0.1}
    assert matched[1]["found_mm"] == 7.8 and matched[1]["error_pct"] == -2.5
    assert matched[2] == {"true_mm": 8.0, "found_mm": None}                       # nothing left to match: missed, not reused
