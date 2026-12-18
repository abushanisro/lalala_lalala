from __future__ import annotations

import logging
import math
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from shared import analysis_progress

logger = logging.getLogger(__name__)

_MAX_SAMPLES_PER_FACE = 12
_RAY_START_OFFSET_MM = 1e-3


def _ensure_mesh(shape: Any, linear_deflection: float) -> None:
    from OCC.Core.BRepMesh import BRepMesh_IncrementalMesh  # type: ignore
    mesh = BRepMesh_IncrementalMesh(shape, linear_deflection, False, 0.5, True)
    mesh.Perform()


def _face_triangles(face: Any) -> List[Tuple[Tuple[float, float, float], ...]]:
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore

    loc = TopLoc_Location()
    tri = BRep_Tool.Triangulation(face, loc)
    if tri is None:
        return []
    trsf = loc.Transformation()
    reversed_face = face.Orientation() == TopAbs_REVERSED
    out = []
    for i in range(1, tri.NbTriangles() + 1):
        a, b, c = tri.Triangle(i).Get()
        pts = []
        for idx in (a, b, c):
            p = tri.Node(idx).Transformed(trsf)
            pts.append((p.X(), p.Y(), p.Z()))
        if reversed_face:
            pts[1], pts[2] = pts[2], pts[1]
        out.append(tuple(pts))
    return out


def _faces(shape: Any) -> List[Any]:
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    faces = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        faces.append(topods.Face(exp.Current()))
        exp.Next()
    return faces


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _norm(a):
    return math.sqrt(_dot(a, a))


def _plane_basis(axis: Sequence[float]) -> Tuple[Tuple[float, float, float], Tuple[float, float, float]]:
    n = tuple(float(x) for x in axis)
    length = _norm(n)
    if length == 0:
        raise ValueError("pull axis has zero length")
    n = (n[0] / length, n[1] / length, n[2] / length)
    helper = (1.0, 0.0, 0.0) if abs(n[0]) < 0.9 else (0.0, 1.0, 0.0)
    u = _cross(n, helper)
    u = tuple(x / _norm(u) for x in u)
    v = _cross(n, u)
    return u, v  # type: ignore[return-value]


def _tri_normal(t: Sequence[Sequence[float]]) -> Tuple[float, float, float]:
    a, b, c = t[0], t[1], t[2]
    e1 = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    e2 = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
    return (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])


@analysis_progress.named("Projecting the outline")
def parting_plane_silhouette(shape: Any, pull_axis: Sequence[float], linear_deflection: float = 0.1, with_faces: bool = False) -> Dict[str, Any]:
    from shapely.geometry import Polygon  # type: ignore
    from shapely.ops import unary_union  # type: ignore

    _ensure_mesh(shape, linear_deflection)
    u, v = _plane_basis(pull_axis)
    n = tuple(float(x) for x in pull_axis)
    n_len = _norm(n)
    n = (n[0] / n_len, n[1] / n_len, n[2] / n_len)
    polys = []
    depth_lo, depth_hi = math.inf, -math.inf
    face_points: List[Tuple[int, List[Tuple[float, float]]]] = []
    seen_from_pull: set = set()
    for index, face in enumerate(_faces(shape)):
        pts_of_face: List[Tuple[float, float]] = []
        for t in _face_triangles(face):
            for p in t:
                d = _dot(p, n)
                depth_lo, depth_hi = min(depth_lo, d), max(depth_hi, d)
            pts2 = [(_dot(p, u), _dot(p, v)) for p in t]
            poly = Polygon(pts2)
            if poly.area > 1e-9:
                polys.append(poly)
                if with_faces and _dot(_tri_normal(t), n) > 0:
                    seen_from_pull.add(index)
            pts_of_face.extend(pts2)
        if with_faces:
            face_points.append((index, pts_of_face))
    if not polys:
        return {"area_mm2": 0.0, "footprint_mm": [0.0, 0.0], "pull_extent_mm": 0.0, "parting_perimeter_mm": 0.0}
    union = unary_union(polys)
    minx, miny, maxx, maxy = union.bounds
    parts = list(union.geoms) if hasattr(union, "geoms") else [union]
    perimeter = sum(p.exterior.length for p in parts if hasattr(p, "exterior"))
    out = {
        "area_mm2": float(union.area),
        "footprint_mm": [float(maxx - minx), float(maxy - miny)],
        "pull_extent_mm": float(depth_hi - depth_lo),
        "parting_perimeter_mm": float(perimeter),
    }
    if with_faces:
        from shapely.geometry import Point  # type: ignore
        outline = unary_union([p.exterior for p in parts if hasattr(p, "exterior")])
        tol = max(linear_deflection * 2.0, 1e-3)
        out["silhouette_face_ids"] = sorted(seen_from_pull)
        out["parting_face_ids"] = [i for i, pts in face_points if any(outline.distance(Point(q)) <= tol for q in pts)]
    return out


