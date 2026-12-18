from __future__ import annotations

from typing import Any, Dict, List, Set

from shared.edge_length import sharp_edge_length


def classify_surfaces(shape: Any, claimed_face_ids: Set[int]) -> Dict[str, Any]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE, TopAbs_REVERSED  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Plane, GeomAbs_Cylinder, GeomAbs_Cone  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore

    planar: List[Dict[str, Any]] = []
    curved_wall: List[Dict[str, Any]] = []
    curved_surface: List[Dict[str, Any]] = []

    face_idx = 0
    explorer = TopExp_Explorer(shape, TopAbs_FACE)
    while explorer.More():
        if face_idx in claimed_face_ids:
            face_idx += 1
            explorer.Next()
            continue
        try:
            face = topods.Face(explorer.Current())
            adaptor = BRepAdaptor_Surface(face)
            surf_type = adaptor.GetType()
            props = GProp_GProps()
            brepgprop.SurfaceProperties(face, props)
            cog = props.CentreOfMass()
            occ = {
                "recognition_status": "recognized",
                "face_ids": [face_idx],
                "centroid_mm": [round(float(cog.X()), 3), round(float(cog.Y()), 3), round(float(cog.Z()), 3)],
                "area_mm2": round(props.Mass(), 3),
            }
            if surf_type == GeomAbs_Plane:
                occ["recognition_evidence"] = "planar face"
                d = adaptor.Plane().Axis().Direction()
                sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
                occ["tool_axis"] = [round(sign * float(d.X()), 6), round(sign * float(d.Y()), 6), round(sign * float(d.Z()), 6)]
                planar.append(occ)
            elif surf_type in (GeomAbs_Cylinder, GeomAbs_Cone):
                occ["recognition_evidence"] = "ruled (cylindrical/conical) wall-like face"
                curved_wall.append(occ)
            else:
                occ["recognition_evidence"] = "free-form/blend surface"
                curved_surface.append(occ)
        except Exception:
            pass
        face_idx += 1
        explorer.Next()

    edges = sharp_edge_length(shape, detail=True)

    all_claimed = set(claimed_face_ids)
    all_claimed |= {o["face_ids"][0] for o in planar}
    all_claimed |= {o["face_ids"][0] for o in curved_wall}
    all_claimed |= {o["face_ids"][0] for o in curved_surface}

    return {
        "planar_face_count": len(planar),
        "planar_face_candidates": planar,
        "curved_wall_count": len(curved_wall),
        "curved_wall_candidates": curved_wall,
        "curved_surface_count": len(curved_surface),
        "curved_surface_candidates": curved_surface,
        "sharp_edge_count": edges["sharp_edge_count"],
        "sharp_edge_length_mm": edges["sharp_edge_length_mm"],
        "sharp_edges": edges["edges"],
        "all_claimed_face_ids": all_claimed,
    }
