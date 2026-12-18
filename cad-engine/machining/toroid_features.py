from __future__ import annotations

import math
from typing import Dict, List, Optional, Sequence, Tuple

from shared.machining_geometry import COAXIAL_TOLERANCE_MM, PARALLEL_AXIS_TOLERANCE_DEG, point_to_axis_distance

GROOVE_MIN_PROFILE_DEG = 135.0
FULL_TURN_MIN_SWEEP_DEG = 355.0
_SAME_RADIUS_MM = 0.01
_SAME_PROFILE_DEG = 0.5
_ONE_TURN_SLACK_DEG = 1.0

Vec = Tuple[float, float, float]


def _unit(v: Sequence[float]) -> Vec:
    n = math.sqrt(sum(c * c for c in v)) or 1.0
    return (v[0] / n, v[1] / n, v[2] / n)


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _one_way(axis: Vec) -> Tuple[Vec, float]:
    sign = next((1.0 if c > 0 else -1.0 for c in (round(c, 9) for c in axis) if c != 0.0), 1.0)
    return (axis[0] * sign + 0.0, axis[1] * sign + 0.0, axis[2] * sign + 0.0), sign


def _profile_interval(v0: float, v1: float, sign: float) -> Tuple[float, float]:
    a, b = (v0, v1) if sign > 0 else (-v1, -v0)
    a_deg = math.degrees(a)
    shift = math.floor((a_deg + _SAME_PROFILE_DEG) / 360.0) * 360.0
    return a_deg - shift, math.degrees(b) - shift


def torus_face_facts(face, face_idx: int) -> Optional[Dict]:
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface  # type: ignore
    from OCC.Core.BRepGProp import brepgprop  # type: ignore
    from OCC.Core.BRepTools import breptools  # type: ignore
    from OCC.Core.GeomAbs import GeomAbs_Torus  # type: ignore
    from OCC.Core.GProp import GProp_GProps  # type: ignore
    from OCC.Core.TopAbs import TopAbs_REVERSED  # type: ignore
    from OCC.Core.gp import gp_Pnt, gp_Vec  # type: ignore

    surf = BRepAdaptor_Surface(face)
    if surf.GetType() != GeomAbs_Torus:
        return None
    tor = surf.Torus()
    major_r, minor_r = tor.MajorRadius(), tor.MinorRadius()
    ax = tor.Axis()
    d, loc = ax.Direction(), ax.Location()
    axis = _unit((d.X(), d.Y(), d.Z()))
    centre = (loc.X(), loc.Y(), loc.Z())
    u0, u1, v0, v1 = breptools.UVBounds(face)
    sweep = min(max(u1 - u0, 0.0), 2.0 * math.pi)
    profile = min(max(v1 - v0, 0.0), 2.0 * math.pi)

    p, du, dv = gp_Pnt(), gp_Vec(), gp_Vec()
    surf.D1((u0 + u1) / 2.0, (v0 + v1) / 2.0, p, du, dv)
    n = du.Crossed(dv)
    if face.Orientation() == TopAbs_REVERSED:
        n.Reverse()
    rel = (p.X() - centre[0], p.Y() - centre[1], p.Z() - centre[2])
    radial = tuple(rel[k] - _dot(rel, axis) * axis[k] for k in range(3))
    tube_centre = tuple(centre[k] + major_r * _unit(radial)[k] for k in range(3))
    away = (p.X() - tube_centre[0], p.Y() - tube_centre[1], p.Z() - tube_centre[2])
    if n.Magnitude() > 1e-9 and math.sqrt(_dot(radial, radial)) > 1e-9:
        is_concave = _dot((n.X(), n.Y(), n.Z()), away) < 0.0
    else:
        is_concave = face.Orientation() == TopAbs_REVERSED

    props = GProp_GProps()
    brepgprop.SurfaceProperties(face, props)
    cg = props.CentreOfMass()
    one_way, sign = _one_way(axis)
    return {
        "major_radius": major_r,
        "minor_radius": minor_r,
        "is_concave": is_concave,
        "sweep_rad": sweep,
        "profile_rad": profile,
        "profile_interval_deg": _profile_interval(v0, v1, sign),
        "axis": one_way,
        "centre": centre,
        "area": props.Mass(),
        "centroid": (cg.X(), cg.Y(), cg.Z()),
        "face_indices": [face_idx],
    }


