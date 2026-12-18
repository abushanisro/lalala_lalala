import math
from typing import Any, Dict, List, Optional, Tuple

from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
from OCC.Core.BRepGProp import brepgprop  # type: ignore
from OCC.Core.GeomAbs import GeomAbs_Plane  # type: ignore
from OCC.Core.GProp import GProp_GProps  # type: ignore
from shared.face_adjacency import build_edge_face_adjacency


def _face_area_mm2(face: Any) -> float:
    props = GProp_GProps()
    brepgprop.SurfaceProperties(face, props)
    return props.Mass()


def _build_edge_face_adjacency(shape: Any) -> Tuple[List[Any], Dict[int, set]]:
    return build_edge_face_adjacency(shape)


def compute_bend_flange_relationships(
    shape: Any,
    bends: List[Dict[str, Any]],
    sheet_width_mm: float,
) -> List[Dict[str, Any]]:
    faces, adjacency = _build_edge_face_adjacency(shape)

    face_type_normal: Dict[int, Optional[Tuple[float, float, float]]] = {}
    face_area: Dict[int, float] = {}
    for i, f in enumerate(faces):
        area = _face_area_mm2(f)
        face_area[i] = area
        try:
            ad = BRepAdaptor_Surface(f)
            if ad.GetType() == GeomAbs_Plane:
                n = ad.Plane().Axis().Direction()
                face_type_normal[i] = (n.X(), n.Y(), n.Z())
            else:
                face_type_normal[i] = None
        except Exception:
            face_type_normal[i] = None

    min_wall_area = max(1.0, sheet_width_mm * sheet_width_mm * 0.05)

    def wall_neighbors(bend_face_ids: List[int]) -> List[int]:
        neighbor_ids: set = set()
        for fi in bend_face_ids:
            neighbor_ids |= adjacency.get(fi, set())
        return [
            n for n in neighbor_ids
            if n not in bend_face_ids
            and face_type_normal.get(n) is not None
            and face_area.get(n, 0.0) >= min_wall_area
        ]

    bend_walls = [wall_neighbors(b["face_ids"]) for b in bends]

    relationships: List[Dict[str, Any]] = []
    for i in range(len(bends)):
        for j in range(i + 1, len(bends)):
            shared = set(bend_walls[i]) & set(bend_walls[j])
            if not shared:
                continue
            flange_id = max(shared, key=lambda fi: face_area.get(fi, 0.0))
            far_i = [n for n in bend_walls[i] if n != flange_id]
            far_j = [n for n in bend_walls[j] if n != flange_id]
            if not far_i or not far_j:
                relationships.append({
                    "bend_a_face_ids": bends[i]["face_ids"],
                    "bend_b_face_ids": bends[j]["face_ids"],
                    "shared_flange_face_id": flange_id,
                    "flange_width_mm": round(face_area[flange_id] / sheet_width_mm, 2) if sheet_width_mm > 0 else None,
                    "fold_relative_orientation": None,
                    "recognition_status": "ambiguous",
                })
                continue
            na = face_type_normal[far_i[0]]
            nb = face_type_normal[far_j[0]]
            dot = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]
            relationships.append({
                "bend_a_face_ids": bends[i]["face_ids"],
                "bend_b_face_ids": bends[j]["face_ids"],
                "shared_flange_face_id": flange_id,
                "flange_width_mm": round(face_area[flange_id] / sheet_width_mm, 2) if sheet_width_mm > 0 else None,
                "fold_relative_orientation": round(dot, 4),
                "recognition_status": "recognized",
            })
    return relationships
