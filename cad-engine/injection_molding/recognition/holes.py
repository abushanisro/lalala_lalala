from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Dict, List, Sequence, Tuple

from shared import analysis_progress

from .mesh import FaceMesh
from .vec import Vec, angle_between_axes_deg, canonical, cross, dot, line_distance, scale, sub, unit

FULL_SWEEP_DEG = 300.0
RADIUS_TOL_MM = 0.02
LINE_TOL_MM = 0.05
PARALLEL_TOL_DEG = 0.5
TOUCH_TOL_MM = 0.2
CLOSE_TOL_MM = 0.1


@dataclass(frozen=True)
class Cylinder:
    face_ids: Tuple[int, ...]
    kind: str
    radius_mm: float
    small_radius_mm: float
    axis: Vec
    axis_point: Vec
    sweep_deg: float
    t_min: float
    t_max: float
    concave: bool


def _basis(axis: Vec) -> Tuple[Vec, Vec]:
    a = (1.0, 0.0, 0.0) if abs(axis[0]) < 0.9 else (0.0, 1.0, 0.0)
    e1 = unit(cross(axis, a))
    return e1, cross(axis, e1)


def _sweep_deg(angles: List[float]) -> float:
    if len(angles) < 3:
        return 0.0
    a = sorted(angles)
    gaps = [a[i + 1] - a[i] for i in range(len(a) - 1)] + [a[0] + 360.0 - a[-1]]
    typical = sorted(gaps)[len(gaps) // 2]
    return max(0.0, 360.0 - max(0.0, max(gaps) - typical))


def _measure(face_ids: Sequence[int], kind: str, meshes_by_id: Dict[int, FaceMesh]) -> Cylinder:
    first = meshes_by_id[face_ids[0]].revolved
    assert first is not None
    axis = canonical(first.axis)
    e1, e2 = _basis(axis)
    point = first.axis_point
    angles: List[float] = []
    ts: List[float] = []
    radii: List[float] = []
    outward_sum = 0.0
    weight = 0.0
    for fid in face_ids:
        for tri in meshes_by_id[fid].triangles:
            for v in tri.vertices:
                rel = sub(v, point)
                radial = sub(rel, scale(axis, dot(rel, axis)))
                r = math.sqrt(dot(radial, radial))
                ts.append(dot(v, axis))
                radii.append(r)
                if r > 1e-9:
                    angles.append(math.degrees(math.atan2(dot(radial, e2), dot(radial, e1))))
            rel = sub(tri.centroid, point)
            rc = sub(rel, scale(axis, dot(rel, axis)))
            m = math.sqrt(dot(rc, rc))
            if m > 1e-9:
                outward_sum += dot(tri.normal, scale(rc, 1.0 / m)) * tri.area
                weight += tri.area
    big = max(radii) if radii else first.radius
    small = min(radii) if radii else first.radius
    return Cylinder(
        face_ids=tuple(face_ids), kind=kind, radius_mm=big if kind == "cone" else first.radius,
        small_radius_mm=small if kind == "cone" else first.radius, axis=axis, axis_point=point,
        sweep_deg=_sweep_deg(angles), t_min=min(ts) if ts else 0.0, t_max=max(ts) if ts else 0.0,
        concave=(outward_sum / weight < 0.0) if weight > 0 else True,
    )


def _same_line(a: Any, b: Any) -> bool:
    return angle_between_axes_deg(a.axis, b.axis) <= PARALLEL_TOL_DEG and line_distance(a.axis_point, b.axis_point, canonical(a.axis)) <= LINE_TOL_MM


def cylinders(meshes: Sequence[FaceMesh]) -> List[Cylinder]:
    by_id = {f.index: f for f in meshes}
    revolved = [f for f in meshes if f.revolved is not None and f.surface in ("cylinder", "cone")]
    groups: List[List[FaceMesh]] = []
    for f in revolved:
        for g in groups:
            h = g[0]
            if h.surface != f.surface:
                continue
            if f.surface == "cylinder" and abs(h.revolved.radius - f.revolved.radius) > RADIUS_TOL_MM:
                continue
            if f.surface == "cone" and abs(abs(h.revolved.half_angle) - abs(f.revolved.half_angle)) > math.radians(0.5):
                continue
            if not _same_line(h.revolved, f.revolved):
                continue
            g.append(f)
            break
        else:
            groups.append([f])
    out: List[Cylinder] = []
    for g in groups:
        out.extend(_measure(ids, g[0].surface, by_id) for ids in _axial_components(g))
    return out


def _axial_components(group: Sequence[FaceMesh]) -> List[List[int]]:
    axis = canonical(group[0].revolved.axis)
    spans = []
    for f in group:
        ts = [dot(v, axis) for tri in f.triangles for v in tri.vertices]
        spans.append((min(ts), max(ts), f.index) if ts else (0.0, 0.0, f.index))
    spans.sort()
    components: List[List[int]] = []
    current_end = None
    for lo, hi, fid in spans:
        if current_end is not None and lo <= current_end + TOUCH_TOL_MM:
            components[-1].append(fid)
            current_end = max(current_end, hi)
        else:
            components.append([fid])
            current_end = hi
    return components


def _closing_face(meshes: Sequence[FaceMesh], members: Sequence[Cylinder], axis: Vec, point: Vec, t_end: float, radius: float, outward: float) -> bool:
    own = {fid for c in members for fid in c.face_ids}
    for f in meshes:
        if f.index in own or not f.triangles:
            continue
        inside = True
        reaches_end = False
        for tri in f.triangles:
            for v in tri.vertices:
                rel = sub(v, point)
                t = dot(v, axis)
                radial = sub(rel, scale(axis, dot(rel, axis)))
                if math.sqrt(dot(radial, radial)) > radius + 0.08:
                    inside = False
                    break
                d = (t - t_end) * outward
                if d < -CLOSE_TOL_MM or d > radius + CLOSE_TOL_MM:
                    inside = False
                    break
                if abs(d) <= CLOSE_TOL_MM:
                    reaches_end = True
            if not inside:
                break
        if inside and reaches_end:
            return True
    return False


@analysis_progress.named("Finding the holes")
def recognize_holes(meshes: Sequence[FaceMesh], pull: Vec) -> Dict[str, Any]:
    cyls = cylinders(meshes)
    holes_raw = [c for c in cyls if c.concave and c.sweep_deg >= FULL_SWEEP_DEG]
    bosses = [c for c in cyls if not c.concave and c.kind == "cylinder" and c.sweep_deg >= FULL_SWEEP_DEG]
    arcs = [c for c in cyls if c.sweep_deg < FULL_SWEEP_DEG]

    stacks: List[List[Cylinder]] = []
    for c in sorted(holes_raw, key=lambda c: c.t_min):
        for s in stacks:
            if _same_line(s[0], c) and any(abs(c.t_min - o.t_max) <= TOUCH_TOL_MM or abs(o.t_min - c.t_max) <= TOUCH_TOL_MM for o in s):
                s.append(c)
                break
        else:
            stacks.append([c])

    holes: List[Dict[str, Any]] = []
    enclosed = 0
    cone_only = 0
    for s in stacks:
        if not any(c.kind == "cylinder" for c in s):
            cone_only += 1
            continue
        axis, point = s[0].axis, s[0].axis_point
        s = sorted(s, key=lambda c: c.t_min)
        lo, hi = min(c.t_min for c in s), max(c.t_max for c in s)
        at_lo = next(c for c in s if c.t_min == lo)
        at_hi = next(c for c in s if c.t_max == hi)
        r_lo = at_lo.small_radius_mm if at_lo.kind == "cone" else at_lo.radius_mm
        r_hi = at_hi.small_radius_mm if at_hi.kind == "cone" and at_hi.t_max == hi and at_hi is not at_lo else at_hi.radius_mm
        widest = max(c.radius_mm for c in s)
        closed_lo = r_lo < 0.15 * widest or _closing_face(meshes, s, axis, point, lo, max(r_lo, 0.05), -1.0)
        closed_hi = r_hi < 0.15 * widest or _closing_face(meshes, s, axis, point, hi, max(r_hi, 0.05), 1.0)
        if closed_lo and closed_hi:
            enclosed += 1
            continue
        cyl_steps = [c for c in s if c.kind == "cylinder"]
        radii = sorted({round(c.radius_mm, 2) for c in cyl_steps})
        steps = [
            {"kind": c.kind, "diameter_mm": round(2 * c.radius_mm, 3), **({"small_diameter_mm": round(2 * c.small_radius_mm, 3)} if c.kind == "cone" else {}),
             "length_mm": round(c.t_max - c.t_min, 3), "radius_mm": round(c.radius_mm, 4), "t_min": round(c.t_min, 4), "t_max": round(c.t_max, 4),
             "face_ids": sorted(c.face_ids)}
            for c in s
        ]
        smallest = min(c.radius_mm for c in cyl_steps) if cyl_steps else widest
        holes.append({
            "feature_type": "MultiStepHole" if len(radii) > 1 else "SimpleHole",
            "variant": "blind" if (closed_lo or closed_hi) else "through",
            "diameter_mm": round(2 * smallest, 3),
            "depth_mm": round(hi - lo, 3),
            "depth_to_diameter": round((hi - lo) / (2 * smallest), 2),
            "steps": steps,
            "axis": [round(x, 5) for x in axis],
            "axis_point": [round(x, 4) for x in point],
            "angle_to_pull_deg": round(angle_between_axes_deg(axis, pull), 2),
            "face_ids": sorted({fid for c in s for fid in c.face_ids}),
        })
    holes.sort(key=lambda h: (h["diameter_mm"], h["depth_mm"]))
    for i, h in enumerate(holes, 1):
        h["id"] = f"hole-{i}"
    return {
        "holes": holes,
        "bosses": [{"diameter_mm": round(2 * c.radius_mm, 3), "length_mm": round(c.t_max - c.t_min, 3), "axis": [round(x, 5) for x in c.axis],
                    "angle_to_pull_deg": round(angle_between_axes_deg(c.axis, pull), 2), "face_ids": list(c.face_ids)} for c in bosses],
        "arcs": {
            "count": len(arcs),
            "concave": sum(1 for c in arcs if c.concave),
            "convex": sum(1 for c in arcs if not c.concave),
            "sweep_deg_range": [round(min(c.sweep_deg for c in arcs), 1), round(max(c.sweep_deg for c in arcs), 1)] if arcs else None,
        },
        "enclosed_cavities": enclosed,
        "cone_only_dimples": cone_only,
        "cylinder_faces": sum(1 for f in meshes if f.surface == "cylinder"),
        "cylinders": sum(1 for c in cyls if c.kind == "cylinder"),
    }
