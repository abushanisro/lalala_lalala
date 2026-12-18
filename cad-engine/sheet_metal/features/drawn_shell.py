from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

Vec = Tuple[float, float, float]

_ANG_TOL = 1e-3
_POS_TOL = 0.05


def _unit(v: Vec) -> Vec:
    m = math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2) or 1.0
    return (v[0] / m, v[1] / m, v[2] / m)


def _dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _sub(a: Vec, b: Vec) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _same_axis(d1: Vec, p1: Vec, d2: Vec, p2: Vec) -> bool:
    if abs(abs(_dot(d1, d2)) - 1.0) > _ANG_TOL:
        return False
    off = _sub(p2, p1)
    perp = _cross(off, d1)
    return math.sqrt(_dot(perp, perp)) < _POS_TOL


def _thickness_match(a: float, b: float, t: float) -> bool:
    return abs(abs(a - b) - t) <= max(0.1 * t, 0.02)


def _face_records(shape: Any) -> List[Dict[str, Any]]:
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Plane, GeomAbs_Cylinder, GeomAbs_Cone, GeomAbs_Sphere, GeomAbs_Torus  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore

    def vec(d) -> Vec:
        return (float(d.X()), float(d.Y()), float(d.Z()))

    records: List[Dict[str, Any]] = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    idx = 0
    while exp.More():
        face = topods.Face(exp.Current())
        s = BRepAdaptor_Surface(face)
        props = GProp_GProps()
        brepgprop.SurfaceProperties(face, props)
        rec: Dict[str, Any] = {"index": idx, "face": face, "adaptor": s, "area": props.Mass(), "kind": "other"}
        t = s.GetType()
        if t == GeomAbs_Plane:
            ax = s.Plane().Axis()
            rec.update(kind="plane", dir=_unit(vec(ax.Direction())), point=vec(ax.Location()))
        elif t == GeomAbs_Cylinder:
            c = s.Cylinder()
            rec.update(kind="cylinder", dir=_unit(vec(c.Axis().Direction())), point=vec(c.Axis().Location()), radius=c.Radius())
        elif t == GeomAbs_Cone:
            c = s.Cone()
            rec.update(kind="cone", dir=_unit(vec(c.Axis().Direction())), point=vec(c.Axis().Location()), radius=c.RefRadius())
        elif t == GeomAbs_Torus:
            c = s.Torus()
            rec.update(kind="torus", dir=_unit(vec(c.Axis().Direction())), point=vec(c.Axis().Location()),
                       major=c.MajorRadius(), minor=c.MinorRadius())
        elif t == GeomAbs_Sphere:
            c = s.Sphere()
            rec.update(kind="sphere", point=vec(c.Location()), radius=c.Radius())
        records.append(rec)
        idx += 1
        exp.Next()
    return records


def _twins(a: Dict[str, Any], b: Dict[str, Any], t: float) -> bool:
    if a["kind"] != b["kind"]:
        return False
    k = a["kind"]
    if k == "plane":
        if abs(abs(_dot(a["dir"], b["dir"])) - 1.0) > _ANG_TOL:
            return False
        return abs(abs(_dot(_sub(b["point"], a["point"]), a["dir"])) - t) <= max(0.1 * t, 0.02)
    if k in ("cylinder", "cone"):
        return _same_axis(a["dir"], a["point"], b["dir"], b["point"]) and _thickness_match(a["radius"], b["radius"], t)
    if k == "torus":
        return (_same_axis(a["dir"], a["point"], b["dir"], b["point"])
                and abs(a["major"] - b["major"]) <= _POS_TOL
                and _thickness_match(a["minor"], b["minor"], t))
    if k == "sphere":
        d = _sub(a["point"], b["point"])
        return math.sqrt(_dot(d, d)) <= _POS_TOL and _thickness_match(a["radius"], b["radius"], t)
    return False


def _sample_points(rec: Dict[str, Any], n: int = 6) -> List[Vec]:
    s = rec["adaptor"]
    u0, u1, v0, v1 = s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()
    pts: List[Vec] = []
    for i in range(n + 1):
        for j in range(n + 1):
            p = s.Value(u0 + (u1 - u0) * i / n, v0 + (v1 - v0) * j / n)
            pts.append((p.X(), p.Y(), p.Z()))
    return pts