def _planar_face_outline(face: Any, u: Sequence[float], v: Sequence[float], linear_deflection: float):
    from OCC.Core.BRepAdaptor import BRepAdaptor_Curve  # type: ignore
    from OCC.Core.BRepTools import BRepTools_WireExplorer, breptools  # type: ignore
    from OCC.Core.GCPnts import GCPnts_QuasiUniformDeflection  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED, TopAbs_WIRE  # type: ignore
    from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
    from OCC.Core.TopoDS import topods  # type: ignore
    from shapely.geometry import Polygon  # type: ignore

    def ring(wire) -> List[Tuple[float, float, float]]:
        pts: List[Tuple[float, float, float]] = []
        exp = BRepTools_WireExplorer(wire, face)
        while exp.More():
            curve = BRepAdaptor_Curve(exp.Current())
            sampler = GCPnts_QuasiUniformDeflection(curve, linear_deflection)
            if sampler.IsDone() and sampler.NbPoints() >= 2:
                seg = [sampler.Value(i) for i in range(1, sampler.NbPoints() + 1)]
            else:
                seg = [curve.Value(curve.FirstParameter()), curve.Value(curve.LastParameter())]
            seg_pts = [(p.X(), p.Y(), p.Z()) for p in seg]
            if exp.Orientation() == TopAbs_REVERSED:
                seg_pts.reverse()
            pts.extend(seg_pts if not pts else seg_pts[1:])
            exp.Next()
        return pts

    outer = breptools.OuterWire(face)
    shell: List[Tuple[float, float, float]] = []
    holes: List[List[Tuple[float, float, float]]] = []
    exp = TopExp_Explorer(face, TopAbs_WIRE)
    while exp.More():
        w = topods.Wire(exp.Current())
        pts = ring(w)
        if len(pts) < 3:
            return None
        if w.IsSame(outer):
            shell = pts
        else:
            holes.append(pts)
        exp.Next()
    if not shell:
        return None
    to2d = lambda pts: [(_dot(p, u), _dot(p, v)) for p in pts]  # noqa: E731
    poly = Polygon(to2d(shell), [to2d(h) for h in holes])
    if not poly.is_valid:
        poly = poly.buffer(0)
    return poly, shell + [p for h in holes for p in h]


