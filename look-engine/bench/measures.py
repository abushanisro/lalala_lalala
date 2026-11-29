"""What the bench measures that needs nothing but numpy: a mesh's health, and found holes matched to the true ones (score_solids.py)."""
from __future__ import annotations

import math
from typing import Any, Dict, List, Sequence, Tuple

import numpy as np


def health(faces: np.ndarray) -> Dict[str, int]:
    """Edges used by one triangle only (a gap) and by more than two (not one surface); a closed, clean mesh has neither."""
    edges = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    return {"triangles": int(len(faces)), "open_edges": int((counts == 1).sum()), "non_manifold_edges": int((counts > 2).sum())}


def matched_holes(found: Sequence[Dict[str, float]], true: Sequence[Tuple[float, float, float]]) -> List[Dict[str, Any]]:
    """Each true hole with the found hole nearest it (each found hole used once): diameter error in %, centre off by mm."""
    left = list(found)
    out: List[Dict[str, Any]] = []
    for x, y, diameter in true:
        if not left:
            out.append({"true_mm": diameter, "found_mm": None})
            continue
        nearest = min(left, key=lambda h: math.hypot(h["x_mm"] - x, h["y_mm"] - y))
        left.remove(nearest)
        out.append({"true_mm": diameter, "found_mm": round(nearest["diameter_mm"], 2), "error_pct": round(100 * (nearest["diameter_mm"] / diameter - 1), 1),
                    "off_mm": round(math.hypot(nearest["x_mm"] - x, nearest["y_mm"] - y), 2)})
    return out
