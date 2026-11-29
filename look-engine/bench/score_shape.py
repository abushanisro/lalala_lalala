"""
Step 4 of the bench (README.md): how close each generated mesh's shape is to the true part's, whatever its size, with Meshy's own
geometry benchmark (meshalign/, MIT). It aligns the two (24 turns, then ICP), scales both to one size and scores proportion, the
spread of material and the surface detail from 0 to 1. It sees a dome or a hollow part that the rebuild refuses, and it cannot see a
wrong size: score_solids.py measures that.

    python score_shape.py <pictures folder> <meshes folder>

Needs numpy, scipy and trimesh (requirements-bench.txt). Prints one JSON line a part.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import trimesh  # noqa: E402

from meshalign import score  # noqa: E402


def true_mesh(triangles: np.ndarray) -> Any:
    """The reference part's triangles (render_references.py keeps them beside its picture) as one welded mesh."""
    corners = np.asarray(triangles, dtype=np.float64).reshape(-1, 3)
    return trimesh.Trimesh(vertices=corners, faces=np.arange(len(corners)).reshape(-1, 3), process=True)


def scored(truth: Path, mesh: Path) -> Dict[str, Any]:
    measured = score(trimesh.load(mesh, force="mesh"), true_mesh(np.load(truth)))
    return {"part": mesh.stem, **{key: round(float(measured[key]), 3) for key in ("overall", "proportion", "spatial", "semantic")}}


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    pictures, meshes = Path(sys.argv[1]), Path(sys.argv[2])
    for mesh in sorted(meshes.glob("*.glb")):
        truth = pictures / f"{mesh.stem}.npy"
        print(json.dumps(scored(truth, mesh) if truth.exists() else {"part": mesh.stem, "missing": str(truth)}), flush=True)


if __name__ == "__main__":
    main()