def projected_outline(shape: Any, pull_axis: Sequence[float], linear_deflection: float = 0.1,
                      face_ids: Optional[Iterable[int]] = None, front_only: bool = False,
                      edge_deflection: Optional[float] = None) -> Dict[str, Any]:
    import numpy as np  # type: ignore
    import shapely  # type: ignore
    from OCC.Core.BRep import BRep_Tool  # type: ignore
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore
    from OCC.Core.TopLoc import TopLoc_Location  # type: ignore

    u, v = _plane_basis(pull_axis)
    n = tuple(float(x) for x in pull_axis)
    n_len = _norm(n)
    n = (n[0] / n_len, n[1] / n_len, n[2] / n_len)
    wanted = None if face_ids is None else set(face_ids)
    pieces: List[Any] = []
    meshed: List[Any] = []
    lo, hi = math.inf, -math.inf
    for index, face in enumerate(_faces(shape)):
        if wanted is not None and index not in wanted:
            continue
        adaptor = BRepAdaptor_Surface(face)
        kind = adaptor.GetType()
        if kind == GeomAbs_Plane:
            d = adaptor.Plane().Axis().Direction()
            facing = _dot((d.X(), d.Y(), d.Z()), n) * (-1.0 if face.Orientation() == TopAbs_REVERSED else 1.0)
            outline = _planar_face_outline(face, u, v, edge_deflection or linear_deflection)
            if outline is not None:
                poly, pts = outline
                along = [_dot(p, n) for p in pts]
                lo, hi = min(lo, min(along)), max(hi, max(along))
                if abs(facing) > 1e-9 and not (front_only and facing < 0) and not poly.is_empty:
                    pieces.append(poly)
                continue
        elif kind == GeomAbs_Cylinder:
            axis = adaptor.Cylinder().Axis()
            d = axis.Direction()
            if abs(abs(_dot((d.X(), d.Y(), d.Z()), n)) - 1.0) <= 1e-9:
                loc = axis.Location()
                base = _dot((loc.X(), loc.Y(), loc.Z()), n)
                step = _dot((d.X(), d.Y(), d.Z()), n)
                ends = (base + adaptor.FirstVParameter() * step, base + adaptor.LastVParameter() * step)
                lo, hi = min(lo, *ends), max(hi, *ends)
                continue
        meshed.append(face)
    tris: List[Any] = []
    if meshed:
        if any(BRep_Tool.Triangulation(f, TopLoc_Location()) is None for f in meshed):
            _ensure_mesh(shape, linear_deflection)
        for face in meshed:
            face_tris = _face_triangles(face)
            for t in face_tris:
                for p in t:
                    a = _dot(p, n)
                    lo, hi = min(lo, a), max(hi, a)
            tris.extend(t for t in face_tris if not front_only or _dot(_tri_normal(t), n) > 0)
    if lo > hi:
        return {"geometry": None, "u": u, "v": v, "pull_lo": 0.0, "pull_hi": 0.0}
    if tris:
        pts = np.asarray(tris, dtype=float)
        coords = np.stack([pts @ np.asarray(u), pts @ np.asarray(v)], axis=-1)
        polys = shapely.polygons(np.concatenate([coords, coords[:, :1, :]], axis=1))
        pieces.extend(polys[shapely.area(polys) > 1e-9])
    geometry = shapely.union_all(np.asarray(pieces, dtype=object)) if pieces else None
    return {"geometry": geometry, "u": u, "v": v, "pull_lo": float(lo), "pull_hi": float(hi)}


def projected_area_mm2(shape: Any, pull_axis: Sequence[float], linear_deflection: float = 0.1) -> float:
    return parting_plane_silhouette(shape, pull_axis, linear_deflection)["area_mm2"]


