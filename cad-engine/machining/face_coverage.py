from __future__ import annotations

from typing import Dict, Iterable, List, Sequence

GENERIC_REGION_TYPES = frozenset({"PlanarFace", "CurvedWall", "CurvedSurface"})

_SURFACE_NAMES = (
    "Plane", "Cylinder", "Cone", "Sphere", "Torus", "BezierSurface",
    "BSplineSurface", "SurfaceOfRevolution", "SurfaceOfExtrusion",
    "OffsetSurface", "OtherSurface",
)


def _surface_name(geomabs_type) -> str:
    try:
        return _SURFACE_NAMES[int(geomabs_type)]
    except (ValueError, IndexError, TypeError):
        return "OtherSurface"


def enumerate_faces(shape) -> List[Dict]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore

    out: List[Dict] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    idx = 0
    while exp.More():
        face = topods.Face(exp.Current())
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        out.append({
            "face_id": idx,
            "surface_type": _surface_name(BRepAdaptor_Surface(face).GetType()),
            "area_mm2": round(props.Mass(), 3),
        })
        idx += 1
        exp.Next()
    return out


def account_face_coverage(
    faces: Sequence[Dict],
    features: Iterable,
) -> Dict:
    valid = {f["face_id"] for f in faces}
    owners: Dict[int, List[str]] = {}
    discrete: set = set()
    for feat in features:
        is_generic = getattr(feat, "type", None) in GENERIC_REGION_TYPES
        for fid in set(feat.face_ids or []):
            if fid in valid:
                owners.setdefault(fid, []).append(feat.id)
                if not is_generic:
                    discrete.add(fid)

    unclaimed = [dict(f) for f in faces if f["face_id"] not in owners]
    multiply_claimed = [
        {"face_id": fid, "feature_ids": sorted(ids)}
        for fid, ids in sorted(owners.items())
        if len(ids) > 1
    ]
    total_area = sum(f["area_mm2"] for f in faces)
    claimed_area = sum(f["area_mm2"] for f in faces if f["face_id"] in owners)
    discrete_area = sum(f["area_mm2"] for f in faces if f["face_id"] in discrete)
    frac = (lambda a: round(a / total_area, 4) if total_area > 0 else None)
    return {
        "face_count": len(faces),
        "claimed_face_count": len(owners),
        "unclaimed_face_count": len(unclaimed),
        "claimed_area_fraction": frac(claimed_area),
        "discrete_face_count": len(discrete),
        "discrete_area_fraction": frac(discrete_area),
        "unclaimed_faces": unclaimed,
        "multiply_claimed_faces": multiply_claimed,
    }
