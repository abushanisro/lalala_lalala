from __future__ import annotations

import math
from typing import Any, Dict, List

from OCC.Core.BRep import BRep_Tool
from OCC.Core.BRepGProp import brepgprop
from OCC.Core.BRepLib import breplib
from OCC.Core.GeomAbs import GeomAbs_C0
from OCC.Core.GProp import GProp_GProps
from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_FACE
from OCC.Core.TopExp import TopExp_Explorer, topexp
from OCC.Core.TopoDS import topods
from OCC.Core.TopTools import (
    TopTools_IndexedDataMapOfShapeListOfShape,
    TopTools_IndexedMapOfShape,
    TopTools_ListIteratorOfListOfShape,
)

SMOOTH_ANGLE_TOLERANCE_RAD = math.radians(1.0)


ANGLE_BAND_DEG = 30


def sharp_edge_length(shape: Any, detail: bool = False, concavity: bool = False, angle: bool = False) -> Dict[str, Any]:
    breplib.EncodeRegularity(shape, SMOOTH_ANGLE_TOLERANCE_RAD)
    edge_faces = TopTools_IndexedDataMapOfShapeListOfShape()
    topexp.MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edge_faces)

    face_ordinal = None
    if detail:
        face_ordinal = TopTools_IndexedMapOfShape()
        exp = TopExp_Explorer(shape, TopAbs_FACE)
        while exp.More():
            face_ordinal.Add(exp.Current())
            exp.Next()

    sharp_len = 0.0
    total_len = 0.0
    sharp_count = 0
    edges_detail: List[Dict[str, Any]] = []
    for i in range(1, edge_faces.Size() + 1):
        edge = topods.Edge(edge_faces.FindKey(i))
        if BRep_Tool.Degenerated(edge):
            continue
        props = GProp_GProps()
        brepgprop.LinearProperties(edge, props)
        length = props.Mass()
        total_len += length

        faces = []
        it = TopTools_ListIteratorOfListOfShape(edge_faces.FindFromIndex(i))
        while it.More():
            faces.append(it.Value())
            it.Next()
        if len(faces) != 2:
            continue
        f1, f2 = topods.Face(faces[0]), topods.Face(faces[1])
        if f1.IsSame(f2):
            continue
        if BRep_Tool.Continuity(edge, f1, f2) != GeomAbs_C0:
            continue
        sharp_len += length
        sharp_count += 1

        if detail:
            try:
                cog = props.CentreOfMass()
                midpoint = [round(float(cog.X()), 3), round(float(cog.Y()), 3), round(float(cog.Z()), 3)]
            except Exception:
                midpoint = None
            face_ids = [face_ordinal.FindIndex(f1) - 1, face_ordinal.FindIndex(f2) - 1]
            edges_detail.append({
                "length_mm": round(length, 3),
                "face_ids": [fid for fid in face_ids if fid >= 0],
                "midpoint_mm": midpoint,
                **({"concavity": _concavity(edge, f1, f2)} if concavity else {}),
            })
            if angle and concavity and edges_detail[-1]["concavity"] != "internal":
                edges_detail[-1]["angle_deg"] = _material_angle(edge, f1, f2)

    result: Dict[str, Any] = {
        "sharp_edge_length_mm": round(sharp_len, 3),
        "sharp_edge_count": sharp_count,
        "total_edge_length_mm": round(total_len, 3),
    }
    if detail:
        result["edges"] = edges_detail
    return result


def _concavity(edge: Any, f1: Any, f2: Any) -> str:
    try:
        from OCC.Core.ChFi3d import chfi3d
        from OCC.Core.ChFiDS import ChFiDS_Convex, ChFiDS_Concave
        kind = chfi3d.DefineConnectType(edge, f1, f2, 1e-6, False)
    except Exception:
        return "unknown"
    return "external" if kind == ChFiDS_Convex else "internal" if kind == ChFiDS_Concave else "unknown"


def _material_angle(edge: Any, f1: Any, f2: Any) -> Any:
    try:
        from OCC.Core.BRepAdaptor import BRepAdaptor_Curve
        from OCC.Core.GeomAPI import GeomAPI_ProjectPointOnSurf
        from OCC.Core.GeomLProp import GeomLProp_SLProps
        from OCC.Core.TopAbs import TopAbs_REVERSED
        curve = BRepAdaptor_Curve(edge)
        middle = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2.0)
        normals = []
        for face in (f1, f2):
            surface = BRep_Tool.Surface(face)
            u, v = GeomAPI_ProjectPointOnSurf(middle, surface).LowerDistanceParameters()
            props = GeomLProp_SLProps(surface, u, v, 1, 1e-6)
            if not props.IsNormalDefined():
                return None
            n = props.Normal()
            sign = -1.0 if face.Orientation() == TopAbs_REVERSED else 1.0
            normals.append((sign * n.X(), sign * n.Y(), sign * n.Z()))
        dot = sum(a * b for a, b in zip(*normals))
        return round(180.0 - math.degrees(math.acos(max(-1.0, min(1.0, dot)))), 1)
    except Exception:
        return None


def burr_edges(detailed: Dict[str, Any]) -> Dict[str, Any]:
    bands = {str(top): 0.0 for top in range(ANGLE_BAND_DEG, 181, ANGLE_BAND_DEG)}
    bands["unknown"] = 0.0
    outside = inside = 0.0
    for e in detailed.get("edges", []):
        length = float(e.get("length_mm") or 0.0)
        if e.get("concavity") == "internal":
            inside += length
            continue
        outside += length
        a = e.get("angle_deg")
        key = "unknown" if a is None else str(min(180, max(ANGLE_BAND_DEG, int(math.ceil(float(a) / ANGLE_BAND_DEG - 1e-9)) * ANGLE_BAND_DEG)))
        bands[key] += length
    return {"outside_edge_length_mm": round(outside, 3), "inside_corner_length_mm": round(inside, 3),
            "outside_edge_length_by_angle_mm": {k: round(v, 3) for k, v in bands.items()}}


def sharp_edge_faces(detailed: Dict[str, Any]) -> list:
    return sorted({fid for e in detailed.get("edges", []) for fid in e.get("face_ids", [])})