def _min_width_2d(points: List[Tuple[float, float]]) -> float:
    pts = sorted(set((round(x, 4), round(y, 4)) for x, y in points))
    if len(pts) < 3:
        return 0.0

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: List[Tuple[float, float]] = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: List[Tuple[float, float]] = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = lower[:-1] + upper[:-1]
    best = math.inf
    for i in range(len(hull)):
        a, b = hull[i], hull[(i + 1) % len(hull)]
        ex, ey = b[0] - a[0], b[1] - a[1]
        el = math.hypot(ex, ey)
        if el == 0:
            continue
        width = max(abs((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / el for p in hull)
        best = min(best, width)
    return 0.0 if best is math.inf else best


_CURVED = ("cylinder", "cone", "torus", "sphere")
_DEPTH_SAMPLES = 2
SILHOUETTE_DEFLECTION_MM = 0.1


def _twin_partners(records: List[Dict[str, Any]], t: float) -> Dict[int, List[int]]:
    import numpy as np  # type: ignore

    partners: Dict[int, List[int]] = {}
    gap_tol = max(0.1 * t, 0.02)

    def link(a: int, b: int) -> None:
        partners.setdefault(a, []).append(b)
        partners.setdefault(b, []).append(a)

    by_kind: Dict[str, List[Dict[str, Any]]] = {}
    for r in records:
        by_kind.setdefault(r["kind"], []).append(r)
    for kind, recs in by_kind.items():
        if kind not in ("plane", "cylinder", "cone", "torus", "sphere") or len(recs) < 2:
            continue
        idx = [r["index"] for r in recs]
        pts = np.array([r["point"] for r in recs], dtype=float)
        dirs = np.array([r["dir"] for r in recs], dtype=float) if kind != "sphere" else None
        for i in range(len(recs) - 1):
            rest = slice(i + 1, None)
            if kind == "sphere":
                ok = np.linalg.norm(pts[rest] - pts[i], axis=1) <= _POS_TOL
                ok &= np.abs(np.abs(recs[i]["radius"] - np.array([r["radius"] for r in recs[i + 1:]])) - t) <= gap_tol
            else:
                parallel = np.abs(np.abs(dirs[rest] @ dirs[i]) - 1.0) <= _ANG_TOL
                off = pts[rest] - pts[i]
                if kind == "plane":
                    ok = parallel & (np.abs(np.abs(off @ dirs[i]) - t) <= gap_tol)
                else:
                    on_axis = np.linalg.norm(np.cross(off, dirs[i]), axis=1) < _POS_TOL
                    ok = parallel & on_axis
                    if kind == "torus":
                        ok &= np.abs(np.array([r["major"] for r in recs[i + 1:]]) - recs[i]["major"]) <= _POS_TOL
                        ok &= np.abs(np.abs(np.array([r["minor"] for r in recs[i + 1:]]) - recs[i]["minor"]) - t) <= gap_tol
                    else:
                        ok &= np.abs(np.abs(np.array([r["radius"] for r in recs[i + 1:]]) - recs[i]["radius"]) - t) <= gap_tol
            for j in np.nonzero(ok)[0]:
                link(idx[i], idx[i + 1 + int(j)])
    return partners


def analyse_sheet_faces(shape: Any, thickness: float) -> Dict[str, Any]:
    from sheet_metal.bend_relationships import _build_edge_face_adjacency

    records = _face_records(shape)
    partners = _twin_partners(records, thickness) if thickness > 0 else {}
    _faces, adjacency = _build_edge_face_adjacency(shape)
    return {
        "thickness": thickness,
        "records": records,
        "by_index": {r["index"]: r for r in records},
        "partners": partners,
        "twinned": set(partners),
        "adjacency": adjacency,
    }


def _basis(axis: Vec) -> Tuple[Vec, Vec]:
    ref = (1.0, 0.0, 0.0) if abs(axis[0]) < 0.9 else (0.0, 1.0, 0.0)
    u = _unit(_cross(axis, ref))
    return u, _cross(axis, u)


def region_measures(shape: Any, sheet_faces: Dict[str, Any], region: Sequence[int], axis: Vec) -> Dict[str, Any]:
    from shared.casting_geometry import projected_outline

    by_index = sheet_faces["by_index"]
    axis = _unit(axis)
    u, v = _basis(axis)
    region_pts = [p for i in region for p in _sample_points(by_index[i], 64)]
    width = _min_width_2d([(_dot(p, u), _dot(p, v)) for p in region_pts])
    centroid = tuple(sum(c) / len(region_pts) for c in zip(*region_pts))
    footprint = None
    geometry = projected_outline(shape, axis, SILHOUETTE_DEFLECTION_MM, face_ids=region)["geometry"]
    if geometry is not None and not geometry.is_empty:
        from shapely.geometry import Polygon  # type: ignore
        parts = list(geometry.geoms) if hasattr(geometry, "geoms") else [geometry]
        footprint = sum(Polygon(p.exterior).area for p in parts if hasattr(p, "exterior"))
    return {
        "opening_width_mm": width,
        "form_projected_area_mm2": footprint,
        "form_developed_area_mm2": sum(by_index[i]["area"] for i in region) / 2.0,
        "centroid": centroid,
    }


def detect_drawn_shell(shape: Any, thickness: float, base_normal: Optional[Vec],
                       faces: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    if thickness <= 0 or base_normal is None:
        return None
    sheet = faces if faces is not None else analyse_sheet_faces(shape, thickness)
    records, by_index, twinned, adj = sheet["records"], sheet["by_index"], sheet["twinned"], sheet["adjacency"]

    seeds = [i for i in twinned if by_index[i]["kind"] in ("torus", "sphere")]
    if not seeds:
        return None

    region: set = set()
    stack = list(seeds)
    while stack:
        i = stack.pop()
        if i in region or i not in twinned or by_index[i]["kind"] not in _CURVED:
            continue
        region.add(i)
        stack.extend(adj.get(i, ()))

    axis = _unit(base_normal)
    all_pts = [p for r in records for p in _sample_points(r, _DEPTH_SAMPLES)]
    along = [_dot(p, axis) for p in all_pts]
    depth = max(along) - min(along)
    measures = region_measures(shape, sheet, sorted(region), axis)
    width = measures["opening_width_mm"]
    developed = sum(by_index[i]["area"] for i in twinned) / 2.0

    return {
        "recognition_status": "recognized",
        "face_ids": sorted(region),
        "twin_pairs": sum(len(p) for p in sheet["partners"].values()) // 2,
        "draw_axis": [round(c, 4) for c in axis],
        "depth_mm": round(depth, 2),
        "opening_width_mm": round(width, 2),
        "depth_to_width": round(depth / width, 3) if width > 0 else None,
        "developed_area_mm2": round(developed, 1),
        "form_projected_area_mm2": round(measures["form_projected_area_mm2"], 1) if measures["form_projected_area_mm2"] is not None else None,
        "form_developed_area_mm2": round(measures["form_developed_area_mm2"], 1),
        "centroid_mm": [round(c, 2) for c in measures["centroid"]],
        "curved_faces": [
            {"kind": by_index[i]["kind"], "dir": list(by_index[i].get("dir", ())), "point": list(by_index[i]["point"]),
             "radius": by_index[i].get("radius")}
            for i in sorted(region) if by_index[i]["kind"] in ("cylinder", "cone")
        ],
    }


def is_drawn_cylinder(shell: Optional[Dict[str, Any]], direction: Sequence[float], axis_point: Sequence[float],
                      radius: float, thickness: float) -> bool:
    if not shell:
        return False
    d = _unit(tuple(direction))  # type: ignore[arg-type]
    p = tuple(axis_point)
    for c in shell["curved_faces"]:
        if c["kind"] != "cylinder" or c["radius"] is None:
            continue
        if _same_axis(tuple(c["dir"]), tuple(c["point"]), d, p) and abs(c["radius"] - radius) <= thickness + _POS_TOL:  # type: ignore[arg-type]
            return True
    return False