def _same_torus(a: Dict, b: Dict) -> bool:
    if a["is_concave"] != b["is_concave"]:
        return False
    if abs(a["major_radius"] - b["major_radius"]) > _SAME_RADIUS_MM or abs(a["minor_radius"] - b["minor_radius"]) > _SAME_RADIUS_MM:
        return False
    if abs(_dot(a["axis"], b["axis"])) < math.cos(math.radians(PARALLEL_AXIS_TOLERANCE_DEG)):
        return False
    if math.dist(a["centre"], b["centre"]) > COAXIAL_TOLERANCE_MM:
        return False
    (a0, a1), (b0, b1) = a["profile_interval_deg"], b["profile_interval_deg"]
    return abs(a0 - b0) <= _SAME_PROFILE_DEG and abs(a1 - b1) <= _SAME_PROFILE_DEG


def merge_torus_patches(patches: List[Dict]) -> List[Dict]:
    parent = list(range(len(patches)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(len(patches)):
        for j in range(i + 1, len(patches)):
            if _same_torus(patches[i], patches[j]):
                parent[find(i)] = find(j)
    groups: Dict[int, List[Dict]] = {}
    for i, patch in enumerate(patches):
        groups.setdefault(find(i), []).append(patch)

    out: List[Dict] = []
    for group in groups.values():
        total = sum(p["sweep_rad"] for p in group)
        members = [group] if math.degrees(total) <= 360.0 + _ONE_TURN_SLACK_DEG else [[p] for p in group]
        for g in members:
            out.append(_combined(g))
    return sorted(out, key=lambda t: t["face_indices"][0])


def _combined(group: List[Dict]) -> Dict:
    first = group[0]
    area = sum(p["area"] for p in group)
    if area > 0:
        centroid = tuple(sum(p["centroid"][k] * p["area"] for p in group) / area for k in range(3))
    else:
        centroid = first["centroid"]
    sweep = min(sum(p["sweep_rad"] for p in group), 2.0 * math.pi)
    return {
        **first,
        "sweep_rad": sweep,
        "area": area,
        "centroid": (round(centroid[0], 3), round(centroid[1], 3), round(centroid[2], 3)),
        "face_indices": sorted(i for p in group for i in p["face_indices"]),
    }


def toroid_params(tor: Dict) -> Dict:
    sweep_deg = math.degrees(tor["sweep_rad"])
    return {
        "major_diameter_mm": round(tor["major_radius"] * 2.0, 3),
        "radius_mm": round(tor["minor_radius"], 3),
        "sweep_deg": round(sweep_deg, 1),
        "profile_deg": round(math.degrees(tor["profile_rad"]), 1),
        "path_length_mm": round(tor["major_radius"] * tor["sweep_rad"], 3),
        "concave": bool(tor["is_concave"]),
        "axis": [round(c, 4) + 0.0 for c in tor["axis"]],
        "centroid": list(tor.get("centroid", (0.0, 0.0, 0.0))),
    }


def is_groove_profile(tor: Dict) -> bool:
    return bool(tor["is_concave"]) and math.degrees(tor["profile_rad"]) >= GROOVE_MIN_PROFILE_DEG


def groove_section(minor_radius: float, profile_rad: float) -> Tuple[float, float]:
    depth = minor_radius * (1.0 - math.cos(profile_rad / 2.0))
    width = 2.0 * minor_radius * math.sin(min(profile_rad, math.pi) / 2.0)
    return depth, width


def on_turning_line(tor: Dict, turning_axis: Optional[Sequence[float]], on_axis: Optional[Sequence[float]]) -> bool:
    if turning_axis is None or on_axis is None:
        return False
    direction = _unit(turning_axis)
    if abs(_dot(tor["axis"], direction)) < math.cos(math.radians(PARALLEL_AXIS_TOLERANCE_DEG)):
        return False
    c = tor["centre"]
    off = point_to_axis_distance((c[0] - on_axis[0], c[1] - on_axis[1], c[2] - on_axis[2]), direction)
    return off <= 0.02 + 0.005 * tor["major_radius"]


def classify_toroid(
    tor: Dict,
    turned: bool = False,
    turning_axis: Optional[Sequence[float]] = None,
    on_axis: Optional[Sequence[float]] = None,
) -> Tuple[str, str, Dict]:
    params = toroid_params(tor)
    if not tor["is_concave"]:
        return "Edge", "round", params
    groove = is_groove_profile(tor)
    if groove:
        depth, width = groove_section(tor["minor_radius"], tor["profile_rad"])
        params["depth_mm"] = round(depth, 3)
        params["width_mm"] = round(width, 3)
    lathe = (turned and math.degrees(tor["sweep_rad"]) >= FULL_TURN_MIN_SWEEP_DEG
             and on_turning_line(tor, turning_axis, on_axis))
    if groove:
        return ("Ring", "groove", params) if lathe else ("Slot", "groove", params)
    if lathe:
        params["turned_shoulder"] = True
    return "Edge", "round", params
