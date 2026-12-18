import hashlib
from typing import Any, Dict

from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
from OCC.Core.BRepGProp import brepgprop  # type: ignore
from OCC.Core.GProp import GProp_GProps  # type: ignore
from OCC.Core.GeomAbs import (  # type: ignore
    GeomAbs_Plane, GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_Sphere, GeomAbs_Torus,
    GeomAbs_BSplineSurface, GeomAbs_BezierSurface, GeomAbs_SurfaceOfRevolution,
    GeomAbs_SurfaceOfExtrusion, GeomAbs_OffsetSurface,
)
from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
from OCC.Core.TopoDS import topods  # type: ignore

_SURFACE_TYPE_NAMES = {
    GeomAbs_Plane: "plane",
    GeomAbs_Cylinder: "cylinder",
    GeomAbs_Cone: "cone",
    GeomAbs_Sphere: "sphere",
    GeomAbs_Torus: "torus",
    GeomAbs_BSplineSurface: "bspline",
    GeomAbs_BezierSurface: "bezier",
    GeomAbs_SurfaceOfRevolution: "revolution",
    GeomAbs_SurfaceOfExtrusion: "extrusion",
    GeomAbs_OffsetSurface: "offset",
}


def compute_stable_face_id(face: Any) -> str:
    try:
        adaptor = BRepAdaptor_Surface(face)
        surface_type = _SURFACE_TYPE_NAMES.get(adaptor.GetType(), f"other_{int(adaptor.GetType())}")
    except Exception:
        surface_type = "unknown"

    props = GProp_GProps()
    brepgprop.SurfaceProperties(face, props)
    area = props.Mass()
    cg = props.CentreOfMass()

    fingerprint = f"{surface_type}|{area:.3f}|{cg.X():.3f}|{cg.Y():.3f}|{cg.Z():.3f}"
    return hashlib.sha256(fingerprint.encode()).hexdigest()[:16]


def build_stable_face_id_map(shape: Any) -> Dict[int, str]:
    ids: Dict[int, str] = {}
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    idx = 0
    while exp.More():
        try:
            face = topods.Face(exp.Current())
            ids[idx] = compute_stable_face_id(face)
        except Exception:
            pass
        idx += 1
        exp.Next()
    return ids
