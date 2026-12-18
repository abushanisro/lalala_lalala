from __future__ import annotations

from typing import Any, Dict, Iterable, List, Sequence

from .draft import WALL_COS_THRESHOLD
from .mesh import FaceMesh
from .vec import Vec, dot, unit

FACE_TYPES = ("PlanarFace", "CurvedWall", "CurvedSurface")


def classify_faces(meshes: Sequence[FaceMesh], pull: Vec, skip_face_ids: Iterable[int] = ()) -> Dict[str, Dict[str, Any]]:
    pull = unit(pull)
    skip = set(skip_face_ids)
    out: Dict[str, Dict[str, Any]] = {t: {"faces": 0, "area_mm2": 0.0, "face_ids": []} for t in FACE_TYPES}
    unclassified: List[int] = []
    for f in meshes:
        if f.index in skip:
            continue
        if not f.triangles:
            unclassified.append(f.index)
            continue
        if f.surface == "plane":
            kind = "PlanarFace"
        else:
            area = sum(t.area for t in f.triangles)
            along = sum(abs(dot(t.normal, pull)) * t.area for t in f.triangles) / area if area > 0 else 1.0
            kind = "CurvedWall" if along <= WALL_COS_THRESHOLD else "CurvedSurface"
        entry = out[kind]
        entry["faces"] += 1
        entry["area_mm2"] += f.area
        entry["face_ids"].append(f.index)
    for entry in out.values():
        entry["area_mm2"] = round(entry["area_mm2"], 2)
    out["unclassified"] = {"faces": len(unclassified), "area_mm2": 0.0, "face_ids": unclassified}
    return out