@analysis_progress.named("Measuring the casting walls")
def wall_thickness_profile(shape: Any, linear_deflection: float = 0.1) -> Dict[str, Any]:
    from OCC.Core.IntCurvesFace import IntCurvesFace_ShapeIntersector  # type: ignore
    from OCC.Core.gp import gp_Pnt, gp_Dir, gp_Lin  # type: ignore

    _ensure_mesh(shape, linear_deflection)
    intersector = IntCurvesFace_ShapeIntersector()
    intersector.Load(shape, 1e-6)

    samples: List[Tuple[float, float]] = []
    rays: List[Tuple[float, Tuple[float, float, float], Tuple[float, float, float]]] = []
    for face in _faces(shape):
        tris = []
        for t in _face_triangles(face):
            n = _cross(_sub(t[1], t[0]), _sub(t[2], t[0]))
            area2 = _norm(n)
            if area2 > 1e-12:
                tris.append((area2 / 2.0, t, n))
        tris.sort(key=lambda x: x[0], reverse=True)
        for area, t, n in tris[:_MAX_SAMPLES_PER_FACE]:
            inward = tuple(-x / (2.0 * area) for x in n)
            c = tuple((t[0][i] + t[1][i] + t[2][i]) / 3.0 for i in range(3))
            start = tuple(c[i] + inward[i] * _RAY_START_OFFSET_MM for i in range(3))
            intersector.Perform(gp_Lin(gp_Pnt(*start), gp_Dir(*inward)), 0.0, 1e9)
            if not intersector.IsDone() or intersector.NbPnt() == 0:
                continue
            hits = sorted(range(1, intersector.NbPnt() + 1), key=intersector.WParameter)
            entry = intersector.WParameter(hits[0])
            if entry <= 2.0 * linear_deflection and intersector.Face(hits[0]).IsSame(face):
                hits = hits[1:]
                if not hits:
                    continue
                thickness = intersector.WParameter(hits[0]) - entry
            else:
                thickness = entry + _RAY_START_OFFSET_MM
            samples.append((thickness, area))
            rays.append((thickness, c, inward))

    if not samples:
        return {
            "wall_thickness_nominal_mm": None, "wall_thickness_min_mm": None,
            "wall_thickness_max_mm": None, "wall_thickness_sample_count": 0,
            "wall_thickness_method": "inward_ray",
        }

    samples.sort(key=lambda s: s[0])
    max_wall, max_method = _thickest_wall_by_sphere(shape, rays)
    total = sum(w for _, w in samples)
    acc = 0.0
    nominal = samples[-1][0]
    for t, w in samples:
        acc += w
        if acc >= total / 2.0:
            nominal = t
            break
    return {
        "wall_thickness_nominal_mm": round(nominal, 3),
        "wall_thickness_min_mm": round(samples[0][0], 3),
        "wall_thickness_max_mm": round(max_wall, 3),
        "wall_thickness_max_method": max_method,
        "wall_thickness_sample_count": len(samples),
        "wall_thickness_method": "inward_ray",
    }


def _thickest_wall_by_sphere(shape: Any, rays) -> Tuple[float, str]:
    from OCC.Core.BRep import BRep_Builder  # type: ignore
    from OCC.Core.BRepBuilderAPI import BRepBuilderAPI_MakeVertex  # type: ignore
    from OCC.Core.BRepExtrema import BRepExtrema_DistShapeShape  # type: ignore
    from OCC.Core.TopoDS import TopoDS_Compound  # type: ignore
    from OCC.Core.gp import gp_Pnt  # type: ignore

    boundary = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(boundary)
    for f in _faces(shape):
        builder.Add(boundary, f)

    d = BRepExtrema_DistShapeShape()
    d.LoadS2(boundary)

    def nearest(c):
        d.LoadS1(BRepBuilderAPI_MakeVertex(gp_Pnt(*c)).Vertex())
        d.Perform()
        if not d.IsDone() or d.NbSolution() == 0:
            return None
        q = d.PointOnShape2(1)
        return d.Value(), (q.X(), q.Y(), q.Z())

    best = 0.0
    for ray, p, n in sorted(rays, key=lambda r: r[0], reverse=True):
        if ray <= best:
            break
        r = ray / 2.0
        for _ in range(60):
            c = tuple(p[i] + r * n[i] for i in range(3))
            hit = nearest(c)
            if hit is None:
                break
            s, q = hit
            if s >= r - max(1e-4, 1e-4 * r):
                break
            pq = _sub(q, p)
            denom = 2.0 * _dot(n, pq)
            if denom <= 1e-12:
                break
            r = min(_dot(pq, pq) / denom, r * (1 - 1e-6))
        best = max(best, 2.0 * r)
    return best, "inscribed_sphere"
