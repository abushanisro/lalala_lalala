"""
Step 3 of the bench (README.md): what the app makes of each generated mesh, on the scale the recipe route is pinned on.

For each reference part: the mesh's health (open and non-manifold edges); the solid the CAD engine rebuilds from it at the part's true
stated size (shared/mesh_solid.py, as POST /build/mesh-solid does), or why it refused; that solid's score against the true part
(shared/part_compare.py, the score cad-engine/test/test_part_benchmark.py pins for the recipe and the plain block); the features the
app's analysis finds in it against those it finds in the true part; and each round hole against the true one nearest it.

Runs in the CAD engine's image, with cad-engine mounted at /app: `python score_solids.py <meshes folder> [part ...]`. Prints one JSON
line a part.
"""
from __future__ import annotations

import ast
import hashlib
import json
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

sys.path.insert(0, "/app")
sys.path.insert(0, "/app/test")
from benchmark_parts import REFERENCES  # noqa: E402
from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer  # noqa: E402
from shared.memory_optimizer import AdvancedCADMemoryOptimizer  # noqa: E402
from shared.mesh_solid import NotAStack, read_glb, solid_from_mesh  # noqa: E402
from shared.part_analysis import ComponentFeatureCache, analyze_part  # noqa: E402
from shared.part_compare import compare, extents  # noqa: E402
from shared.services import StepReader  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from measures import health, matched_holes  # noqa: E402



def pinned_scores(test_file: Path = Path("/app/test/test_part_benchmark.py")) -> Dict[str, Dict[str, Any]]:
    """The recipe's and the plain block's scores as the CAD engine's own test pins them, read from its source (it needs pytest to import)."""
    for node in ast.parse(test_file.read_text()).body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "PINNED" for t in node.targets):
            return ast.literal_eval(node.value)
    raise ValueError(f"no PINNED scores in {test_file}")


PINNED = pinned_scores() if Path("/app/test/test_part_benchmark.py").exists() else {}

# The round holes each reference is drawn with (benchmark_parts.py): centre x, centre y and diameter, in mm.
TRUE_HOLES: Dict[str, List[Tuple[float, float, float]]] = {
    "flange_boss": [(0.0, 0.0, 18.0)] + [(x, y, 8.0) for x in (-46.0, 46.0) for y in (-26.0, 26.0)],
}


def features(shape: Any) -> Dict[str, int]:
    """The machining features the app's own analysis finds, by kind, as it finds them in an uploaded STEP file."""
    with tempfile.TemporaryDirectory() as folder:
        step = str(Path(folder) / "part.step")
        writer = STEPControl_Writer()
        writer.Transfer(shape, STEPControl_AsIs)
        writer.Write(step)
        result = analyze_part(
            shape=StepReader().read(step), step_path=step, filename="part.step", file_hash=hashlib.sha256(Path(step).read_bytes()).hexdigest(),
            memory_optimizer=AdvancedCADMemoryOptimizer(cache_dir=str(Path(folder) / "cache")), component_cache=ComponentFeatureCache(Path(folder) / "cf"),
            face_graph_max_faces=5000, force_reanalysis=True,
        )
    kinds: Dict[str, int] = {}
    for feature in (result.get("machining_features") or {}).get("features", []):
        kinds[str(feature.get("type"))] = kinds.get(str(feature.get("type")), 0) + 1
    return dict(sorted(kinds.items()))


def scored(name: str, mesh: Path) -> Dict[str, Any]:
    reference = REFERENCES[name]()
    stated = reference["shape"]
    size = [float(stated["lengthMm"]), float(stated["widthMm"]), float(stated["heightMm"])]
    vertices, faces = read_glb(mesh.read_bytes())
    row: Dict[str, Any] = {"part": name, "recipe": PINNED.get(name, {}).get("recipe"), "plain": PINNED.get(name, {}).get("plain"), "mesh": health(np.asarray(faces)),
                           "true_features": features(reference["part"])}
    try:
        made = solid_from_mesh(vertices, faces, size)
    except NotAStack as why:
        row["refused"] = str(why)
        return row
    measured = compare(made["solid"], reference["part"])
    row.update({
        "score": round(measured["score"], 1),
        "errors_pct": {key: round(100 * value, 1) for key, value in measured["errors"].items() if isinstance(value, float)},
        "size_mm": [round(side, 1) for side in extents(made["solid"])], "stated_mm": size,
        "features": features(made["solid"]),
    })
    if name in TRUE_HOLES:
        row["holes"] = matched_holes(made.get("holes", []), TRUE_HOLES[name])
    return row


def main(argv: Optional[Sequence[str]] = None) -> None:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args:
        raise SystemExit(__doc__)
    folder, names = Path(args[0]), args[1:] or sorted(REFERENCES)
    for name in names:
        mesh = folder / f"{name}.glb"
        print(json.dumps(scored(name, mesh) if mesh.exists() else {"part": name, "missing": str(mesh)}), flush=True)


if __name__ == "__main__":
    main()
